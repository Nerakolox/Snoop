//! 数据层级与信封构造器（Task 2）—— 所有 AI 调用**唯一**出口。
//!
//! ## 层级定义
//! - T0：不调 AI，纯本地模板。
//! - T1：只出数字（时长/次数/强度分布/小时桶），应用以稳定代号表示（App A / App B）。
//! - T2：T1 + 真实应用名。
//! - T3：T2 + 窗口标题（独立开关，不在主层级 T0/T1/T2 选择里）。
//!
//! ## payload 裁剪约定（机械可执行的唯一依据）
//!
//! 应用相关的数据**只能**出现在 `payload.apps` 数组里，且每个元素形状固定：
//! ```json
//! { "id": "com.example.chrome", "name": "Chrome", "windows": [{ "title": "..." }] }
//! ```
//! - `id`：应用稳定标识（bundle id）。**永不外发**，仅本地用于代号映射与回映。
//! - `name`：应用显示名，T2 起才允许出现在请求里。
//! - `windows`：窗口标题数组，T3（独立开关）才允许出现在请求里。
//!
//! 其余字段必须是 tier 无关的纯数值 / 通用文本，**不得夹带应用名或窗口标题**。
//! 裁剪器只改 `apps`，按 tier 重写每个元素：T1→`{code}`、T2→`{code,name}`、T3→`{code,name,windows}`。
//! 前端永远提交完整 T3 形状，由本层单点裁剪——不依赖各功能自觉。
//!
//! 可选约定：`payload.system_prompt`（若存在）会被提升为 system 消息，它是
//! tier 无关的功能指令，不参与裁剪。

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::Instant;

use crate::ai::audit::{self, AuditEntry};
use crate::ai::config::AiConfigState;
use crate::ai::provider::{self, ChatMessage};

/// 通用系统提示（无 `system_prompt` 字段时的兜底）。
const DEFAULT_SYSTEM: &str = "你是 Snoop 的本地数据助手，只基于用户提供的数据给出回复，不要臆测或编造。";

// ─── 层级 ─────────────────────────────────────────────────────────────────────

/// 数据层级。声明顺序即严格递增：T0 < T1 < T2 < T3。
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub enum Tier {
    T0,
    T1,
    T2,
    T3,
}

impl Tier {
    pub fn label(self) -> &'static str {
        match self {
            Tier::T0 => "T0",
            Tier::T1 => "T1",
            Tier::T2 => "T2",
            Tier::T3 => "T3",
        }
    }
}

// ─── 功能注册表 ───────────────────────────────────────────────────────────────

/// 一个 AI 功能的声明（设置页展示用）。字段全为静态字符串 / bool，可直接放 `static`。
#[derive(Clone, Debug, Serialize)]
pub struct FeatureDecl {
    pub id: &'static str,
    pub required_tier: Tier,
    pub label: &'static str,
    pub description: &'static str,
    /// 缺省是否开启。`enabled_features` 没记录时用它（见 [`super::config::AiConfig::feature_enabled`]）。
    /// 绝大多数功能默认开；「留意」这类主动告知型的默认关，等用户自己打开。
    pub default_enabled: bool,
}

pub(crate) const ANNUAL_REPORT_FEATURE: &str = "ai.annual-report";

/// 全部 AI 功能。
pub static FEATURE_REGISTRY: &[FeatureDecl] = &[
    FeatureDecl {
        id: "ai.app-classify",
        required_tier: Tier::T2,
        label: "应用分类",
        description: "根据使用数据为应用归类（工作 / 娱乐等）",
        default_enabled: true,
    },
    FeatureDecl {
        id: "ai.nl-query",
        required_tier: Tier::T1,
        label: "自然语言查询",
        description: "用自然语言问数据，只发数字统计",
        default_enabled: true,
    },
    FeatureDecl {
        id: "ai.cat-quip",
        required_tier: Tier::T2,
        label: "猫的吐槽",
        description: "基于当日数字与最近 5 分钟的应用分布生成一句吐槽，含应用名",
        default_enabled: true,
    },
    FeatureDecl {
        id: "ai.daily-report",
        required_tier: Tier::T2,
        label: "日报",
        description: "生成当日使用报告，含应用名",
        default_enabled: true,
    },
    FeatureDecl {
        id: "ai.weekly-report",
        required_tier: Tier::T2,
        label: "周报",
        description: "生成上周对比报告，含应用名",
        default_enabled: true,
    },
    FeatureDecl {
        id: "ai.monthly-report",
        required_tier: Tier::T2,
        label: "月报",
        description: "生成上月趋势报告，含应用名",
        default_enabled: true,
    },
    FeatureDecl {
        id: ANNUAL_REPORT_FEATURE,
        required_tier: Tier::T2,
        label: "年度报告",
        description: "封存年度报告时润色一次文案，含应用名",
        default_enabled: true,
    },
    FeatureDecl {
        id: "ai.insights-explain",
        required_tier: Tier::T2,
        label: "洞察解释",
        description: "解释某个数据模式，含应用名",
        default_enabled: true,
    },
    FeatureDecl {
        id: "ai.notice",
        required_tier: Tier::T1,
        label: "留意",
        description: "发现今天和最近一周明显不同的使用节奏时，说一句中性的事实",
        default_enabled: false,
    },
];

pub fn find_feature(id: &str) -> Option<&'static FeatureDecl> {
    FEATURE_REGISTRY.iter().find(|f| f.id == id)
}

// ─── 稳定代号映射 ─────────────────────────────────────────────────────────────

/// `app_id → "App A"` 的稳定映射，**永不外发**。
///
/// 稳定性策略：代号按**首次出现顺序**分配并持久化，**只增不删**。新应用出现时
/// 追加到末尾，已有应用的代号不会变化。这样模型跨多次调用看到的「App A」始终
/// 指向同一个应用。
fn code_for_index(index: usize) -> String {
    // 0→A, 1→B, …, 25→Z, 26→AA, 27→AB, …（双射 base-26，避免第 27 个应用重名）
    let mut n = index + 1;
    let mut chars = Vec::new();
    while n > 0 {
        let r = (n - 1) % 26;
        chars.push((b'A' + r as u8) as char);
        n = (n - 1) / 26;
    }
    chars.reverse();
    format!("App {}", chars.into_iter().collect::<String>())
}

pub struct AiCodeMap {
    /// 按首次出现顺序持久化的 app_id 列表；下标即代号序号。
    ids: Vec<String>,
    code_by_id: HashMap<String, String>,
    path: PathBuf,
}

impl AiCodeMap {
    pub fn load(path: PathBuf) -> Self {
        let ids: Vec<String> = std::fs::read_to_string(&path)
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default();
        let mut code_by_id: HashMap<_, _> = ids
            .iter()
            .enumerate()
            .map(|(i, id)| (id.clone(), code_for_index(i)))
            .collect();
        // 合并后沿用最早的应用代号。保留旧下标，避免历史快照和其他应用重新编号。
        for (index, raw) in ids.iter().enumerate() {
            if let std::borrow::Cow::Owned(id) = crate::app_identity::canonical_id(raw) {
                code_by_id.entry(id).or_insert_with(|| code_for_index(index));
            }
        }
        Self { ids, code_by_id, path }
    }

    /// 按首次出现顺序为一批应用分配代号。文件替换成功后才更新内存。
    pub(crate) fn ensure_codes<'a>(
        &mut self,
        ids: impl IntoIterator<Item = &'a str>,
    ) -> io::Result<()> {
        let mut seen = HashSet::new();
        let added: Vec<&str> = ids
            .into_iter()
            .filter(|&id| !id.is_empty() && !self.code_by_id.contains_key(id) && seen.insert(id))
            .collect();
        if added.is_empty() {
            return Ok(());
        }

        let ids: Vec<&str> = self
            .ids
            .iter()
            .map(String::as_str)
            .chain(added.iter().copied())
            .collect();
        self.persist(&serde_json::to_vec(&ids)?)?;
        for id in added {
            self.code_by_id.insert(id.to_owned(), code_for_index(self.ids.len()));
            self.ids.push(id.to_owned());
        }
        Ok(())
    }

    /// 只读查代号（不分配）。
    pub(crate) fn code_of(&self, id: &str) -> Option<&str> {
        self.code_by_id.get(id).map(String::as_str)
    }

    fn persist(&self, json: &[u8]) -> io::Result<()> {
        static NEXT_FILE: AtomicU64 = AtomicU64::new(0);
        // 与目标同目录，避免跨文件系统移动。create_new 也保护上次异常退出残留的文件。
        let (temp_path, mut file) = loop {
            let seq = NEXT_FILE.fetch_add(1, Ordering::Relaxed);
            let path = self.path.with_extension(format!("{}.{}.tmp", std::process::id(), seq));
            match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(file) => break (path, file),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
        };
        let written = file.write_all(json).and_then(|()| file.sync_all());
        drop(file);
        let result = written.and_then(|()| std::fs::rename(&temp_path, &self.path));
        if result.is_err() {
            let _ = std::fs::remove_file(&temp_path);
        }
        result
    }
}

pub(crate) fn lock_code_map(code_map: &Mutex<AiCodeMap>) -> io::Result<MutexGuard<'_, AiCodeMap>> {
    code_map.lock().map_err(|_| io::Error::other("AI 应用代号映射暂不可用"))
}

// ─── 裁剪 ─────────────────────────────────────────────────────────────────────

/// 计算生效 tier：功能所需 tier 与用户天花板取更严者；不足则 None（不发请求）。
/// T3 是叠加在 T2 之上的独立开关，单独判断。
fn effective_tier(required: Tier, ceiling: Tier, t3_enabled: bool) -> Option<Tier> {
    match required {
        Tier::T3 => {
            if ceiling >= Tier::T2 && t3_enabled {
                Some(Tier::T3)
            } else {
                None
            }
        }
        _ => {
            let e = required.min(ceiling);
            if e < required {
                None
            } else {
                Some(e)
            }
        }
    }
}

/// 按 tier 裁剪 payload 的 `apps` 数组（机械执行，见模块头注释）。
fn trim_payload(
    mut payload: Value,
    tier: Tier,
    map: &mut AiCodeMap,
) -> io::Result<(Value, HashMap<String, String>)> {
    let Some(apps) = payload.get_mut("apps").and_then(Value::as_array_mut) else {
        return Ok((payload, HashMap::new())); // 无应用数据，无需裁剪。
    };

    map.ensure_codes(apps.iter().filter_map(|app| app.get("id").and_then(Value::as_str)))?;
    let mut names = HashMap::new();
    for app in apps {
        let id = app.get("id").and_then(Value::as_str).unwrap_or_default();
        let name = app.get("name").and_then(Value::as_str);
        let code = if id.is_empty() { None } else { map.code_of(id) };
        if let (Some(code), Some(name)) = (code, name) {
            names.entry(code.to_owned()).or_insert_with(|| name.to_owned());
        }
        let code = code.unwrap_or("App ?");
        let name = name.unwrap_or_default();
        *app = match tier {
            Tier::T1 => json!({ "code": code }),
            Tier::T2 => json!({ "code": code, "name": name }),
            _ => {
                let mut trimmed = json!({ "code": code, "name": name });
                if let Some(windows) = app.get("windows") {
                    trimmed["windows"] = windows.clone();
                }
                trimmed
            }
        };
    }
    Ok((payload, names))
}

/// 剥离可选的 Markdown 代码围栏（如 ` ```json ... ``` `），用于识别被围栏包裹的 JSON 响应。
fn strip_json_code_fence(content: &str) -> Option<&str> {
    let trimmed = content.trim();
    let rest = trimmed
        .strip_prefix("```json")
        .or_else(|| trimmed.strip_prefix("```JSON"))
        .or_else(|| trimmed.strip_prefix("```"))?;
    let inner = rest.strip_suffix("```")?.trim();
    if inner.is_empty() {
        None
    } else {
        Some(inner)
    }
}

/// 把响应里的应用代号换回真名。
///
/// JSON（含 Markdown 代码围栏包裹的 JSON）仅在字符串值内替换，应用名中的引号、反斜杠和换行由序列化转义。
fn resolve_codes(content: &str, names: &HashMap<String, String>) -> String {
    if names.is_empty() {
        return content.to_string();
    }
    if let Ok(mut value) = serde_json::from_str::<Value>(content) {
        resolve_codes_in_value(&mut value, names);
        return value.to_string();
    }
    if let Some(inner) = strip_json_code_fence(content) {
        if let Ok(mut value) = serde_json::from_str::<Value>(inner) {
            resolve_codes_in_value(&mut value, names);
            return value.to_string();
        }
    }
    resolve_text(content, names).into_owned()
}

/// 每次只扫描原文中的完整代号。中文可以紧贴代号，英文标识符中的片段不匹配。
fn resolve_text<'a>(content: &'a str, names: &HashMap<String, String>) -> Cow<'a, str> {
    const PREFIX: &str = "App ";
    let bytes = content.as_bytes();
    let is_identifier = |byte: u8| byte.is_ascii_alphanumeric() || byte == b'_';
    let mut out = String::new();
    let mut copied = 0;
    for (start, _) in content.match_indices(PREFIX) {
        let suffix = start + PREFIX.len();
        let end = suffix + bytes[suffix..].iter().take_while(|b| b.is_ascii_uppercase()).count();
        if end == suffix
            || (start > 0 && is_identifier(bytes[start - 1]))
            || bytes.get(end).copied().is_some_and(is_identifier)
        {
            continue;
        }
        if let Some(name) = names.get(&content[start..end]) {
            out.push_str(&content[copied..start]);
            out.push_str(name);
            copied = end;
        }
    }
    if copied == 0 {
        return Cow::Borrowed(content);
    }
    out.push_str(&content[copied..]);
    Cow::Owned(out)
}

fn resolve_codes_in_value(value: &mut Value, names: &HashMap<String, String>) {
    match value {
        Value::String(s) => {
            if let Cow::Owned(resolved) = resolve_text(s, names) {
                *s = resolved;
            }
        }
        Value::Array(items) => {
            for item in items {
                resolve_codes_in_value(item, names);
            }
        }
        Value::Object(map) => {
            for (_, item) in map.iter_mut() {
                resolve_codes_in_value(item, names);
            }
        }
        _ => {}
    }
}

// ─── 调用结果与单一出口 ───────────────────────────────────────────────────────

/// `call_ai` 返回给前端的结果。`ok=false` 表示未取得 AI 结果，前端应静默降级 T0。
#[derive(Serialize)]
pub struct AiCallResult {
    pub ok: bool,
    pub tier: String,
    pub content: Option<String>,
    /// 降级/失败原因（供日志与小标记，不是错误弹窗）。
    pub reason: Option<String>,
}

fn degraded(reason: impl Into<String>) -> AiCallResult {
    AiCallResult {
        ok: false,
        tier: "T0".into(),
        content: None,
        reason: Some(reason.into()),
    }
}

/// 尽力写一条审计（失败不影响 AI 调用本身）。
fn write_audit(db_path: &Path, entry: AuditEntry) {
    if let Ok(conn) = crate::db::open_connection(db_path) {
        let _ = audit::insert(&conn, &entry);
    }
}

/// 记一条「未发送」审计（tier 不足 / 未配置 / 功能关闭）。
fn audit_not_sent(db_path: &Path, feature_id: &str, error_kind: &str) {
    write_audit(
        db_path,
        AuditEntry {
            created_at_ms: audit::now_ms(),
            feature_id: feature_id.to_string(),
            tier: "T0".into(),
            sent: false,
            request_json: None,
            response_len: None,
            success: false,
            error_kind: Some(error_kind.to_string()),
            prompt_tokens: None,
            completion_tokens: None,
            total_tokens: None,
            duration_ms: None,
        },
    );
}

/// 所有 AI 调用的唯一出口。流程：查声明 → 功能开关 → 生效 tier → 裁剪 → 审计 → 发请求。
pub async fn call_ai(
    config: &AiConfigState,
    code_map: &Mutex<AiCodeMap>,
    db_path: &Path,
    feature_id: &str,
    payload: Value,
    json_mode: bool,
) -> AiCallResult {
    call_ai_with_payload(config, code_map, db_path, feature_id, json_mode, move || Ok(payload)).await
}

/// 报告需要先取代号来构造事实。构造延迟到同一组开关与配置检查通过后。
pub(crate) async fn call_ai_with_payload(
    config: &AiConfigState,
    code_map: &Mutex<AiCodeMap>,
    db_path: &Path,
    feature_id: &str,
    json_mode: bool,
    build_payload: impl FnOnce() -> io::Result<Value>,
) -> AiCallResult {
    let feature_id = feature_id.to_string();

    // 1) 查功能声明
    let Some(decl) = find_feature(&feature_id) else {
        return degraded(format!("未知的 AI 功能：{feature_id}"));
    };

    // 2) 总开关：关闭时一切 AI 调用立即停止，退回 T0（不区分功能）。
    let cfg = config.get();
    if !cfg.enabled {
        audit_not_sent(db_path, &feature_id, "ai_disabled");
        return degraded("AI 功能总开关已关闭");
    }

    // 3) 功能开关
    if !cfg.feature_enabled(&feature_id, decl.default_enabled) {
        audit_not_sent(db_path, &feature_id, "feature_disabled");
        return degraded("该功能已被用户关闭");
    }

    // 4) 生效 tier：取更严者，不足则不发请求
    let Some(effective) = effective_tier(decl.required_tier, cfg.tier, cfg.window_titles_enabled) else {
        let reason = format!("需要 {}，但当前天花板为 {}", decl.required_tier.label(), cfg.tier.label());
        audit_not_sent(db_path, &feature_id, "tier_insufficient");
        return degraded(reason);
    };

    // 5) 未配置 API → 不发请求
    let svc = config.service_config();
    if !svc.is_configured() {
        audit_not_sent(db_path, &feature_id, "not_configured");
        return degraded("尚未配置 API（缺少 Key 或模型）");
    }

    // 6) 裁剪 + 准备回映对（锁仅覆盖同步裁剪，不跨 await）
    let (mut user_payload, names) = match build_payload().and_then(|payload| {
        let mut map = lock_code_map(code_map)?;
        trim_payload(payload, effective, &mut map)
    }) {
        Ok(prepared) => prepared,
        Err(e) => {
            audit_not_sent(db_path, &feature_id, "code_map_unavailable");
            return degraded(format!("无法准备 AI 应用代号：{e}"));
        }
    };

    // 7) 组装消息
    let system_prompt = user_payload
        .get("system_prompt")
        .and_then(|v| v.as_str())
        .unwrap_or(DEFAULT_SYSTEM)
        .to_string();
    if let Value::Object(ref mut m) = user_payload {
        m.remove("system_prompt");
    }
    let user_content = serde_json::to_string(&user_payload).unwrap_or_else(|_| "{}".to_string());
    let messages = vec![
        ChatMessage { role: "system".into(), content: system_prompt },
        ChatMessage { role: "user".into(), content: user_content },
    ];

    // 审计用的请求原文（与 provider 实际发出的体一致）
    let request_json = serde_json::to_string(&json!({
        "model": svc.model,
        "messages": messages,
        "response_format": if json_mode { Some(json!({"type": "json_object"})) } else { None },
    }))
    .ok();

    // 8) 发请求
    let start = Instant::now();
    let is_annual = feature_id == ANNUAL_REPORT_FEATURE;
    let result = if is_annual {
        provider::chat_completion_once(&svc, &messages, json_mode).await
    } else {
        provider::chat_completion(&svc, &messages, json_mode).await
    };
    let duration = start.elapsed().as_millis() as i64;

    // 9) 记审计 + 回映代号 → 返回
    match result {
        Ok(resp) => {
            // 年报的应用标记要经过逐字段校验，由年报模块替换。
            let content = if is_annual {
                resp.content
            } else {
                resolve_codes(&resp.content, &names)
            };
            write_audit(
                db_path,
                AuditEntry {
                    created_at_ms: audit::now_ms(),
                    feature_id,
                    tier: effective.label().into(),
                    sent: true,
                    request_json,
                    response_len: Some(content.chars().count() as i64),
                    success: true,
                    error_kind: None,
                    prompt_tokens: resp.prompt_tokens.map(|v| v as i64),
                    completion_tokens: resp.completion_tokens.map(|v| v as i64),
                    total_tokens: resp.total_tokens.map(|v| v as i64),
                    duration_ms: Some(duration),
                },
            );
            AiCallResult {
                ok: true,
                tier: effective.label().into(),
                content: Some(content),
                reason: None,
            }
        }
        Err(f) => {
            write_audit(
                db_path,
                AuditEntry {
                    created_at_ms: audit::now_ms(),
                    feature_id,
                    tier: effective.label().into(),
                    sent: true,
                    request_json,
                    response_len: None,
                    success: false,
                    error_kind: Some(f.kind.as_str().to_string()),
                    prompt_tokens: None,
                    completion_tokens: None,
                    total_tokens: None,
                    duration_ms: Some(duration),
                },
            );
            degraded(f.message)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct TestDirectory(PathBuf);

    impl TestDirectory {
        fn new() -> Self {
            static NEXT_DIR: AtomicU64 = AtomicU64::new(0);
            loop {
                let seq = NEXT_DIR.fetch_add(1, Ordering::Relaxed);
                let path = std::env::temp_dir().join(format!("snoop-ai-map-{}-{seq}", std::process::id()));
                match fs::create_dir(&path) {
                    Ok(()) => return Self(path),
                    Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                    Err(e) => panic!("无法创建测试目录：{e}"),
                }
            }
        }

        fn map_path(&self) -> PathBuf {
            self.0.join("ai_code_map.json")
        }
    }

    impl Drop for TestDirectory {
        fn drop(&mut self) {
            let path = self.map_path();
            let _ = fs::remove_file(&path);
            let _ = fs::remove_dir(&path);
            let _ = fs::remove_file(self.0.join("previous.json"));
            let _ = fs::remove_dir(&self.0);
        }
    }

    #[test]
    fn stable_ids_reuse_old_codes_without_renumbering_history() {
        let dir = TestDirectory::new();
        let path = dir.map_path();
        let raw = r"C:\WindowsApps\OpenAI.Codex_1.0.0.0_x64__2p2nqsd0c76g0\app\ChatGPT.exe";
        let other = raw.replace("1.0.0.0", "2.0.0.0");
        let stable = crate::app_identity::canonical_id(raw);
        fs::write(&path, serde_json::to_vec(&[raw, &other, "second"]).unwrap()).unwrap();
        let mut map = AiCodeMap::load(path.clone());
        map.ensure_codes([stable.as_ref(), "new"]).unwrap();
        let reloaded = AiCodeMap::load(path);
        assert_eq!(reloaded.code_of(&stable), Some("App A"));
        assert_eq!(reloaded.code_of(&other), Some("App B"));
        assert_eq!(reloaded.code_of("second"), Some("App C"));
        assert_eq!(reloaded.code_of("new"), Some("App D"));
    }

    #[test]
    fn batch_preserves_order_and_reuses_codes_after_reload() {
        let dir = TestDirectory::new();
        let path = dir.map_path();
        let mut map = AiCodeMap::load(path.clone());
        map.ensure_codes(["first", "first", "", "second"]).unwrap();
        map.ensure_codes(["second", "third"]).unwrap();
        assert_eq!(
            serde_json::from_slice::<Vec<String>>(&fs::read(&path).unwrap()).unwrap(),
            ["first", "second", "third"]
        );

        let mut reopened = AiCodeMap::load(path.clone());
        assert_eq!(reopened.code_of("first"), Some("App A"));
        assert_eq!(reopened.code_of("second"), Some("App B"));
        assert_eq!(reopened.code_of("third"), Some("App C"));
        fs::remove_file(&path).unwrap();
        reopened.ensure_codes(["third", "first"]).unwrap();
        assert!(!path.exists(), "仅查询已有代号时不应写盘");
    }

    #[test]
    fn failed_atomic_replace_does_not_publish_codes() {
        let dir = TestDirectory::new();
        let path = dir.map_path();
        let previous = dir.0.join("previous.json");
        let mut map = AiCodeMap::load(path.clone());
        map.ensure_codes(["first"]).unwrap();
        fs::rename(&path, &previous).unwrap();
        fs::create_dir(&path).unwrap();

        assert!(map.ensure_codes(["second", "third"]).is_err());
        assert_eq!(map.code_of("first"), Some("App A"));
        assert_eq!(map.code_of("second"), None);
        assert_eq!(map.code_of("third"), None);
        assert_eq!(fs::read_to_string(&previous).unwrap(), r#"["first"]"#);
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 2, "写入失败应清理临时文件");

        fs::remove_dir(&path).unwrap();
        fs::rename(&previous, &path).unwrap();
        map.ensure_codes(["second", "third"]).unwrap();
        assert_eq!(AiCodeMap::load(path).code_of("third"), Some("App C"));
    }

    #[test]
    fn plaintext_resolution_matches_full_codes_once() {
        let names = HashMap::from([
            ("App A".into(), "App AA helper".into()),
            ("App AA".into(), "Editor".into()),
        ]);
        assert_eq!(
            resolve_codes(
                "用了App A和App AA。App AB / App AAA / xApp A / App A_2 / App Aardvark",
                &names,
            ),
            "用了App AA helper和Editor。App AB / App AAA / xApp A / App A_2 / App Aardvark"
        );
    }

    #[test]
    fn json_resolution_leaves_keys_and_escapes_names() {
        let app_name = "A\"\\\n";
        let names = HashMap::from([
            ("App A".into(), app_name.into()),
            ("App AA".into(), "Editor".into()),
        ]);
        let response = resolve_codes(r#"{"App A":["App A","App AA"]}"#, &names);
        let response: Value = serde_json::from_str(&response).unwrap();
        assert_eq!(response, json!({ "App A": [app_name, "Editor"] }));
    }

    #[test]
    fn fenced_json_resolution_preserves_valid_json_escaping() {
        let app_name = "My \"Quoted\" \\App\nLine2";
        let names = HashMap::from([
            ("App A".into(), app_name.into()),
            ("App AA".into(), "Editor".into()),
        ]);
        let fenced = "```json\n{\"summary\":\"用了 App A 和 App AA\"}\n```";
        let response = resolve_codes(fenced, &names);
        let parsed: Value = serde_json::from_str(&response).unwrap();
        assert_eq!(
            parsed,
            json!({ "summary": format!("用了 {app_name} 和 Editor") })
        );
    }

    #[test]
    fn payload_tiers_keep_private_app_fields_local() {
        let dir = TestDirectory::new();
        let mut map = AiCodeMap::load(dir.map_path());
        let input = json!({
            "apps": [{"id": "private.id", "name": "Editor", "windows": [{"title": "Secret"}]}],
            "facts": {"count": 1}
        });
        for (tier, expected) in [
            (Tier::T1, json!({"code": "App A"})),
            (Tier::T2, json!({"code": "App A", "name": "Editor"})),
            (Tier::T3, json!({"code": "App A", "name": "Editor", "windows": [{"title": "Secret"}]})),
        ] {
            let (trimmed, names) = trim_payload(input.clone(), tier, &mut map).unwrap();
            assert_eq!(trimmed, json!({"apps": [expected], "facts": {"count": 1}}));
            assert_eq!(names.get("App A").map(String::as_str), Some("Editor"));
        }
    }
}
