//! 报告模块（批次 4a 日报 / 批次 6 周月报）—— 数据算法 + 存储 + AI 叙事 + 命令。
//!
//! 核心原则：**算术全在本机，LLM 只负责措辞。** 所有数字、排名、时长、对比都由
//! [`daily`] / [`weekly`] / [`monthly`] 算好，AI 只把已经确定的事实组织成一段自然的话
//! （见 [`narrative`]）。图表完全不依赖 AI，T0 下也能正常显示。
//!
//! 三种报回答三个不同的问题：日报讲「今天怎么过的」（叙事），周报讲「这周和平时比如何」
//! （对比），月报讲「变化趋势」（走势）。共用一张 `daily_reports` 表，靠 `report_type` 分流。

pub mod annual;
mod annual_ai;
mod annual_ai_prompt;
pub mod annual_commands;
mod annual_input;
mod annual_moments;
// 由后续的年报封存与 AI 润色接入。
mod annual_narrative;
pub mod commands;
pub mod common;
pub mod daily;
pub mod export;
pub mod monthly;
pub mod narrative;
pub mod snapshot;
pub mod store;
pub mod weekly;

use std::path::Path;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use serde_json::Value;

use crate::ai::config::AiConfigState;
use crate::ai::envelope::AiCodeMap;
use crate::db::with_connection;
use crate::time::now_ms;

use common::{MIN_MONTH_DAYS, MIN_WEEK_DAYS};
use snapshot::ReportSnapshot;
use store::MIN_ACTIVE_MS;

/// 给前端的报告视图（数据 + 叙事 + 快照）。
///
/// `data` 用 [`Value`] 而不是 tagged enum：三种报的 `data` 形状不同，而 `get_report`
/// 从 `data_json` 取出来本来就只有字符串，转 `Value` 是零成本的；换成 tagged enum
/// 会改变 JSON 外形，前端要跟着改两处。前端靠 `report_type` 收窄联合类型。
#[derive(Serialize)]
pub struct ReportView {
    /// `day` | `week` | `month`。
    pub report_type: String,
    /// `ok` | `too_little`。手动生成时前端靠它区分「生成成功」与「记录太少」，
    /// 而不是把「记录太少」当成静默失败吞掉。
    pub status: String,
    pub data: Value,
    pub narrative: Option<String>,
    /// AI 给的一句话标题；模板兜底 / 历史报告为 None（前端按数据另起）。
    pub headline: Option<String>,
    pub narrative_source: Option<String>,
    /// 生成时的分类显示名 / 颜色 / 归属（见 [`snapshot`]）。分类的显示名与配色
    /// **只能**从这里读，不许前端拿 id 再去查分类表——那就漏回实时状态了。
    pub snapshot: ReportSnapshot,
    /// AI 结构化编辑层文案（version=2）。历史报告 / 模板兜底 / AI 失败为 None。
    pub ai_copy: Option<Value>,
}

/// 三种报计算结果的统一外壳，让落库路径只写一遍。
enum Computed {
    Day(daily::DailyReport),
    Week(weekly::WeeklyReport),
    Month(monthly::MonthlyReport),
}

impl Computed {
    fn active_ms(&self) -> i64 {
        match self {
            Computed::Day(r) => r.active_ms,
            Computed::Week(r) => r.active_ms,
            Computed::Month(r) => r.active_ms,
        }
    }

    fn foreground_ms(&self) -> i64 {
        match self {
            Computed::Day(r) => r.foreground_ms,
            Computed::Week(r) => r.foreground_ms,
            Computed::Month(r) => r.foreground_ms,
        }
    }

    /// 各周期**规范化后**的报告日期：日报是当天，周报是周一，月报是月首日。
    ///
    /// 存的必须是规范化后的日期 —— 否则「按周三存了一行周报」会绕过
    /// `UNIQUE(report_date, report_type)`，同一周落出两行。
    fn report_date(&self) -> String {
        match self {
            Computed::Day(r) => r.date.clone(),
            Computed::Week(r) => r.week_start.clone(),
            Computed::Month(r) => r.month_start.clone(),
        }
    }

    fn report_type(&self) -> &'static str {
        match self {
            Computed::Day(_) => "day",
            Computed::Week(_) => "week",
            Computed::Month(_) => "month",
        }
    }

    /// 「记录太少」判定。**周月的阈值与日报不是一回事**：
    /// 日报看活跃时长（< 30 分钟），周月看有活跃记录的天数（< 3 天 / < 10 天）。
    /// 周月尺度上「时长少」很正常（一周只用了两小时也可能是真实的一周），
    /// 「天数少」才说明这个周期根本没被记录到，算不出对比与趋势。
    fn too_little(&self) -> bool {
        match self {
            Computed::Day(r) => r.active_ms < MIN_ACTIVE_MS,
            Computed::Week(r) => r.days_with_data < MIN_WEEK_DAYS,
            Computed::Month(r) => r.days_with_data < MIN_MONTH_DAYS,
        }
    }

    fn to_json(&self) -> Value {
        match self {
            Computed::Day(r) => serde_json::to_value(r),
            Computed::Week(r) => serde_json::to_value(r),
            Computed::Month(r) => serde_json::to_value(r),
        }
        .unwrap_or(Value::Null)
    }
}

fn missing_input(conn: &rusqlite::Connection, from: &str, to: &str, cutoff: i64) -> Result<bool, String> {
    let (start, end) = common::local_day_bounds(from, to, 0).map_err(|error| error.to_string())?;
    conn.query_row(
        &format!("SELECT EXISTS(SELECT 1 FROM activity_buckets
            WHERE bucket_start >= ?1 AND bucket_start < ?2 AND input_available = 0
            AND {} BETWEEN ?3 AND ?4)", common::LOCAL_DAY),
        rusqlite::params![start, end.min(cutoff), from, to],
        |row| row.get(0),
    ).map_err(|error| error.to_string())
}

fn compute(conn: &rusqlite::Connection, date: &str, rtype: &str) -> Result<Computed, String> {
    match rtype {
        "day" => daily::compute_daily_report(conn, date)
            .map(Computed::Day)
            .map_err(|e| e.to_string()),
        "week" => weekly::compute_weekly_report(conn, date)
            .map(Computed::Week)
            .map_err(|e| e.to_string()),
        "month" => monthly::compute_monthly_report(conn, date)
            .map(Computed::Month)
            .map_err(|e| e.to_string()),
        other => Err(format!("未知的报告类型：{other}")),
    }
}

/// 计算某周期的报告、生成叙事、落库。三种报共用这一条路径。
///
/// `manual` 区分两种入口：后台自动生成（`false`）与用户手动点「生成这份报告」（`true`）。
///
/// - `Ok(None)`：自动生成时记录不足，或写入时该周期已有报告。
/// - `Ok(Some)`：一律 `status='ok'`。手动生成无论多少数据都生成：零数据出「0 分」+
///   零数据模板叙事，记录太少也照常走 AI→模板。
/// - `Err`：计算 / 落库失败。
pub async fn generate_report(
    config: &AiConfigState,
    code_map: &Mutex<AiCodeMap>,
    db_path: &Path,
    report_date: &str,
    report_type: &str,
    manual: bool,
    browser_sync: Option<Arc<crate::browser_sync::BrowserSync>>,
) -> Result<Option<ReportView>, String> {
    let report_date = report_date.to_owned();
    let report_type = report_type.to_owned();
    let prepared = with_connection(db_path, move |mut conn| {
        // 聚合和分类快照使用同一次读取，调用 AI 前释放事务与连接。
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let report = compute(&tx, &report_date, &report_type)?;
        let end = match &report {
            Computed::Day(day) => &day.date,
            Computed::Week(week) => &week.week_end,
            Computed::Month(month) => &month.month_end,
        };
        if missing_input(&tx, &report.report_date(), end, i64::MAX)? {
            if manual {
                return Err("该周期有未采集输入的时段，暂不能生成完整报告。可在概览和时间线查看前台时长。".into());
            }
            return Ok(None);
        }
        if !manual && (report.foreground_ms() == 0 || report.too_little()) {
            return Ok(None);
        }
        let data = report.to_json();
        let snapshot = snapshot::build(&tx, &data).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(Some((report, data, snapshot)))
    })
    .await?;
    let Some((report, data, snapshot)) = prepared else {
        return Ok(None);
    };
    let generated = if report.foreground_ms() == 0 {
        narrative::GeneratedCopy {
            headline: None,
            narrative: narrative::zero_data_narrative(report.report_type()),
            source: "template".to_string(),
            ai_copy: None,
        }
    } else {
        match &report {
            Computed::Day(r) => narrative::generate_narrative(config, code_map, db_path, r).await,
            Computed::Week(r) => {
                narrative::generate_weekly_narrative(config, code_map, db_path, r).await
            }
            Computed::Month(r) => {
                narrative::generate_monthly_narrative(config, code_map, db_path, r).await
            }
        }
    };

    let saved_date = report.report_date();
    let saved_type = report.report_type().to_owned();
    with_connection(db_path, move |conn| {
        let view = write_row(&conn, report, data, snapshot, generated, manual)?;
        if view.is_some() {
            if let Some(browser) = browser_sync.as_deref() {
                crate::browser_fusion::sync_report_website_snapshot(
                    &conn,
                    browser,
                    &saved_date,
                    &saved_type,
                );
            }
        }
        Ok(view)
    })
    .await
}

/// 落库 + 组装 `ReportView`。三种报、手动/自动共用这一条写路径。
fn write_row(
    conn: &rusqlite::Connection,
    report: Computed,
    data: Value,
    snapshot: ReportSnapshot,
    generated: narrative::GeneratedCopy,
    manual: bool,
) -> Result<Option<ReportView>, String> {
    let view = ReportView {
        report_type: report.report_type().to_string(),
        status: "ok".to_string(),
        data,
        narrative: Some(generated.narrative),
        headline: generated.headline,
        narrative_source: Some(generated.source),
        snapshot,
        ai_copy: generated.ai_copy,
    };
    let row = store::ReportRow {
        report_date: report.report_date(),
        report_type: view.report_type.clone(),
        status: view.status.clone(),
        generated_at_ms: now_ms(),
        active_ms: report.active_ms(),
        foreground_ms: report.foreground_ms(),
        data_json: serde_json::to_string(&view.data).map_err(|e| e.to_string())?,
        narrative: view.narrative.clone(),
        headline: view.headline.clone(),
        narrative_source: view.narrative_source.clone(),
        snapshot_json: Some(serde_json::to_string(&view.snapshot).map_err(|e| e.to_string())?),
        copy_json: view
            .ai_copy
            .as_ref()
            .and_then(|v| serde_json::to_string(v).ok()),
    };
    let written = store::upsert(conn, &row, manual).map_err(|e| e.to_string())?;
    Ok(written.then_some(view))
}

// ── 启动时的生成时机 ─────────────────────────────────────────────────────────

async fn maybe_generate(
    config: &AiConfigState,
    code_map: &Mutex<AiCodeMap>,
    db_path: &Path,
    browser_sync: Option<Arc<crate::browser_sync::BrowserSync>>,
    date_sql: &'static str,
    rtype: &'static str,
    label: &str,
) {
    let date = with_connection(db_path, move |conn| {
        let date: String = conn
            .query_row(date_sql, [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        Ok((!store::exists(&conn, &date, rtype)).then_some(date))
    })
    .await;
    let date = match date {
        Ok(Some(date)) => date,
        Ok(None) => return,
        Err(e) => {
            eprintln!("❌ [Report] 查询{label}失败: {e}");
            return;
        }
    };
    if let Err(e) =
        generate_report(config, code_map, db_path, &date, rtype, false, browser_sync).await
    {
        eprintln!("❌ [Report] 生成{label}失败: {e}");
    }
}

/// 每天首次启动时后台生成「昨天」的日报。
pub async fn maybe_generate_yesterday(
    config: &AiConfigState,
    code_map: &Mutex<AiCodeMap>,
    db_path: &Path,
    browser_sync: Option<Arc<crate::browser_sync::BrowserSync>>,
) {
    maybe_generate(
        config,
        code_map,
        db_path,
        browser_sync,
        "SELECT date('now','localtime','-1 day')",
        "day",
        "昨日日报",
    )
    .await;
}

/// 每周首次启动时后台生成「上一周」的周报。
///
/// `'-6 days','weekday 1'` = 含今天那一周的周一，再 `-7 days` 就是上一周的周一
/// （周一起，与前端 `ranges.ts` / `context.tsx` / `date.ts` / `aggregate.ts` 一致）。
pub async fn maybe_generate_last_week(
    config: &AiConfigState,
    code_map: &Mutex<AiCodeMap>,
    db_path: &Path,
    browser_sync: Option<Arc<crate::browser_sync::BrowserSync>>,
) {
    maybe_generate(
        config,
        code_map,
        db_path,
        browser_sync,
        "SELECT date('now','localtime','-6 days','weekday 1','-7 days')",
        "week",
        "上周周报",
    )
    .await;
}

/// 每月首次启动时后台生成「上一个月」的月报。
pub async fn maybe_generate_last_month(
    config: &AiConfigState,
    code_map: &Mutex<AiCodeMap>,
    db_path: &Path,
    browser_sync: Option<Arc<crate::browser_sync::BrowserSync>>,
) {
    maybe_generate(
        config,
        code_map,
        db_path,
        browser_sync,
        "SELECT date('now','localtime','start of month','-1 month')",
        "month",
        "上月月报",
    )
    .await;
}

/// 启动时补齐最近一个完整周期的三种报。
///
/// **必须顺序执行，不要 `join!`**：首次升级启动时三份报都缺，并发会同时打三个 AI 请求。
///
/// 「行不存在就生成」这一条同时实现了两件事：日常运行时「每天 / 每周 / 每月首次打开
/// 生成一次」，以及升级后首次启动就补上最近一个完整周期（那行本来就不存在）。
/// 更早的历史不回填 —— 与批次 4a 的日报策略一致，等用户反馈缺口再议。
pub async fn maybe_generate_on_startup(
    config: &AiConfigState,
    code_map: &Mutex<AiCodeMap>,
    db_path: &Path,
    browser_sync: Option<Arc<crate::browser_sync::BrowserSync>>,
) {
    maybe_generate_yesterday(config, code_map, db_path, browser_sync.clone()).await;
    maybe_generate_last_week(config, code_map, db_path, browser_sync.clone()).await;
    maybe_generate_last_month(config, code_map, db_path, browser_sync).await;
}
