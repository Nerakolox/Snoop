//! Browser extension receiver. All binding, live state and database changes
//! share one mutex so a revoked connection can never commit a late batch.
mod store;

use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use store::{Binding, Item, Store};
use tauri::Manager;

const PROTOCOL_VERSION: i64 = 1;
const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;
const MAX_TIMESTAMP: i64 = 8_640_000_000_000_000;
const MAX_BATCH_ITEMS: usize = 128;
const MAX_FRAME_BYTES: usize = 256 * 1024;
const MAX_CONNECTIONS: usize = 128;
const PAIR_TIMEOUT: Duration = Duration::from_secs(5 * 60);
const ACTIVITY_TIMEOUT: Duration = Duration::from_secs(90);
const STORAGE_ERROR: &str = "无法读取或写入网站记录库";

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
}

struct Session {
    connection_id: String,
    origin: String,
    phase: Phase,
}

impl Session {
    fn identity(&self) -> Option<&Identity> {
        match &self.phase {
            Phase::AwaitingBinding => None,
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

    pub(crate) fn handle(&self, client_id: &str, origin: &str, request: Value) -> Value {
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
        receiver.handle(client_id, origin, request)
    }

    pub(crate) fn disconnected(&self, client_id: &str) {
        if let Ok(mut receiver) = self.receiver.lock() {
            receiver.sessions.remove(client_id);
        }
    }

    fn status(&self) -> Result<Value, String> {
        let mut receiver = self.receiver.lock().map_err(|_| STORAGE_ERROR)?;
        receiver
            .refresh_rules(self.paused.load(Ordering::SeqCst))
            .map_err(|_| STORAGE_ERROR)?;
        receiver.status().map_err(|_| STORAGE_ERROR.to_owned())
    }

    fn decide(&self, connection_id: &str, approved: bool) -> Result<(), String> {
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
}

impl Receiver {
    fn refresh_rules(&mut self, paused: bool) -> rusqlite::Result<()> {
        // Clear stale live activity even if the rule version could not be saved.
        if self.rules.paused != paused {
            for session in self.sessions.values_mut() {
                if let Phase::Bound(bound) = &mut session.phase {
                    bound.live = None;
                }
            }
        }
        self.rules = self.store.refresh_rules(paused)?;
        Ok(())
    }

    fn handle(&mut self, client_id: &str, origin: &str, request: Value) -> Value {
        let Some(kind) = request.get("type").and_then(Value::as_str) else {
            return error("invalid_message", false);
        };
        if kind == "hello" {
            return self.hello(client_id, origin, &request);
        }
        let Some(mut session) = self.sessions.remove(client_id) else {
            return error("invalid_connection", false);
        };
        let valid_connection = session.origin == origin
            && request.get("protocolVersion").and_then(Value::as_i64) == Some(PROTOCOL_VERSION)
            && request.get("connectionId").and_then(Value::as_str) == Some(&session.connection_id);
        if !valid_connection {
            self.sessions.insert(client_id.to_owned(), session);
            return error("invalid_connection", false);
        }
        let mut disconnected = false;
        let response = self.session_request(&mut session, kind, &request, &mut disconnected);
        if !disconnected {
            self.sessions.insert(client_id.to_owned(), session);
        }
        response
    }

    fn hello(&mut self, client_id: &str, origin: &str, request: &Value) -> Value {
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
                    let binding = match self.store.resume(&identity, source_id, stream_id, token) {
                        Ok(Some(binding)) => binding,
                        Ok(None) => return error("invalid_binding", false),
                        Err(_) => return error("storage_unavailable", true),
                    };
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
                if self.identity_busy(&pending.identity) {
                    return error("source_busy", true);
                }
                let (Ok(source_id), Ok(stream_id), Ok(token)) =
                    (random_id(16), random_id(16), random_id(32))
                else {
                    return error("storage_unavailable", true);
                };
                let binding =
                    match self
                        .store
                        .pair(&pending.identity, &source_id, &stream_id, &token)
                    {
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
        if observed_at > now {
            return error("invalid_activity", false);
        }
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
                started_at,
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

    fn identity_busy(&self, identity: &Identity) -> bool {
        self.sessions.values().any(|session| match &session.phase {
            Phase::Pending(pending) => {
                &pending.identity == identity
                    && pending.approved != Some(false)
                    && pending.expires_at > Instant::now()
            }
            Phase::Bound(bound) => &bound.identity == identity,
            Phase::AwaitingBinding => false,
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
        let sources: Vec<_> = self.store.sources()?.into_iter().map(|source| {
            let connected = bindings.contains_key(&source.source_id);
            let live = bindings.get(&source.source_id).and_then(|live| *live);
            json!({
                "sourceId":source.source_id, "origin":source.origin, "connected":connected,
                "domain":live.map(|live| &live.domain), "startedAt":live.map(|live| live.started_at),
                "recordCount":source.record_count, "lastSyncAt":source.last_sync_at, "conflictMs":source.conflict_ms,
                "bindingActive":source.binding_active, "rulesVersion":self.rules.rules_version, "rulesAckedThrough":source.rules_acked_through,
            })
        }).collect();
        Ok(json!({"pending":pending, "sources":sources}))
    }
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

fn parse_item(value: &Value) -> Option<Item> {
    let seq = positive_integer(&value["seq"])?;
    match value["kind"].as_str()? {
        "skip" if fields(value, &["seq", "kind"]) => Some(Item::Skip { seq }),
        "fact" if fields(value, &["seq", "kind", "domain", "startedAt", "endedAt"]) => {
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

#[tauri::command]
pub(crate) async fn browser_sync_status(app: tauri::AppHandle) -> Result<Value, String> {
    let supported = cfg!(any(target_os = "windows", target_os = "macos"))
        && snoop_browser_native_bridge::Environment::from_identifier(&app.config().identifier)
            .is_some_and(|environment| !environment.origins().is_empty());
    if !supported {
        return Ok(Value::Null);
    }
    let browser = browser_state(&app)?;
    crate::db::run_blocking(move || {
        let mut status = browser.status()?;
        status["listening"] = json!(browser.listening.load(Ordering::Acquire));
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

fn browser_state(app: &tauri::AppHandle) -> Result<Arc<BrowserSync>, String> {
    app.try_state::<Arc<BrowserSync>>()
        .map(|state| Arc::clone(state.inner()))
        .ok_or_else(|| "网站同步暂不可用".to_owned())
}

#[cfg(test)]
mod tests;
