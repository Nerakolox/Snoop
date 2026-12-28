//! Browser extension receiver. All binding, live state and database changes
//! share one mutex so a revoked connection can never commit a late batch.
mod store;
pub(crate) use store::{ignored_domains_in, read_inputs};

use base64::Engine as _;
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use snoop_browser_native_bridge::BrowserHint;
use std::{
    collections::{BTreeSet, HashMap},
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use store::{Binding, Item, Store};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

const PROTOCOL_VERSION: i64 = 1;
const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;
const MAX_TIMESTAMP: i64 = 8_640_000_000_000_000;
const MAX_BATCH_ITEMS: usize = 128;
const MAX_FRAME_BYTES: usize = snoop_browser_native_bridge::MAX_FRAME;
// Leave room for the largest rules envelope (ready with IDs and pairing token).
const MAX_RULE_LIST_BYTES: usize = MAX_FRAME_BYTES - 1024;
const MAX_CONNECTIONS: usize = 128;
const MAX_IGNORED_DOMAINS: usize = 4096;
const MAX_LABEL_CHARS: usize = 64;
const MAX_BUNDLE_ID_CHARS: usize = 256;
const PAIR_TIMEOUT: Duration = Duration::from_secs(5 * 60);
const ACTIVITY_TIMEOUT: Duration = Duration::from_secs(90);
const SESSION_STALE_TIMEOUT: Duration = Duration::from_secs(120);
// The extension gives the user 5 minutes to choose a range and stays silent meanwhile.
const CONSENT_TIMEOUT: Duration = Duration::from_secs(6 * 60);
const MAX_CLOCK_SKEW_MS: i64 = 10_000;
const MAX_ICON_BATCH_ITEMS: usize = 8;
const MIN_ICON_BYTES: usize = 33;
const MAX_ICON_BYTES: usize = 32 * 1024;
const MAX_ICON_BASE64_LEN: usize = 45_000;
const MAX_ICON_DIMENSION: u32 = 128;
const STORAGE_ERROR: &str = "无法读取或写入网站记录库";

#[derive(Clone, Debug)]
pub(crate) struct SourceMetadata {
    pub source_id: String,
    pub detected_bundle_id: Option<String>,
    pub detected_family: Option<String>,
    pub manual_bundle_id: Option<String>,
    pub label: Option<String>,
}

#[derive(Clone, Debug)]
pub(crate) struct RawSiteFact {
    pub source_id: String,
    pub seq: i64,
    pub part: i64,
    pub domain: String,
    pub started_at: i64,
    pub ended_at: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClearRangeResult {
    pub deleted_records: u64,
    pub trimmed_records: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ExportSiteRecord {
    pub source_id: String,
    pub browser: String,
    pub domain: String,
    pub started_at: i64,
    pub ended_at: i64,
    pub duration_ms: i64,
}

#[derive(Clone, PartialEq, Eq)]
struct Identity {
    origin: String,
    installation_id: String,
    profile_instance_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Rules {
    rules_version: i64,
    paused: bool,
    ignored_domains: Vec<String>,
}

struct Pending {
    identity: Identity,
    code: String,
    expires_at: Instant,
    approved: Option<bool>,
}

struct Live {
    domain: String,
    started_at: i64,
    received_at: Instant,
}

struct Bound {
    identity: Identity,
    binding: Binding,
    last_revision: i64,
    rules_acked: i64,
    live: Option<Live>,
}

enum Phase {
    AwaitingBinding,
    Pending(Pending),
    Bound(Bound),
    // Another connection resumed this binding. Kept until the client disconnects
    // so a copied profile is told to stop instead of evicting the new session.
    Displaced,
}

struct Session {
    connection_id: String,
    origin: String,
    browser: Option<BrowserHint>,
    last_seen: Instant,
    phase: Phase,
}

impl Session {
    fn identity(&self) -> Option<&Identity> {
        match &self.phase {
            Phase::AwaitingBinding | Phase::Displaced => None,
            Phase::Pending(pending) => Some(&pending.identity),
            Phase::Bound(bound) => Some(&bound.identity),
        }
    }
}

struct Receiver {
    store: Store,
    rules: Rules,
    sessions: HashMap<String, Session>,
}

pub(crate) struct BrowserSync {
    receiver: Mutex<Receiver>,
    paused: Arc<AtomicBool>,
    pub(crate) listening: AtomicBool,
}

impl BrowserSync {
    pub(crate) fn new(dir: &Path, paused: Arc<AtomicBool>) -> Result<Self, String> {
        let paused_now = paused.load(Ordering::SeqCst);
        let mut store = Store::new(dir, paused_now)?;
        let rules = store.refresh_rules(paused_now).map_err(|_| STORAGE_ERROR)?;
        Ok(Self {
            receiver: Mutex::new(Receiver {
                store,
                rules,
                sessions: HashMap::new(),
            }),
            paused,
            listening: AtomicBool::new(false),
        })
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn handle(&self, client_id: &str, origin: &str, request: Value) -> Value {
        self.handle_with_browser(client_id, origin, None, request)
    }

    pub(crate) fn handle_with_browser(
        &self,
        client_id: &str,
        origin: &str,
        browser: Option<&BrowserHint>,
        request: Value,
    ) -> Value {
        if serde_json::to_vec(&request).map_or(true, |bytes| bytes.len() > MAX_FRAME_BYTES) {
            return error("request_limit", false);
        }
        let Ok(mut receiver) = self.receiver.lock() else {
            return error("storage_unavailable", true);
        };
        if receiver
            .refresh_rules(self.paused.load(Ordering::SeqCst))
            .is_err()
        {
            return error("storage_unavailable", true);
        }
        receiver.handle(client_id, origin, browser, request)
    }

    pub(crate) fn disconnected(&self, client_id: &str) {
        if let Ok(mut receiver) = self.receiver.lock() {
            receiver.sessions.remove(client_id);
        }
    }

    #[cfg(test)]
    fn status(&self) -> Result<Value, String> {
        let mut receiver = self.receiver.lock().map_err(|_| STORAGE_ERROR)?;
        receiver
            .refresh_rules(self.paused.load(Ordering::SeqCst))
            .map_err(|_| STORAGE_ERROR)?;
        receiver.status().map_err(|_| STORAGE_ERROR.to_owned())
    }

    fn status_snapshot(&self) -> Result<(Value, Vec<String>, Vec<SourceMetadata>), String> {
        let mut receiver = self.receiver.lock().map_err(|_| STORAGE_ERROR)?;
        receiver
            .refresh_rules(self.paused.load(Ordering::SeqCst))
            .map_err(|_| STORAGE_ERROR)?;
        let status = receiver.status().map_err(|_| STORAGE_ERROR.to_owned())?;
        let ignored = receiver.rules.ignored_domains.clone();
        let sources = receiver
            .store
            .source_metadata()
            .map_err(|_| STORAGE_ERROR.to_owned())?;
        Ok((status, ignored, sources))
    }

    pub(crate) fn decide(&self, connection_id: &str, approved: bool) -> Result<(), String> {
        let mut receiver = self.receiver.lock().map_err(|_| STORAGE_ERROR)?;
        let session = receiver
            .sessions
            .values_mut()
            .find(|session| session.connection_id == connection_id);
        if let Some(Session {
            phase: Phase::Pending(pending),
            ..
        }) = session
        {
            if pending.expires_at > Instant::now() && pending.approved.is_none() {
                pending.approved = Some(approved);
                return Ok(());
            }
        }
        Err("此配对请求已失效，请在浏览器插件中重新发起".into())
    }

    fn clear(&self, source_id: Option<&str>) -> Result<(), String> {
        let mut receiver = self.receiver.lock().map_err(|_| STORAGE_ERROR)?;
        let clients = match source_id {
            Some(id) => receiver.source_clients(id).map_err(|_| STORAGE_ERROR)?,
            None => receiver.sessions.keys().cloned().collect(),
        };
        receiver.store.clear(source_id).map_err(|_| STORAGE_ERROR)?;
        for client in clients {
            receiver.sessions.remove(&client);
        }
        Ok(())
    }

    fn revoke(&self, source_id: &str) -> Result<(), String> {
        let mut receiver = self.receiver.lock().map_err(|_| STORAGE_ERROR)?;
        let clients = receiver
            .source_clients(source_id)
            .map_err(|_| STORAGE_ERROR)?;
        receiver
            .store
            .revoke(source_id)
            .map_err(|_| STORAGE_ERROR)?;
        for client in clients {
            receiver.sessions.remove(&client);
        }
        Ok(())
    }

    pub(crate) fn set_ignored_domains(&self, domains: Vec<String>) -> Result<Vec<String>, String> {
        let mut normalized = BTreeSet::new();
        for raw in domains {
            let Some(rule) = normalize_ignored_domain(&raw) else {
                return Err(format!("无效的域名规则：{}", raw.trim()));
            };
            normalized.insert(rule);
            if normalized.len() > MAX_IGNORED_DOMAINS {
                return Err(format!("忽略域名规则不能超过 {MAX_IGNORED_DOMAINS} 条"));
            }
        }
        let sorted: Vec<String> = normalized.into_iter().collect();
        // Validate before committing. An oversized rules list would block every
        // subsequent handshake, including clients trying to reconnect.
        if serde_json::to_vec(&sorted).map_err(|_| STORAGE_ERROR)?.len() > MAX_RULE_LIST_BYTES {
            return Err("忽略域名规则总长度超出同步消息限制，请减少规则或缩短域名".to_owned());
        }
        let mut receiver = self.receiver.lock().map_err(|_| STORAGE_ERROR)?;
        let changed = receiver
            .store
            .set_ignored_domains(&sorted, crate::time::now_ms())
            .map_err(|_| STORAGE_ERROR)?;
        if changed {
            receiver
                .refresh_rules(self.paused.load(Ordering::SeqCst))
                .map_err(|_| STORAGE_ERROR)?;
        }
        Ok(sorted)
    }

    pub(crate) fn update_source(
        &self,
        source_id: &str,
        label: Option<Option<String>>,
        manual_bundle_id: Option<Option<String>>,
    ) -> Result<(), String> {
        let clean_label = match label {
            None => None,
            Some(None) => Some(None),
            Some(Some(raw)) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    Some(None)
                } else if trimmed.chars().count() > MAX_LABEL_CHARS
                    || trimmed.chars().any(char::is_control)
                {
                    return Err(format!("来源名称无效或超过 {MAX_LABEL_CHARS} 个字符"));
                } else {
                    Some(Some(trimmed.to_owned()))
                }
            }
        };
        let clean_manual = match manual_bundle_id {
            None => None,
            Some(None) => Some(None),
            Some(Some(raw)) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    Some(None)
                } else if trimmed.chars().count() > MAX_BUNDLE_ID_CHARS
                    || trimmed.chars().any(char::is_control)
                {
                    return Err(format!("浏览器标识无效或超过 {MAX_BUNDLE_ID_CHARS} 个字符"));
                } else {
                    Some(Some(trimmed.to_owned()))
                }
            }
        };
        let mut receiver = self.receiver.lock().map_err(|_| STORAGE_ERROR)?;
        let updated = receiver
            .store
            .update_source(
                source_id,
                clean_label.as_ref().map(|v| v.as_deref()),
                clean_manual.as_ref().map(|v| v.as_deref()),
            )
            .map_err(|_| STORAGE_ERROR)?;
        if !updated {
            return Err("找不到指定的浏览器来源".to_owned());
        }
        Ok(())
    }

    pub(crate) fn clear_range(
        &self,
        start_ms: i64,
        end_ms: i64,
        source_id: Option<&str>,
    ) -> Result<ClearRangeResult, String> {
        if start_ms < 0 || start_ms >= end_ms || end_ms > MAX_TIMESTAMP {
            return Err("清除时间范围无效".to_owned());
        }
        let mut receiver = self.receiver.lock().map_err(|_| STORAGE_ERROR)?;
        receiver
            .store
            .clear_range(start_ms, end_ms, source_id, crate::time::now_ms())
            .map_err(|_| STORAGE_ERROR.to_owned())
    }

    pub(crate) fn availability(&self) -> Result<(bool, bool), String> {
        let receiver = self.receiver.lock().map_err(|_| STORAGE_ERROR)?;
        receiver
            .store
            .availability()
            .map_err(|_| STORAGE_ERROR.to_owned())
    }

    pub(crate) fn load_fusion_inputs(
        &self,
        start_ms: i64,
        end_ms: i64,
    ) -> Result<(Vec<SourceMetadata>, Vec<RawSiteFact>), String> {
        let receiver = self.receiver.lock().map_err(|_| STORAGE_ERROR)?;
        receiver
            .store
            .load_fusion_inputs(start_ms, end_ms)
            .map_err(|_| STORAGE_ERROR.to_owned())
    }

    pub(crate) fn export_records(
        &self,
        start_ms: Option<i64>,
        end_ms: Option<i64>,
        source_id: Option<&str>,
    ) -> Result<(String, Vec<ExportSiteRecord>), String> {
        if let (Some(s), Some(e)) = (start_ms, end_ms) {
            if s >= e {
                return Err("导出时间范围无效".to_owned());
            }
        }
        let receiver = self.receiver.lock().map_err(|_| STORAGE_ERROR)?;
        receiver
            .store
            .export_records(start_ms, end_ms, source_id)
            .map_err(|_| STORAGE_ERROR.to_owned())
    }

    pub(crate) fn get_report_snapshot(
        &self,
        report_date: &str,
        report_type: &str,
    ) -> Result<Option<String>, String> {
        let receiver = self.receiver.lock().map_err(|_| STORAGE_ERROR)?;
        receiver
            .store
            .get_report_snapshot(report_date, report_type)
            .map_err(|_| STORAGE_ERROR.to_owned())
    }

    // The main DB query and fusion can take a while. Don't hold the receiver
    // lock across them, but never let an older result undo an invalidation.
    pub(crate) fn refresh_report_snapshot(
        &self,
        report_date: &str,
        report_type: &str,
        compute: impl FnOnce() -> Result<Option<(i64, String)>, String>,
    ) -> Result<(), String> {
        let revision = self.receiver.lock().map_err(|_| STORAGE_ERROR)?.store.report_revision;
        let snapshot = compute()?;
        let receiver = self.receiver.lock().map_err(|_| STORAGE_ERROR)?;
        if revision != receiver.store.report_revision {
            // Missing snapshots are recomputed on demand.
            return Ok(());
        }
        match snapshot {
            Some((generated_at_ms, json)) => receiver.store.save_report_snapshot(
                report_date, report_type, generated_at_ms, &json,
            ),
            None => receiver.store.delete_report_snapshot(report_date, report_type),
        }
        .map_err(|_| STORAGE_ERROR.to_owned())
    }

    pub(crate) fn site_icons(&self, domains: &[String]) -> Result<HashMap<String, String>, String> {
        let receiver = self.receiver.lock().map_err(|_| STORAGE_ERROR)?;
        let rows = receiver
            .store
            .get_site_icons(domains)
            .map_err(|_| STORAGE_ERROR)?;
        let mut out = HashMap::with_capacity(rows.len());
        for (domain, png) in rows {
            let encoded = base64::engine::general_purpose::STANDARD.encode(png);
            out.insert(domain, format!("data:image/png;base64,{encoded}"));
        }
        Ok(out)
    }
}

impl Receiver {
    fn refresh_rules(&mut self, paused: bool) -> rusqlite::Result<()> {
        let prev_version = self.rules.rules_version;
        // Clear stale live activity even if the rule version could not be saved.
        if self.rules.paused != paused {
            for session in self.sessions.values_mut() {
                if let Phase::Bound(bound) = &mut session.phase {
                    bound.live = None;
                }
            }
        }
        self.rules = self.store.refresh_rules(paused)?;
        if self.rules.rules_version != prev_version {
            for session in self.sessions.values_mut() {
                if let Phase::Bound(bound) = &mut session.phase {
                    bound.live = None;
                }
            }
        }
        Ok(())
    }

    fn handle(
        &mut self,
        client_id: &str,
        origin: &str,
        browser: Option<&BrowserHint>,
        request: Value,
    ) -> Value {
        let Some(kind) = request.get("type").and_then(Value::as_str) else {
            return error("invalid_message", false);
        };
        if kind == "hello" {
            return self.hello(client_id, origin, browser, &request);
        }
        let Some(mut session) = self.sessions.remove(client_id) else {
            return error("invalid_connection", false);
        };
        if session.browser.is_none() && browser.is_some() {
            session.browser = browser.cloned();
        }
        let valid_connection = session.origin == origin
            && request.get("protocolVersion").and_then(Value::as_i64) == Some(PROTOCOL_VERSION)
            && request.get("connectionId").and_then(Value::as_str) == Some(&session.connection_id);
        if !valid_connection {
            self.sessions.insert(client_id.to_owned(), session);
            return error("invalid_connection", false);
        }
        session.last_seen = Instant::now();
        let mut disconnected = false;
        let response = self.session_request(&mut session, kind, &request, &mut disconnected);
        if !disconnected {
            self.sessions.insert(client_id.to_owned(), session);
        }
        response
    }

    fn prune_stale_sessions(&mut self) {
        let now = Instant::now();
        self.sessions.retain(|_, session| match &session.phase {
            Phase::AwaitingBinding => now.duration_since(session.last_seen) < PAIR_TIMEOUT,
            Phase::Pending(_) => now.duration_since(session.last_seen) < PAIR_TIMEOUT,
            Phase::Bound(bound) if bound.rules_acked == 0 => {
                now.duration_since(session.last_seen) < CONSENT_TIMEOUT
            }
            Phase::Bound(_) => now.duration_since(session.last_seen) < SESSION_STALE_TIMEOUT,
            // Bounded by the bridge's connection limit, removed on disconnect.
            Phase::Displaced => true,
        });
    }

    fn hello(
        &mut self,
        client_id: &str,
        origin: &str,
        browser: Option<&BrowserHint>,
        request: &Value,
    ) -> Value {
        if !fields(request, &["type", "supportedProtocolVersions"]) {
            return error("invalid_message", false);
        }
        let Some(versions) = request["supportedProtocolVersions"].as_array() else {
            return error("invalid_message", false);
        };
        if versions.is_empty()
            || versions.len() > 16
            || !versions.iter().all(|v| positive_integer(v).is_some())
        {
            return error("invalid_message", false);
        }
        if !versions
            .iter()
            .any(|v| v.as_i64() == Some(PROTOCOL_VERSION))
        {
            return error("unsupported_protocol", false);
        }
        if self.sessions.contains_key(client_id) {
            return error("invalid_connection", false);
        }
        self.prune_stale_sessions();
        if self.sessions.len() >= MAX_CONNECTIONS {
            return error("request_limit", true);
        }
        let Ok(connection_id) = random_id(16) else {
            return error("storage_unavailable", true);
        };
        self.sessions.insert(
            client_id.to_owned(),
            Session {
                connection_id: connection_id.clone(),
                origin: origin.to_owned(),
                browser: browser.cloned(),
                last_seen: Instant::now(),
                phase: Phase::AwaitingBinding,
            },
        );
        reply(
            &connection_id,
            None,
            json!({"type":"welcome", "desktopId":self.store.desktop_id}),
        )
    }

    fn session_request(
        &mut self,
        session: &mut Session,
        kind: &str,
        request: &Value,
        disconnected: &mut bool,
    ) -> Value {
        let connection_id = &session.connection_id;
        let browser = session.browser.as_ref();
        match &mut session.phase {
            Phase::AwaitingBinding => match kind {
                "pair" => {
                    if !fields(
                        request,
                        &[
                            "type",
                            "protocolVersion",
                            "connectionId",
                            "installationId",
                            "profileInstanceId",
                        ],
                    ) {
                        return error("invalid_message", false);
                    }
                    let Some(identity) = identity(request, &session.origin) else {
                        return error("invalid_message", false);
                    };
                    self.prune_stale_sessions();
                    if self.identity_busy(&identity) {
                        return error("source_busy", true);
                    }
                    let Ok(code) = self.pair_code() else {
                        return error("storage_unavailable", true);
                    };
                    let response =
                        reply(connection_id, None, json!({"type":"pending", "code":code}));
                    session.phase = Phase::Pending(Pending {
                        identity,
                        code,
                        expires_at: Instant::now() + PAIR_TIMEOUT,
                        approved: None,
                    });
                    response
                }
                "resume" => {
                    if !fields(
                        request,
                        &[
                            "type",
                            "protocolVersion",
                            "connectionId",
                            "installationId",
                            "profileInstanceId",
                            "sourceId",
                            "streamId",
                            "token",
                        ],
                    ) {
                        return error("invalid_message", false);
                    }
                    let (Some(identity), Some(source_id), Some(stream_id), Some(token)) = (
                        identity(request, &session.origin),
                        request["sourceId"].as_str().filter(|v| is_hex(v, 32)),
                        request["streamId"].as_str().filter(|v| is_hex(v, 32)),
                        request["token"].as_str().filter(|v| is_hex(v, 64)),
                    ) else {
                        return error("invalid_binding", false);
                    };
                    let binding = match self
                        .store
                        .resume(&identity, source_id, stream_id, token, browser)
                    {
                        Ok(Some(binding)) => binding,
                        Ok(None) => return error("invalid_binding", false),
                        Err(_) => return error("storage_unavailable", true),
                    };
                    self.prune_stale_sessions();
                    // The credential is proven, so an older connection of the
                    // same stream is a leftover and must not block this one.
                    self.displace_bound(&binding);
                    if self.identity_busy(&identity) {
                        return error("source_busy", true);
                    }
                    let response = self.ready(connection_id, &binding, None);
                    session.phase = Phase::Bound(Bound {
                        identity,
                        binding,
                        last_revision: 0,
                        rules_acked: 0,
                        live: None,
                    });
                    response
                }
                _ => error("not_paired", false),
            },
            Phase::Pending(pending) => {
                if kind != "pairStatus"
                    || !fields(request, &["type", "protocolVersion", "connectionId"])
                {
                    return error("not_paired", false);
                }
                if pending.expires_at <= Instant::now() {
                    return error("pair_expired", false);
                }
                match pending.approved {
                    None => {
                        return reply(
                            connection_id,
                            None,
                            json!({"type":"pending", "code":pending.code}),
                        )
                    }
                    Some(false) => return error("pair_declined", false),
                    Some(true) => {}
                }
                self.prune_stale_sessions();
                if self.identity_busy(&pending.identity) {
                    return error("source_busy", true);
                }
                let (Ok(source_id), Ok(stream_id), Ok(token)) =
                    (random_id(16), random_id(16), random_id(32))
                else {
                    return error("storage_unavailable", true);
                };
                let binding = match self.store.pair(
                    &pending.identity,
                    &source_id,
                    &stream_id,
                    &token,
                    browser,
                ) {
                    Ok(binding) => binding,
                    Err(_) => return error("storage_unavailable", true),
                };
                let response = self.ready(connection_id, &binding, Some(&token));
                let identity = pending.identity.clone();
                session.phase = Phase::Bound(Bound {
                    identity,
                    binding,
                    last_revision: 0,
                    rules_acked: 0,
                    live: None,
                });
                response
            }
            Phase::Bound(bound) => {
                if request.get("streamId").and_then(Value::as_str) != Some(&bound.binding.stream_id)
                {
                    return error("invalid_binding", false);
                }
                match kind {
                    "activity" => self.activity(connection_id, bound, request),
                    "batch" => self.batch(connection_id, bound, request),
                    "icons" => self.icons(connection_id, bound, request),
                    "getRules" => {
                        if !fields(
                            request,
                            &["type", "protocolVersion", "connectionId", "streamId"],
                        ) {
                            return error("invalid_message", false);
                        }
                        self.state(connection_id, bound)
                    }
                    "rulesAck" => {
                        if !fields(
                            request,
                            &[
                                "type",
                                "protocolVersion",
                                "connectionId",
                                "streamId",
                                "rulesVersion",
                            ],
                        ) {
                            return error("invalid_message", false);
                        }
                        let Some(version) = positive_integer(&request["rulesVersion"]) else {
                            return error("invalid_message", false);
                        };
                        if version == self.rules.rules_version {
                            if self.store.ack_rules(&bound.binding, version).is_err() {
                                return error("storage_unavailable", true);
                            }
                            bound.rules_acked = version;
                        } else {
                            bound.live = None;
                        }
                        self.state(connection_id, bound)
                    }
                    "disconnect" => {
                        if !fields(
                            request,
                            &["type", "protocolVersion", "connectionId", "streamId"],
                        ) {
                            return error("invalid_message", false);
                        }
                        if self.store.revoke(&bound.binding.source_id).is_err() {
                            return error("storage_unavailable", true);
                        }
                        *disconnected = true;
                        reply(
                            connection_id,
                            Some(&bound.binding.stream_id),
                            json!({"type":"disconnected"}),
                        )
                    }
                    _ => error("invalid_message", false),
                }
            }
            // Not retryable: two live clients must never evict each other in turn.
            Phase::Displaced => error("source_busy", false),
        }
    }

    fn ready(&self, connection_id: &str, binding: &Binding, token: Option<&str>) -> Value {
        let mut response = json!({"type":"ready", "sourceId":binding.source_id, "ackedThrough":binding.acked_through, "rules":self.rules});
        if let Some(token) = token {
            response["token"] = json!(token);
        }
        reply(connection_id, Some(&binding.stream_id), response)
    }

    fn state(&self, connection_id: &str, bound: &Bound) -> Value {
        reply(
            connection_id,
            Some(&bound.binding.stream_id),
            json!({"type":"state", "rules":self.rules}),
        )
    }

    fn can_send(&self, bound: &mut Bound, version: i64) -> bool {
        let allowed = !self.rules.paused
            && self.rules.rules_version == version
            && bound.rules_acked == version;
        if !allowed {
            bound.live = None;
        }
        allowed
    }

    fn activity(&self, connection_id: &str, bound: &mut Bound, request: &Value) -> Value {
        if !fields(
            request,
            &[
                "type",
                "protocolVersion",
                "connectionId",
                "streamId",
                "revision",
                "observedAt",
                "activity",
                "rulesVersion",
            ],
        ) {
            return error("invalid_activity", false);
        }
        let now = crate::time::now_ms();
        let (Some(revision), Some(observed_at), Some(version)) = (
            positive_integer(&request["revision"]),
            timestamp(&request["observedAt"]),
            positive_integer(&request["rulesVersion"]),
        ) else {
            return error("invalid_activity", false);
        };
        if !self.can_send(bound, version) {
            return self.state(connection_id, bound);
        }
        if observed_at > now.saturating_add(MAX_CLOCK_SKEW_MS) {
            return error("invalid_activity", false);
        }
        let clamped_observed = observed_at.min(now);
        let activity = &request["activity"];
        let live = if activity.is_null() {
            None
        } else {
            if !fields(activity, &["domain", "startedAt"]) {
                return error("invalid_activity", false);
            }
            let (Some(domain), Some(started_at)) = (
                activity["domain"].as_str().filter(|s| valid_domain(s)),
                timestamp(&activity["startedAt"]),
            ) else {
                return error("invalid_activity", false);
            };
            if started_at > observed_at {
                return error("invalid_activity", false);
            }
            Some(Live {
                domain: domain.to_owned(),
                started_at: started_at.min(clamped_observed),
                received_at: Instant::now(),
            })
        };
        if revision > bound.last_revision {
            bound.live = live;
            bound.last_revision = revision;
        }
        self.state(connection_id, bound)
    }

    fn batch(&mut self, connection_id: &str, bound: &mut Bound, request: &Value) -> Value {
        if !fields(
            request,
            &[
                "type",
                "protocolVersion",
                "connectionId",
                "streamId",
                "items",
                "rulesVersion",
            ],
        ) {
            return error("invalid_batch", false);
        }
        let Some(version) = positive_integer(&request["rulesVersion"]) else {
            return error("invalid_batch", false);
        };
        if !self.can_send(bound, version) {
            return self.state(connection_id, bound);
        }
        let Some(raw_items) = request["items"].as_array() else {
            return error("invalid_batch", false);
        };
        if raw_items.is_empty() || raw_items.len() > MAX_BATCH_ITEMS {
            return error("invalid_batch", false);
        }
        let now = crate::time::now_ms();
        let mut items = Vec::with_capacity(raw_items.len());
        let mut previous_seq = None;
        for row in raw_items {
            let seq = positive_integer(&row["seq"]);
            let Some(item) = parse_item(row) else {
                return batch_error("invalid_batch", false, seq, None);
            };
            if previous_seq.is_some_and(|previous| item.seq() != previous + 1) {
                return batch_error(
                    "expected_seq",
                    false,
                    seq,
                    previous_seq.map(|previous| previous + 1),
                );
            }
            previous_seq = Some(item.seq());
            items.push(item);
        }
        let expected = bound.binding.acked_through + 1;
        if items[0].seq() > expected {
            return batch_error("expected_seq", false, Some(items[0].seq()), Some(expected));
        }
        match self.store.commit_batch(&bound.binding, &items, now) {
            Ok(acked_through) => {
                bound.binding.acked_through = acked_through;
                reply(
                    connection_id,
                    Some(&bound.binding.stream_id),
                    json!({"type":"ack", "ackedThrough":acked_through, "rules":self.rules}),
                )
            }
            Err(_) => error("storage_unavailable", true),
        }
    }

    fn icons(&mut self, connection_id: &str, bound: &Bound, request: &Value) -> Value {
        if !fields(
            request,
            &["type", "protocolVersion", "connectionId", "streamId", "icons"],
        ) {
            return error("invalid_message", false);
        }
        let Some(raw_icons) = request["icons"].as_array() else {
            return error("invalid_message", false);
        };
        if raw_icons.is_empty() || raw_icons.len() > MAX_ICON_BATCH_ITEMS {
            return error("invalid_message", false);
        }
        let mut parsed = Vec::with_capacity(raw_icons.len());
        for entry in raw_icons {
            if !fields(entry, &["domain", "pngBase64"]) {
                return error("invalid_message", false);
            }
            let (Some(domain), Some(b64)) = (
                entry["domain"].as_str().filter(|s| valid_domain(s)),
                entry["pngBase64"].as_str(),
            ) else {
                return error("invalid_message", false);
            };
            let Some(bytes) = decode_valid_png(b64) else {
                return error("invalid_message", false);
            };
            let ignored = self
                .rules
                .ignored_domains
                .iter()
                .any(|rule| rule == domain || rule.strip_prefix("*.") == Some(domain));
            if !ignored {
                parsed.push((domain.to_owned(), bytes));
            }
        }
        if self
            .store
            .upsert_site_icons(&parsed, crate::time::now_ms())
            .is_err()
        {
            return error("storage_unavailable", true);
        }
        self.state(connection_id, bound)
    }

    fn displace_bound(&mut self, binding: &Binding) {
        for session in self.sessions.values_mut() {
            if matches!(&session.phase, Phase::Bound(bound)
                if bound.binding.source_id == binding.source_id
                    && bound.binding.stream_id == binding.stream_id)
            {
                session.phase = Phase::Displaced;
            }
        }
    }

    fn identity_busy(&self, identity: &Identity) -> bool {
        self.sessions.values().any(|session| match &session.phase {
            Phase::Pending(pending) => {
                &pending.identity == identity
                    && pending.approved != Some(false)
                    && pending.expires_at > Instant::now()
            }
            Phase::Bound(bound) => &bound.identity == identity,
            Phase::AwaitingBinding | Phase::Displaced => false,
        })
    }

    fn pair_code(&self) -> Result<String, String> {
        // Avoid modulo bias, and never present the same code for two live requests.
        for _ in 0..64 {
            let mut bytes = [0; 4];
            getrandom::fill(&mut bytes).map_err(|_| STORAGE_ERROR)?;
            let number = u32::from_ne_bytes(bytes);
            if number >= u32::MAX - u32::MAX % 1_000_000 {
                continue;
            }
            let code = format!("{:06}", number % 1_000_000);
            if !self.sessions.values().any(|session| matches!(&session.phase, Phase::Pending(p) if p.code == code && p.expires_at > Instant::now())) {
                return Ok(code);
            }
        }
        Err(STORAGE_ERROR.to_owned())
    }

    fn source_clients(&self, source_id: &str) -> rusqlite::Result<Vec<String>> {
        let mut clients = Vec::new();
        for (client_id, session) in &self.sessions {
            if let Some(identity) = session.identity() {
                if self.store.source_id(identity)?.as_deref() == Some(source_id) {
                    clients.push(client_id.clone());
                }
            }
        }
        Ok(clients)
    }

    fn status(&mut self) -> rusqlite::Result<Value> {
        self.prune_stale_sessions();
        let now = Instant::now();
        let mut pending = Vec::new();
        let mut bindings = HashMap::new();
        for session in self.sessions.values_mut() {
            match &mut session.phase {
                Phase::Pending(pair) if pair.approved.is_none() && pair.expires_at > now => {
                    pending.push(json!({"connectionId":session.connection_id, "code":pair.code}));
                }
                Phase::Bound(bound) => {
                    if bound.live.as_ref().is_some_and(|live| {
                        now.duration_since(live.received_at) >= ACTIVITY_TIMEOUT
                    }) {
                        bound.live = None;
                    }
                    bindings.insert(bound.binding.source_id.clone(), bound.live.as_ref());
                }
                _ => {}
            }
        }
        let sources: Vec<_> = self
            .store
            .sources()?
            .into_iter()
            .map(|source| {
                let connected = bindings.contains_key(&source.source_id);
                let live = bindings.get(&source.source_id).and_then(|live| *live);
                json!({
                    "sourceId": source.source_id,
                    "origin": source.origin,
                    "connected": connected,
                    "domain": live.map(|live| &live.domain),
                    "startedAt": live.map(|live| live.started_at),
                    "recordCount": source.record_count,
                    "lastSyncAt": source.last_sync_at,
                    "conflictMs": source.conflict_ms,
                    "bindingActive": source.binding_active,
                    "rulesVersion": self.rules.rules_version,
                    "rulesAckedThrough": source.rules_acked_through,
                    "detectedBundleId": source.detected_bundle_id,
                    "detectedFamily": source.detected_family,
                    "manualBundleId": source.manual_bundle_id,
                    "label": source.label,
                })
            })
            .collect();
        Ok(json!({"pending":pending, "sources":sources}))
    }
}

fn decode_valid_png(encoded: &str) -> Option<Vec<u8>> {
    if encoded.is_empty() || encoded.len() > MAX_ICON_BASE64_LEN {
        return None;
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .ok()?;
    if bytes.len() < MIN_ICON_BYTES || bytes.len() > MAX_ICON_BYTES {
        return None;
    }
    if &bytes[0..8] != b"\x89PNG\r\n\x1a\n" {
        return None;
    }
    let ihdr_len = u32::from_be_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]);
    if ihdr_len != 13 || &bytes[12..16] != b"IHDR" {
        return None;
    }
    let width = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    let height = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
    if width == 0 || height == 0 || width > MAX_ICON_DIMENSION || height > MAX_ICON_DIMENSION {
        return None;
    }
    Some(bytes)
}

fn fields(value: &Value, fields: &[&str]) -> bool {
    value.as_object().is_some_and(|obj| {
        obj.len() == fields.len() && fields.iter().all(|key| obj.contains_key(*key))
    })
}

fn positive_integer(value: &Value) -> Option<i64> {
    value
        .as_i64()
        .filter(|v| (1..=MAX_SAFE_INTEGER).contains(v))
}

fn timestamp(value: &Value) -> Option<i64> {
    value.as_i64().filter(|v| (0..=MAX_TIMESTAMP).contains(v))
}

fn valid_instance_id(value: &str) -> bool {
    value.len() <= 128
        && value
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
}

fn identity(request: &Value, origin: &str) -> Option<Identity> {
    Some(Identity {
        origin: origin.to_owned(),
        installation_id: request["installationId"]
            .as_str()
            .filter(|id| valid_instance_id(id))?
            .to_owned(),
        profile_instance_id: request["profileInstanceId"]
            .as_str()
            .filter(|id| valid_instance_id(id))?
            .to_owned(),
    })
}

fn valid_domain(value: &str) -> bool {
    if value.len() > 253
        || !value.split('.').all(|label| {
            (1..=63).contains(&label.len())
                && label
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                && !label.starts_with('-')
                && !label.ends_with('-')
        })
    {
        return false;
    }
    // Require an actual registered domain from the public suffix list. Bare
    // suffixes, private host names, IP literals, and subdomains are rejected.
    psl::suffix(value.as_bytes()).is_some_and(|suffix| suffix.is_known())
        && psl::domain_str(value) == Some(value)
}

pub(crate) fn normalize_ignored_domain(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let (wildcard, rest) = match trimmed.strip_prefix("*.") {
        Some(suffix) => (true, suffix),
        None => (false, trimmed),
    };
    let host = rest.to_ascii_lowercase();
    if !valid_rule_host(&host) {
        return None;
    }
    if wildcard {
        Some(format!("*.{host}"))
    } else {
        Some(host)
    }
}

fn valid_rule_host(value: &str) -> bool {
    if value.is_empty() || value.len() > 253 || !value.contains('.') {
        return false;
    }
    let mut last_label = "";
    for label in value.split('.') {
        if !(1..=63).contains(&label.len())
            || !label
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            || label.starts_with('-')
            || label.ends_with('-')
        {
            return false;
        }
        last_label = label;
    }
    if last_label.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    // The extension normalizes through URL and rejects the entire rule set
    // if a hostname (for example malformed punycode) fails to round-trip.
    if !tauri::Url::parse(&format!("https://{value}/"))
        .is_ok_and(|url| url.domain() == Some(value))
    {
        return false;
    }
    psl::suffix(value.as_bytes()).is_some_and(|suffix| suffix.is_known())
        && psl::domain_str(value).is_some()
}

fn parse_item(value: &Value) -> Option<Item> {
    let seq = positive_integer(&value["seq"])?;
    match value["kind"].as_str()? {
        "skip" if fields(value, &["seq", "kind"]) => Some(Item::Skip { seq }),
        "fact" => {
            let mut expected = vec!["seq", "kind", "domain", "startedAt", "endedAt"];
            let imported_at = match value.get("importedAt") {
                Some(at) => {
                    expected.push("importedAt");
                    Some(timestamp(at)?)
                }
                None => None,
            };
            if !fields(value, &expected) {
                return None;
            }
            let domain = value["domain"].as_str().filter(|s| valid_domain(s))?;
            let started_at = timestamp(&value["startedAt"])?;
            let ended_at = timestamp(&value["endedAt"])?;
            // An observation confirmed before a wall-clock rollback can be in
            // the receiver's current future. Its interval must be preserved.
            if started_at >= ended_at {
                return None;
            }
            Some(Item::Fact {
                seq,
                domain: domain.to_owned(),
                started_at,
                ended_at,
                imported_at,
            })
        }
        _ => None,
    }
}

fn random_id(bytes: usize) -> Result<String, String> {
    let mut random = zeroize::Zeroizing::new(vec![0u8; bytes]);
    getrandom::fill(random.as_mut_slice()).map_err(|_| "无法生成浏览器连接凭据")?;
    Ok(hex::encode(random.as_slice()))
}

fn is_hex(value: &str, len: usize) -> bool {
    value.len() == len
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn token_digest(token: &str) -> [u8; 32] {
    Sha256::digest(token.as_bytes()).into()
}

fn reply(connection_id: &str, stream_id: Option<&str>, mut value: Value) -> Value {
    value["protocolVersion"] = json!(PROTOCOL_VERSION);
    value["connectionId"] = json!(connection_id);
    if let Some(stream_id) = stream_id {
        value["streamId"] = json!(stream_id);
    }
    value
}

fn error(code: &str, retryable: bool) -> Value {
    json!({"type":"error", "code":code, "retryable":retryable})
}

fn batch_error(code: &str, retryable: bool, seq: Option<i64>, expected: Option<i64>) -> Value {
    let mut value = error(code, retryable);
    if let Some(seq) = seq {
        value["seq"] = json!(seq);
    }
    if let Some(expected) = expected {
        value["expectedSeq"] = json!(expected);
    }
    value
}

pub(crate) fn format_export_json(
    exported_at: i64,
    records: &[ExportSiteRecord],
) -> Result<String, String> {
    let payload = json!({
        "exportedAt": exported_at,
        "format": "snoop-browser-sites",
        "schemaVersion": 1,
        "records": records,
    });
    serde_json::to_string_pretty(&payload).map_err(|_| "序列化导出数据失败".to_owned())
}

pub(crate) fn format_export_csv(records: &[ExportSiteRecord]) -> String {
    let mut out = String::from("\u{FEFF}source_id,browser,domain,started_at,ended_at,duration_ms\n");
    for rec in records {
        push_csv_field(&mut out, &rec.source_id);
        out.push(',');
        push_csv_field(&mut out, &rec.browser);
        out.push(',');
        push_csv_field(&mut out, &rec.domain);
        out.push(',');
        out.push_str(&rec.started_at.to_string());
        out.push(',');
        out.push_str(&rec.ended_at.to_string());
        out.push(',');
        out.push_str(&rec.duration_ms.to_string());
        out.push('\n');
    }
    out
}

fn push_csv_field(out: &mut String, field: &str) {
    if field.contains([',', '"', '\n', '\r']) {
        out.push('"');
        for ch in field.chars() {
            if ch == '"' {
                out.push('"');
            }
            out.push(ch);
        }
        out.push('"');
    } else {
        out.push_str(field);
    }
}

fn parse_update_source_payload(
    value: &Value,
) -> Result<(String, Option<Option<String>>, Option<Option<String>>), String> {
    let obj = value
        .as_object()
        .ok_or_else(|| "参数格式无效".to_owned())?;
    let source_id = obj
        .get("sourceId")
        .or_else(|| obj.get("source_id"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "缺少浏览器来源标识".to_owned())?
        .to_owned();

    let label = parse_patch_string(obj, "label", "label")?;
    let manual_bundle_id = parse_patch_string(obj, "manualBundleId", "manual_bundle_id")?;
    Ok((source_id, label, manual_bundle_id))
}

fn parse_patch_string(
    obj: &serde_json::Map<String, Value>,
    camel: &str,
    snake: &str,
) -> Result<Option<Option<String>>, String> {
    let raw = match obj.get(camel).or_else(|| obj.get(snake)) {
        None => return Ok(None),
        Some(v) => v,
    };
    match raw {
        Value::Null => Ok(Some(None)),
        Value::String(s) => Ok(Some(Some(s.clone()))),
        _ => Err(format!("字段 {camel} 类型无效")),
    }
}

#[tauri::command]
pub(crate) async fn browser_sync_status(app: tauri::AppHandle) -> Result<Value, String> {
    let supported = cfg!(any(target_os = "windows", target_os = "macos"))
        && snoop_browser_native_bridge::Environment::from_identifier(&app.config().identifier)
            .is_some_and(|environment| !environment.origins().is_empty());
    if !supported {
        return Ok(Value::Null);
    }
    let browser = browser_state(&app)?;
    let main_db = app
        .try_state::<crate::commands::DbPath>()
        .map(|p| p.0.clone());
    crate::db::run_blocking(move || {
        let (mut status, ignored_domains, source_meta) = browser.status_snapshot()?;
        let main_conn = main_db
            .as_deref()
            .and_then(|path| crate::db::open_connection(path).ok());
        let browser_apps =
            crate::browser_fusion::discover_browser_apps(main_conn.as_ref(), &source_meta);
        status["listening"] = json!(browser.listening.load(Ordering::Acquire));
        status["ignoredDomains"] = json!(ignored_domains);
        status["browserApps"] = json!(browser_apps);
        Ok(status)
    })
    .await
}

#[tauri::command]
pub(crate) async fn browser_sync_decide(
    app: tauri::AppHandle,
    connection_id: String,
    approved: bool,
) -> Result<(), String> {
    let browser = browser_state(&app)?;
    crate::db::run_blocking(move || browser.decide(&connection_id, approved)).await
}

#[tauri::command]
pub(crate) async fn browser_sync_clear(
    app: tauri::AppHandle,
    source_id: Option<String>,
) -> Result<(), String> {
    let _pause = app.state::<Arc<crate::mcp::Mcp>>().inner().pause().await;
    let browser = browser_state(&app)?;
    crate::db::run_blocking(move || browser.clear(source_id.as_deref())).await
}

#[tauri::command]
pub(crate) async fn browser_sync_revoke(
    app: tauri::AppHandle,
    source_id: String,
) -> Result<(), String> {
    let browser = browser_state(&app)?;
    crate::db::run_blocking(move || browser.revoke(&source_id)).await
}

#[tauri::command]
pub(crate) async fn browser_sync_update_source(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let body = match request.body() {
        tauri::ipc::InvokeBody::Json(value) => value,
        tauri::ipc::InvokeBody::Raw(_) => return Err("参数格式无效".to_owned()),
    };
    let (source_id, label, manual_bundle_id) = parse_update_source_payload(body)?;
    let browser = browser_state(&app)?;
    crate::db::run_blocking(move || browser.update_source(&source_id, label, manual_bundle_id))
        .await
}

#[tauri::command]
pub(crate) async fn browser_sync_set_ignored_domains(
    app: tauri::AppHandle,
    domains: Vec<String>,
) -> Result<Vec<String>, String> {
    let _pause = app.state::<Arc<crate::mcp::Mcp>>().inner().pause().await;
    let browser = browser_state(&app)?;
    crate::db::run_blocking(move || browser.set_ignored_domains(domains)).await
}

#[tauri::command]
pub(crate) async fn browser_sync_clear_range(
    app: tauri::AppHandle,
    start_ms: i64,
    end_ms: i64,
    source_id: Option<String>,
) -> Result<ClearRangeResult, String> {
    let _pause = app.state::<Arc<crate::mcp::Mcp>>().inner().pause().await;
    let browser = browser_state(&app)?;
    crate::db::run_blocking(move || browser.clear_range(start_ms, end_ms, source_id.as_deref()))
        .await
}

#[tauri::command]
pub(crate) async fn browser_sync_export(
    app: tauri::AppHandle,
    format: String,
    start_ms: Option<i64>,
    end_ms: Option<i64>,
    source_id: Option<String>,
) -> Result<Option<String>, String> {
    let fmt = format.trim().to_ascii_lowercase();
    if fmt != "json" && fmt != "csv" {
        return Err("仅支持导出为 JSON 或 CSV 格式".to_owned());
    }
    let browser = browser_state(&app)?;
    crate::db::run_blocking(move || {
        let (today, records) = browser.export_records(start_ms, end_ms, source_id.as_deref())?;
        let (ext, filter_name) = if fmt == "json" {
            ("json", "JSON")
        } else {
            ("csv", "CSV")
        };
        let Some(selection) = app
            .dialog()
            .file()
            .set_file_name(format!("snoop-websites-{today}.{ext}"))
            .add_filter(filter_name, &[ext])
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let destination = selection
            .into_path()
            .map_err(|error| format!("无法解析保存路径：{error}"))?;
        let content = if fmt == "json" {
            format_export_json(crate::time::now_ms(), &records)?
        } else {
            format_export_csv(&records)
        };
        std::fs::write(&destination, content.as_bytes())
            .map_err(|error| format!("写入文件失败：{error}"))?;
        Ok(Some(destination.to_string_lossy().to_string()))
    })
    .await
}

#[tauri::command]
pub(crate) async fn browser_site_icons(
    app: tauri::AppHandle,
    domains: Vec<String>,
) -> Result<HashMap<String, String>, String> {
    let Some(browser) = app
        .try_state::<Arc<BrowserSync>>()
        .map(|state| Arc::clone(state.inner()))
    else {
        return Ok(HashMap::new());
    };
    if domains.is_empty() {
        return Ok(HashMap::new());
    }
    crate::db::run_blocking(move || browser.site_icons(&domains)).await
}

fn browser_state(app: &tauri::AppHandle) -> Result<Arc<BrowserSync>, String> {
    app.try_state::<Arc<BrowserSync>>()
        .map(|state| Arc::clone(state.inner()))
        .ok_or_else(|| "网站同步暂不可用".to_owned())
}

#[cfg(test)]
mod tests;
