//! 年报按固定自然日窗口聚合，应用分类在生成时冻结。

use std::collections::HashMap;
use std::io;

use chrono::{Datelike, NaiveDate, TimeDelta};
use rusqlite::{params, Connection, Result};
use serde::{Deserialize, Serialize};

use super::annual_input::{self, AnnualKeyboard, AnnualMouse};
use super::annual_moments::{summarize_moments, Fragments, Night};
use super::common::{self, AppRank, CategoryShare, DayStat, RawBucket, LOCAL_DAY};
use crate::app_classify::{catalog, store::Resolver, ID_OTHER, ID_UNCATEGORIZED};

pub const SNOOP_DEBUT_YEAR: i32 = 2026;
pub const MIN_ANNUAL_ACTIVE_DAYS: u32 = 14;
const DAY_MS: i64 = 86_400_000;

#[derive(Serialize, Deserialize)]
pub struct AnnualReport {
    pub version: u32,
    pub year: i32,
    pub window: AnnualWindow,
    pub first_year_together: bool,
    pub snoop_debut_year: bool,
    pub first: Option<First>,
    pub last_date: Option<String>,
    pub days_before_first: u32,
    pub span_days: u32,
    pub recorded_days: u32,
    pub active_days: u32,
    pub missing_days: u32,
    pub longest_streak: Option<Streak>,
    pub daily: Vec<DayStat>,
    pub totals: Totals,
    pub base_apps: Vec<AppYear>,
    pub hero_apps: Vec<AppYear>,
    pub top_apps: Vec<AppRank>,
    pub categories: Vec<CategoryShare>,
    pub months: Vec<Month>,
    pub peak_day: Option<PeakDay>,
    pub night: Night,
    pub keyboard: AnnualKeyboard,
    pub mouse: AnnualMouse,
    pub fragments: Fragments,
    pub directions: Directions,
}

#[derive(Serialize, Deserialize)]
pub struct AnnualWindow {
    pub start_date: String,
    pub end_date: String,
}

pub fn window_of(year: i32) -> Result<(NaiveDate, NaiveDate)> {
    if !(1..=9999).contains(&year) {
        return Err(rusqlite::Error::ToSqlConversionFailure(Box::new(
            io::Error::new(io::ErrorKind::InvalidInput, "无效的年报年份"),
        )));
    }
    // 本地统计窗口与北京时间解锁共用同一个截止日期。
    Ok((
        NaiveDate::from_ymd_opt(year, 1, 1).unwrap(),
        NaiveDate::from_ymd_opt(year, 12, 25).unwrap(),
    ))
}

#[derive(Clone, Serialize, Deserialize)]
pub struct AppRef {
    pub name: String,
    pub bundle_id: String,
    pub category_id: String,
    pub category_name: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct AppYear {
    #[serde(flatten)]
    pub app: AppRef,
    pub active_ms: i64,
    pub foreground_ms: i64,
    pub days: u32,
    pub keys: i64,
    pub clicks: i64,
    pub is_base: bool,
}

#[derive(Serialize, Deserialize)]
pub struct First {
    pub date: String,
    pub time: String,
    pub app: AppRef,
}

#[derive(Serialize, Deserialize)]
pub struct Streak {
    pub days: u32,
    pub start: String,
    pub end: String,
}

#[derive(Serialize, Deserialize)]
pub struct Totals {
    pub foreground_ms: i64,
    pub active_ms: i64,
    pub distinct_apps: usize,
}

#[derive(Serialize, Deserialize)]
pub struct Month {
    pub month: u32,
    pub active_ms: i64,
    pub active_days: u32,
    pub is_peak: bool,
    pub heroes: Vec<MonthApp>,
}

#[derive(Serialize, Deserialize)]
pub struct MonthApp {
    #[serde(flatten)]
    pub app: AppRef,
    pub active_ms: i64,
    pub days: u32,
}

#[derive(Serialize, Deserialize)]
pub struct PeakDay {
    pub date: String,
    pub active_ms: i64,
    pub foreground_ms: i64,
    pub hourly_active_ms: [i64; 24],
    pub top_app: PeakApp,
    pub next_day: Option<NextDay>,
}

#[derive(Serialize, Deserialize)]
pub struct PeakApp {
    #[serde(flatten)]
    pub app: AppRef,
    pub active_ms: i64,
}

#[derive(Serialize, Deserialize)]
pub struct NextDay {
    pub date: String,
    pub active_ms: i64,
}

#[derive(Serialize, Deserialize)]
pub struct Directions {
    pub chronotype: String,
    pub rhythm: String,
    pub domain: String,
    pub next_day: String,
    pub zero_absence: bool,
    pub has_dedup_gap: bool,
    pub has_late_nights: bool,
}

pub(super) struct Bucket {
    pub start_ms: i64,
    pub duration_ms: i64,
    pub local_day: usize,
    pub local_ms: i64,
    pub app: usize,
    pub active: bool,
}

struct AppTotals {
    id: String,
    name: String,
    foreground_ms: i64,
    active_ms: i64,
    days: u32,
    keys: i64,
    clicks: i64,
    has_active: bool,
}

#[derive(Default)]
struct DayApp {
    active_ms: i64,
    has_active: bool,
}

#[derive(Default)]
struct Day {
    foreground_ms: i64,
    active_ms: i64,
    has_active: bool,
    hourly: [i64; 24],
    apps: HashMap<usize, DayApp>,
}

struct Activity {
    buckets: Vec<Bucket>,
    days: Vec<Day>,
    apps: Vec<AppTotals>,
    first_app_name: Option<String>,
    mouse: AnnualMouse,
    long_press_count: i64,
    long_press_ms: i64,
}

impl Activity {
    fn record_app_day(&mut self, (day, app, subtotal): (usize, usize, DayApp)) {
        let day_app = self.days[day].apps.entry(app).or_insert_with(|| {
            self.apps[app].days += 1;
            DayApp::default()
        });
        day_app.active_ms += subtotal.active_ms;
        day_app.has_active |= subtotal.has_active;
    }
}

fn read_activity(
    conn: &Connection,
    start: NaiveDate,
    day_count: usize,
    bounds: (i64, i64),
) -> Result<Activity> {
    // 与 LOCAL_DAY 同用 SQLite localtime。把本地墙钟编码成整数，避免逐桶分配和解析日期。
    let sql =
        "SELECT bucket_start, duration_ms, unixepoch(bucket_start/1000, 'unixepoch', 'localtime'),
                app_bundle_id, app_name, key_total,
                mouse_left, mouse_right, mouse_middle, mouse_back, mouse_forward,
                mouse_move_dist, scroll_dist, long_press_count, long_press_duration_ms
         FROM activity_buckets WHERE bucket_start >= ?1 AND bucket_start < ?2
         ORDER BY bucket_start, id";
    let mut stmt = conn.prepare(sql)?;
    let mut rows = stmt.query(params![bounds.0, bounds.1])?;
    let start_day = start.and_hms_opt(0, 0, 0).unwrap().and_utc().timestamp() / 86_400;
    let mut activity = Activity {
        buckets: Vec::new(),
        days: (0..day_count).map(|_| Day::default()).collect(),
        apps: Vec::new(),
        first_app_name: None,
        mouse: AnnualMouse::default(),
        long_press_count: 0,
        long_press_ms: 0,
    };
    let mut app_ids: HashMap<Vec<u8>, usize> = HashMap::new();
    // 同个前台应用通常连续产出大量桶。换应用或跨自然日后再合并这批桶。
    let mut current: Option<(usize, usize, DayApp)> = None;

    while let Some(row) = rows.next()? {
        let local_s: i64 = row.get(2)?;
        let local_day = (local_s.div_euclid(86_400) - start_day) as usize;
        if local_day >= day_count {
            continue;
        }
        let start_ms: i64 = row.get(0)?;
        let local_ms = local_s.rem_euclid(86_400) * 1000 + start_ms.rem_euclid(1000);
        let duration_ms: i64 = row.get(1)?;
        let id = row.get_ref(3)?.as_bytes().map_err(|e| {
            rusqlite::Error::FromSqlConversionFailure(3, rusqlite::types::Type::Text, Box::new(e))
        })?;
        let app = match current
            .as_ref()
            .map(|&(_, app, _)| app)
            .filter(|&i| activity.apps[i].id.as_bytes() == id)
            .or_else(|| app_ids.get(id).copied())
        {
            Some(index) => index,
            None => {
                let index = activity.apps.len();
                app_ids.insert(id.to_vec(), index);
                activity.apps.push(AppTotals {
                    id: row.get(3)?,
                    name: row.get(4)?,
                    foreground_ms: 0,
                    active_ms: 0,
                    days: 0,
                    keys: 0,
                    clicks: 0,
                    has_active: false,
                });
                index
            }
        };
        if current
            .as_ref()
            .is_none_or(|(day, index, _)| (*day, *index) != (local_day, app))
        {
            if let Some(previous) = current.replace((local_day, app, DayApp::default())) {
                activity.record_app_day(previous);
            }
        }
        if activity.buckets.is_empty() {
            activity.first_app_name = Some(activity.apps[app].name.clone());
        }
        let keys = row.get(5)?;
        let buttons: [i64; 5] = [
            row.get(6)?,
            row.get(7)?,
            row.get(8)?,
            row.get(9)?,
            row.get(10)?,
        ];
        let scroll = row.get(12)?;
        let active = RawBucket::has_input(keys, buttons, scroll);
        let app_totals = &mut activity.apps[app];
        app_totals.foreground_ms += duration_ms;
        app_totals.keys += keys;
        let [left, right, middle, back, forward] = buttons;
        app_totals.clicks += left + right + middle + back + forward;
        let day = &mut activity.days[local_day];
        day.foreground_ms += duration_ms;
        if active {
            let name = row.get_ref(4)?.as_bytes().map_err(|e| {
                rusqlite::Error::FromSqlConversionFailure(
                    4,
                    rusqlite::types::Type::Text,
                    Box::new(e),
                )
            })?;
            if app_totals.name.as_bytes() != name {
                app_totals.name = row.get(4)?;
            }
            app_totals.has_active = true;
            app_totals.active_ms += duration_ms;
            let day_app = &mut current.as_mut().unwrap().2;
            day_app.has_active = true;
            day_app.active_ms += duration_ms;
            day.has_active = true;
            day.active_ms += duration_ms;
            day.hourly[(local_ms / 3_600_000) as usize] += duration_ms;
        }
        activity.mouse.add_bucket(buttons, row.get(11)?, scroll);
        activity.long_press_count += row.get::<_, i64>(13)?;
        activity.long_press_ms += row.get::<_, i64>(14)?;
        activity.buckets.push(Bucket {
            start_ms,
            duration_ms,
            local_day,
            local_ms,
            app,
            active,
        });
    }
    if let Some(previous) = current {
        activity.record_app_day(previous);
    }
    Ok(activity)
}

fn date_at(start: NaiveDate, day: usize) -> String {
    (start + TimeDelta::days(day as i64)).to_string()
}

pub(super) fn clock(local_ms: i64) -> String {
    let minute = local_ms.rem_euclid(DAY_MS) / 60_000;
    format!("{:02}:{:02}", minute / 60, minute % 60)
}

fn freeze_apps(conn: &Connection, apps: &[AppTotals], recorded_days: u32) -> Result<Vec<AppYear>> {
    let resolver = Resolver::load(conn)?;
    let folder = catalog::Folder::load(conn)?;
    let names: HashMap<_, _> = catalog::list(conn)?
        .into_iter()
        .map(|c| (c.id, c.name))
        .collect();
    Ok(apps
        .iter()
        .map(|a| {
            let category_id = resolver
                .resolve(&a.id, &a.name, &a.id)
                .map(|c| folder.fold(&c.category))
                .unwrap_or_else(|| ID_OTHER.to_string());
            let is_base = a.days * 10 >= recorded_days * 7
                && matches!(
                    category_id.as_str(),
                    "browsing" | "communication" | "system" | "design"
                );
            AppYear {
                app: AppRef {
                    name: a.name.clone(),
                    bundle_id: a.id.clone(),
                    category_name: names.get(&category_id).unwrap_or(&category_id).clone(),
                    category_id,
                },
                active_ms: a.active_ms,
                foreground_ms: a.foreground_ms,
                days: a.days,
                keys: a.keys,
                clicks: a.clicks,
                is_base,
            }
        })
        .collect())
}

fn hero_eligible(app: &AppYear) -> bool {
    !app.is_base && app.app.category_id != "system"
}

fn share(ms: i64, total: i64) -> f64 {
    if total > 0 {
        ms as f64 * 100.0 / total as f64
    } else {
        0.0
    }
}

fn categories(apps: &[AppYear], total: i64) -> Vec<CategoryShare> {
    let mut sums = HashMap::<&str, i64>::new();
    for app in apps {
        *sums.entry(&app.app.category_id).or_default() += app.active_ms;
    }
    let mut result: Vec<_> = sums
        .into_iter()
        .filter(|&(_, ms)| ms > 0)
        .map(|(category, active_ms)| CategoryShare {
            category: category.to_owned(),
            active_ms,
            share_pct: share(active_ms, total),
        })
        .collect();
    result.sort_by(|a, b| {
        b.active_ms
            .cmp(&a.active_ms)
            .then(a.category.cmp(&b.category))
    });
    result
}

fn longest_streak(start: NaiveDate, days: &[Day]) -> Option<Streak> {
    let mut current = 0;
    let mut best = (0, 0);
    for (index, day) in days.iter().enumerate() {
        current = if day.has_active { current + 1 } else { 0 };
        if current > best.1 {
            best = (index, current);
        }
    }
    (best.1 > 0).then(|| Streak {
        days: best.1 as u32,
        start: date_at(start, best.0 + 1 - best.1),
        end: date_at(start, best.0),
    })
}

#[derive(Default)]
struct MonthTotals {
    active_ms: i64,
    active_days: u32,
    apps: HashMap<usize, (i64, u32, bool)>,
}

fn months(start: NaiveDate, days: &[Day], apps: &[AppYear]) -> Vec<Month> {
    let mut totals: [MonthTotals; 12] = Default::default();
    for (index, day) in days.iter().enumerate() {
        let month = &mut totals[(start + TimeDelta::days(index as i64)).month0() as usize];
        month.active_ms += day.active_ms;
        month.active_days += u32::from(day.has_active);
        for (&app, day_app) in &day.apps {
            let (ms, days, active) = month.apps.entry(app).or_default();
            *ms += day_app.active_ms;
            *days += 1;
            *active |= day_app.has_active;
        }
    }
    let peak = (0..12)
        .filter(|&i| totals[i].active_days > 0)
        .max_by_key(|&i| (totals[i].active_ms, std::cmp::Reverse(i)));
    totals
        .into_iter()
        .enumerate()
        .filter(|(_, m)| m.active_days > 0)
        .map(|(i, m)| {
            let mut ranked: Vec<_> = m
                .apps
                .into_iter()
                .filter(|&(_, (_, _, active))| active)
                .collect();
            ranked.sort_by(|(a, (ms_a, _, _)), (b, (ms_b, _, _))| {
                ms_b.cmp(ms_a)
                    .then(apps[*a].app.bundle_id.cmp(&apps[*b].app.bundle_id))
            });
            let mut heroes: Vec<_> = ranked
                .iter()
                .filter(|(app, _)| hero_eligible(&apps[*app]))
                .take(2)
                .collect();
            if heroes.is_empty() {
                heroes.extend(ranked.first());
            }
            Month {
                month: i as u32 + 1,
                active_ms: m.active_ms,
                active_days: m.active_days,
                is_peak: peak == Some(i),
                heroes: heroes
                    .into_iter()
                    .map(|&(app, (active_ms, days, _))| MonthApp {
                        app: apps[app].app.clone(),
                        active_ms,
                        days,
                    })
                    .collect(),
            }
        })
        .collect()
}

fn peak_day(start: NaiveDate, days: &[Day], apps: &[AppYear]) -> Option<PeakDay> {
    let (index, day) = days
        .iter()
        .enumerate()
        .filter(|(_, d)| d.has_active)
        .max_by_key(|(i, d)| (d.active_ms, std::cmp::Reverse(*i)))?;
    let (&app, day_app) =
        day.apps
            .iter()
            .filter(|(_, x)| x.has_active)
            .max_by(|(a, x), (b, y)| {
                x.active_ms
                    .cmp(&y.active_ms)
                    .then(apps[**b].app.bundle_id.cmp(&apps[**a].app.bundle_id))
            })?;
    Some(PeakDay {
        date: date_at(start, index),
        active_ms: day.active_ms,
        foreground_ms: day.foreground_ms,
        hourly_active_ms: day.hourly,
        top_app: PeakApp {
            app: apps[app].app.clone(),
            active_ms: day_app.active_ms,
        },
        next_day: days.get(index + 1).map(|d| NextDay {
            date: date_at(start, index + 1),
            active_ms: d.active_ms,
        }),
    })
}

pub fn compute_annual_report(conn: &Connection, year: i32) -> Result<AnnualReport> {
    let (start, end) = window_of(year)?;
    let window = AnnualWindow {
        start_date: start.to_string(),
        end_date: end.pred_opt().unwrap().to_string(),
    };
    let day_count = (end - start).num_days() as usize;
    let (lower, upper) = common::local_day_bounds(&window.start_date, &window.end_date, 0)?;
    let activity = read_activity(conn, start, day_count, (lower, upper))?;
    let Activity {
        days,
        apps: app_totals,
        buckets,
        first_app_name,
        mouse,
        long_press_count,
        long_press_ms,
    } = activity;

    let mut hourly = [0; 24];
    let mut daily = Vec::new();
    let mut active_days = 0;
    for (index, day) in days.iter().enumerate().filter(|(_, d)| !d.apps.is_empty()) {
        active_days += u32::from(day.has_active);
        for (total, value) in hourly.iter_mut().zip(day.hourly) {
            *total += value;
        }
        daily.push(DayStat {
            date: date_at(start, index),
            active_ms: day.active_ms,
            foreground_ms: day.foreground_ms,
        });
    }
    let recorded_days = daily.len() as u32;
    let totals = Totals {
        active_ms: daily.iter().map(|d| d.active_ms).sum(),
        foreground_ms: daily.iter().map(|d| d.foreground_ms).sum(),
        distinct_apps: app_totals.len(),
    };
    let apps = freeze_apps(conn, &app_totals, recorded_days)?;
    let first = buckets.first().zip(first_app_name).map(|(b, name)| {
        let mut app = apps[b.app].app.clone();
        app.name = name;
        First {
            date: date_at(start, b.local_day),
            time: clock(b.local_ms),
            app,
        }
    });
    let first_year_together = if first.is_some() {
        conn.query_row(
            &format!(
                "SELECT {LOCAL_DAY} >= ?1 FROM activity_buckets ORDER BY bucket_start LIMIT 1"
            ),
            [&window.start_date],
            |row| row.get(0),
        )?
    } else {
        false
    };
    let last_date = daily.last().map(|d| d.date.clone());
    let days_before_first = buckets.first().map_or(0, |b| b.local_day as u32);
    let span_days = if first.is_some() {
        day_count as u32 - days_before_first
    } else {
        0
    };
    let missing_days = span_days.saturating_sub(recorded_days);

    let mut bases: Vec<_> = apps.iter().filter(|a| a.is_base).collect();
    bases.sort_by(|a, b| {
        b.days
            .cmp(&a.days)
            .then(b.active_ms.cmp(&a.active_ms))
            .then(a.app.bundle_id.cmp(&b.app.bundle_id))
    });
    let base_apps = bases.into_iter().take(4).cloned().collect();
    let mut ranked: Vec<_> = apps
        .iter()
        .zip(&app_totals)
        .filter(|(_, t)| t.has_active)
        .map(|(a, _)| a)
        .collect();
    ranked.sort_by(|a, b| {
        b.active_ms
            .cmp(&a.active_ms)
            .then(a.app.bundle_id.cmp(&b.app.bundle_id))
    });
    let mut hero_apps: Vec<_> = ranked
        .iter()
        .copied()
        .filter(|a| hero_eligible(a))
        .take(5)
        .cloned()
        .collect();
    if hero_apps.is_empty() {
        hero_apps.extend(ranked.first().map(|a| (*a).clone()));
    }
    let top_apps = ranked
        .into_iter()
        .take(10)
        .map(|a| AppRank {
            name: a.app.name.clone(),
            bundle_id: a.app.bundle_id.clone(),
            active_ms: a.active_ms,
            share_pct: share(a.active_ms, totals.active_ms),
        })
        .collect();
    let categories = categories(&apps, totals.active_ms);
    let peak_day = peak_day(start, &days, &apps);
    let (night, fragments, weekends, weekdays) =
        summarize_moments(&buckets, &apps, start, &daily, hourly);
    let keyboard = annual_input::keyboard(
        conn,
        &window.start_date,
        &window.end_date,
        lower,
        upper,
        long_press_count,
        long_press_ms,
    )?;

    let chronotype = match night.peak_hour {
        _ if totals.active_ms > 0
            && i128::from(night.late_night_active_ms) * 5 >= i128::from(totals.active_ms) =>
        {
            "night"
        }
        22 | 23 | 0..=3 => "night",
        5..=8 => "early",
        9..=17 => "day",
        _ => "evening",
    };
    let rhythm = match night.weekend_ratio {
        _ if weekends < 4 || weekdays < 10 => "unknown",
        Some(ratio) if ratio >= 1.3 => "weekend_heavy",
        Some(ratio) if ratio <= 0.77 => "weekday_heavy",
        Some(_) => "even",
        None => "unknown",
    };
    let next_day = match peak_day
        .as_ref()
        .and_then(|d| d.next_day.as_ref().map(|n| (d, n)))
    {
        None => "none",
        Some((d, n)) if i128::from(n.active_ms) * 5 <= i128::from(d.active_ms) * 3 => "drop",
        Some((d, n)) if n.active_ms >= d.active_ms => "rise",
        Some(_) => "flat",
    };
    let directions = Directions {
        chronotype: chronotype.to_owned(),
        rhythm: rhythm.to_owned(),
        domain: categories
            .iter()
            .find(|c| !matches!(c.category.as_str(), "system" | ID_OTHER | ID_UNCATEGORIZED))
            .map(|c| c.category.clone())
            .unwrap_or_default(),
        next_day: next_day.to_owned(),
        zero_absence: missing_days == 0,
        has_dedup_gap: keyboard.dedup_since.is_some(),
        has_late_nights: night.late_nights > 0,
    };

    Ok(AnnualReport {
        version: 1,
        year,
        window,
        first_year_together,
        snoop_debut_year: year == SNOOP_DEBUT_YEAR,
        first,
        last_date,
        days_before_first,
        span_days,
        recorded_days,
        active_days,
        missing_days,
        longest_streak: longest_streak(start, &days),
        daily,
        totals,
        base_apps,
        hero_apps,
        top_apps,
        categories,
        months: months(start, &days, &apps),
        peak_day,
        night,
        keyboard,
        mouse: mouse.finish(),
        fragments,
        directions,
    })
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    pub(in crate::report) fn test_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE activity_buckets (
                id INTEGER PRIMARY KEY, bucket_start INTEGER NOT NULL, duration_ms INTEGER NOT NULL,
                app_name TEXT NOT NULL, app_bundle_id TEXT NOT NULL, key_total INTEGER NOT NULL,
                mouse_left INTEGER NOT NULL DEFAULT 0, mouse_right INTEGER NOT NULL DEFAULT 0,
                mouse_middle INTEGER NOT NULL DEFAULT 0, mouse_back INTEGER NOT NULL DEFAULT 0,
                mouse_forward INTEGER NOT NULL DEFAULT 0, mouse_move_dist INTEGER NOT NULL DEFAULT 0,
                scroll_dist INTEGER NOT NULL DEFAULT 0, long_press_count INTEGER NOT NULL DEFAULT 0,
                long_press_duration_ms INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX idx_bucket_start ON activity_buckets(bucket_start);
            CREATE TABLE key_details (bucket_id INTEGER, key_code TEXT, count INTEGER);
            CREATE INDEX idx_key_details_covering ON key_details(bucket_id, key_code, count);
            CREATE TABLE app_categories (
                app_id TEXT PRIMARY KEY, category TEXT NOT NULL, source TEXT NOT NULL,
                confidence REAL, classified_at_ms INTEGER NOT NULL
            );",
        ).unwrap();
        catalog::create_tables_for_tests(&conn);
        conn
    }

    pub(in crate::report) fn insert_bucket(
        conn: &Connection,
        date: &str,
        time: &str,
        (id, name): (&str, &str),
        duration_ms: i64,
        key_total: i64,
    ) -> i64 {
        conn.execute(
            "INSERT INTO activity_buckets
                 (bucket_start, duration_ms, app_bundle_id, app_name, key_total,
                  mouse_left, mouse_right, mouse_middle, mouse_move_dist, scroll_dist)
             VALUES (unixepoch(?1 || ' ' || ?2, 'utc') * 1000, ?3, ?4, ?5, ?6, 0, 0, 0, 0, 0)",
            params![date, time, duration_ms, id, name, key_total],
        )
        .unwrap();
        conn.last_insert_rowid()
    }

    #[test]
    fn late_run_keeps_its_ending_after_four() {
        let conn = test_db();
        let app = ("editor", "Editor");
        insert_bucket(&conn, "2026-07-10", "23:50:00", app, 5_000, 1);
        insert_bucket(&conn, "2026-07-10", "23:55:00", app, 5_000, 1);
        for minute in (0..360).step_by(5) {
            let time = format!("{:02}:{:02}:00", minute / 60, minute % 60);
            insert_bucket(&conn, "2026-07-11", &time, app, 5_000, 1);
        }
        insert_bucket(&conn, "2026-07-11", "05:59:00", app, 5_000, 1);
        // 午后同一天的新活动已经断段。
        insert_bucket(&conn, "2026-07-11", "07:00:00", app, 8_000, 1);
        let report = compute_annual_report(&conn, 2026).unwrap();
        assert_eq!(report.night.late_nights, 1);
        assert_eq!(report.night.late_night_active_ms, 73 * 5_000);
        let latest = report.night.latest.unwrap();
        assert_eq!(latest.date, "2026-07-10");
        assert_eq!(latest.end_time, "05:59");
        assert!(latest.overnight);
        assert_eq!(report.fragments.longest_focus.unwrap().start_time, "23:50");
    }

    #[test]
    fn new_run_after_four_is_not_a_late_night() {
        let conn = test_db();
        insert_bucket(&conn, "2026-02-03", "04:30:00", ("app", "App"), 5_000, 1);
        let report = compute_annual_report(&conn, 2026).unwrap();
        assert_eq!(report.night.late_nights, 0);
        assert!(report.night.latest.is_none());
    }

    #[test]
    fn regular_browser_is_a_base_and_only_wins_hero_as_a_fallback() {
        let conn = test_db();
        conn.execute(
            "INSERT INTO categories (id, name, description, hue, is_system, is_archived, sort_order)
             VALUES ('browsing', '浏览', '', 0, 0, 0, 0)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name",
            [],
        ).unwrap();
        conn.execute(
            "INSERT INTO app_categories (app_id, category, source, classified_at_ms)
             VALUES ('browser', 'browsing', 'manual', 0)",
            [],
        )
        .unwrap();
        for day in 1..=14 {
            insert_bucket(
                &conn,
                &format!("2026-07-{day:02}"),
                "18:00:00",
                ("browser", "Browser"),
                5_000,
                1,
            );
        }
        let fallback = compute_annual_report(&conn, 2026).unwrap();
        assert_eq!(fallback.hero_apps[0].app.bundle_id, "browser");
        assert_eq!(fallback.months[0].heroes[0].app.bundle_id, "browser");

        insert_bucket(
            &conn,
            "2026-07-01",
            "12:00:00",
            ("editor", "Editor"),
            500,
            1,
        );
        let report = compute_annual_report(&conn, 2026).unwrap();
        assert_eq!(report.base_apps[0].app.category_name, "浏览");
        assert_eq!(report.base_apps[0].days, 14);
        assert_eq!(report.top_apps[0].bundle_id, "browser");
        assert_eq!(report.hero_apps.len(), 1);
        assert_eq!(report.hero_apps[0].app.bundle_id, "editor");
        assert_eq!(report.months[0].heroes[0].app.bundle_id, "editor");
    }

    #[test]
    fn window_and_join_date_use_local_calendar_dates() {
        let conn = test_db();
        let app = ("app", "App");
        let first = insert_bucket(&conn, "2026-07-10", "21:08:00", app, 1_500, 0);
        conn.execute(
            "UPDATE activity_buckets SET mouse_move_dist = 1930 WHERE id = ?1",
            [first],
        )
        .unwrap();
        insert_bucket(&conn, "2026-12-24", "23:59:59", app, 5_000, 1);
        insert_bucket(&conn, "2026-12-25", "00:00:00", app, 1_000_000, 1);
        let report = compute_annual_report(&conn, 2026).unwrap();
        assert!(report.first_year_together);
        assert_eq!(report.first.unwrap().date, "2026-07-10");
        assert_eq!(report.last_date.as_deref(), Some("2026-12-24"));
        assert_eq!(
            (
                report.days_before_first,
                report.span_days,
                report.missing_days
            ),
            (190, 168, 166)
        );
        assert_eq!((report.recorded_days, report.active_days), (2, 1));
        assert_eq!(
            (report.totals.active_ms, report.totals.foreground_ms),
            (5_000, 6_500)
        );
        assert_eq!(report.mouse.move_px, 1930);
        assert!(report.peak_day.unwrap().next_day.is_none());

        insert_bucket(&conn, "2025-12-31", "23:59:59", app, 5_000, 1);
        assert!(
            !compute_annual_report(&conn, 2026)
                .unwrap()
                .first_year_together
        );
    }

    #[test]
    #[ignore = "需要 SNOOP_ANNUAL_DB 指向真实库"]
    fn dump_annual() {
        use rusqlite::OpenFlags;

        let path = std::env::var_os("SNOOP_ANNUAL_DB").expect("请设置 SNOOP_ANNUAL_DB");
        let year = std::env::var("SNOOP_ANNUAL_YEAR")
            .expect("请设置 SNOOP_ANNUAL_YEAR")
            .parse()
            .expect("SNOOP_ANNUAL_YEAR 必须为年份");
        let mut conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let tx = conn.transaction().unwrap();
        let started = std::time::Instant::now();
        let report = compute_annual_report(&tx, year).unwrap();
        let elapsed = started.elapsed();
        let json = serde_json::to_string_pretty(&report).unwrap();
        println!("{json}");
        println!(
            "dump_annual elapsed_ms={:.3} json_bytes={}",
            elapsed.as_secs_f64() * 1000.0,
            json.len()
        );
    }
}
