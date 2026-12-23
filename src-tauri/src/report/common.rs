//! 报告模块的公共层（批次 6 Task 0）—— 日报 / 周报 / 月报共用的桶查询、聚合与日期算术。
//!
//! 本模块是从 [`super::daily`] 原样抽出来的，抽出的动机只有一个：周报和月报要复用同一套
//! 「有输入桶判定 + 时长聚合 + 应用排行 + 分类占比」，不能各写一份，否则口径会分叉。
//!
//! 公历日期算术用 chrono，桶的本地归属仍由 SQLite 的 `localtime` 决定。
//!
//! # 两套日界（务必分清）
//!
//! - **自然日**：`date(bucket_start/1000,'unixepoch','localtime')`。报告的时长、条形、
//!   分类占比、应用排行**全部**用这一套。
//! - **作息日（4:00 日界）**：见 [`RHYTHM_DAY_START_HOUR`]，用于周报作息和年报深夜。
//!
//! 两套绝不能混用 —— 混用会导致「7 天条形加起来 ≠ 周活跃总时长」。

#![allow(dead_code)]

use std::collections::{BTreeMap, HashMap, HashSet};

use chrono::{Datelike, Months, NaiveDate, TimeDelta};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::app_classify::{catalog::Folder, store::Resolver, ID_OTHER};

// ── 阈值常量（集中一处，方便日后调） ────────────────────────────────────────────

/// 专注段的间隙阈值：相邻活跃桶超过这个墙钟间隔即断段。
/// 定义与理由见 [`super::daily`] 的模块头注释。
pub(crate) const FOCUS_GAP_MS: i64 = 5 * 60 * 1000;

/// 作息日界：4:00。`00:00–04:00` 的活动算前一天的尾巴，不算新一天的开头。
///
/// 为什么需要它：桶归日只看 `bucket_start`（见 [`super::daily`] 的「跨午夜归属」），
/// 凌晨 1:30 的活动因此属于第二天。若作息也按自然日算，「末次活动」永远停在 23:59、
/// 「首次活动」变成 01:20 —— 晚睡在数据上直接消失，而周报最有价值的正是这句话。
///
/// 用于周报作息和年报深夜。报告其余统计一律自然日。
pub(crate) const RHYTHM_DAY_START_HOUR: i64 = 4;

/// 「熬穿日界」的判定窗口：日界前后各 30 分钟内都有活跃桶 → 判为通宵。
pub(crate) const RHYTHM_OVERNIGHT_MARGIN_MIN: i64 = 30;

/// 作息日活跃时长下限：不足 30 分钟的一天，「开工 / 入睡」没有意义，不参与作息均值
/// （但仍计入总时长统计）。与 `store::MIN_ACTIVE_MS` 数值相同、**含义不同**，故各自具名：
/// 那个管「这份报告值不值得生成」，这个管「这一天的作息可不可信」。
pub(crate) const MIN_RHYTHM_ACTIVE_MS: i64 = 30 * 60 * 1000;

/// 可用于作息均值的天数下限：不足 3 天不出作息模块（1–2 天算不出「平时」）。
pub(crate) const MIN_RHYTHM_DAYS: u32 = 3;

/// 周报生成阈值：有活跃记录的天数 < 3 → `too_little`。
pub(crate) const MIN_WEEK_DAYS: u32 = 3;

/// 月报生成阈值：有活跃记录的天数 < 10 → `too_little`。
pub(crate) const MIN_MONTH_DAYS: u32 = 10;

// ── 结构体 ──────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone)]
pub struct AppRank {
    pub name: String,
    pub bundle_id: String,
    pub active_ms: i64,
    pub share_pct: f64,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct CategoryShare {
    pub category: String,
    pub active_ms: i64,
    pub share_pct: f64,
}

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct FocusSegment {
    pub start_ms: i64,
    pub end_ms: i64,
    pub duration_ms: i64,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct AppRef {
    pub name: String,
    pub bundle_id: String,
}

/// 一个自然日的汇总（周报的 7 天条形、月报的按周趋势都建在它上面）。
#[derive(Serialize, Deserialize, Clone)]
pub struct DayStat {
    pub date: String,
    pub active_ms: i64,
    pub foreground_ms: i64,
}

// ── 内部原始桶 ─────────────────────────────────────────────────────────────

/// 参与计算的桶字段（不读 key_details / mouse_move_dist）。
#[derive(Clone)]
pub(crate) struct RawBucket {
    pub(crate) bucket_start: i64,
    pub(crate) duration_ms: i64,
    pub(crate) app_name: String,
    pub(crate) app_bundle_id: String,
    pub(crate) key_total: i64,
    pub(crate) mouse_left: i64,
    pub(crate) mouse_right: i64,
    pub(crate) mouse_middle: i64,
    pub(crate) mouse_back: i64,
    pub(crate) mouse_forward: i64,
    pub(crate) mouse_extra: i64,
    pub(crate) scroll_dist: i64,
}

impl RawBucket {
    /// 有输入桶判定（活跃口径的判定式）。
    ///
    /// **`mouse_move_dist` 故意不计**：纯鼠标位移是连续信号，若计入，看网页时随手晃鼠标
    /// 都会被当成「活跃」，挂机判定就失效了。代价是「只移动鼠标不点击」被判成无输入——
    /// 数据上是对的，但若占比很高，活跃时长会低于直觉。若日后用户反馈「活跃时长偏低」，
    /// 从这个判定式开始排查。
    pub(crate) fn is_active(&self) -> bool {
        Self::has_input(
            self.key_total,
            [
                self.mouse_left,
                self.mouse_right,
                self.mouse_middle,
                self.mouse_back,
                self.mouse_forward,
                self.mouse_extra,
            ],
            self.scroll_dist,
        )
    }

    pub(crate) fn has_input(
        keys: i64,
        buttons: [i64; 6],
        scroll: i64,
    ) -> bool {
        keys > 0 || buttons.into_iter().any(|count| count > 0) || scroll > 0
    }
}

pub(crate) const BUCKET_COLS: &str = "bucket_start, duration_ms, app_name, app_bundle_id, \
    key_total, mouse_left, mouse_right, mouse_middle, mouse_back, mouse_forward, scroll_dist, mouse_extra";

/// [`RawBucket::is_active`] 的 SQL 等价式。定义已上提到 [`crate::db::ACTIVE_PREDICATE`]
/// （概览分类占比也要用，不能再留在 report 里）；此处 re-export 只为保住
/// `super::common::ACTIVE_PREDICATE` 既有路径。Rust 侧 [`RawBucket::is_active`] 与它必须同步。
pub(crate) use crate::db::ACTIVE_PREDICATE;

/// 本地日表达式：桶归哪一天只看 `bucket_start`（见 [`super::daily`] 的「跨午夜归属」）。
pub(crate) const LOCAL_DAY: &str = "date(bucket_start/1000,'unixepoch','localtime')";

/// 查询同时按本地日（?1、?2）和宽松的 UTC 毫秒窗口（?3、?4）过滤。
pub(crate) const BUCKET_START_RANGE: &str = "bucket_start >= ?3 AND bucket_start < ?4";

pub(crate) fn row_to_bucket_at(
    row: &rusqlite::Row<'_>,
    offset: usize,
) -> rusqlite::Result<RawBucket> {
    Ok(RawBucket {
        bucket_start: row.get(offset)?,
        duration_ms: row.get(offset + 1)?,
        app_name: row.get(offset + 2)?,
        app_bundle_id: crate::app_identity_sql::read_id(row, offset + 3)?,
        key_total: row.get(offset + 4)?,
        mouse_left: row.get(offset + 5)?,
        mouse_right: row.get(offset + 6)?,
        mouse_middle: row.get(offset + 7)?,
        mouse_back: row.get(offset + 8)?,
        mouse_forward: row.get(offset + 9)?,
        scroll_dist: row.get(offset + 10)?,
        mouse_extra: row.get(offset + 11)?,
    })
}

/// 某本地日按 `bucket_start` 升序的全部桶，以及同一批桶的 24 小时活跃时长。
pub(crate) fn query_day_buckets(
    conn: &Connection,
    date: &str,
) -> rusqlite::Result<(Vec<RawBucket>, [i64; 24])> {
    let (start, end) = local_day_bounds(date, date, 0)?;
    let sql = format!(
        "SELECT CASE WHEN {ACTIVE_PREDICATE}
                     THEN CAST(strftime('%H', bucket_start/1000, 'unixepoch', 'localtime') AS INTEGER)
                END,
                {BUCKET_COLS}
         FROM activity_buckets
         WHERE {BUCKET_START_RANGE} AND {LOCAL_DAY} BETWEEN ?1 AND ?2
         ORDER BY bucket_start ASC"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![date, date, start, end], |row| {
        Ok((row.get::<_, Option<u8>>(0)?, row_to_bucket_at(row, 1)?))
    })?;
    let mut buckets = Vec::new();
    let mut hourly = [0; 24];
    for row in rows {
        let (hour, bucket) = row?;
        if let Some(ms) = hour.and_then(|hour| hourly.get_mut(usize::from(hour))) {
            *ms += bucket.duration_ms;
        }
        buckets.push(bucket);
    }
    Ok((buckets, hourly))
}

fn range_buckets_sql() -> String {
    format!(
        "SELECT {LOCAL_DAY} AS day, {BUCKET_COLS}
         FROM activity_buckets
         WHERE {BUCKET_START_RANGE} AND {LOCAL_DAY} BETWEEN ?1 AND ?2
         ORDER BY bucket_start ASC"
    )
}

/// `[from_date, to_date]` **闭区间**（本地日）内的全部桶，带所属本地日，按 `bucket_start` 升序。
pub(crate) fn query_buckets_in_range(
    conn: &Connection,
    from_date: &str,
    to_date: &str,
) -> rusqlite::Result<Vec<(String, RawBucket)>> {
    let (start, end) = local_day_bounds(from_date, to_date, 0)?;
    let mut stmt = conn.prepare(&range_buckets_sql())?;
    let rows = stmt.query_map(params![from_date, to_date, start, end], |row| {
        let day: String = row.get(0)?;
        let b = row_to_bucket_at(row, 1)?;
        Ok((day, b))
    })?;
    rows.collect()
}

/// 闭区间内出现过的应用，包含纯前台挂机桶。
pub(crate) fn query_app_ids_in_range(
    conn: &Connection,
    from: &str,
    to: &str,
) -> rusqlite::Result<HashSet<String>> {
    let (start, end) = local_day_bounds(from, to, 0)?;
    let sql = format!(
        "SELECT DISTINCT app_bundle_id FROM activity_buckets
         WHERE {BUCKET_START_RANGE} AND {LOCAL_DAY} BETWEEN ?1 AND ?2"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![from, to, start, end], |row| {
        crate::app_identity_sql::read_id(row, 0)
    })?;
    rows.collect()
}

/// 闭区间内**每个有桶的自然日**的汇总（没有桶的日子不出现，由调用方补零）。
pub(crate) fn day_stats(conn: &Connection, from: &str, to: &str) -> rusqlite::Result<Vec<DayStat>> {
    let (start, end) = local_day_bounds(from, to, 0)?;
    let sql = format!(
        "SELECT {LOCAL_DAY} AS day,
                COALESCE(SUM(CASE WHEN {ACTIVE_PREDICATE} THEN duration_ms ELSE 0 END), 0),
                COALESCE(SUM(duration_ms), 0)
         FROM activity_buckets
         WHERE {BUCKET_START_RANGE} AND {LOCAL_DAY} BETWEEN ?1 AND ?2
         GROUP BY day
         ORDER BY day ASC"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![from, to, start, end], |row| {
        Ok(DayStat {
            date: row.get(0)?,
            active_ms: row.get(1)?,
            foreground_ms: row.get(2)?,
        })
    })?;
    rows.collect()
}

/// 汇总已查出的自然日桶，结果与 `day_stats` 的非空日及排序一致。
pub(crate) fn day_stats_from_buckets(pairs: &[(String, RawBucket)]) -> Vec<DayStat> {
    let mut by_date = BTreeMap::<&str, (i64, i64)>::new();
    for (day, bucket) in pairs {
        let (active_ms, foreground_ms) = by_date.entry(day).or_default();
        if bucket.is_active() {
            *active_ms += bucket.duration_ms;
        }
        *foreground_ms += bucket.duration_ms;
    }
    by_date
        .into_iter()
        .map(|(date, (active_ms, foreground_ms))| DayStat {
            date: date.to_owned(),
            active_ms,
            foreground_ms,
        })
        .collect()
}

// ── 公历日期算术与查询窗口 ────────────────────────────────────────────────────

fn parse_date(date: &str) -> rusqlite::Result<NaiveDate> {
    NaiveDate::parse_from_str(date, "%Y-%m-%d").map_err(|_| date_out_of_range())
}

fn date_out_of_range() -> rusqlite::Error {
    rusqlite::Error::ToSqlConversionFailure(Box::new(std::io::Error::new(
        std::io::ErrorKind::InvalidInput,
        "无效的报告日期或日期范围",
    )))
}

/// 包含闭区间 `[from, to]` 全部本地日的 UTC 毫秒窗口，终点不含在内。
///
/// `start_hour` 是本地日界（自然日 0，作息日 4）。把日界放在 UTC 刻度上，再各放宽
/// 26 小时以覆盖时区偏移，并为 epoch 前的整数秒截断多留一秒。查询仍用原本的
/// `localtime` 谓词精确归日，因此午夜回拨、跳过午夜及夏令时折叠都无需反解本地时刻。
pub(crate) fn local_day_bounds(
    from: &str,
    to: &str,
    start_hour: i64,
) -> rusqlite::Result<(i64, i64)> {
    const MARGIN_MS: i64 = 26 * 60 * 60 * 1000 + 1000;
    let hour = u32::try_from(start_hour).map_err(|_| date_out_of_range())?;
    let start = parse_date(from)?
        .and_hms_opt(hour, 0, 0)
        .ok_or_else(date_out_of_range)?;
    let end = parse_date(to)?
        .succ_opt()
        .and_then(|d| d.and_hms_opt(hour, 0, 0))
        .ok_or_else(date_out_of_range)?;
    Ok((
        start.and_utc().timestamp_millis() - MARGIN_MS,
        end.and_utc().timestamp_millis() + MARGIN_MS,
    ))
}

/// `date` 加减天数。`n` 为负即往前。
pub(crate) fn add_days(date: &str, n: i64) -> rusqlite::Result<String> {
    let date = parse_date(date)?;
    TimeDelta::try_days(n)
        .and_then(|delta| date.checked_add_signed(delta))
        .map(|d| d.to_string())
        .ok_or_else(date_out_of_range)
}

/// 含 `date` 那一周的周一。
pub(crate) fn week_start_of(date: &str) -> rusqlite::Result<String> {
    let date = parse_date(date)?;
    let offset = i64::from(date.weekday().num_days_from_monday());
    date.checked_sub_signed(TimeDelta::days(offset))
        .map(|d| d.to_string())
        .ok_or_else(date_out_of_range)
}

/// 星期几，**0=周一 … 6=周日**（与前端 `aggregate.ts` 的 `mondayIndex` 同约定）。
pub(crate) fn dow_of(date: &str) -> rusqlite::Result<u8> {
    Ok(parse_date(date)?.weekday().num_days_from_monday() as u8)
}

/// 含 `date` 那个月的 1 号。
pub(crate) fn month_start_of(date: &str) -> rusqlite::Result<String> {
    parse_date(date)?
        .with_day(1)
        .map(|d| d.to_string())
        .ok_or_else(date_out_of_range)
}

/// 含 `date` 那个月的最后一天。
pub(crate) fn month_end_of(date: &str) -> rusqlite::Result<String> {
    parse_date(date)?
        .with_day(1)
        .and_then(|d| d.checked_add_months(Months::new(1)))
        .and_then(|d| d.pred_opt())
        .map(|d| d.to_string())
        .ok_or_else(date_out_of_range)
}

/// 含 `date` 那个月的上一个月的 1 号。
pub(crate) fn previous_month_start_of(date: &str) -> rusqlite::Result<String> {
    parse_date(date)?
        .with_day(1)
        .and_then(|d| d.checked_sub_months(Months::new(1)))
        .map(|d| d.to_string())
        .ok_or_else(date_out_of_range)
}

// ── 纯计算 helper（入参均须已按 bucket_start 升序） ─────────────────────────

pub(crate) fn sum_duration<'a>(buckets: impl IntoIterator<Item = &'a RawBucket>) -> i64 {
    buckets.into_iter().map(|b| b.duration_ms).sum()
}

pub(crate) fn sum_active_duration<'a>(buckets: impl IntoIterator<Item = &'a RawBucket>) -> i64 {
    buckets
        .into_iter()
        .filter(|b| b.is_active())
        .map(|b| b.duration_ms)
        .sum()
}

/// 切换次数 = 相邻桶 `bundle_id` 变化的次数。同 App 的连续 5s 桶不计数。
pub(crate) fn switch_count(buckets: &[RawBucket]) -> u32 {
    let mut count = 0u32;
    for w in buckets.windows(2) {
        if w[0].app_bundle_id != w[1].app_bundle_id {
            count += 1;
        }
    }
    count
}

/// 最长连续专注段。间隙 = 当前段末到下一个活跃桶起点的墙钟间隔（见 [`super::daily`] 模块头注释）。
pub(crate) fn longest_focus(buckets: &[RawBucket]) -> FocusSegment {
    let active: Vec<&RawBucket> = buckets.iter().filter(|b| b.is_active()).collect();
    let Some(first) = active.first() else {
        return FocusSegment::default();
    };

    let mut best = FocusSegment {
        start_ms: first.bucket_start,
        end_ms: first.bucket_start + first.duration_ms,
        duration_ms: first.duration_ms,
    };
    let mut cur_start = first.bucket_start;
    let mut cur_end = first.bucket_start + first.duration_ms;

    for b in &active[1..] {
        let b_end = b.bucket_start + b.duration_ms;
        if b.bucket_start - cur_end <= FOCUS_GAP_MS {
            cur_end = cur_end.max(b_end);
            let dur = cur_end - cur_start;
            if dur > best.duration_ms {
                best = FocusSegment {
                    start_ms: cur_start,
                    end_ms: cur_end,
                    duration_ms: dur,
                };
            }
        } else {
            cur_start = b.bucket_start;
            cur_end = b_end;
        }
    }
    best
}

/// 应用活跃时长 Top `n`（降序，平局按 bundle_id 稳定排序）。
pub(crate) fn top_apps<'a>(
    buckets: impl IntoIterator<Item = &'a RawBucket>,
    n: usize,
) -> Vec<AppRank> {
    let mut acc: HashMap<&str, (&str, i64)> = HashMap::new();
    for b in buckets.into_iter().filter(|b| b.is_active()) {
        let e = acc.entry(&b.app_bundle_id).or_insert((&b.app_name, 0));
        e.0 = &b.app_name;
        e.1 += b.duration_ms;
    }
    let total: i64 = acc.values().map(|(_, ms)| *ms).sum();
    let mut v: Vec<AppRank> = acc
        .into_iter()
        .map(|(id, (name, ms))| AppRank {
            name: name.to_owned(),
            bundle_id: id.to_owned(),
            active_ms: ms,
            share_pct: if total > 0 {
                ms as f64 / total as f64 * 100.0
            } else {
                0.0
            },
        })
        .collect();
    v.sort_by(|a, b| {
        b.active_ms
            .cmp(&a.active_ms)
            .then_with(|| a.bundle_id.cmp(&b.bundle_id))
    });
    v.truncate(n);
    v
}

/// 分类占比（复用批量分类解析器，未分类计 `other`）。
///
/// 存的是分类 **id** 而非显示名：改名不该动历史报告。已归档的分类走
/// [`Folder`] 并入「其他」，与概览页分类占比同一个折叠口径。
pub(crate) fn category_shares<'a>(
    resolver: &Resolver,
    folder: &Folder,
    buckets: impl IntoIterator<Item = &'a RawBucket>,
) -> Vec<CategoryShare> {
    let mut by_app: HashMap<&str, (&str, i64)> = HashMap::new();
    for b in buckets.into_iter().filter(|b| b.is_active()) {
        let e = by_app.entry(&b.app_bundle_id).or_insert((&b.app_name, 0));
        e.0 = &b.app_name;
        e.1 += b.duration_ms;
    }

    let mut totals: HashMap<String, i64> = HashMap::new();
    for (id, (name, ms)) in by_app {
        let cat = resolver
            .resolve(id, name, id)
            .map(|c| folder.fold(&c.category))
            .unwrap_or_else(|| ID_OTHER.to_string());
        *totals.entry(cat).or_insert(0) += ms;
    }

    let total: i64 = totals.values().sum();
    let mut v: Vec<CategoryShare> = totals
        .into_iter()
        .filter(|(_, ms)| *ms > 0)
        .map(|(category, active_ms)| CategoryShare {
            category,
            active_ms,
            share_pct: if total > 0 {
                active_ms as f64 / total as f64 * 100.0
            } else {
                0.0
            },
        })
        .collect();
    v.sort_by(|a, b| b.active_ms.cmp(&a.active_ms));
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    fn indexed_bucket_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(&format!(
            "CREATE TABLE activity_buckets ({BUCKET_COLS});
             CREATE INDEX idx_bucket_start ON activity_buckets(bucket_start);
             CREATE UNIQUE INDEX idx_bucket_unique ON activity_buckets(bucket_start, app_bundle_id);"
        ))
        .unwrap();
        conn
    }

    #[test]
    fn bucket_range_uses_a_bounded_index_search() {
        let conn = indexed_bucket_db();
        let from = "2024-02-28";
        let to = "2024-03-02";
        let (start, end) = local_day_bounds(from, to, 0).unwrap();
        let mut stmt = conn
            .prepare(&format!("EXPLAIN QUERY PLAN {}", range_buckets_sql()))
            .unwrap();
        let plan: Vec<String> = stmt
            .query_map(params![from, to, start, end], |row| row.get(3))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert!(
            plan.iter()
                .any(|detail| detail.contains("SEARCH activity_buckets")
                    && detail.contains("bucket_start>? AND bucket_start<?")),
            "{plan:?}"
        );
    }

    #[test]
    fn bounded_ranges_match_sqlite_local_days() {
        let conn = indexed_bucket_db();
        for date in ["1969-12-31", "2011-12-30", "2024-03-10", "2024-11-03"] {
            conn.execute("DELETE FROM activity_buckets", []).unwrap();
            let midnight = parse_date(date)
                .unwrap()
                .and_hms_opt(0, 0, 0)
                .unwrap()
                .and_utc()
                .timestamp_millis();
            let mut insert = conn
                .prepare("INSERT INTO activity_buckets VALUES (?1, 5000, 'App', ?2, ?3, 0, 0, 0, 0, 0, 0, 0)")
                .unwrap();
            for quarter_hour in -120..220 {
                for offset_ms in [-1, 0, 1] {
                    let ts = midnight + quarter_hour * 15 * 60 * 1000 + offset_ms;
                    let active = i64::from(quarter_hour % 2 == 0);
                    let app = if active == 0 { "idle" } else { "active" };
                    insert.execute(params![ts, app, active]).unwrap();
                }
            }

            let expected: Vec<i64> = conn
                .prepare(&format!(
                    "SELECT bucket_start FROM activity_buckets
                     WHERE {LOCAL_DAY} = ?1 ORDER BY bucket_start"
                ))
                .unwrap()
                .query_map([date], |row| row.get(0))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap();
            let range = query_buckets_in_range(&conn, date, date).unwrap();
            assert_eq!(
                range
                    .iter()
                    .map(|(_, b)| b.bucket_start)
                    .collect::<Vec<_>>(),
                expected,
                "{date}"
            );
            let (day, hourly) = query_day_buckets(&conn, date).unwrap();
            assert_eq!(
                day.iter().map(|b| b.bucket_start).collect::<Vec<_>>(),
                expected,
                "{date}"
            );
            let mut expected_hourly = [0; 24];
            let mut stmt = conn
                .prepare(&format!(
                    "SELECT CAST(strftime('%H', datetime(bucket_start/1000,'unixepoch','localtime')) AS INTEGER) AS h,
                            SUM(duration_ms) FROM activity_buckets
                     WHERE {LOCAL_DAY} = ?1 AND {ACTIVE_PREDICATE} GROUP BY h"
                ))
                .unwrap();
            for row in stmt
                .query_map([date], |row| {
                    Ok((row.get::<_, u8>(0)?, row.get::<_, i64>(1)?))
                })
                .unwrap()
            {
                let (hour, ms) = row.unwrap();
                expected_hourly[usize::from(hour)] = ms;
            }
            assert_eq!(hourly, expected_hourly, "{date}");
            assert_eq!(
                query_app_ids_in_range(&conn, date, date).unwrap(),
                day.iter().map(|b| b.app_bundle_id.clone()).collect(),
                "{date}"
            );
            let aggregate = |stats: Vec<DayStat>| {
                stats
                    .into_iter()
                    .map(|s| (s.date, s.active_ms, s.foreground_ms))
                    .collect::<Vec<_>>()
            };
            assert_eq!(
                aggregate(day_stats(&conn, date, date).unwrap()),
                aggregate(day_stats_from_buckets(&range)),
                "{date}"
            );
        }
    }

    #[test]
    fn calendar_crosses_leap_day_and_year_boundaries() {
        assert_eq!(add_days("2024-02-28", 1).unwrap(), "2024-02-29");
        assert_eq!(add_days("2024-03-01", -1).unwrap(), "2024-02-29");
        assert_eq!(week_start_of("2023-01-01").unwrap(), "2022-12-26");
        assert_eq!(dow_of("2023-01-01").unwrap(), 6);
        assert_eq!(month_start_of("2024-02-29").unwrap(), "2024-02-01");
        assert_eq!(month_end_of("2024-02-01").unwrap(), "2024-02-29");
        assert_eq!(previous_month_start_of("2024-01-31").unwrap(), "2023-12-01");
        assert!(add_days("2023-02-29", 1).is_err());
    }
}
