use crate::commands::DbPath;
use crate::db::with_connection;
use rusqlite::Connection;
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use tauri::State;

/// 范围汇总结果，替代向 WebView 传输海量 5 秒原始桶。
/// 聚合口径与前端 `src/analytics/{aggregate,intensity}.ts` 及 `patternData.ts` 严格一致。
#[derive(Debug, Clone, Serialize)]
pub struct RangeSummary {
    pub bucket_count: i64,
    pub foreground_ms: i64,
    pub active_ms: i64,
    pub has_input_available: bool,
    pub has_input_unavailable: bool,
    pub night_ms: i64,
    pub night_latest_ms: i64,
    pub days: Vec<RangeDayRollup>,
    pub apps: Vec<RangeAppRollup>,
    pub day_apps: Vec<RangeDayAppRollup>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RangeDayRollup {
    pub day: String,
    pub bucket_count: i64,
    pub foreground_ms: i64,
    pub active_ms: i64,
    pub has_input_available: bool,
    pub has_input_unavailable: bool,
    pub key_total: i64,
    pub mouse_left: i64,
    pub mouse_right: i64,
    pub mouse_middle: i64,
    pub mouse_back: i64,
    pub mouse_forward: i64,
    pub mouse_extra: i64,
    pub mouse_move_dist: i64,
    pub scroll_dist: i64,
    pub intensity_events: f64,
    pub intensity_duration_ms: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct RangeAppRollup {
    pub app_bundle_id: String,
    pub app_name: String,
    pub bucket_count: i64,
    pub foreground_ms: i64,
    pub active_ms: i64,
    pub key_total: i64,
    pub mouse_total: i64,
    pub intensity_events: f64,
    pub intensity_duration_ms: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct RangeDayAppRollup {
    pub day: String,
    pub app_bundle_id: String,
    pub app_name: String,
    pub bucket_count: i64,
    pub foreground_ms: i64,
    pub active_ms: i64,
    pub has_input_available: bool,
    pub has_input_unavailable: bool,
    pub key_total: i64,
    pub mouse_left: i64,
    pub mouse_right: i64,
    pub mouse_middle: i64,
    pub mouse_back: i64,
    pub mouse_forward: i64,
    pub mouse_extra: i64,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub mouse_extra_buttons: BTreeMap<u16, u32>,
    pub mouse_move_dist: i64,
    pub scroll_dist: i64,
    pub intensity_events: f64,
    pub intensity_duration_ms: i64,
}

/// 按 `bucket_start ASC` 流式维护区间并集总时长，等价于 `unionDurationMs`。
#[derive(Default)]
pub(crate) struct IntervalUnion {
    cur_start: Option<i64>,
    cur_end: i64,
    total: i64,
}

impl IntervalUnion {
    pub(crate) fn push(&mut self, start: i64, duration_ms: i64) {
        let end = start.saturating_add(duration_ms.max(0));
        match self.cur_start {
            None => {
                self.cur_start = Some(start);
                self.cur_end = end;
            }
            Some(cur_start) => {
                if start <= self.cur_end {
                    self.cur_end = self.cur_end.max(end);
                } else {
                    self.total += self.cur_end - cur_start;
                    self.cur_start = Some(start);
                    self.cur_end = end;
                }
            }
        }
    }

    pub(crate) fn finish(&self) -> i64 {
        match self.cur_start {
            Some(cur_start) => self.total + (self.cur_end - cur_start),
            None => self.total,
        }
    }
}

struct DayAcc {
    day: String,
    bucket_count: i64,
    foreground: IntervalUnion,
    active: IntervalUnion,
    has_input_available: bool,
    has_input_unavailable: bool,
    key_total: i64,
    mouse_left: i64,
    mouse_right: i64,
    mouse_middle: i64,
    mouse_back: i64,
    mouse_forward: i64,
    mouse_extra: i64,
    mouse_move_dist: i64,
    scroll_dist: i64,
    intensity_events: f64,
    intensity_duration_ms: i64,
}

impl DayAcc {
    fn new(day: String) -> Self {
        Self {
            day,
            bucket_count: 0,
            foreground: IntervalUnion::default(),
            active: IntervalUnion::default(),
            has_input_available: false,
            has_input_unavailable: false,
            key_total: 0,
            mouse_left: 0,
            mouse_right: 0,
            mouse_middle: 0,
            mouse_back: 0,
            mouse_forward: 0,
            mouse_extra: 0,
            mouse_move_dist: 0,
            scroll_dist: 0,
            intensity_events: 0.0,
            intensity_duration_ms: 0,
        }
    }
}

struct AppAcc {
    app_bundle_id: String,
    app_name: String,
    bucket_count: i64,
    foreground: IntervalUnion,
    active: IntervalUnion,
    key_total: i64,
    mouse_total: i64,
    intensity_events: f64,
    intensity_duration_ms: i64,
}

impl AppAcc {
    fn new(app_bundle_id: String, app_name: String) -> Self {
        Self {
            app_bundle_id,
            app_name,
            bucket_count: 0,
            foreground: IntervalUnion::default(),
            active: IntervalUnion::default(),
            key_total: 0,
            mouse_total: 0,
            intensity_events: 0.0,
            intensity_duration_ms: 0,
        }
    }
}

struct DayAppAcc {
    day_idx: usize,
    app_idx: usize,
    app_name: String,
    bucket_count: i64,
    foreground: IntervalUnion,
    active: IntervalUnion,
    has_input_available: bool,
    has_input_unavailable: bool,
    key_total: i64,
    mouse_left: i64,
    mouse_right: i64,
    mouse_middle: i64,
    mouse_back: i64,
    mouse_forward: i64,
    mouse_extra: i64,
    mouse_extra_buttons: BTreeMap<u16, u32>,
    mouse_move_dist: i64,
    scroll_dist: i64,
    intensity_events: f64,
    intensity_duration_ms: i64,
}

impl DayAppAcc {
    fn new(day_idx: usize, app_idx: usize, app_name: String) -> Self {
        Self {
            day_idx,
            app_idx,
            app_name,
            bucket_count: 0,
            foreground: IntervalUnion::default(),
            active: IntervalUnion::default(),
            has_input_available: false,
            has_input_unavailable: false,
            key_total: 0,
            mouse_left: 0,
            mouse_right: 0,
            mouse_middle: 0,
            mouse_back: 0,
            mouse_forward: 0,
            mouse_extra: 0,
            mouse_extra_buttons: BTreeMap::new(),
            mouse_move_dist: 0,
            scroll_dist: 0,
            intensity_events: 0.0,
            intensity_duration_ms: 0,
        }
    }
}

struct RunSample {
    day_idx: usize,
    app_idx: usize,
    day_app_idx: usize,
    bucket_start: i64,
    duration_ms: i64,
    key_total: i64,
    mouse_clicks: i64,
    mouse_move_dist: i64,
    scroll_dist: i64,
    long_press_count: i64,
    long_press_duration_ms: i64,
}

#[derive(Default)]
struct Aggregator {
    bucket_count: i64,
    foreground: IntervalUnion,
    active: IntervalUnion,
    has_input_available: bool,
    has_input_unavailable: bool,
    night: IntervalUnion,
    night_latest_ms: i64,
    day_index: HashMap<String, usize>,
    days: Vec<DayAcc>,
    app_index: crate::app_identity::AppIndex,
    apps: Vec<AppAcc>,
    day_app_index: HashMap<(usize, usize), usize>,
    day_apps: Vec<DayAppAcc>,
    run: Vec<RunSample>,
}

impl Aggregator {
    fn intern_day(&mut self, local_day: &str) -> usize {
        if let Some(&idx) = self.day_index.get(local_day) {
            return idx;
        }
        let idx = self.days.len();
        let owned = local_day.to_owned();
        self.days.push(DayAcc::new(owned.clone()));
        self.day_index.insert(owned, idx);
        idx
    }

    fn intern_app(&mut self, app_bundle_id: &str, app_name: &str) -> usize {
        let idx = self.app_index.intern(app_bundle_id, |id| {
            let idx = self.apps.len();
            self.apps.push(AppAcc::new(id, app_name.to_owned()));
            idx
        });
        if self.apps[idx].app_name != app_name {
            self.apps[idx].app_name.clear();
            self.apps[idx].app_name.push_str(app_name);
        }
        idx
    }

    fn intern_day_app(&mut self, day_idx: usize, app_idx: usize, app_name: &str) -> usize {
        if let Some(&idx) = self.day_app_index.get(&(day_idx, app_idx)) {
            if self.day_apps[idx].app_name != app_name {
                self.day_apps[idx].app_name.clear();
                self.day_apps[idx].app_name.push_str(app_name);
            }
            return idx;
        }
        let idx = self.day_apps.len();
        self.day_apps
            .push(DayAppAcc::new(day_idx, app_idx, app_name.to_owned()));
        self.day_app_index.insert((day_idx, app_idx), idx);
        idx
    }

    /// 倒序结算当前同应用连续段的单次跨桶长按分摊（对齐 `intensity.ts::forEachSample`）。
    fn flush_run(&mut self) {
        let mut remaining: i64 = 0;
        for s in self.run.iter().rev() {
            let held = s.long_press_duration_ms.max(0);
            if s.long_press_count == 1 {
                remaining = remaining.max(held);
            }
            let effective_held = held.max(remaining);
            if s.duration_ms > 0 {
                let seconds = s.duration_ms as f64 / 1000.0;
                let move_events = (s.mouse_move_dist.max(0) as f64 / 400.0).min(seconds * 2.0);
                let scroll_events = (s.scroll_dist.max(0) as f64 / 60.0)
                    .min((seconds * 2.0 - move_events).max(0.0));
                let hold_events = (effective_held as f64 / 1000.0).min(seconds);
                let events = s.key_total as f64
                    + s.mouse_clicks as f64
                    + move_events
                    + scroll_events
                    + hold_events;

                self.days[s.day_idx].intensity_duration_ms += s.duration_ms;
                self.days[s.day_idx].intensity_events += events;

                self.apps[s.app_idx].intensity_duration_ms += s.duration_ms;
                self.apps[s.app_idx].intensity_events += events;

                self.day_apps[s.day_app_idx].intensity_duration_ms += s.duration_ms;
                self.day_apps[s.day_app_idx].intensity_events += events;
            }
            remaining = remaining.saturating_sub(s.duration_ms.max(0)).max(0);
        }
        self.run.clear();
    }

    fn push_row(
        &mut self,
        row: &rusqlite::Row<'_>,
        localtime: &mut LocalTimeCache<'_>,
    ) -> rusqlite::Result<()> {
        let bucket_start: i64 = row.get(0)?;
        let duration_ms: i64 = row.get(1)?;
        let app_name = row_str(row, 2)?;
        let app_bundle_id = row_str(row, 3)?;
        let key_total: i64 = row.get(4)?;
        let mouse_left: i64 = row.get(5)?;
        let mouse_right: i64 = row.get(6)?;
        let mouse_middle: i64 = row.get(7)?;
        let mouse_back: i64 = row.get(8)?;
        let mouse_forward: i64 = row.get(9)?;
        let mouse_move_dist: i64 = row.get(10)?;
        let scroll_dist: i64 = row.get(11)?;
        let long_press_count: i64 = row.get(12)?;
        let long_press_duration_ms: i64 = row.get(13)?;
        let mouse_extra: i64 = row.get(14)?;
        let mouse_extra_buttons_json = row_opt_str(row, 15)?;
        let input_available: bool = row.get::<_, Option<bool>>(16)?.unwrap_or(true);

        let (day_idx, is_night) = localtime.resolve(self, bucket_start)?;
        let app_idx = self.intern_app(app_bundle_id, app_name);
        let day_app_idx = self.intern_day_app(day_idx, app_idx, app_name);

        let mouse_clicks =
            mouse_left + mouse_right + mouse_middle + mouse_back + mouse_forward + mouse_extra;
        // 活跃判定：纯鼠标位移 mouse_move_dist 故意不计。
        let is_active = key_total > 0 || mouse_clicks > 0 || scroll_dist > 0;

        self.bucket_count += 1;
        self.foreground.push(bucket_start, duration_ms);
        if is_active {
            self.active.push(bucket_start, duration_ms);
        }
        if input_available {
            self.has_input_available = true;
        } else {
            self.has_input_unavailable = true;
        }
        if is_night {
            self.night.push(bucket_start, duration_ms);
            self.night_latest_ms = self.night_latest_ms.max(bucket_start);
        }

        let day = &mut self.days[day_idx];
        day.bucket_count += 1;
        day.foreground.push(bucket_start, duration_ms);
        if is_active {
            day.active.push(bucket_start, duration_ms);
        }
        if input_available {
            day.has_input_available = true;
        } else {
            day.has_input_unavailable = true;
        }
        day.key_total += key_total;
        day.mouse_left += mouse_left;
        day.mouse_right += mouse_right;
        day.mouse_middle += mouse_middle;
        day.mouse_back += mouse_back;
        day.mouse_forward += mouse_forward;
        day.mouse_extra += mouse_extra;
        day.mouse_move_dist += mouse_move_dist;
        day.scroll_dist += scroll_dist;

        let app = &mut self.apps[app_idx];
        app.bucket_count += 1;
        app.foreground.push(bucket_start, duration_ms);
        if is_active {
            app.active.push(bucket_start, duration_ms);
        }
        app.key_total += key_total;
        app.mouse_total += mouse_clicks;

        let day_app = &mut self.day_apps[day_app_idx];
        day_app.bucket_count += 1;
        day_app.foreground.push(bucket_start, duration_ms);
        if is_active {
            day_app.active.push(bucket_start, duration_ms);
        }
        if input_available {
            day_app.has_input_available = true;
        } else {
            day_app.has_input_unavailable = true;
        }
        day_app.key_total += key_total;
        day_app.mouse_left += mouse_left;
        day_app.mouse_right += mouse_right;
        day_app.mouse_middle += mouse_middle;
        day_app.mouse_back += mouse_back;
        day_app.mouse_forward += mouse_forward;
        day_app.mouse_extra += mouse_extra;
        day_app.mouse_move_dist += mouse_move_dist;
        day_app.scroll_dist += scroll_dist;

        if let Some(json) = mouse_extra_buttons_json {
            if let Ok(buttons) = serde_json::from_str::<BTreeMap<u16, u32>>(json) {
                for (button, count) in buttons {
                    if count > 0 {
                        let entry = day_app.mouse_extra_buttons.entry(button).or_insert(0);
                        *entry = entry.saturating_add(count);
                    }
                }
            }
        }

        if let Some(prev) = self.run.last() {
            let gap = bucket_start
                .saturating_sub(prev.bucket_start)
                .saturating_sub(prev.duration_ms);
            if prev.app_idx != app_idx || gap > 1000 {
                self.flush_run();
            }
        }
        self.run.push(RunSample {
            day_idx,
            app_idx,
            day_app_idx,
            bucket_start,
            duration_ms,
            key_total,
            mouse_clicks,
            mouse_move_dist,
            scroll_dist,
            long_press_count,
            long_press_duration_ms,
        });

        Ok(())
    }

    fn finish(mut self) -> RangeSummary {
        self.flush_run();

        let mut day_apps: Vec<RangeDayAppRollup> = self
            .day_apps
            .into_iter()
            .map(|da| RangeDayAppRollup {
                day: self.days[da.day_idx].day.clone(),
                app_bundle_id: self.apps[da.app_idx].app_bundle_id.clone(),
                app_name: da.app_name,
                bucket_count: da.bucket_count,
                foreground_ms: da.foreground.finish(),
                active_ms: da.active.finish(),
                has_input_available: da.has_input_available,
                has_input_unavailable: da.has_input_unavailable,
                key_total: da.key_total,
                mouse_left: da.mouse_left,
                mouse_right: da.mouse_right,
                mouse_middle: da.mouse_middle,
                mouse_back: da.mouse_back,
                mouse_forward: da.mouse_forward,
                mouse_extra: da.mouse_extra,
                mouse_extra_buttons: da.mouse_extra_buttons,
                mouse_move_dist: da.mouse_move_dist,
                scroll_dist: da.scroll_dist,
                intensity_events: da.intensity_events,
                intensity_duration_ms: da.intensity_duration_ms,
            })
            .collect();
        day_apps.sort_by(|a, b| {
            a.day
                .cmp(&b.day)
                .then_with(|| a.app_bundle_id.cmp(&b.app_bundle_id))
        });

        let mut days: Vec<RangeDayRollup> = self
            .days
            .into_iter()
            .map(|d| RangeDayRollup {
                day: d.day,
                bucket_count: d.bucket_count,
                foreground_ms: d.foreground.finish(),
                active_ms: d.active.finish(),
                has_input_available: d.has_input_available,
                has_input_unavailable: d.has_input_unavailable,
                key_total: d.key_total,
                mouse_left: d.mouse_left,
                mouse_right: d.mouse_right,
                mouse_middle: d.mouse_middle,
                mouse_back: d.mouse_back,
                mouse_forward: d.mouse_forward,
                mouse_extra: d.mouse_extra,
                mouse_move_dist: d.mouse_move_dist,
                scroll_dist: d.scroll_dist,
                intensity_events: d.intensity_events,
                intensity_duration_ms: d.intensity_duration_ms,
            })
            .collect();
        days.sort_by(|a, b| a.day.cmp(&b.day));

        let mut apps: Vec<RangeAppRollup> = self
            .apps
            .into_iter()
            .map(|a| RangeAppRollup {
                app_bundle_id: a.app_bundle_id,
                app_name: a.app_name,
                bucket_count: a.bucket_count,
                foreground_ms: a.foreground.finish(),
                active_ms: a.active.finish(),
                key_total: a.key_total,
                mouse_total: a.mouse_total,
                intensity_events: a.intensity_events,
                intensity_duration_ms: a.intensity_duration_ms,
            })
            .collect();
        apps.sort_by(|a, b| {
            b.foreground_ms
                .cmp(&a.foreground_ms)
                .then_with(|| a.app_bundle_id.cmp(&b.app_bundle_id))
        });

        RangeSummary {
            bucket_count: self.bucket_count,
            foreground_ms: self.foreground.finish(),
            active_ms: self.active.finish(),
            has_input_available: self.has_input_available,
            has_input_unavailable: self.has_input_unavailable,
            night_ms: self.night.finish(),
            night_latest_ms: self.night_latest_ms,
            days,
            apps,
            day_apps,
        }
    }
}

fn row_str<'a>(row: &'a rusqlite::Row<'_>, idx: usize) -> rusqlite::Result<&'a str> {
    row.get_ref(idx)?.as_str().map_err(|err| {
        rusqlite::Error::FromSqlConversionFailure(idx, rusqlite::types::Type::Text, Box::new(err))
    })
}

fn row_opt_str<'a>(row: &'a rusqlite::Row<'_>, idx: usize) -> rusqlite::Result<Option<&'a str>> {
    row.get_ref(idx)?.as_str_or_null().map_err(|err| {
        rusqlite::Error::FromSqlConversionFailure(idx, rusqlite::types::Type::Text, Box::new(err))
    })
}

fn parse_2digits(hi: u8, lo: u8) -> Option<u8> {
    if hi.is_ascii_digit() && lo.is_ascii_digit() {
        Some((hi - b'0') * 10 + (lo - b'0'))
    } else {
        None
    }
}

/// 本地日期与夜间时段缓存：将 SQLite `'localtime'` 换算从每行 2 次降到每 15 分钟 1 次。
///
/// 现代时区偏移与夏令时切换均落在本地 15 分钟整刻度上（`:00`/`:15`/`:30`/`:45`），
/// 跨刻度时用 SQLite `'localtime'` 查一次 `YYYY-MM-DD HH:MM:SS` 并缓存到下一个本地 15 分钟刻度，
/// 保证与 SQLite `'localtime'` 100% 同口径（含夏令时跳变），同时省去数十万次逐行时区换算。
struct LocalTimeCache<'conn> {
    stmt: rusqlite::Statement<'conn>,
    start_sec: i64,
    end_sec: i64,
    day: String,
    day_idx: usize,
    is_night: bool,
}

impl<'conn> LocalTimeCache<'conn> {
    fn new(conn: &'conn Connection) -> rusqlite::Result<Self> {
        let stmt = conn.prepare(
            "SELECT strftime('%Y-%m-%d %H:%M:%S', ?1, 'unixepoch', 'localtime')",
        )?;
        Ok(Self {
            stmt,
            start_sec: i64::MAX,
            end_sec: i64::MIN,
            day: String::new(),
            day_idx: 0,
            is_night: false,
        })
    }

    fn resolve(
        &mut self,
        agg: &mut Aggregator,
        bucket_start: i64,
    ) -> rusqlite::Result<(usize, bool)> {
        let sec = bucket_start / 1000;
        if sec >= self.start_sec && sec < self.end_sec {
            return Ok((self.day_idx, self.is_night));
        }

        let (day, hour, rem_sec) = self.stmt.query_row([sec], |row| {
            let text = row_str(row, 0)?;
            let (date_part, time_part) = text.split_once(' ').ok_or_else(|| {
                rusqlite::Error::FromSqlConversionFailure(
                    0,
                    rusqlite::types::Type::Text,
                    format!("unexpected localtime format: {text}").into(),
                )
            })?;
            let tb = time_part.as_bytes();
            let (Some(hour), Some(min), Some(sec_of_min)) = (
                tb.get(0).zip(tb.get(1)).and_then(|(&a, &b)| parse_2digits(a, b)),
                tb.get(3).zip(tb.get(4)).and_then(|(&a, &b)| parse_2digits(a, b)),
                tb.get(6).zip(tb.get(7)).and_then(|(&a, &b)| parse_2digits(a, b)),
            ) else {
                return Err(rusqlite::Error::FromSqlConversionFailure(
                    0,
                    rusqlite::types::Type::Text,
                    format!("unexpected localtime clock: {text}").into(),
                ));
            };
            let rem_sec = (900 - (i64::from(min % 15) * 60 + i64::from(sec_of_min))).max(1);
            Ok((date_part.to_owned(), hour, rem_sec))
        })?;

        if self.day != day || self.start_sec > self.end_sec {
            self.day_idx = agg.intern_day(&day);
            self.day = day;
        }
        self.is_night = hour >= 22 || hour < 2;
        self.start_sec = sec;
        self.end_sec = sec.saturating_add(rem_sec);
        Ok((self.day_idx, self.is_night))
    }
}

pub(crate) fn query_range_summary(
    conn: &Connection,
    start_ms: i64,
    end_ms: i64,
) -> rusqlite::Result<RangeSummary> {
    let mut localtime = LocalTimeCache::new(conn)?;
    let mut stmt = conn.prepare(
        "SELECT bucket_start, duration_ms, app_name, app_bundle_id,
                key_total, mouse_left, mouse_right, mouse_middle,
                mouse_back, mouse_forward, mouse_move_dist, scroll_dist,
                long_press_count, long_press_duration_ms,
                mouse_extra, mouse_extra_buttons, input_available
         FROM activity_buckets
         WHERE bucket_start >= ?1 AND bucket_start < ?2
         ORDER BY bucket_start ASC",
    )?;

    let mut agg = Aggregator::default();
    {
        let rows = stmt.query_map([start_ms, end_ms], |row| agg.push_row(row, &mut localtime))?;
        for res in rows {
            res?;
        }
    }

    Ok(agg.finish())
}

#[tauri::command]
pub async fn get_range_summary(
    state: State<'_, DbPath>,
    start_ms: i64,
    end_ms: i64,
) -> Result<RangeSummary, String> {
    with_connection(&state.0, move |conn| {
        query_range_summary(&conn, start_ms, end_ms).map_err(|e| e.to_string())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup_db() -> Connection {
        let conn = Connection::open_in_memory().expect("open in-memory sqlite");
        conn.execute_batch(
            "CREATE TABLE activity_buckets (
                id                     INTEGER PRIMARY KEY AUTOINCREMENT,
                bucket_start           INTEGER NOT NULL,
                duration_ms            INTEGER NOT NULL,
                app_name               TEXT NOT NULL,
                app_bundle_id          TEXT NOT NULL,
                key_total              INTEGER NOT NULL,
                mouse_left             INTEGER NOT NULL,
                mouse_right            INTEGER NOT NULL,
                mouse_middle           INTEGER NOT NULL,
                mouse_back             INTEGER NOT NULL DEFAULT 0,
                mouse_forward          INTEGER NOT NULL DEFAULT 0,
                mouse_extra            INTEGER NOT NULL DEFAULT 0,
                mouse_extra_buttons    TEXT,
                input_available        INTEGER NOT NULL DEFAULT 1,
                mouse_move_dist        INTEGER NOT NULL,
                scroll_dist            INTEGER NOT NULL,
                long_press_count       INTEGER NOT NULL DEFAULT 0,
                long_press_duration_ms INTEGER NOT NULL DEFAULT 0,
                source                 TEXT NOT NULL DEFAULT 'snoop',
                imported_period        TEXT
            );",
        )
        .expect("create activity_buckets");
        conn
    }

    /// 把本地墙钟时间字符串（`YYYY-MM-DD HH:MM:SS`）转换成 UTC ms，使测试与宿主机时区无关。
    fn local_ms(conn: &Connection, local_dt: &str) -> i64 {
        conn.query_row(
            "SELECT CAST(strftime('%s', ?1, 'utc') AS INTEGER) * 1000",
            [local_dt],
            |row| row.get(0),
        )
        .expect("convert local datetime to utc ms")
    }

    struct TestBucket<'a> {
        bucket_start: i64,
        duration_ms: i64,
        app_name: &'a str,
        app_bundle_id: &'a str,
        key_total: i64,
        mouse_left: i64,
        mouse_right: i64,
        mouse_middle: i64,
        mouse_back: i64,
        mouse_forward: i64,
        mouse_extra: i64,
        mouse_extra_buttons: Option<&'a str>,
        input_available: bool,
        mouse_move_dist: i64,
        scroll_dist: i64,
        long_press_count: i64,
        long_press_duration_ms: i64,
    }

    impl<'a> TestBucket<'a> {
        fn new(bucket_start: i64, duration_ms: i64, app_bundle_id: &'a str, app_name: &'a str) -> Self {
            Self {
                bucket_start,
                duration_ms,
                app_name,
                app_bundle_id,
                key_total: 0,
                mouse_left: 0,
                mouse_right: 0,
                mouse_middle: 0,
                mouse_back: 0,
                mouse_forward: 0,
                mouse_extra: 0,
                mouse_extra_buttons: None,
                input_available: true,
                mouse_move_dist: 0,
                scroll_dist: 0,
                long_press_count: 0,
                long_press_duration_ms: 0,
            }
        }
    }

    fn insert_bucket(conn: &Connection, b: &TestBucket<'_>) {
        conn.execute(
            "INSERT INTO activity_buckets (
                bucket_start, duration_ms, app_name, app_bundle_id,
                key_total, mouse_left, mouse_right, mouse_middle,
                mouse_back, mouse_forward, mouse_extra, mouse_extra_buttons,
                input_available, mouse_move_dist, scroll_dist,
                long_press_count, long_press_duration_ms
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
            rusqlite::params![
                b.bucket_start,
                b.duration_ms,
                b.app_name,
                b.app_bundle_id,
                b.key_total,
                b.mouse_left,
                b.mouse_right,
                b.mouse_middle,
                b.mouse_back,
                b.mouse_forward,
                b.mouse_extra,
                b.mouse_extra_buttons,
                b.input_available,
                b.mouse_move_dist,
                b.scroll_dist,
                b.long_press_count,
                b.long_press_duration_ms,
            ],
        )
        .expect("insert bucket");
    }

    fn assert_approx(actual: f64, expected: f64) {
        assert!(
            (actual - expected).abs() < 1e-9,
            "expected {expected}, got {actual}"
        );
    }

    #[test]
    fn empty_range_and_half_open_bounds() {
        let conn = setup_db();
        let start = local_ms(&conn, "2026-04-01 00:00:00");
        let end = local_ms(&conn, "2026-04-02 00:00:00");

        // 范围外（start 前 1ms，以及恰好等于 end）的桶都不应计入 [start, end)
        insert_bucket(&conn, &TestBucket::new(start - 1, 5000, "com.a", "A"));
        insert_bucket(&conn, &TestBucket::new(end, 5000, "com.a", "A"));

        let s = query_range_summary(&conn, start, end).unwrap();
        assert_eq!(s.bucket_count, 0);
        assert_eq!(s.foreground_ms, 0);
        assert_eq!(s.active_ms, 0);
        assert!(!s.has_input_available);
        assert!(!s.has_input_unavailable);
        assert_eq!(s.night_ms, 0);
        assert_eq!(s.night_latest_ms, 0);
        assert!(s.days.is_empty());
        assert!(s.apps.is_empty());
        assert!(s.day_apps.is_empty());
    }

    #[test]
    fn versioned_paths_share_totals_without_merging_an_unrelated_namesake() {
        let conn = setup_db();
        let t0 = local_ms(&conn, "2026-04-01 10:00:00");
        let old = r"C:\WindowsApps\OpenAI.Codex_1.0.0.0_x64__2p2nqsd0c76g0\app\ChatGPT.exe";
        let new = old.replace("1.0.0.0", "2.0.0.0");
        let mut a = TestBucket::new(t0, 5000, old, "Codex");
        a.key_total = 8;
        let mut b = TestBucket::new(t0 + 5000, 3000, &new, "Codex");
        b.mouse_left = 2;
        let other = TestBucket::new(t0 + 8000, 2000, r"D:\Tools\ChatGPT.exe", "Codex");
        for bucket in [&a, &b, &other] {
            insert_bucket(&conn, bucket);
        }
        let summary = query_range_summary(&conn, t0, t0 + 10_000).unwrap();
        assert_eq!(summary.apps.len(), 2);
        assert_eq!(summary.day_apps.len(), 2);
        let codex = &summary.apps[0];
        assert_eq!(codex.app_bundle_id, crate::app_identity::canonical_id(old));
        assert_eq!(codex.bucket_count, 2);
        assert_eq!((codex.foreground_ms, codex.active_ms), (8000, 8000));
        assert_eq!((codex.key_total, codex.mouse_total), (8, 2));
    }

    #[test]
    fn overlapping_intervals_union_duration() {
        let conn = setup_db();
        let t0 = local_ms(&conn, "2026-04-01 10:00:00");

        // [0, 5000) active, [3000, 8000) inactive -> global fg union = 8000, active = 5000
        // [4000, 6000) contained active -> global active still [0, 6000) = 6000
        // [12000, 15000) disjoint active -> global fg = 11000, active = 9000
        let mut b1 = TestBucket::new(t0, 5000, "com.a", "AppA");
        b1.key_total = 1;
        let b2 = TestBucket::new(t0 + 3000, 5000, "com.b", "AppB");
        let mut b3 = TestBucket::new(t0 + 4000, 2000, "com.a", "AppA");
        b3.mouse_left = 1;
        let mut b4 = TestBucket::new(t0 + 12000, 3000, "com.b", "AppB");
        b4.scroll_dist = 10;

        for b in [&b1, &b2, &b3, &b4] {
            insert_bucket(&conn, b);
        }

        let s = query_range_summary(&conn, t0 - 1000, t0 + 60_000).unwrap();
        assert_eq!(s.bucket_count, 4);
        assert_eq!(s.foreground_ms, 11_000);
        assert_eq!(s.active_ms, 9_000);

        assert_eq!(s.days.len(), 1);
        assert_eq!(s.days[0].foreground_ms, 11_000);
        assert_eq!(s.days[0].active_ms, 9_000);

        // AppB: [3000, 8000) U [12000, 15000) = 8000ms fg, 3000ms active
        // AppA: [0, 5000) U [4000, 6000) = 6000ms fg, 6000ms active
        assert_eq!(s.apps.len(), 2);
        assert_eq!(s.apps[0].app_bundle_id, "com.b");
        assert_eq!(s.apps[0].foreground_ms, 8_000);
        assert_eq!(s.apps[0].active_ms, 3_000);
        assert_eq!(s.apps[1].app_bundle_id, "com.a");
        assert_eq!(s.apps[1].foreground_ms, 6_000);
        assert_eq!(s.apps[1].active_ms, 6_000);
    }

    #[test]
    fn is_active_excludes_pure_mouse_move_and_includes_keys_clicks_scroll() {
        let conn = setup_db();
        let t0 = local_ms(&conn, "2026-04-01 11:00:00");

        // 仅 mouse_move_dist -> 不活跃
        let mut move_only = TestBucket::new(t0, 5000, "com.a", "A");
        move_only.mouse_move_dist = 9999;

        // 分别用 key / back / forward / extra / scroll 触发活跃
        let mut key_b = TestBucket::new(t0 + 10_000, 5000, "com.a", "A");
        key_b.key_total = 1;
        let mut back_b = TestBucket::new(t0 + 20_000, 5000, "com.a", "A");
        back_b.mouse_back = 1;
        let mut fwd_b = TestBucket::new(t0 + 30_000, 5000, "com.a", "A");
        fwd_b.mouse_forward = 1;
        let mut extra_b = TestBucket::new(t0 + 40_000, 5000, "com.a", "A");
        extra_b.mouse_extra = 1;
        let mut scroll_b = TestBucket::new(t0 + 50_000, 5000, "com.a", "A");
        scroll_b.scroll_dist = 1;

        for b in [&move_only, &key_b, &back_b, &fwd_b, &extra_b, &scroll_b] {
            insert_bucket(&conn, b);
        }

        let s = query_range_summary(&conn, t0, t0 + 60_000).unwrap();
        assert_eq!(s.foreground_ms, 30_000);
        assert_eq!(s.active_ms, 25_000);
        assert_eq!(s.apps[0].mouse_total, 3);
        assert_eq!(s.days[0].mouse_move_dist, 9999);
        assert_eq!(s.days[0].scroll_dist, 1);
    }

    #[test]
    fn mouse_extra_and_buttons_merge_and_skip_empty_serialization() {
        let conn = setup_db();
        let t0 = local_ms(&conn, "2026-04-01 12:00:00");

        let mut b1 = TestBucket::new(t0, 5000, "com.a", "A");
        b1.mouse_extra = 3;
        b1.mouse_extra_buttons = Some(r#"{"6":2,"7":1}"#);

        let mut b2 = TestBucket::new(t0 + 5000, 5000, "com.a", "A");
        b2.mouse_extra = 4;
        b2.mouse_extra_buttons = Some(r#"{"6":3,"8":1}"#);

        let mut b3 = TestBucket::new(t0 + 10_000, 5000, "com.a", "A");
        b3.mouse_extra_buttons = Some("not-valid-json");

        let b4 = TestBucket::new(t0 + 15_000, 5000, "com.b", "B");

        for b in [&b1, &b2, &b3, &b4] {
            insert_bucket(&conn, b);
        }

        let s = query_range_summary(&conn, t0, t0 + 30_000).unwrap();
        assert_eq!(s.days[0].mouse_extra, 7);
        assert_eq!(s.day_apps.len(), 2);

        let app_a = &s.day_apps[0];
        assert_eq!(app_a.app_bundle_id, "com.a");
        assert_eq!(app_a.mouse_extra, 7);
        assert_eq!(app_a.mouse_extra_buttons.get(&6), Some(&5));
        assert_eq!(app_a.mouse_extra_buttons.get(&7), Some(&1));
        assert_eq!(app_a.mouse_extra_buttons.get(&8), Some(&1));

        let app_b = &s.day_apps[1];
        assert_eq!(app_b.app_bundle_id, "com.b");
        assert!(app_b.mouse_extra_buttons.is_empty());

        let json_b = serde_json::to_value(app_b).unwrap();
        assert!(json_b.get("mouse_extra_buttons").is_none());
        let json_a = serde_json::to_value(app_a).unwrap();
        assert_eq!(json_a["mouse_extra_buttons"]["6"], 5);
    }

    #[test]
    fn input_available_complete_partial_none() {
        let conn = setup_db();
        let d1 = local_ms(&conn, "2026-04-01 09:00:00");
        let d2 = local_ms(&conn, "2026-04-02 09:00:00");
        let d3 = local_ms(&conn, "2026-04-03 09:00:00");

        // Day 1: complete (all true)
        let mut b1 = TestBucket::new(d1, 5000, "com.a", "A");
        b1.input_available = true;
        // Day 2: partial (true + false)
        let mut b2a = TestBucket::new(d2, 5000, "com.a", "A");
        b2a.input_available = true;
        let mut b2b = TestBucket::new(d2 + 5000, 5000, "com.a", "A");
        b2b.input_available = false;
        // Day 3: none (all false)
        let mut b3 = TestBucket::new(d3, 5000, "com.a", "A");
        b3.input_available = false;

        for b in [&b1, &b2a, &b2b, &b3] {
            insert_bucket(&conn, b);
        }

        let s = query_range_summary(&conn, d1, d3 + 60_000).unwrap();
        assert!(s.has_input_available);
        assert!(s.has_input_unavailable);

        assert_eq!(s.days.len(), 3);
        assert!(s.days[0].has_input_available && !s.days[0].has_input_unavailable);
        assert!(s.days[1].has_input_available && s.days[1].has_input_unavailable);
        assert!(!s.days[2].has_input_available && s.days[2].has_input_unavailable);

        assert_eq!(s.day_apps.len(), 3);
        assert!(s.day_apps[0].has_input_available && !s.day_apps[0].has_input_unavailable);
        assert!(s.day_apps[1].has_input_available && s.day_apps[1].has_input_unavailable);
        assert!(!s.day_apps[2].has_input_available && s.day_apps[2].has_input_unavailable);
    }

    #[test]
    fn long_press_carry_over_and_run_breaks() {
        let conn = setup_db();
        let t0 = local_ms(&conn, "2026-04-01 14:00:00");

        // 连续段 1（com.a）：3 个 5s 桶，中间间隔分别为 0ms 和 1000ms（<=1000 允许向前分摊）
        // 第 3 桶结算单次 12000ms 长按 -> 倒推分摊：b2=5s, b1=5s, b0=2s -> hold_events 合计 12.0
        let mut b0 = TestBucket::new(t0, 5000, "com.a", "A");
        b0.mouse_move_dist = 6000; // 6000/400 = 15, capped at seconds*2 = 10
        b0.scroll_dist = 300; // remaining cap = 10 - 10 = 0
        let mut b1 = TestBucket::new(t0 + 5000, 5000, "com.a", "A");
        b1.mouse_move_dist = 800; // 800/400 = 2.0
        b1.scroll_dist = 600; // 600/60 = 10, capped at 10 - 2 = 8.0
        let mut b2 = TestBucket::new(t0 + 11_000, 5000, "com.a", "A"); // gap = 1000ms <= 1000
        b2.key_total = 4;
        b2.long_press_count = 1;
        b2.long_press_duration_ms = 12_000;

        // 间隔 1001ms（>1000 打断分摊）的 com.a 桶，再紧接一个 10s 单次长按桶：
        // 长按只分摊到 b4 自己（5.0）和 b3（5.0），不能穿过 1001ms 间隔影响 b2
        let b3 = TestBucket::new(t0 + 17_001, 5000, "com.a", "A"); // gap from b2 = 1001ms
        let mut b4 = TestBucket::new(t0 + 22_001, 5000, "com.a", "A");
        b4.long_press_count = 1;
        b4.long_press_duration_ms = 15_000; // b4 gets 5s, b3 gets 5s, remaining 5s stops at 1001ms gap

        // 切应用打断分摊：com.b 紧贴 b4，单次长按 12s 只给 com.b 自己（5.0），不能回流到 com.a
        let mut b5 = TestBucket::new(t0 + 27_001, 5000, "com.b", "B");
        b5.long_press_count = 1;
        b5.long_press_duration_ms = 12_000;

        // 多键同时松开（long_press_count == 2）：不向前分摊，仅当前桶生效（5.0）
        let b6 = TestBucket::new(t0 + 40_000, 5000, "com.c", "C");
        let mut b7 = TestBucket::new(t0 + 45_000, 5000, "com.c", "C");
        b7.long_press_count = 2;
        b7.long_press_duration_ms = 12_000;

        // duration_ms == 0 的桶不计入 intensity_duration_ms 和 intensity_events
        let mut zero_b = TestBucket::new(t0 + 50_000, 0, "com.c", "C");
        zero_b.key_total = 99;

        for b in [&b0, &b1, &b2, &b3, &b4, &b5, &b6, &b7, &zero_b] {
            insert_bucket(&conn, b);
        }

        let s = query_range_summary(&conn, t0, t0 + 60_000).unwrap();

        let app_a = s.apps.iter().find(|a| a.app_bundle_id == "com.a").unwrap();
        // b0: move 10 + scroll 0 + hold 2 = 12
        // b1: move 2 + scroll 8 + hold 5 = 15
        // b2: key 4 + hold 5 = 9
        // b3: hold 5 = 5
        // b4: hold 5 = 5
        // total for com.a = 46.0, duration = 25000
        assert_eq!(app_a.intensity_duration_ms, 25_000);
        assert_approx(app_a.intensity_events, 46.0);

        let app_b = s.apps.iter().find(|a| a.app_bundle_id == "com.b").unwrap();
        assert_eq!(app_b.intensity_duration_ms, 5_000);
        assert_approx(app_b.intensity_events, 5.0);

        let app_c = s.apps.iter().find(|a| a.app_bundle_id == "com.c").unwrap();
        assert_eq!(app_c.intensity_duration_ms, 10_000);
        assert_approx(app_c.intensity_events, 5.0);

        assert_eq!(s.days[0].intensity_duration_ms, 40_000);
        assert_approx(s.days[0].intensity_events, 56.0);
    }

    #[test]
    fn night_ms_and_night_latest_ms() {
        let conn = setup_db();
        let range_start = local_ms(&conn, "2026-04-01 00:00:00");
        let range_end = local_ms(&conn, "2026-04-03 00:00:00");

        let t_2159 = local_ms(&conn, "2026-04-01 21:59:55"); // hour 21 -> not night
        let t_2200 = local_ms(&conn, "2026-04-01 22:00:00"); // hour 22 -> night
        let t_2200_overlap = t_2200 + 3000;                  // overlaps with t_2200
        let t_2359 = local_ms(&conn, "2026-04-01 23:59:50"); // hour 23 -> night
        let t_0015 = local_ms(&conn, "2026-04-02 00:15:00"); // hour 0  -> night
        let t_0159 = local_ms(&conn, "2026-04-02 01:59:55"); // hour 1  -> night (latest)
        let t_0200 = local_ms(&conn, "2026-04-02 02:00:00"); // hour 2  -> not night

        for ts in [t_2159, t_2200, t_2200_overlap, t_2359, t_0015, t_0159, t_0200] {
            insert_bucket(&conn, &TestBucket::new(ts, 5000, "com.a", "A"));
        }

        let s = query_range_summary(&conn, range_start, range_end).unwrap();
        // Night union: [22:00:00, 22:00:08) = 8000ms + 23:59:50 (5000ms) + 00:15:00 (5000ms) + 01:59:55 (5000ms) = 23000ms
        assert_eq!(s.night_ms, 23_000);
        assert_eq!(s.night_latest_ms, t_0159);
    }

    #[test]
    fn multi_day_multi_app_ordering_and_latest_app_name() {
        let conn = setup_db();
        let d1_t1 = local_ms(&conn, "2026-04-01 10:00:00");
        let d1_t2 = local_ms(&conn, "2026-04-01 10:05:00");
        let d2_t1 = local_ms(&conn, "2026-04-02 10:00:00");
        let d2_t2 = local_ms(&conn, "2026-04-02 10:05:00");

        // 故意乱序插入，验证 SQL 排序后聚合顺序和最新 app_name
        let mut b_d2_b = TestBucket::new(d2_t2, 10_000, "com.z", "Z Latest");
        b_d2_b.key_total = 5;
        let mut b_d1_a = TestBucket::new(d1_t1, 4_000, "com.a", "A Old");
        b_d1_a.mouse_left = 2;
        let b_d1_z = TestBucket::new(d1_t2, 6_000, "com.z", "Z Old");
        let mut b_d2_a = TestBucket::new(d2_t1, 3_000, "com.a", "A New");
        b_d2_a.mouse_right = 1;

        for b in [&b_d2_b, &b_d1_a, &b_d1_z, &b_d2_a] {
            insert_bucket(&conn, b);
        }

        let s = query_range_summary(&conn, d1_t1 - 1000, d2_t2 + 60_000).unwrap();

        // days 按 day ASC
        assert_eq!(s.days.len(), 2);
        assert_eq!(s.days[0].day, "2026-04-01");
        assert_eq!(s.days[0].foreground_ms, 10_000);
        assert_eq!(s.days[1].day, "2026-04-02");
        assert_eq!(s.days[1].foreground_ms, 13_000);

        // apps 按 foreground_ms DESC，并取最新 app_name
        assert_eq!(s.apps.len(), 2);
        assert_eq!(s.apps[0].app_bundle_id, "com.z");
        assert_eq!(s.apps[0].app_name, "Z Latest");
        assert_eq!(s.apps[0].foreground_ms, 16_000);
        assert_eq!(s.apps[0].key_total, 5);
        assert_eq!(s.apps[1].app_bundle_id, "com.a");
        assert_eq!(s.apps[1].app_name, "A New");
        assert_eq!(s.apps[1].foreground_ms, 7_000);
        assert_eq!(s.apps[1].mouse_total, 3);

        // day_apps 按 (day ASC, app_bundle_id ASC)
        let keys: Vec<(&str, &str, &str)> = s
            .day_apps
            .iter()
            .map(|r| (r.day.as_str(), r.app_bundle_id.as_str(), r.app_name.as_str()))
            .collect();
        assert_eq!(
            keys,
            vec![
                ("2026-04-01", "com.a", "A Old"),
                ("2026-04-01", "com.z", "Z Old"),
                ("2026-04-02", "com.a", "A New"),
                ("2026-04-02", "com.z", "Z Latest"),
            ]
        );
    }

    #[test]
    fn input_available_null_defaults_true_and_cross_midnight_overlap() {
        let conn = Connection::open_in_memory().expect("open in-memory sqlite");
        // 允许 input_available 为 NULL，验证兼容旧/手工建表场景
        conn.execute_batch(
            "CREATE TABLE activity_buckets (
                id                     INTEGER PRIMARY KEY AUTOINCREMENT,
                bucket_start           INTEGER NOT NULL,
                duration_ms            INTEGER NOT NULL,
                app_name               TEXT NOT NULL,
                app_bundle_id          TEXT NOT NULL,
                key_total              INTEGER NOT NULL,
                mouse_left             INTEGER NOT NULL,
                mouse_right            INTEGER NOT NULL,
                mouse_middle           INTEGER NOT NULL,
                mouse_back             INTEGER NOT NULL DEFAULT 0,
                mouse_forward          INTEGER NOT NULL DEFAULT 0,
                mouse_extra            INTEGER NOT NULL DEFAULT 0,
                mouse_extra_buttons    TEXT,
                input_available        INTEGER,
                mouse_move_dist        INTEGER NOT NULL,
                scroll_dist            INTEGER NOT NULL,
                long_press_count       INTEGER NOT NULL DEFAULT 0,
                long_press_duration_ms INTEGER NOT NULL DEFAULT 0
            );",
        )
        .expect("create nullable activity_buckets");

        let t1 = local_ms(&conn, "2026-04-01 23:59:58");
        let t2 = local_ms(&conn, "2026-04-02 00:00:00");
        // t1 [23:59:58, 00:00:03) 与 t2 [00:00:00, 00:00:05) 跨午夜重叠：全局并集 = 7000ms，按各自起始日分别为 5000ms / 5000ms
        conn.execute(
            "INSERT INTO activity_buckets (
                bucket_start, duration_ms, app_name, app_bundle_id,
                key_total, mouse_left, mouse_right, mouse_middle,
                input_available, mouse_move_dist, scroll_dist
            ) VALUES (?1, 5000, 'A', 'com.a', 2, 0, 0, 0, NULL, 0, 0)",
            [t1],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO activity_buckets (
                bucket_start, duration_ms, app_name, app_bundle_id,
                key_total, mouse_left, mouse_right, mouse_middle,
                input_available, mouse_move_dist, scroll_dist
            ) VALUES (?1, 5000, 'A', 'com.a', 1, 0, 0, 0, 0, 0, 0)",
            [t2],
        )
        .unwrap();

        let s = query_range_summary(&conn, t1 - 10_000, t2 + 10_000).unwrap();
        assert_eq!(s.foreground_ms, 7_000);
        assert_eq!(s.active_ms, 7_000);
        assert!(s.has_input_available);
        assert!(s.has_input_unavailable);
        assert_eq!(s.days.len(), 2);
        assert_eq!(s.days[0].foreground_ms, 5_000);
        assert!(s.days[0].has_input_available && !s.days[0].has_input_unavailable);
        assert_eq!(s.days[1].foreground_ms, 5_000);
        assert!(!s.days[1].has_input_available && s.days[1].has_input_unavailable);
        assert_eq!(s.apps[0].foreground_ms, 7_000);
    }

    #[test]
    fn localtime_cache_matches_sqlite_across_boundaries() {
        let conn = setup_db();
        let mut cache = LocalTimeCache::new(&conn).unwrap();
        let mut agg = Aggregator::default();
        let mut direct = conn
            .prepare(
                "SELECT date(?1 / 1000, 'unixepoch', 'localtime'),
                        CAST(strftime('%H', ?1 / 1000, 'unixepoch', 'localtime') AS INTEGER)",
            )
            .unwrap();

        let base = local_ms(&conn, "2026-03-08 00:00:00");
        // 覆盖 48 小时内所有 15 分钟刻度前后 1 秒、整点边界及 22:00 / 02:00 深夜边界。
        let mut timestamps = Vec::new();
        for slot in 0..(48 * 4) {
            let edge = base + slot * 900_000;
            for delta in [-1_000_i64, -500, 0, 500, 1_000, 300_000] {
                timestamps.push(edge + delta);
            }
        }
        timestamps.sort_unstable();
        timestamps.dedup();

        for ts in timestamps {
            let (day_idx, is_night) = cache.resolve(&mut agg, ts).unwrap();
            let (expected_day, expected_hour): (String, i32) = direct
                .query_row([ts], |r| Ok((r.get(0)?, r.get(1)?)))
                .unwrap();
            assert_eq!(agg.days[day_idx].day, expected_day, "day mismatch at ts={ts}");
            assert_eq!(
                is_night,
                expected_hour >= 22 || expected_hour < 2,
                "night mismatch at ts={ts} (hour={expected_hour})"
            );
        }
    }
}
