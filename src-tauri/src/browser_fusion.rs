//! Derived website-to-browser fusion engine.
//!
//! Reads `snoop.db` (`activity_buckets`, `source = 'snoop'`) and encrypted
//! `browser.db` (`browser_sources`, `site_facts`, `browser_report_snapshots`).
//! Never writes back to `snoop.db` or alters application totals.

use crate::app_identity::canonical_id;
use crate::browser_sync::{BrowserSync, RawSiteFact, SourceMetadata};
use crate::commands::DbPath;
use crate::report::common::{add_days, month_end_of, month_start_of, week_start_of};
use chrono::NaiveDate;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;
use tauri::Manager;

const MERGE_GAP_MS: i64 = 1000;
const DWELL_SIT_THRESHOLD_MS: i64 = 5 * 60_000;
const DWELL_DEEP_THRESHOLD_MS: i64 = 20 * 60_000;
const BUCKET_LOOKBACK_MS: i64 = 24 * 60 * 60 * 1000;
const MAX_SUMMARY_DOMAINS: usize = 500;
const MAX_VISIT_PAGE: usize = 500;
const MAX_REPORT_TOP_DOMAINS: usize = 10;
const MAX_TREND_DAYS: usize = 400;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BrowserAppOption {
    pub bundle_id: String,
    pub app_name: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BrowserFusionAvailability {
    pub enabled: bool,
    pub has_sources: bool,
    pub has_records: bool,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WebsiteDwellSummary {
    pub glance_ms: i64,
    pub glance_count: usize,
    pub sit_ms: i64,
    pub sit_count: usize,
    pub deep_ms: i64,
    pub deep_count: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WebsiteTrendDomainSlice {
    pub domain: String,
    pub duration_ms: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WebsiteRangeSummary {
    pub start_ms: i64,
    pub end_ms: i64,
    pub kind: String,
    pub browser_foreground_ms: i64,
    pub attributed_ms: i64,
    pub unattributed_ms: i64,
    pub unique_domains: usize,
    pub segment_count: usize,
    pub dwell: WebsiteDwellSummary,
    pub browsers: Vec<BrowserAppSummary>,
    pub sources: Vec<WebsiteSourceOption>,
    pub domains: Vec<WebsiteDomainSummary>,
    pub trend: Vec<WebsiteTrendBucket>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BrowserAppSummary {
    pub bundle_id: String,
    pub app_name: String,
    pub family: Option<String>,
    pub foreground_ms: i64,
    pub attributed_ms: i64,
    pub unattributed_ms: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WebsiteSourceOption {
    pub source_id: String,
    pub label: Option<String>,
    pub browser_bundle_id: Option<String>,
    pub family: Option<String>,
    pub record_count: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WebsiteDomainSummary {
    pub domain: String,
    pub duration_ms: i64,
    pub share_of_attributed: f64,
    pub share_of_browser: f64,
    pub segment_count: usize,
    pub browsers: Vec<String>,
    pub last_visited_at: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WebsiteTrendBucket {
    pub key: String,
    pub label: String,
    pub start_ms: i64,
    pub end_ms: i64,
    pub browser_foreground_ms: i64,
    pub attributed_ms: i64,
    pub unattributed_ms: i64,
    pub by_domain: Vec<WebsiteTrendDomainSlice>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FusedSegment {
    pub domain: String,
    pub app_bundle_id: String,
    pub app_name: String,
    pub source_id: String,
    pub started_at: i64,
    pub ended_at: i64,
    pub duration_ms: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WebsiteVisitCount {
    pub domain: String,
    pub count: usize,
}

/// One page of visits, newest first. Only `total` and `visits` follow the tier filter.
#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WebsiteVisits {
    pub total: usize,
    pub dwell: WebsiteDwellSummary,
    pub longest: Option<FusedSegment>,
    pub most_frequent: Option<WebsiteVisitCount>,
    pub visits: Vec<FusedSegment>,
}

#[derive(Debug, Clone, Copy, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum DwellTier {
    Glance,
    Sit,
    Deep,
}

impl DwellTier {
    fn of(duration_ms: i64) -> Self {
        if duration_ms >= DWELL_DEEP_THRESHOLD_MS {
            Self::Deep
        } else if duration_ms >= DWELL_SIT_THRESHOLD_MS {
            Self::Sit
        } else {
            Self::Glance
        }
    }
}

#[derive(Debug, Clone, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WebsiteVisitFilter {
    pub browser_bundle_id: Option<String>,
    pub source_id: Option<String>,
    pub domain: Option<String>,
    pub tier: Option<DwellTier>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WebsiteTimelineData {
    pub lanes: Vec<BrowserWebsiteLane>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BrowserWebsiteLane {
    pub app_bundle_id: String,
    pub app_name: String,
    pub browser_foreground_ms: i64,
    pub attributed_ms: i64,
    pub unattributed_ms: i64,
    pub domains: Vec<TimelineDomainLane>,
    pub unattributed_blocks: Vec<TimeBlock>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TimelineDomainLane {
    pub domain: String,
    pub duration_ms: i64,
    pub blocks: Vec<TimelineWebsiteBlock>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TimelineWebsiteBlock {
    pub started_at: i64,
    pub ended_at: i64,
    pub duration_ms: i64,
    pub source_id: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TimeBlock {
    pub started_at: i64,
    pub ended_at: i64,
    pub duration_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WebsiteReportSnapshot {
    pub report_date: String,
    pub report_type: String,
    pub generated_at_ms: i64,
    pub browser_foreground_ms: i64,
    pub attributed_ms: i64,
    pub unattributed_ms: i64,
    pub unique_domains: usize,
    pub browsers: Vec<ReportWebsiteBrowser>,
    pub top_domains: Vec<ReportWebsiteDomain>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReportWebsiteBrowser {
    pub bundle_id: String,
    pub app_name: String,
    pub foreground_ms: i64,
    pub attributed_ms: i64,
    pub unattributed_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReportWebsiteDomain {
    pub domain: String,
    pub duration_ms: i64,
    pub share_of_attributed: f64,
    pub share_of_browser: f64,
    pub segment_count: usize,
}

pub(crate) fn classify_browser_family(bundle_id: &str) -> Option<&'static str> {
    let lower = bundle_id.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return None;
    }
    if lower == "com.google.chrome" || lower.starts_with("com.google.chrome.") {
        return Some("chrome");
    }
    if lower == "com.microsoft.edgemac" || lower.starts_with("com.microsoft.edgemac.") {
        return Some("edge");
    }
    let file_name = lower.rsplit(['\\', '/']).next().unwrap_or("");
    match file_name {
        "chrome.exe" => Some("chrome"),
        "msedge.exe" => Some("edge"),
        _ => None,
    }
}

fn is_windows_path(bundle_id: &str) -> bool {
    bundle_id.contains('\\') || bundle_id.to_ascii_lowercase().ends_with(".exe")
}

pub(crate) fn bundle_ids_equal(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    if cfg!(windows) || is_windows_path(a) || is_windows_path(b) {
        return canonical_id(a).eq_ignore_ascii_case(&canonical_id(b));
    }
    false
}

fn default_browser_app_name(bundle_id: &str) -> String {
    let lower = bundle_id.trim().to_ascii_lowercase();
    match lower.as_str() {
        "com.google.chrome" => return "Google Chrome".to_owned(),
        "com.google.chrome.beta" => return "Google Chrome Beta".to_owned(),
        "com.google.chrome.dev" => return "Google Chrome Dev".to_owned(),
        "com.google.chrome.canary" => return "Google Chrome Canary".to_owned(),
        "com.microsoft.edgemac" => return "Microsoft Edge".to_owned(),
        "com.microsoft.edgemac.beta" => return "Microsoft Edge Beta".to_owned(),
        "com.microsoft.edgemac.dev" => return "Microsoft Edge Dev".to_owned(),
        "com.microsoft.edgemac.canary" => return "Microsoft Edge Canary".to_owned(),
        _ => {}
    }
    match lower.rsplit(['\\', '/']).next().unwrap_or("") {
        "chrome.exe" => "Google Chrome".to_owned(),
        "msedge.exe" => "Microsoft Edge".to_owned(),
        _ => bundle_id.to_owned(),
    }
}

fn is_tracked_browser(bundle_id: &str, sources: &[SourceMetadata]) -> bool {
    if classify_browser_family(bundle_id).is_some() {
        return true;
    }
    sources.iter().any(|src| {
        src.manual_bundle_id
            .as_deref()
            .is_some_and(|m| bundle_ids_equal(bundle_id, m))
            || src
                .detected_bundle_id
                .as_deref()
                .is_some_and(|d| bundle_ids_equal(bundle_id, d))
    })
}

// The settings page polls this, so it must not read every bucket. Step through
// the distinct ids on `idx_bucket_app`, then read only the latest row of a browser.
fn recorded_browsers(
    conn: &Connection,
    sources: &[SourceMetadata],
) -> rusqlite::Result<Vec<(i64, String, String)>> {
    let mut ids = conn.prepare(crate::app_identity_sql::RAW_IDS_SQL)?;
    let mut latest = conn.prepare(
        "SELECT id, app_name FROM activity_buckets
         WHERE app_bundle_id = ?1 AND source = 'snoop'
         ORDER BY id DESC LIMIT 1",
    )?;
    let mut recorded = Vec::new();
    for bundle_id in ids.query_map([], |row| row.get::<_, String>(0))? {
        let bundle_id = bundle_id?;
        if !is_tracked_browser(&bundle_id, sources) {
            continue;
        }
        let row: Option<(i64, String)> = latest
            .query_row([&bundle_id], |row| Ok((row.get(0)?, row.get(1)?)))
            .optional()?;
        if let Some((id, app_name)) = row {
            recorded.push((id, bundle_id, app_name));
        }
    }
    Ok(recorded)
}

pub(crate) fn discover_browser_apps(
    main_conn: Option<&Connection>,
    sources: &[SourceMetadata],
) -> Vec<BrowserAppOption> {
    let mut apps: Vec<BrowserAppOption> = Vec::new();
    let mut push_unique = |bundle_id: &str, app_name: String| {
        let bundle_id = canonical_id(bundle_id);
        if !apps.iter().any(|a| bundle_ids_equal(&a.bundle_id, &bundle_id)) {
            apps.push(BrowserAppOption {
                bundle_id: bundle_id.into_owned(),
                app_name,
            });
        }
    };

    if let Some(conn) = main_conn {
        let mut recorded = recorded_browsers(conn, sources).unwrap_or_default();
        recorded.sort_by(|a, b| b.0.cmp(&a.0));
        for (_, bundle_id, app_name) in recorded {
            let name = if app_name.trim().is_empty() {
                default_browser_app_name(&bundle_id)
            } else {
                app_name
            };
            push_unique(&bundle_id, name);
        }
    }

    for source in sources {
        for candidate in [&source.manual_bundle_id, &source.detected_bundle_id] {
            if let Some(bundle_id) = candidate.as_deref().filter(|s| !s.is_empty()) {
                push_unique(bundle_id, default_browser_app_name(bundle_id));
            }
        }
    }

    apps.sort_by(|a, b| {
        a.app_name
            .to_ascii_lowercase()
            .cmp(&b.app_name.to_ascii_lowercase())
            .then_with(|| a.bundle_id.cmp(&b.bundle_id))
    });
    apps
}

struct BrowserLaneRaw {
    app_bundle_id: String,
    app_name: String,
    family: Option<String>,
    fg_intervals: Vec<(i64, i64)>,
    foreground_ms: i64,
    segments: Vec<FusedSegment>,
    attributed_ms: i64,
    unattributed_ms: i64,
}

struct FusedRange {
    lanes: Vec<BrowserLaneRaw>,
    browser_foreground_ms: i64,
    attributed_ms: i64,
    unattributed_ms: i64,
}

#[derive(Clone)]
struct CandidateFact {
    started_at: i64,
    ended_at: i64,
    source_id: String,
    seq: i64,
    part: i64,
    domain: String,
}

struct DedupedFact {
    started_at: i64,
    ended_at: i64,
    source_id: String,
    domain: String,
}

fn resolve_source_targets(source: &SourceMetadata, active_browsers: &[String]) -> Vec<String> {
    // Tier 1: explicit manual bundle binding (exact match only; never falls back).
    if let Some(manual) = source.manual_bundle_id.as_deref().filter(|s| !s.is_empty()) {
        return active_browsers
            .iter()
            .filter(|app| bundle_ids_equal(app, manual))
            .cloned()
            .collect();
    }
    // Tier 2: detected bundle ID exact match; fallback to same detected family.
    if let Some(detected) = source
        .detected_bundle_id
        .as_deref()
        .filter(|s| !s.is_empty())
    {
        let exact: Vec<String> = active_browsers
            .iter()
            .filter(|app| bundle_ids_equal(app, detected))
            .cloned()
            .collect();
        if !exact.is_empty() {
            return exact;
        }
        if let Some(family) = source
            .detected_family
            .as_deref()
            .or_else(|| classify_browser_family(detected))
        {
            return active_browsers
                .iter()
                .filter(|app| classify_browser_family(app) == Some(family))
                .cloned()
                .collect();
        }
        return Vec::new();
    }
    // Tier 3: detected family only.
    if let Some(family) = source.detected_family.as_deref().filter(|s| !s.is_empty()) {
        return active_browsers
            .iter()
            .filter(|app| classify_browser_family(app) == Some(family))
            .cloned()
            .collect();
    }
    // Tier 4: legacy v1 source fallback -> any known Chromium browser (Chrome + Edge).
    active_browsers
        .iter()
        .filter(|app| classify_browser_family(app).is_some())
        .cloned()
        .collect()
}

fn merge_intervals(mut intervals: Vec<(i64, i64)>) -> Vec<(i64, i64)> {
    if intervals.is_empty() {
        return intervals;
    }
    intervals.sort_unstable();
    let mut merged: Vec<(i64, i64)> = Vec::with_capacity(intervals.len());
    for (s, e) in intervals {
        if e <= s {
            continue;
        }
        if let Some(last) = merged.last_mut() {
            if s <= last.1.saturating_add(MERGE_GAP_MS) {
                last.1 = last.1.max(e);
                continue;
            }
        }
        merged.push((s, e));
    }
    merged
}

fn deduplicate_facts(mut facts: Vec<CandidateFact>) -> Vec<DedupedFact> {
    if facts.is_empty() {
        return Vec::new();
    }
    facts.sort_by(|a, b| {
        a.started_at
            .cmp(&b.started_at)
            .then_with(|| a.source_id.cmp(&b.source_id))
            .then_with(|| a.seq.cmp(&b.seq))
            .then_with(|| a.part.cmp(&b.part))
    });
    let mut deduped = Vec::with_capacity(facts.len());
    let mut cursor = i64::MIN;
    for fact in facts {
        let s = fact.started_at.max(cursor);
        if s < fact.ended_at {
            deduped.push(DedupedFact {
                started_at: s,
                ended_at: fact.ended_at,
                source_id: fact.source_id,
                domain: fact.domain,
            });
            cursor = fact.ended_at;
        }
    }
    deduped
}

fn intersect_intervals(
    app_bundle_id: &str,
    app_name: &str,
    fg: &[(i64, i64)],
    facts: &[DedupedFact],
) -> Vec<FusedSegment> {
    let mut segments = Vec::new();
    let mut i = 0usize;
    let mut j = 0usize;
    while i < fg.len() && j < facts.len() {
        let (bs, be) = fg[i];
        let fact = &facts[j];
        let s = bs.max(fact.started_at);
        let e = be.min(fact.ended_at);
        if s < e {
            segments.push(FusedSegment {
                domain: fact.domain.clone(),
                app_bundle_id: app_bundle_id.to_owned(),
                app_name: app_name.to_owned(),
                source_id: fact.source_id.clone(),
                started_at: s,
                ended_at: e,
                duration_ms: e - s,
            });
        }
        if be <= fact.ended_at {
            i += 1;
        } else {
            j += 1;
        }
    }
    segments
}

fn compute_unattributed_blocks(fg: &[(i64, i64)], attributed: &[FusedSegment]) -> Vec<TimeBlock> {
    let mut out = Vec::new();
    let mut j = 0usize;
    for &(bs, be) in fg {
        let mut cursor = bs;
        while j < attributed.len() && attributed[j].ended_at <= bs {
            j += 1;
        }
        while j < attributed.len() && attributed[j].started_at < be {
            let seg = &attributed[j];
            if seg.started_at > cursor {
                out.push(TimeBlock {
                    started_at: cursor,
                    ended_at: seg.started_at,
                    duration_ms: seg.started_at - cursor,
                });
            }
            cursor = cursor.max(seg.ended_at);
            if seg.ended_at <= be {
                j += 1;
            } else {
                break;
            }
        }
        if cursor < be {
            out.push(TimeBlock {
                started_at: cursor,
                ended_at: be,
                duration_ms: be - cursor,
            });
        }
    }
    out
}

fn load_browser_foreground(
    main_conn: &Connection,
    sources: &[SourceMetadata],
    start_ms: i64,
    end_ms: i64,
    ignored: &[String],
) -> rusqlite::Result<HashMap<String, (String, Vec<(i64, i64)>)>> {
    let lookback_start = start_ms.saturating_sub(BUCKET_LOOKBACK_MS);
    let mut stmt = main_conn.prepare(
        "SELECT bucket_start, duration_ms, app_name, app_bundle_id
         FROM activity_buckets
         WHERE bucket_start >= ?1 AND bucket_start < ?2
           AND bucket_start + duration_ms > ?3
           AND duration_ms > 0
           AND source = 'snoop'
         ORDER BY bucket_start ASC",
    )?;
    let mut raw: HashMap<String, (String, Vec<(i64, i64)>)> = HashMap::new();
    // 时间范围内同一路径通常有大量记录，每条路径只判定、归一一次。
    let mut browser_ids = HashMap::new();
    let rows = stmt.query_map(params![lookback_start, end_ms, start_ms], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, i64>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
        ))
    })?;
    for row in rows {
        let (bucket_start, duration_ms, app_name, app_bundle_id) = row?;
        if !ignored.is_empty() && crate::settings::is_ignored(ignored, &app_bundle_id, &app_name) {
            continue;
        }
        let Some(app_bundle_id) = browser_ids
            .entry(app_bundle_id)
            .or_insert_with_key(|id| {
                let app = canonical_id(id);
                is_tracked_browser(&app, sources).then(|| app.into_owned())
            })
            .as_ref()
        else {
            continue;
        };
        let s = bucket_start.max(start_ms);
        let e = bucket_start.saturating_add(duration_ms).min(end_ms);
        if e <= s {
            continue;
        }
        let entry = raw
            .entry(app_bundle_id.clone())
            .or_insert_with(|| (default_browser_app_name(app_bundle_id), Vec::new()));
        if !app_name.trim().is_empty() {
            entry.0 = app_name;
        }
        entry.1.push((s, e));
    }
    for (_, intervals) in raw.values_mut() {
        let taken = std::mem::take(intervals);
        *intervals = merge_intervals(taken);
    }
    Ok(raw)
}

fn fuse_range(
    main_conn: &Connection,
    browser_facts: &[RawSiteFact],
    sources: &[SourceMetadata],
    start_ms: i64,
    end_ms: i64,
    browser_filter: Option<&str>,
    source_filter: Option<&str>,
) -> rusqlite::Result<FusedRange> {
    fuse_visible(
        main_conn, browser_facts, sources, start_ms, end_ms, browser_filter, source_filter, &[],
    )
}

pub(crate) fn visible_segments(
    conn: &Connection,
    facts: &[RawSiteFact],
    sources: &[SourceMetadata],
    start: i64,
    end: i64,
    ignored: &[String],
) -> rusqlite::Result<Vec<FusedSegment>> {
    let fused = fuse_visible(conn, facts, sources, start, end, None, None, ignored)?;
    Ok(fused.lanes.into_iter().flat_map(|lane| lane.segments).collect())
}

#[allow(clippy::too_many_arguments)]
fn fuse_visible(
    main_conn: &Connection,
    browser_facts: &[RawSiteFact],
    sources: &[SourceMetadata],
    start_ms: i64,
    end_ms: i64,
    browser_filter: Option<&str>,
    source_filter: Option<&str>,
    ignored: &[String],
) -> rusqlite::Result<FusedRange> {
    if start_ms >= end_ms {
        return Ok(FusedRange {
            lanes: Vec::new(),
            browser_foreground_ms: 0,
            attributed_ms: 0,
            unattributed_ms: 0,
        });
    }
    let fg_by_app = load_browser_foreground(main_conn, sources, start_ms, end_ms, ignored)?;
    let active_browsers: Vec<String> = fg_by_app.keys().cloned().collect();

    let mut targets_by_source: HashMap<&str, Vec<String>> = HashMap::new();
    for source in sources {
        targets_by_source.insert(
            source.source_id.as_str(),
            resolve_source_targets(source, &active_browsers),
        );
    }

    let in_scope_apps: Vec<String> = active_browsers
        .iter()
        .filter(|app| {
            let browser_ok =
                browser_filter.map_or(true, |filter| bundle_ids_equal(app, filter));
            let source_ok = source_filter.map_or(true, |sid| {
                targets_by_source
                    .get(sid)
                    .is_some_and(|targets| targets.iter().any(|t| t == *app))
            });
            browser_ok && source_ok
        })
        .cloned()
        .collect();

    let mut candidates_by_app: HashMap<String, Vec<CandidateFact>> = HashMap::new();
    for fact in browser_facts {
        if let Some(sid) = source_filter {
            if fact.source_id != sid {
                continue;
            }
        }
        if fact.ended_at.min(end_ms) <= fact.started_at.max(start_ms) {
            continue;
        }
        let Some(targets) = targets_by_source.get(fact.source_id.as_str()) else {
            continue;
        };
        for target in targets {
            if !in_scope_apps.iter().any(|app| app == target) {
                continue;
            }
            candidates_by_app
                .entry(target.clone())
                .or_default()
                .push(CandidateFact {
                    // Clipping starts before deduplication would turn earlier
                    // visits into ties. Foreground intervals already clip both ends.
                    started_at: fact.started_at,
                    ended_at: fact.ended_at,
                    source_id: fact.source_id.clone(),
                    seq: fact.seq,
                    part: fact.part,
                    domain: fact.domain.clone(),
                });
        }
    }

    let mut lanes = Vec::with_capacity(in_scope_apps.len());
    let mut total_fg = 0i64;
    let mut total_attr = 0i64;
    let mut total_unattr = 0i64;

    for app_bundle_id in in_scope_apps {
        let Some((app_name, fg_intervals)) = fg_by_app.get(&app_bundle_id) else {
            continue;
        };
        let foreground_ms: i64 = fg_intervals.iter().map(|(s, e)| e - s).sum();
        let deduped = candidates_by_app
            .remove(&app_bundle_id)
            .map(deduplicate_facts)
            .unwrap_or_default();
        let segments = intersect_intervals(&app_bundle_id, app_name, fg_intervals, &deduped);
        let attributed_ms: i64 = segments.iter().map(|seg| seg.duration_ms).sum();
        let unattributed_ms = foreground_ms.saturating_sub(attributed_ms);

        total_fg += foreground_ms;
        total_attr += attributed_ms;
        total_unattr += unattributed_ms;

        lanes.push(BrowserLaneRaw {
            family: classify_browser_family(&app_bundle_id).map(str::to_owned),
            app_bundle_id,
            app_name: app_name.clone(),
            fg_intervals: fg_intervals.clone(),
            foreground_ms,
            segments,
            attributed_ms,
            unattributed_ms,
        });
    }

    lanes.sort_by(|a, b| {
        b.foreground_ms
            .cmp(&a.foreground_ms)
            .then_with(|| a.app_bundle_id.cmp(&b.app_bundle_id))
    });

    Ok(FusedRange {
        lanes,
        browser_foreground_ms: total_fg,
        attributed_ms: total_attr,
        unattributed_ms: total_unattr,
    })
}

fn local_date_of(conn: &Connection, ts_ms: i64) -> rusqlite::Result<String> {
    conn.query_row(
        "SELECT date(?1 / 1000, 'unixepoch', 'localtime')",
        [ts_ms],
        |row| row.get(0),
    )
}

fn local_datetime_ms(conn: &Connection, local_dt: &str) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT CAST(strftime('%s', ?1, 'utc') AS INTEGER) * 1000",
        [local_dt],
        |row| row.get(0),
    )
}

fn local_midnight_ms(conn: &Connection, date: &str) -> rusqlite::Result<i64> {
    local_datetime_ms(conn, &format!("{date} 00:00:00"))
}

fn build_trend_slots(
    conn: &Connection,
    start_ms: i64,
    end_ms: i64,
    kind: &str,
) -> rusqlite::Result<Vec<WebsiteTrendBucket>> {
    if start_ms >= end_ms {
        return Ok(Vec::new());
    }
    let first_day_str = local_date_of(conn, start_ms)?;
    let last_day_str = local_date_of(conn, (end_ms - 1).max(start_ms))?;

    if kind == "day" {
        if first_day_str == last_day_str {
            let next_day_str = add_days(&first_day_str, 1)?;
            let mut starts = Vec::with_capacity(25);
            for h in 0..24 {
                starts.push(local_datetime_ms(
                    conn,
                    &format!("{first_day_str} {h:02}:00:00"),
                )?);
            }
            starts.push(local_midnight_ms(conn, &next_day_str)?);

            let mut slots = Vec::with_capacity(24);
            for h in 0..24 {
                let s = starts[h];
                let e = starts[h + 1].max(s);
                slots.push(WebsiteTrendBucket {
                    key: format!("{h:02}"),
                    label: format!("{h:02}:00"),
                    start_ms: s,
                    end_ms: e,
                    browser_foreground_ms: 0,
                    attributed_ms: 0,
                    unattributed_ms: 0,
                    by_domain: Vec::new(),
                });
            }
            return Ok(slots);
        }
        // Fallback for non-single-local-day windows with kind="day": step hour by hour.
        let mut slots = Vec::new();
        let mut cursor = start_ms;
        let mut idx = 0usize;
        while cursor < end_ms && idx < 48 {
            let next = (cursor + 3_600_000).min(end_ms);
            let hour_label: String = conn.query_row(
                "SELECT strftime('%H:00', ?1 / 1000, 'unixepoch', 'localtime')",
                [cursor],
                |row| row.get(0),
            )?;
            slots.push(WebsiteTrendBucket {
                key: format!("{idx:02}"),
                label: hour_label,
                start_ms: cursor,
                end_ms: next,
                browser_foreground_ms: 0,
                attributed_ms: 0,
                unattributed_ms: 0,
                by_domain: Vec::new(),
            });
            cursor = next;
            idx += 1;
        }
        return Ok(slots);
    }

    let first_date = NaiveDate::parse_from_str(&first_day_str, "%Y-%m-%d").map_err(|_| {
        rusqlite::Error::ToSqlConversionFailure(Box::new(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "invalid start date",
        )))
    })?;
    let last_date = NaiveDate::parse_from_str(&last_day_str, "%Y-%m-%d").map_err(|_| {
        rusqlite::Error::ToSqlConversionFailure(Box::new(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "invalid end date",
        )))
    })?;

    let mut slots = Vec::new();
    let mut cur = first_date;
    while cur <= last_date && slots.len() < MAX_TREND_DAYS {
        let cur_str = cur.format("%Y-%m-%d").to_string();
        let Some(next_date) = cur.succ_opt() else {
            break;
        };
        let next_str = next_date.format("%Y-%m-%d").to_string();
        let s = local_midnight_ms(conn, &cur_str)?.max(start_ms);
        let e = local_midnight_ms(conn, &next_str)?.min(end_ms).max(s);
        slots.push(WebsiteTrendBucket {
            key: cur_str,
            label: cur.format("%m-%d").to_string(),
            start_ms: s,
            end_ms: e,
            browser_foreground_ms: 0,
            attributed_ms: 0,
            unattributed_ms: 0,
            by_domain: Vec::new(),
        });
        cur = next_date;
    }
    Ok(slots)
}

fn add_foreground_interval_to_trend(slots: &mut [WebsiteTrendBucket], start: i64, end: i64) {
    if end <= start || slots.is_empty() {
        return;
    }
    let mut idx = slots.partition_point(|slot| slot.end_ms <= start);
    while idx < slots.len() && slots[idx].start_ms < end {
        let overlap = end.min(slots[idx].end_ms) - start.max(slots[idx].start_ms);
        if overlap > 0 {
            slots[idx].browser_foreground_ms += overlap;
        }
        idx += 1;
    }
}

fn add_domain_interval_to_trend(
    slots: &mut [WebsiteTrendBucket],
    slot_domains: &mut [HashMap<String, i64>],
    start: i64,
    end: i64,
    domain: &str,
) {
    if end <= start || slots.is_empty() {
        return;
    }
    let mut idx = slots.partition_point(|slot| slot.end_ms <= start);
    while idx < slots.len() && slots[idx].start_ms < end {
        let overlap = end.min(slots[idx].end_ms) - start.max(slots[idx].start_ms);
        if overlap > 0 {
            slots[idx].attributed_ms += overlap;
            *slot_domains[idx].entry(domain.to_owned()).or_insert(0) += overlap;
        }
        idx += 1;
    }
}

/// Join segments of the same site separated by a minor seam, oldest first.
fn merge_visits(segments: &[FusedSegment]) -> Vec<FusedSegment> {
    let mut ordered: Vec<&FusedSegment> = segments.iter().collect();
    ordered.sort_by(|a, b| {
        a.started_at
            .cmp(&b.started_at)
            .then_with(|| a.ended_at.cmp(&b.ended_at))
            .then_with(|| a.domain.cmp(&b.domain))
    });

    let mut visits: Vec<FusedSegment> = Vec::new();
    for seg in ordered {
        match visits.last_mut() {
            Some(last)
                if last.domain == seg.domain
                    && seg.started_at <= last.ended_at.saturating_add(MERGE_GAP_MS) =>
            {
                last.ended_at = last.ended_at.max(seg.ended_at);
                last.duration_ms += seg.duration_ms;
            }
            _ => visits.push(seg.clone()),
        }
    }
    visits.retain(|visit| visit.duration_ms > 0);
    visits
}

fn compute_dwell_summary(visits: &[FusedSegment]) -> WebsiteDwellSummary {
    let mut dwell = WebsiteDwellSummary::default();
    for visit in visits {
        let (ms, count) = match DwellTier::of(visit.duration_ms) {
            DwellTier::Glance => (&mut dwell.glance_ms, &mut dwell.glance_count),
            DwellTier::Sit => (&mut dwell.sit_ms, &mut dwell.sit_count),
            DwellTier::Deep => (&mut dwell.deep_ms, &mut dwell.deep_count),
        };
        *ms += visit.duration_ms;
        *count += 1;
    }
    dwell
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn compute_visits(
    main_conn: &Connection,
    browser_facts: &[RawSiteFact],
    sources: &[SourceMetadata],
    start_ms: i64,
    end_ms: i64,
    filter: &WebsiteVisitFilter,
    offset: usize,
    limit: usize,
) -> rusqlite::Result<WebsiteVisits> {
    fn given(value: &Option<String>) -> Option<&str> {
        value.as_deref().map(str::trim).filter(|s| !s.is_empty())
    }
    let fused = fuse_range(
        main_conn,
        browser_facts,
        sources,
        start_ms,
        end_ms,
        given(&filter.browser_bundle_id),
        given(&filter.source_id),
    )?;
    let segments: Vec<FusedSegment> =
        fused.lanes.into_iter().flat_map(|lane| lane.segments).collect();
    // Merge before narrowing to a site, so a visit keeps the tier it has in the full list.
    let mut visits = merge_visits(&segments);
    if let Some(domain) = given(&filter.domain) {
        visits.retain(|visit| visit.domain == domain);
    }
    let dwell = compute_dwell_summary(&visits);
    // Ties go to the later visit, and to the site with more time.
    let longest = visits.iter().max_by_key(|visit| visit.duration_ms).cloned();
    let mut by_site: BTreeMap<&str, (usize, i64)> = BTreeMap::new();
    for visit in &visits {
        let entry = by_site.entry(visit.domain.as_str()).or_default();
        entry.0 += 1;
        entry.1 += visit.duration_ms;
    }
    let most_frequent = by_site
        .into_iter()
        .max_by_key(|(_, score)| *score)
        .map(|(domain, (count, _))| WebsiteVisitCount { domain: domain.to_owned(), count });
    if let Some(tier) = filter.tier {
        visits.retain(|visit| DwellTier::of(visit.duration_ms) == tier);
    }
    Ok(WebsiteVisits {
        total: visits.len(),
        dwell,
        longest,
        most_frequent,
        visits: visits
            .into_iter()
            .rev()
            .skip(offset)
            .take(limit.min(MAX_VISIT_PAGE))
            .collect(),
    })
}

fn empty_summary(start_ms: i64, end_ms: i64, kind: String) -> WebsiteRangeSummary {
    WebsiteRangeSummary {
        start_ms,
        end_ms,
        kind,
        browser_foreground_ms: 0,
        attributed_ms: 0,
        unattributed_ms: 0,
        unique_domains: 0,
        segment_count: 0,
        dwell: WebsiteDwellSummary::default(),
        browsers: Vec::new(),
        sources: Vec::new(),
        domains: Vec::new(),
        trend: Vec::new(),
    }
}

pub(crate) fn compute_range_summary(
    main_conn: &Connection,
    browser_facts: &[RawSiteFact],
    sources: &[SourceMetadata],
    start_ms: i64,
    end_ms: i64,
    kind: &str,
    browser_filter: Option<&str>,
    source_filter: Option<&str>,
) -> rusqlite::Result<WebsiteRangeSummary> {
    if start_ms >= end_ms {
        return Ok(empty_summary(start_ms, end_ms, kind.to_owned()));
    }

    let unfiltered = fuse_range(
        main_conn,
        browser_facts,
        sources,
        start_ms,
        end_ms,
        None,
        None,
    )?;

    let browsers: Vec<BrowserAppSummary> = unfiltered
        .lanes
        .iter()
        .map(|lane| BrowserAppSummary {
            bundle_id: lane.app_bundle_id.clone(),
            app_name: lane.app_name.clone(),
            family: lane.family.clone(),
            foreground_ms: lane.foreground_ms,
            attributed_ms: lane.attributed_ms,
            unattributed_ms: lane.unattributed_ms,
        })
        .collect();

    let mut source_seg_counts: HashMap<&str, usize> = HashMap::new();
    let mut source_browser_ms: HashMap<&str, HashMap<&str, i64>> = HashMap::new();
    for lane in &unfiltered.lanes {
        for seg in &lane.segments {
            *source_seg_counts.entry(seg.source_id.as_str()).or_insert(0) += 1;
            *source_browser_ms
                .entry(seg.source_id.as_str())
                .or_default()
                .entry(lane.app_bundle_id.as_str())
                .or_insert(0) += seg.duration_ms;
        }
    }

    let source_options: Vec<WebsiteSourceOption> = sources
        .iter()
        .map(|src| {
            let inferred_bundle = source_browser_ms
                .get(src.source_id.as_str())
                .and_then(|map| {
                    map.iter()
                        .max_by(|(a_id, a_ms), (b_id, b_ms)| a_ms.cmp(b_ms).then_with(|| b_id.cmp(a_id)))
                        .map(|(id, _)| (*id).to_owned())
                });
            let browser_bundle_id = src
                .manual_bundle_id
                .as_deref()
                .or(src.detected_bundle_id.as_deref())
                .map(|id| canonical_id(id).into_owned())
                .or(inferred_bundle);
            let family = src.detected_family.clone().or_else(|| {
                browser_bundle_id
                    .as_deref()
                    .and_then(classify_browser_family)
                    .map(str::to_owned)
            });
            WebsiteSourceOption {
                source_id: src.source_id.clone(),
                label: src.label.clone(),
                browser_bundle_id,
                family,
                record_count: source_seg_counts.get(src.source_id.as_str()).copied().unwrap_or(0),
            }
        })
        .collect();

    let filtered = if browser_filter.is_none() && source_filter.is_none() {
        unfiltered
    } else {
        fuse_range(
            main_conn,
            browser_facts,
            sources,
            start_ms,
            end_ms,
            browser_filter,
            source_filter,
        )?
    };

    let mut trend = build_trend_slots(main_conn, start_ms, end_ms, kind)?;
    let mut slot_domains: Vec<HashMap<String, i64>> = vec![HashMap::new(); trend.len()];
    let mut domain_acc: HashMap<String, (i64, usize, BTreeSet<String>, i64)> = HashMap::new();
    let mut all_segments: Vec<FusedSegment> = Vec::new();

    for lane in &filtered.lanes {
        for &(s, e) in &lane.fg_intervals {
            add_foreground_interval_to_trend(&mut trend, s, e);
        }
        for seg in &lane.segments {
            add_domain_interval_to_trend(
                &mut trend,
                &mut slot_domains,
                seg.started_at,
                seg.ended_at,
                &seg.domain,
            );
            let entry = domain_acc
                .entry(seg.domain.clone())
                .or_insert_with(|| (0, 0, BTreeSet::new(), 0));
            entry.0 += seg.duration_ms;
            entry.1 += 1;
            entry.2.insert(seg.app_bundle_id.clone());
            entry.3 = entry.3.max(seg.ended_at);
            all_segments.push(seg.clone());
        }
    }

    let dwell = compute_dwell_summary(&merge_visits(&all_segments));
    let unique_domains = domain_acc.len();
    let segment_count = all_segments.len();

    let mut domains: Vec<WebsiteDomainSummary> = domain_acc
        .into_iter()
        .map(
            |(domain, (duration_ms, seg_count, browsers_set, last_visited_at))| {
                WebsiteDomainSummary {
                    domain,
                    duration_ms,
                    share_of_attributed: if filtered.attributed_ms > 0 {
                        duration_ms as f64 / filtered.attributed_ms as f64
                    } else {
                        0.0
                    },
                    share_of_browser: if filtered.browser_foreground_ms > 0 {
                        duration_ms as f64 / filtered.browser_foreground_ms as f64
                    } else {
                        0.0
                    },
                    segment_count: seg_count,
                    browsers: browsers_set.into_iter().collect(),
                    last_visited_at,
                }
            },
        )
        .collect();
    domains.sort_by(|a, b| {
        b.duration_ms
            .cmp(&a.duration_ms)
            .then_with(|| a.domain.cmp(&b.domain))
    });
    domains.truncate(MAX_SUMMARY_DOMAINS);

    // Any site can be picked out in the chart, so every slot keeps all of its sites.
    for (slot, domain_map) in trend.iter_mut().zip(slot_domains) {
        slot.unattributed_ms = slot.browser_foreground_ms.saturating_sub(slot.attributed_ms);
        let mut slices: Vec<WebsiteTrendDomainSlice> = domain_map
            .into_iter()
            .filter(|(_, ms)| *ms > 0)
            .map(|(domain, duration_ms)| WebsiteTrendDomainSlice {
                domain,
                duration_ms,
            })
            .collect();
        slices.sort_by(|a, b| {
            b.duration_ms
                .cmp(&a.duration_ms)
                .then_with(|| a.domain.cmp(&b.domain))
        });
        slot.by_domain = slices;
    }

    Ok(WebsiteRangeSummary {
        start_ms,
        end_ms,
        kind: kind.to_owned(),
        browser_foreground_ms: filtered.browser_foreground_ms,
        attributed_ms: filtered.attributed_ms,
        unattributed_ms: filtered.unattributed_ms,
        unique_domains,
        segment_count,
        dwell,
        browsers,
        sources: source_options,
        domains,
        trend,
    })
}

pub(crate) fn compute_timeline(
    main_conn: &Connection,
    browser_facts: &[RawSiteFact],
    sources: &[SourceMetadata],
    start_ms: i64,
    end_ms: i64,
) -> rusqlite::Result<WebsiteTimelineData> {
    if start_ms >= end_ms {
        return Ok(WebsiteTimelineData { lanes: Vec::new() });
    }
    let fused = fuse_range(
        main_conn,
        browser_facts,
        sources,
        start_ms,
        end_ms,
        None,
        None,
    )?;

    let mut lanes = Vec::new();
    for lane in fused.lanes {
        if lane.attributed_ms <= 0 {
            continue;
        }
        let mut by_domain: BTreeMap<String, (i64, Vec<TimelineWebsiteBlock>)> = BTreeMap::new();
        for seg in &lane.segments {
            let entry = by_domain
                .entry(seg.domain.clone())
                .or_insert_with(|| (0, Vec::new()));
            entry.0 += seg.duration_ms;
            if let Some(last) = entry.1.last_mut() {
                if last.ended_at == seg.started_at && last.source_id == seg.source_id {
                    last.ended_at = seg.ended_at;
                    last.duration_ms += seg.duration_ms;
                    continue;
                }
            }
            entry.1.push(TimelineWebsiteBlock {
                started_at: seg.started_at,
                ended_at: seg.ended_at,
                duration_ms: seg.duration_ms,
                source_id: seg.source_id.clone(),
            });
        }

        let mut domains: Vec<TimelineDomainLane> = by_domain
            .into_iter()
            .map(|(domain, (duration_ms, blocks))| TimelineDomainLane {
                domain,
                duration_ms,
                blocks,
            })
            .collect();
        domains.sort_by(|a, b| {
            b.duration_ms
                .cmp(&a.duration_ms)
                .then_with(|| a.domain.cmp(&b.domain))
        });

        let unattributed_blocks =
            compute_unattributed_blocks(&lane.fg_intervals, &lane.segments);

        lanes.push(BrowserWebsiteLane {
            app_bundle_id: lane.app_bundle_id,
            app_name: lane.app_name,
            browser_foreground_ms: lane.foreground_ms,
            attributed_ms: lane.attributed_ms,
            unattributed_ms: lane.unattributed_ms,
            domains,
            unattributed_blocks,
        });
    }

    Ok(WebsiteTimelineData { lanes })
}

pub(crate) fn resolve_report_period(
    report_date: &str,
    report_type: &str,
) -> Result<Option<(String, String, String)>, String> {
    match report_type {
        "year" => Ok(None),
        "day" => {
            let parsed = NaiveDate::parse_from_str(report_date, "%Y-%m-%d")
                .map_err(|_| "无效的报告日期".to_owned())?;
            let day = parsed.format("%Y-%m-%d").to_string();
            Ok(Some((day.clone(), day.clone(), day)))
        }
        "week" => {
            let week_start = week_start_of(report_date).map_err(|e| e.to_string())?;
            let week_end = add_days(&week_start, 6).map_err(|e| e.to_string())?;
            Ok(Some((week_start.clone(), week_start, week_end)))
        }
        "month" => {
            let month_start = month_start_of(report_date).map_err(|e| e.to_string())?;
            let month_end = month_end_of(report_date).map_err(|e| e.to_string())?;
            Ok(Some((month_start.clone(), month_start, month_end)))
        }
        other => Err(format!("未知的报告类型：{other}")),
    }
}

pub(crate) fn compute_report_websites(
    main_conn: &Connection,
    browser_sync: &BrowserSync,
    report_date: &str,
    report_type: &str,
) -> Result<Option<WebsiteReportSnapshot>, String> {
    let Some((norm_date, from_date, to_date)) = resolve_report_period(report_date, report_type)?
    else {
        return Ok(None);
    };
    let next_day = add_days(&to_date, 1).map_err(|e| e.to_string())?;
    let start_ms = local_midnight_ms(main_conn, &from_date).map_err(|e| e.to_string())?;
    let end_ms = local_midnight_ms(main_conn, &next_day).map_err(|e| e.to_string())?;
    if start_ms >= end_ms {
        return Ok(None);
    }

    let (sources, facts) = browser_sync.load_fusion_inputs(start_ms, end_ms)?;
    if facts.is_empty() {
        return Ok(None);
    }

    let fused = fuse_range(main_conn, &facts, &sources, start_ms, end_ms, None, None)
        .map_err(|e| e.to_string())?;
    if fused.attributed_ms <= 0 {
        return Ok(None);
    }

    let browsers: Vec<ReportWebsiteBrowser> = fused
        .lanes
        .iter()
        .map(|lane| ReportWebsiteBrowser {
            bundle_id: lane.app_bundle_id.clone(),
            app_name: lane.app_name.clone(),
            foreground_ms: lane.foreground_ms,
            attributed_ms: lane.attributed_ms,
            unattributed_ms: lane.unattributed_ms,
        })
        .collect();

    let mut domain_acc: HashMap<String, (i64, usize)> = HashMap::new();
    for lane in &fused.lanes {
        for seg in &lane.segments {
            let entry = domain_acc.entry(seg.domain.clone()).or_insert((0, 0));
            entry.0 += seg.duration_ms;
            entry.1 += 1;
        }
    }
    let unique_domains = domain_acc.len();
    let mut top_domains: Vec<ReportWebsiteDomain> = domain_acc
        .into_iter()
        .map(|(domain, (duration_ms, segment_count))| ReportWebsiteDomain {
            domain,
            duration_ms,
            share_of_attributed: if fused.attributed_ms > 0 {
                duration_ms as f64 / fused.attributed_ms as f64
            } else {
                0.0
            },
            share_of_browser: if fused.browser_foreground_ms > 0 {
                duration_ms as f64 / fused.browser_foreground_ms as f64
            } else {
                0.0
            },
            segment_count,
        })
        .collect();
    top_domains.sort_by(|a, b| {
        b.duration_ms
            .cmp(&a.duration_ms)
            .then_with(|| a.domain.cmp(&b.domain))
    });
    top_domains.truncate(MAX_REPORT_TOP_DOMAINS);

    Ok(Some(WebsiteReportSnapshot {
        report_date: norm_date,
        report_type: report_type.to_owned(),
        generated_at_ms: crate::time::now_ms(),
        browser_foreground_ms: fused.browser_foreground_ms,
        attributed_ms: fused.attributed_ms,
        unattributed_ms: fused.unattributed_ms,
        unique_domains,
        browsers,
        top_domains,
    }))
}

pub(crate) fn sync_report_website_snapshot(
    main_conn: &Connection,
    browser_sync: &BrowserSync,
    report_date: &str,
    report_type: &str,
) {
    let Ok(Some((norm_date, _, _))) = resolve_report_period(report_date, report_type) else {
        return;
    };
    let _ = browser_sync.refresh_report_snapshot(&norm_date, report_type, || {
        let Some(snapshot) = compute_report_websites(main_conn, browser_sync, &norm_date, report_type)?
        else {
            return Ok(None);
        };
        let json = serde_json::to_string(&snapshot).map_err(|e| e.to_string())?;
        Ok(Some((snapshot.generated_at_ms, json)))
    });
}

#[tauri::command]
pub(crate) async fn browser_fusion_availability(
    app: tauri::AppHandle,
) -> Result<BrowserFusionAvailability, String> {
    let Some(browser) = app
        .try_state::<Arc<BrowserSync>>()
        .map(|s| Arc::clone(s.inner()))
    else {
        return Ok(BrowserFusionAvailability {
            enabled: false,
            has_sources: false,
            has_records: false,
        });
    };
    crate::db::run_blocking(move || {
        let (has_sources, has_records) = browser.availability()?;
        Ok(BrowserFusionAvailability {
            enabled: true,
            has_sources,
            has_records,
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn browser_fusion_summary(
    app: tauri::AppHandle,
    start_ms: i64,
    end_ms: i64,
    kind: String,
    browser_bundle_id: Option<String>,
    source_id: Option<String>,
) -> Result<WebsiteRangeSummary, String> {
    let kind_norm = match kind.as_str() {
        "day" | "week" | "month" => kind,
        _ => return Err("无效的时间周期类型".to_owned()),
    };
    let (Some(browser), Some(db_path)) = (
        app.try_state::<Arc<BrowserSync>>()
            .map(|s| Arc::clone(s.inner())),
        app.try_state::<DbPath>().map(|p| p.0.clone()),
    ) else {
        return Ok(empty_summary(start_ms, end_ms, kind_norm));
    };
    if start_ms >= end_ms {
        return Ok(empty_summary(start_ms, end_ms, kind_norm));
    }

    crate::db::run_blocking(move || {
        let (sources, facts) = browser.load_fusion_inputs(start_ms, end_ms)?;
        let main_conn =
            crate::db::open_connection(&db_path).map_err(|e| e.to_string())?;
        compute_range_summary(
            &main_conn,
            &facts,
            &sources,
            start_ms,
            end_ms,
            &kind_norm,
            browser_bundle_id.as_deref().filter(|s| !s.is_empty()),
            source_id.as_deref().filter(|s| !s.is_empty()),
        )
        .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub(crate) async fn browser_fusion_visits(
    app: tauri::AppHandle,
    start_ms: i64,
    end_ms: i64,
    filter: WebsiteVisitFilter,
    offset: usize,
    limit: usize,
) -> Result<WebsiteVisits, String> {
    let (Some(browser), Some(db_path)) = (
        app.try_state::<Arc<BrowserSync>>()
            .map(|s| Arc::clone(s.inner())),
        app.try_state::<DbPath>().map(|p| p.0.clone()),
    ) else {
        return Ok(WebsiteVisits::default());
    };
    if start_ms >= end_ms {
        return Ok(WebsiteVisits::default());
    }

    crate::db::run_blocking(move || {
        let (sources, facts) = browser.load_fusion_inputs(start_ms, end_ms)?;
        let main_conn =
            crate::db::open_connection(&db_path).map_err(|e| e.to_string())?;
        compute_visits(&main_conn, &facts, &sources, start_ms, end_ms, &filter, offset, limit)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub(crate) async fn browser_fusion_timeline(
    app: tauri::AppHandle,
    start_ms: i64,
    end_ms: i64,
) -> Result<WebsiteTimelineData, String> {
    let (Some(browser), Some(db_path)) = (
        app.try_state::<Arc<BrowserSync>>()
            .map(|s| Arc::clone(s.inner())),
        app.try_state::<DbPath>().map(|p| p.0.clone()),
    ) else {
        return Ok(WebsiteTimelineData { lanes: Vec::new() });
    };
    if start_ms >= end_ms {
        return Ok(WebsiteTimelineData { lanes: Vec::new() });
    }

    crate::db::run_blocking(move || {
        let (sources, facts) = browser.load_fusion_inputs(start_ms, end_ms)?;
        let main_conn =
            crate::db::open_connection(&db_path).map_err(|e| e.to_string())?;
        compute_timeline(&main_conn, &facts, &sources, start_ms, end_ms)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub(crate) async fn get_report_websites(
    app: tauri::AppHandle,
    report_date: String,
    report_type: String,
) -> Result<Option<WebsiteReportSnapshot>, String> {
    if report_type == "year" {
        return Ok(None);
    }
    let Some((norm_date, _, _)) = resolve_report_period(&report_date, &report_type)? else {
        return Ok(None);
    };
    let (Some(browser), Some(db_path)) = (
        app.try_state::<Arc<BrowserSync>>()
            .map(|s| Arc::clone(s.inner())),
        app.try_state::<DbPath>().map(|p| p.0.clone()),
    ) else {
        return Ok(None);
    };

    crate::db::run_blocking(move || {
        if let Some(json) = browser.get_report_snapshot(&norm_date, &report_type)? {
            if let Ok(snapshot) = serde_json::from_str::<WebsiteReportSnapshot>(&json) {
                // 旧快照中的多条版本路径需要重新按前台区间合并，不能只改 ID。
                if snapshot.browsers.iter().all(|b| canonical_id(&b.bundle_id) == b.bundle_id.as_str()) {
                    return Ok(Some(snapshot));
                }
            }
        }
        let main_conn =
            crate::db::open_connection(&db_path).map_err(|e| e.to_string())?;
        compute_report_websites(&main_conn, &browser, &norm_date, &report_type)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use snoop_browser_native_bridge::BrowserHint;
    use std::sync::atomic::AtomicBool;

    fn setup_main_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE activity_buckets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                bucket_start INTEGER NOT NULL,
                duration_ms INTEGER NOT NULL,
                app_name TEXT NOT NULL,
                app_bundle_id TEXT NOT NULL,
                source TEXT NOT NULL DEFAULT 'snoop'
            );",
        )
        .unwrap();
        conn
    }

    fn insert_bucket(
        conn: &Connection,
        start: i64,
        dur: i64,
        bundle_id: &str,
        app_name: &str,
        source: &str,
    ) {
        conn.execute(
            "INSERT INTO activity_buckets (bucket_start, duration_ms, app_name, app_bundle_id, source)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![start, dur, app_name, bundle_id, source],
        )
        .unwrap();
    }

    fn src(
        id: &str,
        detected_bundle_id: Option<&str>,
        detected_family: Option<&str>,
        manual_bundle_id: Option<&str>,
    ) -> SourceMetadata {
        SourceMetadata {
            source_id: id.to_owned(),
            detected_bundle_id: detected_bundle_id.map(str::to_owned),
            detected_family: detected_family.map(str::to_owned),
            manual_bundle_id: manual_bundle_id.map(str::to_owned),
            label: None,
        }
    }

    fn site_fact(src_id: &str, seq: i64, domain: &str, start: i64, end: i64) -> RawSiteFact {
        RawSiteFact {
            source_id: src_id.to_owned(),
            seq,
            part: 0,
            domain: domain.to_owned(),
            started_at: start,
            ended_at: end,
        }
    }

    #[test]
    fn classifies_macos_and_windows_browser_families() {
        assert_eq!(classify_browser_family("com.google.Chrome"), Some("chrome"));
        assert_eq!(
            classify_browser_family("com.google.Chrome.canary"),
            Some("chrome")
        );
        assert_eq!(
            classify_browser_family("com.microsoft.edgemac"),
            Some("edge")
        );
        assert_eq!(
            classify_browser_family("com.microsoft.edgemac.Beta"),
            Some("edge")
        );
        assert_eq!(
            classify_browser_family(r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
            Some("chrome")
        );
        assert_eq!(
            classify_browser_family(r"C:\Program Files (x86)\Microsoft\Edge\Application\MSEDGE.EXE"),
            Some("edge")
        );
        assert_eq!(classify_browser_family("com.apple.Safari"), None);
        assert_eq!(classify_browser_family("com.microsoft.VSCode"), None);
    }

    #[test]
    fn browser_updates_preserve_binding_filter_and_timeline_identity() {
        let conn = setup_main_db();
        let base = local_midnight_ms(&conn, "2026-06-01").unwrap();
        let end = local_midnight_ms(&conn, "2026-06-02").unwrap();
        let old = r"C:\Users\User\AppData\Local\Browser\app-1.2.3\browser.exe";
        let new = old.replace("1.2.3", "1.2.4");
        let other = old.replace(r"\Browser\", r"\BrowserBeta\");
        let stable = canonical_id(old);
        assert_ne!(stable, old);
        insert_bucket(&conn, base, 5_000, old, "Old", "snoop");
        insert_bucket(&conn, base + 5_000, 5_000, &new, "Browser", "snoop");
        insert_bucket(&conn, base + 10_000, 5_000, &other, "Browser", "snoop");
        let sources = [
            src("manual", None, None, Some(old)),
            src("detected", Some(&new), None, None),
        ];
        let facts = [
            site_fact("detected", 1, "a.example", base, base + 5_000),
            site_fact("manual", 1, "b.example", base + 5_000, base + 15_000),
        ];

        let options = discover_browser_apps(Some(&conn), &sources);
        assert_eq!(options.len(), 1);
        assert_eq!(options[0].bundle_id, stable.as_ref());
        assert_eq!(options[0].app_name, "Browser");
        let summary = compute_range_summary(
            &conn, &facts, &sources, base, end, "day", Some(old), None,
        ).unwrap();
        assert_eq!(summary.browsers.len(), 1);
        assert_eq!(summary.attributed_ms, 10_000);
        assert!(summary.sources.iter().all(|s| s.browser_bundle_id.as_deref() == Some(&*stable)));
        let visits = compute_visits(
            &conn, &facts, &sources, base, end,
            &WebsiteVisitFilter { browser_bundle_id: Some(old.to_owned()), ..Default::default() },
            0, 10,
        ).unwrap();
        assert_eq!(visits.total, 2);
        assert!(visits.visits.iter().all(|v| v.app_bundle_id == *stable));
        let timeline = compute_timeline(&conn, &facts, &sources, base, end).unwrap();
        assert_eq!(timeline.lanes.len(), 1);
        assert_eq!(timeline.lanes[0].app_bundle_id, stable.as_ref());
        assert_eq!(timeline.lanes[0].browser_foreground_ms, 10_000);
    }

    #[test]
    fn source_attribution_follows_four_tier_priority() {
        let active = vec![
            "com.google.Chrome".to_owned(),
            "com.google.Chrome.canary".to_owned(),
            "com.microsoft.edgemac".to_owned(),
            r"C:\Program Files\Google\Chrome\Application\chrome.exe".to_owned(),
        ];

        // Tier 1: manual wins over detected, never falls back even if absent.
        let s1 = src(
            "s1",
            Some("com.google.Chrome"),
            Some("chrome"),
            Some("com.microsoft.edgemac"),
        );
        assert_eq!(
            resolve_source_targets(&s1, &active),
            vec!["com.microsoft.edgemac"]
        );
        let s1_missing = src(
            "s1m",
            Some("com.google.Chrome"),
            Some("chrome"),
            Some("com.brave.Browser"),
        );
        assert!(resolve_source_targets(&s1_missing, &active).is_empty());

        // Tier 1 Windows case-insensitive match.
        let s1_win = src(
            "s1w",
            None,
            None,
            Some(r"c:\program files\google\chrome\application\CHROME.EXE"),
        );
        assert_eq!(
            resolve_source_targets(&s1_win, &active),
            vec![r"C:\Program Files\Google\Chrome\Application\chrome.exe"]
        );

        // Tier 2: exact detected bundle ID match when present.
        let s2 = src("s2", Some("com.google.Chrome"), Some("chrome"), None);
        assert_eq!(
            resolve_source_targets(&s2, &active),
            vec!["com.google.Chrome"]
        );

        // Tier 2 fallback: detected bundle ID absent -> falls back to same family.
        let s2_fb = src("s2fb", Some("com.google.Chrome.beta"), Some("chrome"), None);
        let fb_targets = resolve_source_targets(&s2_fb, &active);
        assert_eq!(fb_targets.len(), 3);
        assert!(fb_targets.contains(&"com.google.Chrome".to_owned()));
        assert!(fb_targets.contains(&"com.google.Chrome.canary".to_owned()));
        assert!(!fb_targets.contains(&"com.microsoft.edgemac".to_owned()));

        // Tier 3: detected family only.
        let s3 = src("s3", None, Some("edge"), None);
        assert_eq!(
            resolve_source_targets(&s3, &active),
            vec!["com.microsoft.edgemac"]
        );

        // Tier 4: legacy v1 source matches all known Chromium browsers.
        let s4 = src("s4", None, None, None);
        assert_eq!(resolve_source_targets(&s4, &active).len(), 4);
    }

    #[test]
    fn intersection_skips_tai_merges_gaps_deduplicates_sources_and_computes_complement() {
        let conn = setup_main_db();
        let base = local_midnight_ms(&conn, "2026-06-01").unwrap();
        let day_end = local_midnight_ms(&conn, "2026-06-02").unwrap();

        // Two Chrome buckets separated by 500ms (<= 1000ms) -> merged into [base+10_000, base+20_500) = 10_500ms.
        insert_bucket(&conn, base + 10_000, 5_000, "com.google.Chrome", "Chrome", "snoop");
        insert_bucket(&conn, base + 15_500, 5_000, "com.google.Chrome", "Chrome", "snoop");
        // Another Chrome bucket with gap > 1000ms: [base+30_000, base+40_000) = 10_000ms.
        insert_bucket(&conn, base + 30_000, 10_000, "com.google.Chrome", "Chrome", "snoop");
        // Tai coarse bucket MUST be ignored!
        insert_bucket(&conn, base + 50_000, 60_000, "com.google.Chrome", "Chrome", "tai");
        // Non-browser app MUST be ignored!
        insert_bucket(&conn, base + 10_000, 50_000, "com.microsoft.VSCode", "VS Code", "snoop");

        let sources = vec![
            src("src_a", Some("com.google.Chrome"), Some("chrome"), None),
            src("src_b", Some("com.google.Chrome"), Some("chrome"), None),
        ];

        // Multi-source overlapping facts:
        // src_a: [base+5_000, base+16_000) example.com (starts before fg, crosses 500ms merged gap)
        // src_b: [base+12_000, base+19_000) github.com (overlaps src_a -> trimmed to [base+16_000, base+19_000))
        // src_b: [base+32_000, base+35_000) rust-lang.org (inside second fg interval)
        let facts = vec![
            site_fact("src_a", 1, "example.com", base + 5_000, base + 16_000),
            site_fact("src_b", 1, "github.com", base + 12_000, base + 19_000),
            site_fact("src_b", 2, "rust-lang.org", base + 32_000, base + 35_000),
        ];

        let summary = compute_range_summary(
            &conn, &facts, &sources, base, day_end, "day", None, None,
        )
        .unwrap();

        // Total fg = 10_500 + 10_000 = 20_500ms (Tai excluded!)
        assert_eq!(summary.browser_foreground_ms, 20_500);
        // example.com: [10_000, 16_000) = 6_000
        // github.com:  [16_000, 19_000) = 3_000
        // rust-lang.org: [32_000, 35_000) = 3_000
        assert_eq!(summary.attributed_ms, 12_000);
        assert_eq!(summary.unattributed_ms, 8_500);
        assert_eq!(summary.unique_domains, 3);
        assert_eq!(summary.domains[0].domain, "example.com");
        assert_eq!(summary.domains[0].duration_ms, 6_000);
        assert_eq!(summary.trend.len(), 24);
        assert_eq!(
            summary.trend.iter().map(|t| t.attributed_ms).sum::<i64>(),
            summary.attributed_ms
        );
        assert_eq!(
            summary
                .trend
                .iter()
                .map(|t| t.browser_foreground_ms)
                .sum::<i64>(),
            summary.browser_foreground_ms
        );

        let timeline = compute_timeline(&conn, &facts, &sources, base, day_end).unwrap();
        assert_eq!(timeline.lanes.len(), 1);
        let lane = &timeline.lanes[0];
        assert_eq!(lane.browser_foreground_ms, 20_500);
        assert_eq!(lane.attributed_ms, 12_000);
        assert_eq!(lane.unattributed_ms, 8_500);
        // Exact unattributed complement:
        // [base+19_000, base+20_500) = 1_500
        // [base+30_000, base+32_000) = 2_000
        // [base+35_000, base+40_000) = 5_000
        assert_eq!(
            lane.unattributed_blocks,
            vec![
                TimeBlock {
                    started_at: base + 19_000,
                    ended_at: base + 20_500,
                    duration_ms: 1_500,
                },
                TimeBlock {
                    started_at: base + 30_000,
                    ended_at: base + 32_000,
                    duration_ms: 2_000,
                },
                TimeBlock {
                    started_at: base + 35_000,
                    ended_at: base + 40_000,
                    duration_ms: 5_000,
                },
            ]
        );
        assert_eq!(
            lane.unattributed_blocks
                .iter()
                .map(|b| b.duration_ms)
                .sum::<i64>(),
            lane.unattributed_ms
        );
    }

    #[test]
    fn report_website_snapshot_isolates_to_browser_db_and_rejects_year() {
        let dir = tempfile::tempdir().unwrap();
        let sync = BrowserSync::new(dir.path(), Arc::new(AtomicBool::new(false))).unwrap();
        let main_conn = setup_main_db();
        let day_start = local_midnight_ms(&main_conn, "2026-06-03").unwrap(); // Wednesday

        insert_bucket(
            &main_conn,
            day_start + 60_000,
            60_000,
            "com.google.Chrome",
            "Google Chrome",
            "snoop",
        );

        // Pair a Chrome source via native-host BrowserHint and ingest one fact.
        let origin = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/";
        let hint = BrowserHint {
            bundle_id: Some("com.google.Chrome".to_owned()),
            family: Some("chrome".to_owned()),
        };
        let hello = sync.handle_with_browser(
            "c1",
            origin,
            Some(&hint),
            json!({"type":"hello", "supportedProtocolVersions":[1]}),
        );
        let conn_id = hello["connectionId"].as_str().unwrap().to_owned();
        let pending = sync.handle_with_browser(
            "c1",
            origin,
            Some(&hint),
            json!({"type":"pair", "protocolVersion":1, "connectionId":conn_id, "installationId":"inst1", "profileInstanceId":"prof1"}),
        );
        assert_eq!(pending["type"], "pending");
        sync.decide(&conn_id, true).unwrap();
        let ready = sync.handle_with_browser(
            "c1",
            origin,
            Some(&hint),
            json!({"type":"pairStatus", "protocolVersion":1, "connectionId":conn_id}),
        );
        assert_eq!(ready["type"], "ready");
        let stream_id = ready["streamId"].as_str().unwrap();
        let rules_ver = ready["rules"]["rulesVersion"].as_i64().unwrap();
        let ack = sync.handle_with_browser(
            "c1",
            origin,
            Some(&hint),
            json!({"type":"rulesAck", "protocolVersion":1, "connectionId":conn_id, "streamId":stream_id, "rulesVersion":rules_ver}),
        );
        assert_eq!(ack["type"], "state");
        let batch = sync.handle_with_browser(
            "c1",
            origin,
            Some(&hint),
            json!({
                "type":"batch", "protocolVersion":1, "connectionId":conn_id, "streamId":stream_id, "rulesVersion":rules_ver,
                "items":[{"kind":"fact","seq":1,"domain":"example.com","startedAt":day_start + 70_000,"endedAt":day_start + 115_000}]
            }),
        );
        assert_eq!(batch["ackedThrough"], 1);

        // Year reports MUST always return None.
        assert_eq!(
            compute_report_websites(&main_conn, &sync, "2026-06-03", "year").unwrap(),
            None
        );

        // Sync snapshot for Wednesday's day & week reports -> saved ONLY in browser.db.
        sync_report_website_snapshot(&main_conn, &sync, "2026-06-03", "day");
        sync_report_website_snapshot(&main_conn, &sync, "2026-06-03", "week");

        let day_raw = sync
            .get_report_snapshot("2026-06-03", "day")
            .unwrap()
            .expect("day snapshot");
        let day_snap: WebsiteReportSnapshot = serde_json::from_str(&day_raw).unwrap();
        assert_eq!(day_snap.report_date, "2026-06-03");
        assert_eq!(day_snap.browser_foreground_ms, 60_000);
        assert_eq!(day_snap.attributed_ms, 45_000);
        assert_eq!(day_snap.unattributed_ms, 15_000);
        assert_eq!(day_snap.unique_domains, 1);
        assert_eq!(day_snap.top_domains[0].domain, "example.com");
        assert_eq!(day_snap.top_domains[0].duration_ms, 45_000);

        // Week snapshot is normalized to Monday 2026-06-01.
        let week_raw = sync
            .get_report_snapshot("2026-06-01", "week")
            .unwrap()
            .expect("week snapshot");
        let week_snap: WebsiteReportSnapshot = serde_json::from_str(&week_raw).unwrap();
        assert_eq!(week_snap.report_date, "2026-06-01");
        assert_eq!(week_snap.attributed_ms, 45_000);

        // main_conn still contains zero browser tables.
        let main_tables: i64 = main_conn
            .query_row(
                "SELECT count(*) FROM sqlite_schema WHERE name LIKE 'browser_%' OR name = 'site_facts'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(main_tables, 0);

        // Clearing website range wipes report snapshots too.
        sync.clear_range(day_start, day_start + 120_000, None)
            .unwrap();
        assert_eq!(sync.get_report_snapshot("2026-06-03", "day").unwrap(), None);
        assert_eq!(sync.get_report_snapshot("2026-06-01", "week").unwrap(), None);

        assert_eq!(
            resolve_report_period("2026-02-15", "month").unwrap(),
            Some((
                "2026-02-01".to_owned(),
                "2026-02-01".to_owned(),
                "2026-02-28".to_owned()
            ))
        );
    }

    #[test]
    fn crossing_midnight_preserves_the_original_source_priority() {
        let conn = setup_main_db();
        let midnight = local_midnight_ms(&conn, "2026-06-02").unwrap();
        let chrome = "com.google.Chrome";
        insert_bucket(&conn, midnight - 60_000, 120_000, chrome, "Chrome", "snoop");
        let sources = [
            src("z", Some(chrome), None, None),
            src("a", Some(chrome), None, None),
        ];
        // Both start before the daily boundary. The earlier source wins even
        // though its id sorts last, then the second takes over for 30 seconds.
        let facts = [
            site_fact("z", 1, "first.com", midnight - 60_000, midnight + 30_000),
            site_fact("a", 1, "second.com", midnight - 30_000, midnight + 60_000),
        ];
        let end = midnight + 60_000;
        let wide = fuse_range(&conn, &facts, &sources, midnight - 60_000, end, None, None).unwrap();
        let day = fuse_range(&conn, &facts, &sources, midnight, end, None, None).unwrap();
        let segments = &day.lanes[0].segments;
        assert_eq!(segments.len(), 2);
        assert_eq!(segments[0].domain, "first.com");
        assert_eq!(segments[0].started_at, midnight);
        assert_eq!(segments[0].duration_ms, 30_000);
        assert_eq!(segments[0].ended_at, wide.lanes[0].segments[0].ended_at);
        assert_eq!(segments[1], wide.lanes[0].segments[1]);
    }

    #[test]
    fn trend_keeps_period_leaders_ranked_below_eighth_in_each_slot() {
        let conn = setup_main_db();
        let base = local_midnight_ms(&conn, "2026-06-01").unwrap();
        let chrome = "com.google.Chrome";
        let hour = 3_600_000;
        insert_bucket(&conn, base, 2 * hour, chrome, "Chrome", "snoop");
        let sources = [src("s", Some(chrome), None, None)];
        let mut facts = Vec::new();
        for h in 0..2 {
            let mut cursor = base + h * hour;
            // Eight different sites per hour outrank the same five recurring
            // sites. Over both hours the recurring sites make up the top five.
            for i in 0..13 {
                let (domain, duration) = if i < 8 {
                    (format!("local{h}-{i}.com"), 90_000)
                } else {
                    (format!("leader{i}.com"), 60_000)
                };
                facts.push(site_fact(
                    "s",
                    h * 13 + i + 1,
                    &domain,
                    cursor,
                    cursor + duration,
                ));
                cursor += duration;
            }
        }
        let summary = compute_range_summary(
            &conn, &facts, &sources, base, base + 2 * hour, "day", None, None,
        )
        .unwrap();
        for leader in &summary.domains[..5] {
            assert_eq!(leader.duration_ms, 120_000);
            let plotted: i64 = summary
                .trend
                .iter()
                .flat_map(|slot| &slot.by_domain)
                .filter(|slice| slice.domain == leader.domain)
                .map(|slice| slice.duration_ms)
                .sum();
            assert_eq!(plotted, leader.duration_ms);
        }
        for slot in &summary.trend[..2] {
            assert!(slot.by_domain[..8]
                .iter()
                .all(|slice| slice.duration_ms == 90_000));
        }
    }

    #[test]
    fn week_trend_and_browser_source_filters_stay_exact() {
        let conn = setup_main_db();
        let mon = local_midnight_ms(&conn, "2026-06-01").unwrap();
        let wed = local_midnight_ms(&conn, "2026-06-03").unwrap();
        let next_mon = local_midnight_ms(&conn, "2026-06-08").unwrap();

        insert_bucket(&conn, mon + 10_000, 20_000, "com.google.Chrome", "Chrome", "snoop");
        insert_bucket(&conn, wed + 10_000, 30_000, "com.microsoft.edgemac", "Edge", "snoop");

        let sources = vec![
            src("s_chrome", Some("com.google.Chrome"), Some("chrome"), None),
            src("s_edge", Some("com.microsoft.edgemac"), Some("edge"), None),
        ];
        let facts = vec![
            site_fact("s_chrome", 1, "example.com", mon + 10_000, mon + 25_000),
            site_fact("s_edge", 1, "example.org", wed + 15_000, wed + 35_000),
        ];

        let all = compute_range_summary(&conn, &facts, &sources, mon, next_mon, "week", None, None)
            .unwrap();
        assert_eq!(all.trend.len(), 7);
        assert_eq!(all.browser_foreground_ms, 50_000);
        assert_eq!(all.attributed_ms, 35_000);
        assert_eq!(all.unattributed_ms, 15_000);
        assert_eq!(all.browsers.len(), 2);
        assert_eq!(all.trend[0].key, "2026-06-01");
        assert_eq!(all.trend[0].attributed_ms, 15_000);
        assert_eq!(all.trend[2].key, "2026-06-03");
        assert_eq!(all.trend[2].attributed_ms, 20_000);

        // Filtering by Edge still exposes both browsers in dropdown options, while metrics reflect Edge only.
        let edge_only = compute_range_summary(
            &conn,
            &facts,
            &sources,
            mon,
            next_mon,
            "week",
            Some("com.microsoft.edgemac"),
            None,
        )
        .unwrap();
        assert_eq!(edge_only.browsers.len(), 2);
        assert_eq!(edge_only.browser_foreground_ms, 30_000);
        assert_eq!(edge_only.attributed_ms, 20_000);
        assert_eq!(edge_only.unattributed_ms, 10_000);
        assert_eq!(edge_only.domains.len(), 1);
        assert_eq!(edge_only.domains[0].domain, "example.org");

        // Filtering by s_chrome reflects Chrome only.
        let chrome_src = compute_range_summary(
            &conn,
            &facts,
            &sources,
            mon,
            next_mon,
            "week",
            None,
            Some("s_chrome"),
        )
        .unwrap();
        assert_eq!(chrome_src.browser_foreground_ms, 20_000);
        assert_eq!(chrome_src.attributed_ms, 15_000);
        assert_eq!(chrome_src.domains[0].domain, "example.com");
    }

    #[test]
    fn dwell_tiers_merge_minor_seams_and_trend_buckets_expose_top_domains() {
        let conn = setup_main_db();
        let base = local_midnight_ms(&conn, "2026-06-01").unwrap();
        let day_end = local_midnight_ms(&conn, "2026-06-02").unwrap();
        let hour = 3_600_000i64;
        let min = 60_000i64;

        // Chrome foreground spans hours 09:00..12:00 continuously.
        insert_bucket(&conn, base + 9 * hour, 3 * hour, "com.google.Chrome", "Chrome", "snoop");
        let sources = vec![src("s1", Some("com.google.Chrome"), Some("chrome"), None)];

        // 1. Deep (>= 20m): two adjacent github.com segments separated by 500ms seam (10m + 12m = 22m).
        // 2. Sit (5m..20m): docs.rs spanning 09:55..10:03 (8m across hour boundary -> 5m in 09:00, 3m in 10:00).
        // 3. Glance (< 5m): two example.com segments separated by 2000ms (> 1000ms -> NOT merged! 3m + 3m = 2 glances).
        // 4. Ten distinct domains in hour 11:00 to verify top-8 cap & descending sort.
        let mut facts = vec![
            site_fact("s1", 1, "github.com", base + 9 * hour, base + 9 * hour + 10 * min),
            site_fact(
                "s1",
                2,
                "github.com",
                base + 9 * hour + 10 * min + 500,
                base + 9 * hour + 22 * min + 500,
            ),
            site_fact("s1", 3, "docs.rs", base + 9 * hour + 55 * min, base + 10 * hour + 3 * min),
            site_fact("s1", 4, "example.com", base + 10 * hour + 10 * min, base + 10 * hour + 13 * min),
            site_fact(
                "s1",
                5,
                "example.com",
                base + 10 * hour + 13 * min + 2_000,
                base + 10 * hour + 16 * min + 2_000,
            ),
        ];
        let mut cursor = base + 11 * hour;
        for i in 1..=10i64 {
            let dur = i * 10_000;
            facts.push(site_fact(
                "s1",
                10 + i,
                &format!("site{i:02}.example.org"),
                cursor,
                cursor + dur,
            ));
            cursor += dur + 2_000;
        }

        let summary = compute_range_summary(
            &conn, &facts, &sources, base, day_end, "day", None, None,
        )
        .unwrap();

        // Dwell invariant: glance + sit + deep == attributed_ms.
        assert_eq!(
            summary.dwell.glance_ms + summary.dwell.sit_ms + summary.dwell.deep_ms,
            summary.attributed_ms
        );
        assert_eq!(summary.dwell.deep_count, 1);
        assert_eq!(summary.dwell.deep_ms, 22 * min);
        assert_eq!(summary.dwell.sit_count, 1);
        assert_eq!(summary.dwell.sit_ms, 8 * min);
        // 2 example.com glances (3m each) + 10 siteXX glances (10s..100s = 550s).
        assert_eq!(summary.dwell.glance_count, 12);
        assert_eq!(summary.dwell.glance_ms, 6 * min + 550_000);

        // Hour 09:00 has github.com (22m) then docs.rs (5m).
        assert_eq!(
            summary.trend[9].by_domain,
            vec![
                WebsiteTrendDomainSlice {
                    domain: "github.com".to_owned(),
                    duration_ms: 22 * min,
                },
                WebsiteTrendDomainSlice {
                    domain: "docs.rs".to_owned(),
                    duration_ms: 5 * min,
                },
            ]
        );
        // Hour 10:00 has example.com (6m) then docs.rs (3m).
        assert_eq!(
            summary.trend[10].by_domain,
            vec![
                WebsiteTrendDomainSlice {
                    domain: "example.com".to_owned(),
                    duration_ms: 6 * min,
                },
                WebsiteTrendDomainSlice {
                    domain: "docs.rs".to_owned(),
                    duration_ms: 3 * min,
                },
            ]
        );
        // Hour 11:00 keeps all 10 domains, sorted descending (site10..site01).
        assert_eq!(summary.trend[11].by_domain.len(), 10);
        assert_eq!(summary.trend[11].by_domain[0].domain, "site10.example.org");
        assert_eq!(summary.trend[11].by_domain[0].duration_ms, 100_000);
        assert_eq!(summary.trend[11].by_domain[7].domain, "site03.example.org");
        assert_eq!(summary.trend[11].by_domain[7].duration_ms, 30_000);
        assert_eq!(summary.trend[11].by_domain[9].domain, "site01.example.org");

        let page = |filter: WebsiteVisitFilter, offset, limit| {
            compute_visits(&conn, &facts, &sources, base, day_end, &filter, offset, limit).unwrap()
        };
        // Visits use the same merged stays as the dwell tiers, newest first.
        let all = page(WebsiteVisitFilter::default(), 0, 100);
        assert_eq!(all.total, 14);
        assert_eq!(all.dwell, summary.dwell);
        assert_eq!(all.longest.as_ref(), all.visits.last());
        assert_eq!(
            all.most_frequent,
            Some(WebsiteVisitCount { domain: "example.com".to_owned(), count: 2 })
        );
        assert_eq!(all.visits[0].domain, "site10.example.org");
        assert_eq!(all.visits[13].domain, "github.com");
        assert_eq!(all.visits[13].duration_ms, 22 * min);
        assert_eq!(all.visits[13].ended_at, base + 9 * hour + 22 * min + 500);

        let second = page(WebsiteVisitFilter::default(), 5, 5);
        assert_eq!(second.total, 14);
        assert_eq!(second.visits, all.visits[5..10]);
        assert!(page(WebsiteVisitFilter::default(), 20, 5).visits.is_empty());

        // A tier narrows the list but not the tier totals beside it.
        let sit = page(WebsiteVisitFilter { tier: Some(DwellTier::Sit), ..Default::default() }, 0, 10);
        assert_eq!((sit.total, sit.visits[0].duration_ms), (1, 8 * min));
        assert_eq!(sit.longest, all.longest);
        assert_eq!(sit.visits[0].domain, "docs.rs");
        assert_eq!(sit.dwell, summary.dwell);

        let site = page(
            WebsiteVisitFilter { domain: Some("example.com".to_owned()), ..Default::default() },
            0,
            10,
        );
        assert_eq!((site.total, site.dwell.glance_count, site.dwell.deep_count), (2, 2, 0));
        // Equal stays: the later one is reported.
        assert_eq!(site.longest.unwrap().started_at, base + 10 * hour + 13 * min + 2_000);

        // A range selected in the chart clips visits at both ends.
        let clipped = compute_visits(
            &conn, &facts, &sources, base + 10 * hour, base + 11 * hour,
            &WebsiteVisitFilter::default(), 0, 10,
        )
        .unwrap();
        assert_eq!(clipped.total, 3);
        assert_eq!(clipped.visits[2].domain, "docs.rs");
        assert_eq!(clipped.visits[2].started_at, base + 10 * hour);
        assert_eq!(clipped.visits[2].duration_ms, 3 * min);
    }
}
