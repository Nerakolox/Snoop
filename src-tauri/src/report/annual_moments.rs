use std::cmp::{Ordering, Reverse};

use chrono::{Datelike, NaiveDate, TimeDelta};
use serde::{Deserialize, Serialize};

use super::{
    annual::{clock, AppRef, AppYear, Bucket},
    common::{DayStat, FOCUS_GAP_MS, RHYTHM_DAY_START_HOUR},
};

const YEAR_DAYS: usize = 366;
const MINUTE_MS: i64 = 60_000;
const HOUR_MS: i64 = 60 * MINUTE_MS;
const DAY_MS: i64 = 24 * HOUR_MS;
const RHYTHM_BOUNDARY_MS: i64 = RHYTHM_DAY_START_HOUR * HOUR_MS;

#[derive(Clone, Serialize, Deserialize)]
pub struct Night {
    pub hourly_active_ms: [i64; 24],
    pub peak_hour: usize,
    pub quiet_hour: usize,
    pub quiet_hour_active_ms: i64,
    pub late_nights: usize,
    pub late_night_active_ms: i64,
    pub latest: Option<LatestNight>,
    pub weekend_avg_active_ms: i64,
    pub weekday_avg_active_ms: i64,
    pub weekend_ratio: Option<f64>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct LatestNight {
    pub date: String,
    pub end_time: String,
    pub overnight: bool,
    pub app: Option<AppRef>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Fragments {
    pub max_switch_day: Option<SwitchDay>,
    pub longest_focus: Option<LongestFocus>,
    pub silent_companion: Option<AppYear>,
    pub idle_day: Option<DayStat>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct SwitchDay {
    pub date: String,
    pub switches: u32,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct LongestFocus {
    pub date: String,
    pub start_time: String,
    pub duration_ms: i64,
    pub app: Option<AppRef>,
}

struct FocusRun {
    first: usize,
    last: usize,
    duration_ms: i64,
}

#[derive(Clone, Copy)]
struct NightRun {
    first: usize,
    last: usize,
    endpoint: usize,
}

fn date_at(start: NaiveDate, day: i64) -> String {
    (start + TimeDelta::days(day)).to_string()
}

struct RunSummary {
    night_ends: [Option<NightRun>; YEAR_DAYS],
    late_active_ms: i64,
    longest: Option<FocusRun>,
}

fn summarize_runs(buckets: &[Bucket]) -> RunSummary {
    let mut night_ends = [None; YEAR_DAYS];
    let mut before_day = [None; YEAR_DAYS];
    let mut longest: Option<FocusRun> = None;
    let mut active_total_ms = 0;
    let mut late_active_ms = 0;
    let mut counted_through_ms = 0;
    let mut dawns_in_run = Vec::new();
    let mut active = buckets
        .iter()
        .enumerate()
        .filter(|(_, bucket)| bucket.active)
        .peekable();

    while let Some((first, mut bucket)) = active.next() {
        let mut last = first;
        let mut endpoint = first;
        let mut end_ms = bucket.start_ms + bucket.duration_ms;
        loop {
            before_day[bucket.local_day].get_or_insert(active_total_ms);
            active_total_ms += bucket.duration_ms;
            if bucket.local_ms < RHYTHM_BOUNDARY_MS
                && dawns_in_run.last() != Some(&bucket.local_day)
            {
                dawns_in_run.push(bucket.local_day);
            }

            let Some((next_index, next)) =
                active.next_if(|(_, next)| next.start_ms - end_ms <= FOCUS_GAP_MS)
            else {
                break;
            };
            let next_end = next.start_ms + next.duration_ms;
            if next_end >= end_ms {
                end_ms = next_end;
                endpoint = next_index;
            }
            last = next_index;
            bucket = next;
        }

        let duration_ms = end_ms - buckets[first].start_ms;
        if longest
            .as_ref()
            .is_none_or(|run| duration_ms > run.duration_ms)
        {
            longest = Some(FocusRun {
                first,
                last,
                duration_ms,
            });
        }

        if let Some(&first_dawn) = dawns_in_run.first() {
            // 同一凌晨可以有多段操作，连续段也可能跨过多个凌晨。按累计活跃时长合并重叠区间。
            let from_midnight = before_day[first_dawn].unwrap_or_default();
            late_active_ms += active_total_ms - from_midnight.max(counted_through_ms);
            counted_through_ms = active_total_ms;
            let run = NightRun {
                first,
                last,
                endpoint,
            };
            for day in dawns_in_run.drain(..) {
                night_ends[day] = Some(run);
            }
        }
    }

    RunSummary {
        night_ends,
        late_active_ms,
        longest,
    }
}

fn latest_night(
    night_ends: &[Option<NightRun>],
    buckets: &[Bucket],
    apps: &[Option<AppYear>],
    start: NaiveDate,
) -> Option<LatestNight> {
    night_ends
        .iter()
        .enumerate()
        .filter_map(|(dawn, run)| {
            let run = (*run)?;
            let bucket = &buckets[run.endpoint];
            let end_ms = (bucket.local_day as i64 - dawn as i64) * DAY_MS
                + bucket.local_ms
                + bucket.duration_ms;
            Some((dawn, end_ms, run))
        })
        .max_by_key(|&(dawn, end_ms, _)| (end_ms / MINUTE_MS, Reverse(dawn)))
        .map(|(dawn, end_ms, run)| {
            let endpoint_app = buckets[run.endpoint].app;
            let app = apps[endpoint_app].as_ref().or_else(|| {
                buckets[run.first..=run.last]
                    .iter()
                    .rev()
                    .filter(|bucket| bucket.active)
                    .find_map(|bucket| apps[bucket.app].as_ref())
            });
            LatestNight {
                date: date_at(start, dawn as i64 - 1),
                end_time: clock(end_ms),
                overnight: end_ms > RHYTHM_BOUNDARY_MS,
                app: app.map(|app| app.app.clone()),
            }
        })
}

fn max_switch_day(buckets: &[Bucket], start: NaiveDate) -> Option<SwitchDay> {
    let mut previous_app = [None; YEAR_DAYS];
    let mut switches = [0u32; YEAR_DAYS];
    for bucket in buckets {
        // 与 common::switch_count 一样，计入包含挂机桶在内的相邻应用变化。
        if previous_app[bucket.local_day]
            .replace(bucket.app)
            .is_some_and(|previous| previous != bucket.app)
        {
            switches[bucket.local_day] += 1;
        }
    }
    previous_app
        .into_iter()
        .enumerate()
        .filter(|(_, app)| app.is_some())
        .max_by_key(|&(day, _)| (switches[day], Reverse(day)))
        .map(|(day, _)| SwitchDay {
            date: date_at(start, day as i64),
            switches: switches[day],
        })
}

fn longest_focus(
    run: FocusRun,
    buckets: &[Bucket],
    apps: &[Option<AppYear>],
    start: NaiveDate,
) -> LongestFocus {
    let mut by_app = vec![None; apps.len()];
    for bucket in buckets[run.first..=run.last]
        .iter()
        .filter(|bucket| bucket.active)
    {
        *by_app[bucket.app].get_or_insert(0) += bucket.duration_ms;
    }
    let winner = by_app
        .into_iter()
        .enumerate()
        .filter_map(|(app, ms)| Some((apps[app].as_ref()?, ms?)))
        .max_by_key(|&(app, ms)| (ms, Reverse(app.app.bundle_id.as_str())));
    let first = &buckets[run.first];
    LongestFocus {
        date: date_at(start, first.local_day as i64),
        start_time: clock(first.local_ms),
        duration_ms: run.duration_ms,
        app: winner.map(|(app, _)| app.app.clone()),
    }
}

fn compare_active_ratio(
    a_active: i64,
    a_foreground: i64,
    b_active: i64,
    b_foreground: i64,
) -> Ordering {
    (i128::from(a_active) * i128::from(b_foreground))
        .cmp(&(i128::from(b_active) * i128::from(a_foreground)))
        .then_with(|| b_foreground.cmp(&a_foreground))
}

pub(super) fn summarize_moments(
    buckets: &[Bucket],
    apps: &[Option<AppYear>],
    start: NaiveDate,
    daily: &[DayStat],
    hourly: [i64; 24],
) -> (Night, Fragments, usize, usize) {
    let runs = summarize_runs(buckets);
    let peak_hour = (0..24)
        .max_by_key(|&hour| (hourly[hour], Reverse(hour)))
        .unwrap_or_default();
    let quiet_hour = (0..24)
        .map(|offset| (offset + RHYTHM_DAY_START_HOUR as usize) % 24)
        .min_by_key(|&hour| hourly[hour])
        .unwrap_or_default();

    let (weekend, weekday): (Vec<&DayStat>, Vec<&DayStat>) = daily.iter().partition(|day| {
        day.date
            .parse::<NaiveDate>()
            .is_ok_and(|date| date.weekday().number_from_monday() >= 6)
    });
    let average = |days: &[&DayStat]| {
        let total = days.iter().map(|day| day.active_ms).sum::<i64>();
        total.checked_div(days.len() as i64).unwrap_or_default()
    };
    let weekend_avg = average(&weekend);
    let weekday_avg = average(&weekday);
    let night = Night {
        hourly_active_ms: hourly,
        peak_hour,
        quiet_hour,
        quiet_hour_active_ms: hourly[quiet_hour],
        late_nights: runs.night_ends.iter().flatten().count(),
        late_night_active_ms: runs.late_active_ms,
        latest: latest_night(&runs.night_ends, buckets, apps, start),
        weekend_avg_active_ms: weekend_avg,
        weekday_avg_active_ms: weekday_avg,
        weekend_ratio: (weekday_avg > 0).then(|| weekend_avg as f64 / weekday_avg as f64),
    };

    let silent_companion = apps
        .iter()
        .flatten()
        .filter(|app| {
            app.foreground_ms >= 10 * HOUR_MS
                && app.days >= 7
                && !app.is_base
                && app.app.category_id != "system"
        })
        .min_by(|a, b| {
            compare_active_ratio(a.active_ms, a.foreground_ms, b.active_ms, b.foreground_ms)
                .then_with(|| a.app.bundle_id.cmp(&b.app.bundle_id))
        })
        .cloned();
    let idle_day = daily
        .iter()
        .filter(|day| day.foreground_ms >= 2 * HOUR_MS)
        .min_by(|a, b| {
            compare_active_ratio(a.active_ms, a.foreground_ms, b.active_ms, b.foreground_ms)
                .then_with(|| a.date.cmp(&b.date))
        })
        .cloned();
    let fragments = Fragments {
        max_switch_day: max_switch_day(buckets, start),
        longest_focus: runs
            .longest
            .map(|run| longest_focus(run, buckets, apps, start)),
        silent_companion,
        idle_day,
    };
    (night, fragments, weekend.len(), weekday.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn active_bucket(start_ms: i64, duration_ms: i64) -> Bucket {
        Bucket {
            start_ms,
            duration_ms,
            local_day: (start_ms / DAY_MS) as usize,
            local_ms: start_ms % DAY_MS,
            app: 0,
            active: true,
        }
    }

    #[test]
    fn overlapping_late_nights_count_active_time_once() {
        let first_ms = 3 * HOUR_MS + 30 * MINUTE_MS;
        let buckets: Vec<_> = (0..=25 * 60)
            .map(|minute| active_bucket(first_ms + minute * MINUTE_MS, MINUTE_MS))
            .collect();
        let runs = summarize_runs(&buckets);
        for night_run in &runs.night_ends[..2] {
            assert_eq!(night_run.unwrap().endpoint, buckets.len() - 1);
        }
        assert_eq!(runs.late_active_ms, buckets.len() as i64 * MINUTE_MS);
    }

    #[test]
    fn later_standalone_bucket_can_be_the_longest_focus_run() {
        let buckets = [active_bucket(0, 1000), active_bucket(HOUR_MS, 5000)];
        let longest = summarize_runs(&buckets).longest.unwrap();
        assert_eq!(longest.first, 1);
        assert_eq!(longest.duration_ms, 5000);
    }

    fn real_app(id: &str) -> Option<AppYear> {
        Some(AppYear {
            app: AppRef {
                name: id.to_owned(),
                bundle_id: id.to_owned(),
                category_id: "other".into(),
                category_name: "其他".into(),
            },
            active_ms: 0,
            foreground_ms: 0,
            days: 0,
            keys: 0,
            clicks: 0,
            is_base: false,
        })
    }

    #[test]
    fn placeholder_in_focus_and_night_preserves_metrics_and_uses_real_apps() {
        let first = DAY_MS + 3 * HOUR_MS + 45 * MINUTE_MS;
        let buckets = [
            Bucket {
                app: 1,
                ..active_bucket(first, MINUTE_MS)
            },
            Bucket {
                app: 2,
                ..active_bucket(first + 5 * MINUTE_MS, 1_000)
            },
            active_bucket(first + 10 * MINUTE_MS, 10 * MINUTE_MS),
        ];
        let apps = [None, real_app("Editor"), real_app("Browser")];
        let start = NaiveDate::from_ymd_opt(2026, 1, 1).unwrap();
        let (night, fragments, _, _) = summarize_moments(&buckets, &apps, start, &[], [0; 24]);

        assert_eq!(night.late_nights, 1);
        assert_eq!(night.late_night_active_ms, 11 * MINUTE_MS + 1_000);
        let latest = night.latest.unwrap();
        assert_eq!(latest.date, "2026-01-01");
        assert_eq!(latest.end_time, "04:05");
        assert!(latest.overnight);
        assert_eq!(latest.app.unwrap().bundle_id, "Browser");
        let focus = fragments.longest_focus.unwrap();
        assert_eq!(focus.duration_ms, 20 * MINUTE_MS);
        assert_eq!(focus.app.unwrap().bundle_id, "Editor");
    }

    #[test]
    fn placeholder_only_run_keeps_metrics_without_borrowing_an_unrelated_app() {
        let buckets = [
            active_bucket(DAY_MS + 3 * HOUR_MS, 90 * MINUTE_MS),
            Bucket {
                app: 1,
                ..active_bucket(DAY_MS + 5 * HOUR_MS, MINUTE_MS)
            },
        ];
        let apps = [None, real_app("Editor")];
        let start = NaiveDate::from_ymd_opt(2026, 1, 1).unwrap();
        let (night, fragments, _, _) = summarize_moments(&buckets, &apps, start, &[], [0; 24]);

        assert_eq!(night.late_night_active_ms, 90 * MINUTE_MS);
        let latest = night.latest.unwrap();
        assert_eq!(latest.end_time, "04:30");
        assert!(latest.app.is_none());
        let focus = fragments.longest_focus.unwrap();
        assert_eq!(focus.duration_ms, 90 * MINUTE_MS);
        assert!(focus.app.is_none());
        assert!(fragments.silent_companion.is_none());
    }
}
