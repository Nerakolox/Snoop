//! AI 分类引擎 —— 队列攒批 + 单一出口调用 + 严格校验 + 批次可撤销。
//!
//! 触发时机（三者满足其一，且队列非空）：
//!   - 队列 ≥ 8 个待分类应用；
//!   - 距上次分类 > 24h（或从未分过）；
//!   - 手动「立即分类」（`force`）。
//!
//! 每次只发一批（≤ 30 个），绝不逐应用发请求；手动触发时按 30 个一组连发多批。
//! 请求走 [`crate::ai::envelope::call_ai`] 单一出口（`featureId = ai.app-classify`），
//! 自动裁剪到 T2（只发应用名，不发窗口标题）并记审计。这条约束不因分类数据化而改变。
//!
//! 分类清单**运行时从 `categories` 表拼装**，没有任何硬编码类别：新建的自定义分类
//! 会立刻出现在 prompt 里，归档的立刻消失。
//!
//! 响应契约：模型返回 `{"classifications":[{category,confidence}]}`，数组长度
//! 必须与 apps 一致、顺序一一对应。结构不符（非 JSON / 缺字段 / 长度不一致）
//! 整批丢弃；单条 category 不是合法分类 id 则跳过该条、留队下次再分。

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock};

use rusqlite::{OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::ai::config::AiConfigState;
use crate::ai::envelope::{self, AiCodeMap};
use crate::app_identity::{canonical_id, is_stable_id};
use crate::db::{open_connection, run_blocking, with_connection};
use crate::time::now_ms;

use super::store::{self, ClassifiedApp, Resolver, Source};
use super::{catalog, ID_UNCATEGORIZED};

/// 队列达到该数量即触发（即使未过 24h）。
const QUEUE_TRIGGER: usize = 8;
/// 单批最多分类的应用数。
const BATCH_MAX: usize = 30;
/// 手动触发时最多连发几批（防止一次点击打出无上限的调用量）。
const MAX_CHUNKS: usize = 10;
/// 距上次分类超过该毫秒数且队列非空时触发。
const STALE_MS: i64 = 24 * 60 * 60 * 1000;

/// 并发防抖：同一时刻只允许一个分类流程在跑（后台轮询 + 手动按钮可能撞车）。
static RUNNING: AtomicBool = AtomicBool::new(false);

struct RunningGuard;
impl Drop for RunningGuard {
    fn drop(&mut self) {
        RUNNING.store(false, Ordering::SeqCst);
    }
}

fn acquire() -> Option<RunningGuard> {
    if RUNNING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_ok()
    {
        Some(RunningGuard)
    } else {
        None
    }
}

/// 批量分类的范围。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scope {
    /// 仅未分类的应用（默认，也是后台轮询唯一使用的范围）。
    Unclassified,
    /// 全部应用，但跳过存在手动覆盖的。
    AllSkipManual,
    /// 全部应用，包含覆盖手动记录。破坏性，前端须二次确认。
    AllOverride,
}

impl Scope {
    pub fn as_str(self) -> &'static str {
        match self {
            Scope::Unclassified => "unclassified",
            Scope::AllSkipManual => "all_skip_manual",
            Scope::AllOverride => "all_override",
        }
    }

    pub fn from_str(s: &str) -> Option<Scope> {
        Some(match s {
            "unclassified" => Scope::Unclassified,
            "all_skip_manual" => Scope::AllSkipManual,
            "all_override" => Scope::AllOverride,
            _ => return None,
        })
    }
}

#[derive(Default)]
struct PendingQueue {
    initialized: bool,
    rebuild: bool,
    refreshing_full: bool,
    names: HashMap<String, String>,
    pending: HashSet<String>,
    dirty: HashSet<String>,
    last_classified_at: Option<i64>,
}

fn lock_pending_queue() -> MutexGuard<'static, PendingQueue> {
    static QUEUE: OnceLock<Mutex<PendingQueue>> = OnceLock::new();
    let mutex = QUEUE.get_or_init(|| Mutex::new(PendingQueue::default()));
    mutex.lock().unwrap_or_else(|poisoned| {
        let mut queue = poisoned.into_inner();
        queue.rebuild = true;
        mutex.clear_poison();
        queue
    })
}

/// 一个待分类应用。app_id 合并同一软件不同安装版本。
struct AppInfo {
    app_id: String,
    name: String,
}

/// 全部出现过的应用。只有真正选目标时才需按使用时长排序。
fn collect_all_apps(
    conn: &rusqlite::Connection,
    by_duration: bool,
) -> rusqlite::Result<Vec<AppInfo>> {
    let sql = if by_duration {
        "SELECT stable_app_id(app_bundle_id) AS stable_id, MAX(name)
         FROM (
             SELECT app_bundle_id, MAX(app_name) AS name, SUM(duration_ms) AS duration
             FROM activity_buckets GROUP BY app_bundle_id
         )
         GROUP BY stable_id ORDER BY SUM(duration) DESC"
    } else {
        super::KNOWN_APPS_SQL
    };
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map([], |r| {
        Ok(AppInfo {
            app_id: r.get(0)?,
            name: r.get(1)?,
        })
    })?;
    rows.collect()
}

/// 按范围收集本次要分类的应用，按使用时长降序（优先分类用得最多的）。
fn collect_targets(conn: &rusqlite::Connection, scope: Scope) -> rusqlite::Result<Vec<AppInfo>> {
    let mut apps = collect_all_apps(conn, true)?;
    if scope != Scope::AllOverride {
        let resolver = Resolver::load(conn)?;
        apps.retain(|info| {
            let resolved = resolver.resolve(&info.app_id, &info.name, &info.app_id);
            match scope {
                Scope::Unclassified => resolved.is_none(),
                Scope::AllSkipManual => resolved.as_ref().map_or(true, |c| c.source != "manual"),
                Scope::AllOverride => true,
            }
        });
    }
    Ok(apps)
}

/// 最近一次 AI 分类时间（`app_categories` 里 source='ai' 的最大 classified_at_ms）。
fn last_classified_at(conn: &rusqlite::Connection) -> rusqlite::Result<Option<i64>> {
    conn.query_row(
        "SELECT MAX(classified_at_ms) FROM app_categories WHERE source = 'ai'",
        [],
        |r| r.get(0),
    )
}

/// 运行时拼装分类系统提示：逐条列出各**未归档**分类的 id / 名称 / 说明。
///
/// 「未分类」不进 prompt——它是「AI 还没判断过」的状态，不是一个可供选择的归属。
/// 模型只能从列出的 id 里选，不得自创。
fn build_system_prompt(cats: &[catalog::Category]) -> String {
    let mut s =
        String::from("你是 Snoop 的应用分类器。根据应用名，把每个应用归入以下固定类别之一：\n");
    for c in cats {
        s.push_str(&format!("{}（{}：{}）\n", c.id, c.name, c.description));
    }
    s.push_str(
        "\n只使用上述类别 id，禁止自创新类别。输出一个 JSON 对象，格式为：\n\
         {\"classifications\":[{\"category\":\"<类别 id>\",\"confidence\":0.0}]}\n\
         classifications 数组长度必须与 apps 数组完全一致，顺序一一对应（第 i 个分类对应第 i 个应用）。\n\
         confidence 是对分类的把握（0 到 1）。",
    );
    s
}

/// 可供 AI 分配的分类：未归档，且排除「未分类」。
fn assignable(conn: &rusqlite::Connection) -> rusqlite::Result<Vec<catalog::Category>> {
    Ok(catalog::list(conn)?
        .into_iter()
        .filter(|c| !c.is_archived && c.id != ID_UNCATEGORIZED)
        .collect())
}

/// 构造完整 T3 形状的 payload；信封层会按 tier 裁到 T2（只发应用名）。
fn build_payload(batch: &[AppInfo], cats: &[catalog::Category]) -> Value {
    json!({
        "system_prompt": build_system_prompt(cats),
        "categories": cats.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
        "apps": batch
            .iter()
            .map(|a| json!({ "id": a.app_id, "name": a.name, "windows": [] }))
            .collect::<Vec<_>>(),
    })
}

/// 严格校验模型响应，返回与 `apps` 等长的 `Option<(分类 id, 置信度)>` 数组。
/// 单条 category 非法 → 该位置为 None（跳过、留队）；结构非法 → 整批报错。
fn validate(
    content: &str,
    n: usize,
    valid: &HashSet<String>,
) -> Result<Vec<Option<(String, Option<f64>)>>, String> {
    let v: Value = serde_json::from_str(content).map_err(|e| format!("响应不是合法 JSON：{e}"))?;
    let arr = v
        .get("classifications")
        .and_then(|x| x.as_array())
        .ok_or("响应缺少 classifications 数组")?;
    if arr.len() != n {
        return Err(format!("分类数量不符：期望 {n}，实际 {}", arr.len()));
    }

    let mut out = Vec::with_capacity(n);
    for item in arr {
        let cat = item
            .get("category")
            .and_then(|c| c.as_str())
            .filter(|c| valid.contains(*c))
            .map(|c| c.to_string());
        let conf = item
            .get("confidence")
            .and_then(|x| x.as_f64())
            .map(|x| x.clamp(0.0, 1.0));
        out.push(cat.map(|c| (c, conf)));
    }
    Ok(out)
}

// ── 批次快照与撤销 ──────────────────────────────────────────────────────────

/// 一个应用在批次执行**前**的原始状态。`category = None` 表示当时表里没有行
/// （即未分类，或分类由 builtin 计算得出）。
#[derive(Serialize, Deserialize, Clone)]
struct SnapshotEntry {
    app_id: String,
    category: Option<String>,
    source: Option<String>,
    confidence: Option<f64>,
    classified_at_ms: Option<i64>,
}

impl SnapshotEntry {
    fn before_write(app_id: &str, row: Option<&ClassifiedApp>) -> Self {
        Self {
            app_id: app_id.to_string(),
            category: row.map(|row| row.category.clone()),
            source: row.map(|row| row.source.clone()),
            confidence: row.and_then(|row| row.confidence),
            classified_at_ms: row.map(|row| row.classified_at_ms),
        }
    }
}

/// 落一个批次记录，并清掉更早的批次（只保留最近一个可撤销）。
fn save_batch(
    conn: &rusqlite::Connection,
    scope: Scope,
    snap: &[SnapshotEntry],
) -> Result<(), String> {
    let json = serde_json::to_string(snap).map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM classify_batches", [])
        .map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO classify_batches (created_at_ms, scope, affected, snapshot_json)
         VALUES (?1, ?2, ?3, ?4)",
        rusqlite::params![now_ms(), scope.as_str(), snap.len() as i64, json],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn batch_revision(conn: &rusqlite::Connection) -> rusqlite::Result<i64> {
    Ok(conn
        .query_row(
            "SELECT CAST(value AS INTEGER) FROM app_meta WHERE key = 'classify_revision'",
            [],
            |row| row.get(0),
        )
        .optional()?
        .unwrap_or(0))
}

/// 作废撤销入口。用户手动改了任一应用的归类后调用——旧批次的「原始状态」
/// 已经过时。版本与用户修改一起提交，HTTP 在途的旧批次也会看到版本变化。
pub(super) fn invalidate_batch(conn: &rusqlite::Connection) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM classify_batches", [])?;
    conn.execute(
        "INSERT INTO app_meta (key, value) VALUES ('classify_revision', '1')
         ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1",
        [],
    )?;
    Ok(())
}

/// 最近一个可撤销批次的摘要。
#[derive(Serialize, Clone)]
pub struct BatchInfo {
    pub created_at_ms: i64,
    pub scope: String,
    pub affected: i64,
}

pub fn latest_batch(conn: &rusqlite::Connection) -> Option<BatchInfo> {
    conn.query_row(
        "SELECT created_at_ms, scope, affected FROM classify_batches
         ORDER BY id DESC LIMIT 1",
        [],
        |r| {
            Ok(BatchInfo {
                created_at_ms: r.get(0)?,
                scope: r.get(1)?,
                affected: r.get(2)?,
            })
        },
    )
    .ok()
}

/// 撤销最近一个批次：把所有受影响应用恢复到批次执行前的状态，
/// **包括被覆盖掉的手动覆盖记录**。返回还原的应用数。
pub fn undo_latest_batch(conn: &mut rusqlite::Connection) -> Result<usize, String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let json: String = tx
        .query_row(
            "SELECT snapshot_json FROM classify_batches ORDER BY id DESC LIMIT 1",
            [],
            |r| r.get(0),
        )
        .map_err(|_| "没有可撤销的分类批次".to_string())?;
    let snap: Vec<SnapshotEntry> =
        serde_json::from_str(&json).map_err(|e| format!("批次快照损坏：{e}"))?;

    for e in &snap {
        match (&e.category, &e.source) {
            // 批次执行前表里有行 → 原样写回（绕过优先级判定，这是还原不是新决策）
            (Some(cat), Some(src)) => {
                store::restore_row(
                    &tx,
                    &e.app_id,
                    cat,
                    src,
                    e.confidence,
                    e.classified_at_ms.unwrap_or(0),
                )
                .map_err(|err| err.to_string())?;
            }
            // 批次执行前没有行 → 删掉本次写进去的那行，回到未分类 / builtin
            _ => {
                store::delete(&tx, &e.app_id).map_err(|err| err.to_string())?;
            }
        }
    }
    invalidate_batch(&tx).map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    mark_apps_dirty(snap.iter().map(|entry| entry.app_id.as_str()));
    Ok(snap.len())
}

// ── 分类主流程 ──────────────────────────────────────────────────────────────

/// 一次分类流程的结果（回给前端展示 / 日志）。
#[derive(Serialize, Clone)]
pub struct ClassifyOutcome {
    /// busy | empty | skipped | classified | degraded | invalid_response
    pub status: String,
    /// 本次范围内待处理的应用数（触发前）。
    pub queue_len: usize,
    /// 本次成功落库的分类条数。
    pub classified: usize,
    /// 人类可读的一句话结果 / 跳过原因。
    pub message: String,
    /// 本次批次是否可撤销（有落库改动才有意义）。
    pub can_undo: bool,
}

impl ClassifyOutcome {
    fn new(status: &str, queue_len: usize, classified: usize, message: impl Into<String>) -> Self {
        ClassifyOutcome {
            status: status.to_string(),
            queue_len,
            classified,
            message: message.into(),
            can_undo: false,
        }
    }
}

fn persist_chunk(
    conn: &mut rusqlite::Connection,
    scope: Scope,
    revision: i64,
    batch: &[AppInfo],
    parsed: &[Option<(String, Option<f64>)>],
    snapshot: &mut Vec<SnapshotEntry>,
) -> Result<(), String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    if batch_revision(&tx).map_err(|e| e.to_string())? != revision {
        return Err("分类期间归类已更改，停止应用剩余结果".into());
    }
    let valid: HashSet<_> = assignable(&tx)
        .map_err(|e| e.to_string())?
        .into_iter()
        .map(|cat| cat.id)
        .collect();
    let resolver = Resolver::load(&tx).map_err(|e| e.to_string())?;
    let mut updates = Vec::new();
    for (info, entry) in batch.iter().zip(parsed) {
        let Some((category, confidence)) = entry else {
            continue;
        };
        if !valid.contains(category) {
            continue;
        }
        let written = if scope == Scope::AllOverride {
            store::force_set(&tx, &info.app_id, category, Source::Ai, *confidence).map(|_| true)
        } else {
            resolver.write_ai_category(&tx, &info.app_id, &info.name, category, *confidence)
        }
        .map_err(|e| e.to_string())?;
        if written {
            updates.push(SnapshotEntry::before_write(
                &info.app_id,
                resolver.stored(&info.app_id),
            ));
        }
    }
    if updates.is_empty() {
        return Ok(());
    }
    let previously_written = snapshot.len();
    snapshot.extend(updates);
    // 数据和撤销快照在同一事务里保存。后续网络批次失败时，已写的批次仍可撤销。
    if let Err(error) =
        save_batch(&tx, scope, snapshot).and_then(|()| tx.commit().map_err(|e| e.to_string()))
    {
        snapshot.truncate(previously_written);
        return Err(error);
    }
    mark_apps_dirty(
        snapshot[previously_written..]
            .iter()
            .map(|entry| entry.app_id.as_str()),
    );
    Ok(())
}

/// 分类流程主入口。`force=true` 对应「立即分类」按钮，跳过攒批阈值直接跑。
fn prepare_classification(
    db_path: &Path,
    scope: Scope,
    force: bool,
) -> Result<(Vec<AppInfo>, Vec<catalog::Category>, i64), ClassifyOutcome> {
    let invalid = |message| ClassifyOutcome::new("invalid_response", 0, 0, message);
    let mut conn = open_connection(db_path).map_err(|e| invalid(format!("打开数据库失败：{e}")))?;
    let tx = conn
        .transaction()
        .map_err(|e| invalid(format!("读取分类事务失败：{e}")))?;
    let revision = batch_revision(&tx).map_err(|e| invalid(format!("读取分类版本失败：{e}")))?;
    let cats = assignable(&tx).map_err(|e| invalid(format!("读取分类表失败：{e}")))?;
    if cats.is_empty() {
        return Err(ClassifyOutcome::new(
            "empty",
            0,
            0,
            "没有可用的分类，先在分类页建一个",
        ));
    }
    let targets =
        collect_targets(&tx, scope).map_err(|e| invalid(format!("读取待分类列表失败：{e}")))?;
    let queue_len = targets.len();
    if queue_len == 0 {
        return Err(ClassifyOutcome::new("empty", 0, 0, "没有待分类的应用"));
    }
    if !force {
        let last = last_classified_at(&tx).ok().flatten();
        let stale = last.is_none_or(|t| now_ms() - t > STALE_MS);
        if queue_len < QUEUE_TRIGGER && !stale {
            return Err(ClassifyOutcome::new(
                "skipped",
                queue_len,
                0,
                format!("队列 {queue_len} 个（<{QUEUE_TRIGGER}），未到触发条件"),
            ));
        }
    }
    Ok((targets, cats, revision))
}

pub async fn classify_if_due(
    config: &AiConfigState,
    code_map: &Mutex<AiCodeMap>,
    db_path: &Path,
    force: bool,
    scope: Scope,
) -> ClassifyOutcome {
    let _guard = match acquire() {
        Some(g) => g,
        None => return ClassifyOutcome::new("busy", 0, 0, "已有分类流程在运行"),
    };

    // ── 阶段 1：从同一短读事务取目标、分类表和版本 ──
    let prepare_path = db_path.to_owned();
    let prepared =
        run_blocking(move || Ok(prepare_classification(&prepare_path, scope, force))).await;
    let (targets, cats, revision) = match prepared {
        Ok(Ok(prepared)) => prepared,
        Ok(Err(outcome)) => return outcome,
        Err(e) => return ClassifyOutcome::new("invalid_response", 0, 0, e),
    };

    // 手动触发按 30 个一组连发多批；后台轮询只发一批。
    let queue_len = targets.len();
    let chunk_limit = if force { MAX_CHUNKS } else { 1 };
    let covered = queue_len.min(chunk_limit * BATCH_MAX);
    let truncated = queue_len - covered;
    let valid: HashSet<String> = cats.iter().map(|c| c.id.clone()).collect();

    let mut targets = targets.into_iter();
    let mut snapshot = Vec::with_capacity(covered);
    let mut classified = 0;
    let mut last_error: Option<(String, String)> = None;

    for _ in 0..covered.div_ceil(BATCH_MAX) {
        let batch: Vec<_> = targets.by_ref().take(BATCH_MAX).collect();
        // ── 阶段 2：请求分类（异步，走单一出口） ──
        let payload = build_payload(&batch, &cats);
        let result =
            envelope::call_ai(config, code_map, db_path, "ai.app-classify", payload, true).await;
        if !result.ok {
            last_error = Some((
                "degraded".into(),
                result.reason.unwrap_or_else(|| "AI 不可用".into()),
            ));
            break;
        }
        let content = result.content.unwrap_or_default();
        let parsed = match validate(&content, batch.len(), &valid) {
            Ok(p) => p,
            Err(e) => {
                last_error = Some(("invalid_response".into(), e));
                break;
            }
        };

        // ── 阶段 3：在阻塞线程落库；每批重新校验版本和写入优先级 ──
        let write_path = db_path.to_owned();
        let mut next_snapshot = snapshot;
        let written = run_blocking(move || {
            let mut conn =
                open_connection(&write_path).map_err(|e| format!("打开数据库失败：{e}"))?;
            persist_chunk(
                &mut conn,
                scope,
                revision,
                &batch,
                &parsed,
                &mut next_snapshot,
            )?;
            Ok(next_snapshot)
        })
        .await;
        match written {
            Ok(saved) => {
                classified = saved.len();
                snapshot = saved;
            }
            Err(error) => {
                last_error = Some(("invalid_response".into(), error));
                break;
            }
        }
    }

    // 一条都没写成 → 不留批次（没什么可撤销的），直接把失败原因报上去。
    if classified == 0 {
        if let Some((status, msg)) = last_error {
            return ClassifyOutcome::new(&status, queue_len, 0, msg);
        }
        return ClassifyOutcome::new("classified", queue_len, 0, "没有可落库的分类结果");
    }

    let mut message = format!("已分类 {classified}/{queue_len} 个应用");
    if truncated > 0 {
        message.push_str(&format!(
            "；本次只处理了前 {covered} 个，还剩 {truncated} 个未处理"
        ));
    }
    if let Some((_, e)) = last_error {
        message.push_str(&format!("；中途中断：{e}"));
    }
    let mut outcome = ClassifyOutcome::new("classified", queue_len, classified, message);
    outcome.can_undo = with_connection(db_path, move |conn| {
        Ok(batch_revision(&conn).is_ok_and(|current| current == revision))
    })
    .await
    .unwrap_or(false);
    outcome
}

/// 分类状态快照（供前端展示队列与上次时间）。
#[derive(Serialize)]
pub struct ClassifyStatus {
    pub queue_len: usize,
    pub last_classified_at_ms: Option<i64>,
    pub running: bool,
    /// 有记录的应用总数（「全部 App」范围的规模）。
    pub total_apps: usize,
    /// 存在手动覆盖的应用数（「包含覆盖手动记录」二次确认要显示这个数）。
    pub manual_count: i64,
    /// 最近一个可撤销批次；没有则为 null。
    pub undo: Option<BatchInfo>,
}

pub fn classify_status(db_path: &Path) -> ClassifyStatus {
    let conn = open_connection(db_path).ok();
    let (manual, undo) = conn
        .as_ref()
        .map(|conn| {
            refresh_pending_conn(conn);
            let manual: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM app_categories WHERE source = 'manual'",
                    [],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            (manual, latest_batch(conn))
        })
        .unwrap_or((0, None));
    let queue = lock_pending_queue();
    ClassifyStatus {
        queue_len: queue.pending.len(),
        last_classified_at_ms: queue.last_classified_at,
        running: RUNNING.load(Ordering::SeqCst),
        total_apps: queue.names.len(),
        manual_count: manual,
        undo,
    }
}

// ── 队列缓存维护 + 后台轮询入口 ──────────────────────────────────────────────

struct PendingChange {
    app_id: String,
    name: Option<String>,
    pending: bool,
}

fn read_pending_changes(
    conn: &rusqlite::Connection,
    rebuild: bool,
    dirty: &HashSet<String>,
) -> rusqlite::Result<Vec<PendingChange>> {
    let resolver = Resolver::load(conn)?;
    if rebuild {
        return Ok(collect_all_apps(conn, false)?
            .into_iter()
            .map(|info| PendingChange {
                pending: resolver
                    .resolve(&info.app_id, &info.name, &info.app_id)
                    .is_none(),
                app_id: info.app_id,
                name: Some(info.name),
            })
            .collect());
    }
    let mut names =
        conn.prepare("SELECT MAX(app_name) FROM activity_buckets WHERE app_bundle_id = ?1")?;
    // 用 idx_bucket_app 逐个跳到下一条路径，只读目标应用的桶。避免每次增量刷新扫描全表。
    let mut version_names = conn.prepare(&format!(
        "SELECT MAX(app_name) FROM activity_buckets WHERE app_bundle_id IN (
             SELECT path FROM ({}) WHERE stable_app_id(path) = ?1
         )",
        crate::app_identity_sql::RAW_IDS_SQL
    ))?;
    dirty
        .iter()
        .map(|id| {
            let stmt = if is_stable_id(id) {
                &mut version_names
            } else {
                &mut names
            };
            let name: Option<String> = stmt.query_row([id], |row| row.get(0))?;
            let pending = name
                .as_ref()
                .is_some_and(|name| resolver.resolve(id, name, id).is_none());
            Ok(PendingChange {
                app_id: id.clone(),
                name,
                pending,
            })
        })
        .collect()
}

impl PendingQueue {
    fn needs_refresh(&self) -> bool {
        !self.initialized || self.rebuild || !self.dirty.is_empty()
    }

    fn apply(&mut self, rebuild: bool, changes: Vec<PendingChange>, last: Option<i64>) {
        if rebuild {
            self.pending.clear();
            self.names.clear();
        }
        for change in changes {
            let PendingChange {
                app_id,
                name,
                pending,
            } = change;
            if pending {
                self.pending.insert(app_id.clone());
            } else {
                self.pending.remove(&app_id);
            }
            if let Some(name) = name {
                self.names.insert(app_id, name);
            } else {
                self.names.remove(&app_id);
            }
        }
        self.initialized = true;
        self.last_classified_at = last;
    }

    fn note_app(&mut self, app_id: &str, name: &str) {
        let stable = canonical_id(app_id);
        let app_id = stable.as_ref();
        // 全量口径为 SQLite 的 MAX(app_name)，只需重查新应用或可能改变代表名的桶。
        if !self.dirty.contains(app_id)
            && (self.rebuild
                || self.refreshing_full
                || self
                    .names
                    .get(app_id)
                    .is_none_or(|known| name > known.as_str()))
        {
            self.dirty.insert(app_id.to_string());
        }
    }
}

fn refresh_pending_conn(conn: &rusqlite::Connection) {
    // 串行刷新，读取 SQLite 时不持有队列锁。期间到来的写桶/清库通知留待下次刷新。
    static REFRESH: Mutex<()> = Mutex::new(());
    let _refresh = REFRESH.lock().unwrap_or_else(|poisoned| {
        invalidate_pending();
        REFRESH.clear_poison();
        poisoned.into_inner()
    });
    let (rebuild, dirty) = {
        let mut queue = lock_pending_queue();
        if !queue.needs_refresh() {
            return;
        }
        let rebuild = std::mem::take(&mut queue.rebuild) || !queue.initialized;
        queue.refreshing_full = rebuild;
        (rebuild, std::mem::take(&mut queue.dirty))
    };
    let result = (|| -> rusqlite::Result<_> {
        let tx = conn.unchecked_transaction()?;
        let changes = read_pending_changes(&tx, rebuild, &dirty)?;
        let last = last_classified_at(&tx)?;
        tx.commit()?;
        Ok((changes, last))
    })();
    let mut queue = lock_pending_queue();
    queue.refreshing_full = false;
    match result {
        Ok((changes, last)) => queue.apply(rebuild, changes, last),
        Err(error) => {
            queue.rebuild |= rebuild;
            queue.dirty.extend(dirty);
            eprintln!("[Classify] 刷新待分类队列失败：{error}");
        }
    }
}

/// 启动、状态读取及轮询时处理已有变更。
pub fn refresh_pending(db_path: &Path) {
    let needs_refresh = lock_pending_queue().needs_refresh();
    if needs_refresh {
        if let Ok(conn) = open_connection(db_path) {
            refresh_pending_conn(&conn);
        }
    }
}

/// 清理历史桶或删除分类后，下次读取从库重建队列。
pub(crate) fn invalidate_pending() {
    lock_pending_queue().rebuild = true;
}

/// 单个或批次应用的归类修改后，只刷新影响到的应用。
pub(super) fn mark_apps_dirty<'a>(app_ids: impl IntoIterator<Item = &'a str>) {
    let mut queue = lock_pending_queue();
    queue.dirty.extend(app_ids.into_iter().map(str::to_string));
}

/// 写桶线程提交后通知队列。常见的重复应用不查库。
pub(crate) fn note_apps_seen<'a>(apps: impl IntoIterator<Item = (&'a str, &'a str)>) {
    let mut queue = lock_pending_queue();
    for (app_id, name) in apps {
        queue.note_app(app_id, name);
    }
}

/// 后台轮询单次入口：只读内存计数，达标才查库分类。返回是否真正触发了分类流程。
pub async fn poll_once(
    config: &AiConfigState,
    code_map: &Mutex<AiCodeMap>,
    db_path: &Path,
) -> bool {
    // 0) 总开关关闭：后台轮询直接短路。分类走 call_ai 时信封层还会再拦一道，
    //    这里提前返回是为了避免每 10 分钟对已禁用状态反复尝试、往审计日志灌 ai_disabled。
    if !config.get().enabled {
        return false;
    }
    let needs_refresh = lock_pending_queue().needs_refresh();
    if needs_refresh {
        let refresh_path = db_path.to_owned();
        if let Err(e) = run_blocking(move || {
            refresh_pending(&refresh_path);
            Ok(())
        })
        .await
        {
            eprintln!("[Classify] 刷新待分类队列失败：{e}");
        }
    }
    // 2) 只读内存计数与上次分类时间，不碰库。
    let (pending, last) = {
        let queue = lock_pending_queue();
        (queue.pending.len(), queue.last_classified_at)
    };
    if pending == 0 {
        return false;
    }
    let stale = last.is_none_or(|t| now_ms() - t > STALE_MS);
    if pending < QUEUE_TRIGGER && !stale {
        return false;
    }
    // 3) 达标才碰库：走原有完整分类流程（内部会再精确核一次门）。
    classify_if_due(config, code_map, db_path, false, Scope::Unclassified).await;
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    fn test_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::app_identity_sql::register(&conn).unwrap();
        catalog::create_tables_for_tests(&conn);
        conn.execute_batch(
            "CREATE TABLE activity_buckets (app_bundle_id TEXT, app_name TEXT, duration_ms INTEGER);
             CREATE TABLE app_categories (
                app_id TEXT PRIMARY KEY, category TEXT, source TEXT, confidence REAL,
                classified_at_ms INTEGER
             );
             CREATE TABLE classify_batches (
                id INTEGER PRIMARY KEY, created_at_ms INTEGER, scope TEXT, affected INTEGER,
                snapshot_json TEXT
             );
             CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
        ).unwrap();
        conn
    }

    const OLD: &str = r"C:\Program Files\WindowsApps\OpenAI.Codex_26.1215.8310.0_x64__2p2nqsd0c76g0\app\ChatGPT.exe";
    const NEW: &str = r"C:\Program Files\WindowsApps\OpenAI.Codex_26.1218.5643.0_x64__2p2nqsd0c76g0\app\ChatGPT.exe";

    #[test]
    fn migration_prefers_latest_manual_and_invalidates_old_undo_once() {
        let conn = test_db();
        let id = canonical_id(NEW);
        assert_ne!(id, NEW);
        store::restore_row(&conn, OLD, "browsing", "manual", None, 15).unwrap();
        store::restore_row(&conn, NEW, "design", "manual", None, 10).unwrap();
        store::restore_row(&conn, &id, "other", "ai", Some(0.8), 20).unwrap();
        conn.execute(
            "INSERT INTO classify_batches VALUES (1, 10, 'all', 2, '[]')",
            [],
        )
        .unwrap();

        crate::app_classify::migrate_app_ids(&conn).unwrap();
        crate::app_classify::migrate_app_ids(&conn).unwrap();
        assert_eq!(batch_revision(&conn).unwrap(), 1);
        assert!(latest_batch(&conn).is_none());
        let rows = store::list_all(&conn).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].app_id, id);
        assert_eq!(rows[0].category, "browsing");
        assert_eq!(rows[0].classified_at_ms, 15);
        store::delete(&conn, &id).unwrap();
        assert!(store::list_all(&conn).unwrap().is_empty());
    }

    #[test]
    fn versioned_apps_share_counts_duration_ranking_and_incremental_queue() {
        let conn = test_db();
        let id = canonical_id(OLD);
        conn.execute(
            "INSERT INTO activity_buckets VALUES (?1, 'Codex', 8), (?2, 'Codex', 9),
                                                 ('unrelated', 'Codex', 13)",
            [OLD, NEW],
        )
        .unwrap();
        let apps = collect_all_apps(&conn, true).unwrap();
        assert_eq!(apps.len(), 2);
        assert_eq!(apps[0].app_id, id);
        let mut queue = PendingQueue::default();
        let full = read_pending_changes(&conn, true, &queue.dirty).unwrap();
        queue.apply(true, full, None);
        assert_eq!(queue.pending.len(), 2);

        store::force_set(&conn, &id, "design", Source::Manual, None).unwrap();
        let counts = catalog::app_counts(&conn).unwrap();
        assert_eq!(counts["design"], 1);
        assert_eq!(counts[ID_UNCATEGORIZED], 1);
        conn.execute(
            "INSERT INTO activity_buckets VALUES (?1, 'Codex Updated', 2)",
            [NEW],
        )
        .unwrap();
        queue.note_app(NEW, "Codex Updated");
        let updates = read_pending_changes(&conn, false, &queue.dirty).unwrap();
        assert_eq!(updates.len(), 1);
        queue.apply(false, updates, None);
        assert_eq!(queue.names[id.as_ref()], "Codex Updated");
        assert_eq!(queue.pending.len(), 1);
        assert!(queue.pending.contains("unrelated"));
    }

    #[test]
    fn pending_updates_only_dirty_apps_and_tracks_representative_names() {
        let conn = test_db();
        conn.execute_batch(
            "INSERT INTO activity_buckets VALUES ('a', 'A', 1), ('b', 'B', 1);
             INSERT INTO builtin_rules (keyword, category_id) VALUES ('zulu', 'other');",
        )
        .unwrap();
        let mut queue = PendingQueue::default();
        queue.apply(
            true,
            read_pending_changes(&conn, true, &queue.dirty).unwrap(),
            None,
        );
        assert_eq!(queue.pending.len(), 2);

        store::force_set(&conn, "b", "other", Source::Manual, None).unwrap();
        conn.execute("INSERT INTO activity_buckets VALUES ('a', 'Zulu', 1)", [])
            .unwrap();
        queue.note_app("a", "A");
        assert!(queue.dirty.is_empty());
        queue.note_app("a", "Zulu");
        let changes = read_pending_changes(&conn, false, &queue.dirty).unwrap();
        assert_eq!(changes.len(), 1);
        queue.apply(false, changes, None);
        assert!(queue.pending.contains("b"));
        assert!(!queue.pending.contains("a"));
        assert_eq!(queue.names.get("a").map(String::as_str), Some("Zulu"));
    }

    #[test]
    fn rebuild_keeps_notification_for_app_seen_after_snapshot() {
        let mut queue = PendingQueue::default();
        queue.names.insert("a".into(), "A".into());
        queue.refreshing_full = true;
        queue.note_app("a", "A");
        queue.apply(true, Vec::new(), None);
        assert!(queue.names.is_empty());
        assert!(queue.dirty.contains("a"));
    }

    #[test]
    fn failed_undo_snapshot_write_rolls_back_classification() {
        let mut conn = test_db();
        conn.execute_batch(
            "CREATE TRIGGER fail_snapshot BEFORE INSERT ON classify_batches
             BEGIN SELECT RAISE(ABORT, 'failed snapshot'); END;",
        )
        .unwrap();
        let apps = [AppInfo {
            app_id: "a".into(),
            name: "A".into(),
        }];
        let parsed = [Some(("other".to_string(), Some(0.8)))];
        let mut snapshot = Vec::new();
        assert!(persist_chunk(
            &mut conn,
            Scope::Unclassified,
            0,
            &apps,
            &parsed,
            &mut snapshot
        )
        .is_err());
        assert!(snapshot.is_empty());
        assert!(store::list_all(&conn).unwrap().is_empty());
    }

    #[test]
    fn undo_restores_only_applied_rows_and_inflight_revision_cannot_write() {
        let mut conn = test_db();
        store::restore_row(&conn, "a", "browsing", "manual", None, 123).unwrap();
        let apps = [
            AppInfo {
                app_id: "a".into(),
                name: "A".into(),
            },
            AppInfo {
                app_id: "b".into(),
                name: "B".into(),
            },
        ];
        let parsed = [Some(("other".to_string(), Some(0.8))), None];
        let mut snapshot = Vec::new();
        persist_chunk(
            &mut conn,
            Scope::AllOverride,
            0,
            &apps,
            &parsed,
            &mut snapshot,
        )
        .unwrap();
        assert_eq!(snapshot.len(), 1);
        assert_eq!(undo_latest_batch(&mut conn).unwrap(), 1);
        let rows = store::list_all(&conn).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].category, "browsing");
        assert_eq!(rows[0].classified_at_ms, 123);
        assert!(persist_chunk(
            &mut conn,
            Scope::AllOverride,
            0,
            &apps,
            &parsed,
            &mut Vec::new()
        )
        .is_err());
    }
}
