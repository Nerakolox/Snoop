use crate::db::{run_blocking, with_connection};
use rusqlite::{params_from_iter, Connection};
use serde::Serialize;
use std::path::PathBuf;
use tauri::{Manager, State};

pub struct DbPath(pub PathBuf);

#[derive(Clone, Serialize)]
pub struct AccessibilityStatus {
    pub granted: bool,
    pub reason: &'static str,
}

#[tauri::command]
pub fn get_accessibility_status() -> AccessibilityStatus {
    #[cfg(target_os = "macos")]
    let (granted, reason) = if crate::input_permission::InputPermission::InputMonitoring.granted() {
        (true, "granted")
    } else {
        (false, "untrusted")
    };
    #[cfg(target_os = "linux")]
    let (granted, reason) = crate::platform::linux::status();
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let (granted, reason) = (true, "granted");
    AccessibilityStatus { granted, reason }
}

#[derive(Serialize)]
pub struct Bucket {
    pub input_available: bool,
    pub id: i64,
    pub bucket_start: i64,
    pub duration_ms: i64,
    pub app_name: String,
    pub app_bundle_id: String,
    pub key_total: i64,
    pub mouse_left: i64,
    pub mouse_right: i64,
    pub mouse_middle: i64,
    pub mouse_back: i64,
    pub mouse_forward: i64,
    #[serde(skip_serializing_if = "is_zero")]
    pub mouse_extra: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mouse_extra_buttons: Option<std::collections::BTreeMap<u16, u32>>,
    pub mouse_move_dist: i64,
    pub scroll_dist: i64,
    pub long_press_count: i64,
    pub long_press_duration_ms: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub imported_period: Option<String>,
}

fn is_zero(count: &i64) -> bool {
    *count == 0
}

fn bucket_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Bucket> {
    Ok(Bucket {
        input_available: row.get(17)?,
        id: row.get(0)?,
        bucket_start: row.get(1)?,
        duration_ms: row.get(2)?,
        app_name: row.get(3)?,
        app_bundle_id: crate::app_identity_sql::read_id(row, 4)?,
        key_total: row.get(5)?,
        mouse_left: row.get(6)?,
        mouse_right: row.get(7)?,
        mouse_middle: row.get(8)?,
        mouse_back: row.get(9)?,
        mouse_forward: row.get(10)?,
        mouse_move_dist: row.get(11)?,
        scroll_dist: row.get(12)?,
        long_press_count: row.get(13)?,
        long_press_duration_ms: row.get(14)?,
        imported_period: row.get(18)?,
        mouse_extra: row.get(15)?,
        mouse_extra_buttons: row.get::<_, Option<String>>(16)?
            .and_then(|json| serde_json::from_str(&json).ok()),
    })
}

#[derive(Serialize)]
pub struct KeyDetail {
    pub key_code: String,
    pub count: i64,
}

#[derive(Serialize)]
pub struct AppRank {
    pub app_bundle_id: String,
    pub app_name: String,
    pub bucket_count: i64,
    pub total_sec: i64,
}

/// 一小时的聚合活跃度。
/// hour_start 已按 **本地时区** 对齐到整点（ms 时间戳），
/// 前端拿去分派到 (day-of-week, hour-of-day) 网格即可。
#[derive(Serialize)]
pub struct HourBucket {
    pub hour_start: i64,
    pub key_total: i64,
    pub mouse_clicks: i64,
    pub mouse_move_dist: i64,
    pub scroll_dist: i64,
    pub duration_ms: i64,
    pub long_press_duration_ms: i64,
}

#[tauri::command]
pub async fn get_buckets(state: State<'_, DbPath>) -> Result<Vec<Bucket>, String> {
    with_connection(&state.0, move |conn| {
        let mut stmt = conn
            .prepare(
                "SELECT id, bucket_start, duration_ms, app_name, app_bundle_id,
                        key_total, mouse_left, mouse_right, mouse_middle,
                        mouse_back, mouse_forward,
                        mouse_move_dist, scroll_dist, long_press_count, long_press_duration_ms,
                        mouse_extra, mouse_extra_buttons, input_available, imported_period
                 FROM activity_buckets
                 ORDER BY bucket_start DESC
                 LIMIT 1000",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([], bucket_row)
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub async fn get_key_details(
    state: State<'_, DbPath>,
    bucket_id: i64,
) -> Result<Vec<KeyDetail>, String> {
    with_connection(&state.0, move |conn| {
        let mut stmt = conn
            .prepare(
                "SELECT key_code, count FROM key_details
                 WHERE bucket_id = ?1
                 ORDER BY count DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([bucket_id], |row| {
                Ok(KeyDetail {
                    key_code: row.get(0)?,
                    count: row.get(1)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub async fn get_today_key_total(state: State<'_, DbPath>) -> Result<i64, String> {
    use crate::report::common::{local_day_bounds, BUCKET_START_RANGE, LOCAL_DAY};

    with_connection(&state.0, move |conn| {
        let today: String = conn
            .query_row("SELECT date('now', 'localtime')", [], |row| row.get(0))
            .map_err(|e| e.to_string())?;
        let (start_ms, end_ms) = local_day_bounds(&today, &today, 0).map_err(|e| e.to_string())?;
        let sql = format!(
            "SELECT COALESCE(SUM(key_total), 0) FROM activity_buckets
             WHERE {BUCKET_START_RANGE} AND {LOCAL_DAY} BETWEEN ?1 AND ?2"
        );
        conn.query_row(&sql, rusqlite::params![today, today, start_ms, end_ms], |row| {
            row.get(0)
        }).map_err(|e| e.to_string())
    })
    .await
}

/// 范围内的原始桶（按时间正序，方便前端做会话合并）。
#[tauri::command]
pub async fn get_buckets_in_range(
    state: State<'_, DbPath>,
    start_ms: i64,
    end_ms: i64,
) -> Result<Vec<Bucket>, String> {
    with_connection(&state.0, move |conn| {
        let mut stmt = conn
            .prepare(
                "SELECT id, bucket_start, duration_ms, app_name, app_bundle_id,
                        key_total, mouse_left, mouse_right, mouse_middle,
                        mouse_back, mouse_forward,
                        mouse_move_dist, scroll_dist, long_press_count, long_press_duration_ms,
                        mouse_extra, mouse_extra_buttons, input_available, imported_period
                 FROM activity_buckets
                 WHERE bucket_start >= ?1 AND bucket_start < ?2
                 ORDER BY bucket_start ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([start_ms, end_ms], bucket_row)
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    })
    .await
}

/// 范围内 key_details 的 SUM(count) by key_code，直接返回聚合结果。
/// 前端不用再自己 join 桶了。`app_bundle_id` 为 None 时不过滤（全部应用）。
#[tauri::command]
pub async fn get_key_details_in_range(
    state: State<'_, DbPath>,
    start_ms: i64,
    end_ms: i64,
    app_bundle_id: Option<String>,
) -> Result<Vec<KeyDetail>, String> {
    with_connection(&state.0, move |conn| {
        key_details_in_range(&conn, start_ms, end_ms, app_bundle_id.as_deref())
            .map_err(|e| e.to_string())
    })
    .await
}

fn key_details_in_range(
    conn: &Connection,
    start_ms: i64,
    end_ms: i64,
    app_id: Option<&str>,
) -> rusqlite::Result<Vec<KeyDetail>> {
    let mut stmt = conn.prepare(
        "SELECT kd.key_code, SUM(kd.count) AS c
         FROM key_details kd
         JOIN activity_buckets ab ON ab.id = kd.bucket_id
         WHERE ab.bucket_start >= ?1 AND ab.bucket_start < ?2
           AND (?3 IS NULL OR stable_app_id(ab.app_bundle_id) = stable_app_id(?3))
         GROUP BY kd.key_code
         ORDER BY c DESC",
    )?;
    let rows = stmt.query_map(rusqlite::params![start_ms, end_ms, app_id], |row| {
        Ok(KeyDetail {
            key_code: row.get(0)?,
            count: row.get(1)?,
        })
    })?;
    rows.collect()
}

/// 单个按键在范围内、按本地整点聚合的次数。用于单键时段分布。
#[derive(Serialize)]
pub struct KeyHourBucket {
    pub hour_start: i64,
    pub count: i64,
}

#[tauri::command]
pub async fn get_key_hourly_distribution(
    state: State<'_, DbPath>,
    key_code: String,
    start_ms: i64,
    end_ms: i64,
    app_bundle_id: Option<String>,
) -> Result<Vec<KeyHourBucket>, String> {
    with_connection(&state.0, move |conn| {
        let mut stmt = conn
            .prepare(
                "SELECT
                    CAST(strftime('%s',
                        strftime('%Y-%m-%d %H:00:00',
                            datetime(ab.bucket_start/1000, 'unixepoch', 'localtime')),
                        'utc') AS INTEGER) * 1000 AS hour_start,
                    SUM(kd.count) AS c
                 FROM key_details kd
                 JOIN activity_buckets ab ON ab.id = kd.bucket_id
                 WHERE kd.key_code = ?1
                   AND ab.bucket_start >= ?2 AND ab.bucket_start < ?3
                   AND (?4 IS NULL OR stable_app_id(ab.app_bundle_id) = stable_app_id(?4))
                 GROUP BY hour_start
                 ORDER BY hour_start ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(
                rusqlite::params![key_code, start_ms, end_ms, app_bundle_id],
                |row| {
                    Ok(KeyHourBucket {
                        hour_start: row.get(0)?,
                        count: row.get(1)?,
                    })
                },
            )
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    })
    .await
}

/// 单个按键在范围内按 App 聚合的次数，按次数降序。用于单键跨应用 Top N。
/// 不接 app 过滤（它本身就是按 app 分组）。
#[derive(Serialize)]
pub struct KeyAppCount {
    pub app_bundle_id: String,
    pub app_name: String,
    pub count: i64,
}

#[tauri::command]
pub async fn get_key_app_distribution(
    state: State<'_, DbPath>,
    key_code: String,
    start_ms: i64,
    end_ms: i64,
) -> Result<Vec<KeyAppCount>, String> {
    with_connection(&state.0, move |conn| {
        let mut stmt = conn
            .prepare(
                "SELECT stable_app_id(ab.app_bundle_id) AS stable_id,
                        MAX(ab.app_name) AS app_name,
                        SUM(kd.count) AS c
                 FROM key_details kd
                 JOIN activity_buckets ab ON ab.id = kd.bucket_id
                 WHERE kd.key_code = ?1
                   AND ab.bucket_start >= ?2 AND ab.bucket_start < ?3
                 GROUP BY stable_id
                 ORDER BY c DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(rusqlite::params![key_code, start_ms, end_ms], |row| {
                Ok(KeyAppCount {
                    app_bundle_id: row.get(0)?,
                    app_name: row.get(1)?,
                    count: row.get(2)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    })
    .await
}

// 先按原路径聚合，跨版本相加后再取整到秒。全量查询可继续用 idx_bucket_app。
fn app_ranking(conn: &Connection, range: Option<(i64, i64)>) -> rusqlite::Result<Vec<AppRank>> {
    let (filter, order) = if range.is_some() {
        ("WHERE bucket_start >= ?1 AND bucket_start < ?2", "total_sec")
    } else {
        ("", "bucket_count")
    };
    let mut stmt = conn.prepare(&format!(
        "SELECT stable_app_id(app_bundle_id) AS stable_id,
                MAX(name), SUM(n) AS bucket_count, SUM(ms) / 1000 AS total_sec
         FROM (
             SELECT app_bundle_id, MAX(app_name) AS name, COUNT(*) AS n, SUM(duration_ms) AS ms
             FROM activity_buckets {filter} GROUP BY app_bundle_id
         )
         GROUP BY stable_id ORDER BY {order} DESC"
    ))?;
    let params = range.map(|(start, end)| [start, end]);
    let rows = stmt.query_map(params_from_iter(params.into_iter().flatten()), |row| {
        Ok(AppRank {
            app_bundle_id: row.get(0)?,
            app_name: row.get(1)?,
            bucket_count: row.get(2)?,
            total_sec: row.get(3)?,
        })
    })?;
    rows.collect()
}

#[tauri::command]
pub async fn get_app_ranking_in_range(
    state: State<'_, DbPath>,
    start_ms: i64,
    end_ms: i64,
) -> Result<Vec<AppRank>, String> {
    with_connection(&state.0, move |conn| {
        app_ranking(&conn, Some((start_ms, end_ms))).map_err(|e| e.to_string())
    })
    .await
}

// 先对范围内的记录按 UTC 15 分钟聚合，负时间戳的分段编号向下取整。
// 系统时区的偏移在一段内最多变化一次。若首尾偏移相同，且本地墙钟未跨整点，
// 整段可直接归入同一个小时。其余小段用时间索引回查，以原表达式逐行归属。
// 仍用 SQLite 的 `utc` 修饰符把墙钟整点转回 UTC，保留回拨时重复小时的归并方式。
const HOURLY_ACTIVITY_SQL: &str = "
    WITH slices AS (
        SELECT MIN(bucket_start) AS first_ms,
               MAX(bucket_start) AS last_ms,
               SUM(key_total) AS keys,
               SUM(mouse_left + mouse_right + mouse_middle + mouse_back + mouse_forward + mouse_extra) AS clicks,
               SUM(mouse_move_dist) AS movement,
               SUM(scroll_dist) AS scroll,
               SUM(duration_ms) AS duration,
               SUM(long_press_duration_ms) AS long_press
        FROM activity_buckets
        WHERE bucket_start >= ?1 AND bucket_start < ?2
        GROUP BY bucket_start / 900000 - (bucket_start % 900000 < 0)
    ), local_slices AS MATERIALIZED (
        SELECT *, unixepoch(first_ms / 1000, 'unixepoch', 'localtime') AS local_first,
                  unixepoch(last_ms / 1000, 'unixepoch', 'localtime') AS local_last
        FROM slices
    ), checked_slices AS MATERIALIZED (
        SELECT *, CASE
            WHEN local_last - local_first = last_ms / 1000 - first_ms / 1000
             AND (local_first % 3600 + 3600) % 3600 + (local_last - local_first) < 3600
            THEN CAST(strftime('%s',
                strftime('%Y-%m-%d %H:00:00', local_first, 'unixepoch'),
                'utc') AS INTEGER) * 1000
        END AS hour_start
        FROM local_slices
    ), hour_parts AS (
        SELECT hour_start, keys, clicks, movement, scroll, duration, long_press
        FROM checked_slices
        WHERE hour_start IS NOT NULL
        UNION ALL
        SELECT CAST(strftime('%s', strftime('%Y-%m-%d %H:00:00',
                   datetime(bucket_start / 1000, 'unixepoch', 'localtime')), 'utc') AS INTEGER) * 1000,
               key_total, mouse_left + mouse_right + mouse_middle + mouse_back + mouse_forward + mouse_extra,
               mouse_move_dist, scroll_dist, duration_ms, long_press_duration_ms
        FROM checked_slices CROSS JOIN activity_buckets
        WHERE hour_start IS NULL AND bucket_start BETWEEN first_ms AND last_ms
    )
    SELECT hour_start, COALESCE(SUM(keys), 0), COALESCE(SUM(clicks), 0),
           COALESCE(SUM(movement), 0), COALESCE(SUM(scroll), 0),
           COALESCE(SUM(duration), 0), COALESCE(SUM(long_press), 0)
    FROM hour_parts
    GROUP BY hour_start
    ORDER BY hour_start ASC";

#[cfg(test)]
mod hourly_activity_tests;

/// 范围内按本地时区整点聚合的活跃度，`hour_start` 是整点对应的 UTC 毫秒时间戳。
#[tauri::command]
pub async fn get_hourly_activity(
    state: State<'_, DbPath>,
    start_ms: i64,
    end_ms: i64,
) -> Result<Vec<HourBucket>, String> {
    with_connection(&state.0, move |conn| {
        let mut stmt = conn
            .prepare(HOURLY_ACTIVITY_SQL)
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([start_ms, end_ms], |row| {
                Ok(HourBucket {
                    hour_start: row.get(0)?,
                    key_total: row.get(1)?,
                    mouse_clicks: row.get(2)?,
                    mouse_move_dist: row.get(3)?,
                    scroll_dist: row.get(4)?,
                    duration_ms: row.get(5)?,
                    long_press_duration_ms: row.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    })
    .await
}

// ─── Settings commands ────────────────────────────────────────────────────────

use crate::settings::{Settings, SettingsState};

#[tauri::command]
pub fn get_settings(state: State<'_, SettingsState>) -> Settings {
    state.get()
}

#[tauri::command]
pub fn save_settings(state: State<'_, SettingsState>, settings: Settings) -> Settings {
    state.apply(settings)
}

// ─── DB info / export / clear ─────────────────────────────────────────────────

#[derive(Serialize)]
pub struct DbInfo {
    pub path: String,
    pub size_bytes: u64,
}

#[tauri::command]
pub fn get_db_info(state: State<'_, DbPath>) -> DbInfo {
    let path = state.0.to_string_lossy().to_string();
    let size_bytes = std::fs::metadata(&state.0).map(|m| m.len()).unwrap_or(0);
    DbInfo { path, size_bytes }
}

#[derive(serde::Deserialize)]
pub struct ClearRange {
    pub start_ms: Option<i64>,
    pub end_ms: Option<i64>,
}

#[tauri::command]
pub async fn clear_data(state: State<'_, DbPath>, range: ClearRange) -> Result<u64, String> {
    with_connection(&state.0, move |mut conn| {
        let deleted = clear_activity_data(&mut conn, range).map_err(|e| e.to_string())?;
        if deleted > 0 {
            crate::app_classify::engine::invalidate_pending();
        }
        Ok(deleted)
    })
    .await
}

fn clear_activity_data(conn: &mut Connection, range: ClearRange) -> rusqlite::Result<u64> {
    let tx = conn.transaction()?;
    let filters = match (range.start_ms, range.end_ms) {
        (Some(_), Some(_)) => Some((
            "bucket_start >= ?1 AND bucket_start < ?2",
            "timestamp >= ?1 AND timestamp < ?2",
        )),
        (Some(_), None) => Some(("bucket_start >= ?1", "timestamp >= ?1")),
        (None, Some(_)) => Some(("bucket_start < ?1", "timestamp < ?1")),
        (None, None) => None,
    };
    let affected = if let Some((bucket_filter, heartbeat_filter)) = filters {
        let params = || params_from_iter([range.start_ms, range.end_ms].into_iter().flatten());
        tx.execute(
            &format!(
                "DELETE FROM key_details WHERE bucket_id IN (
                    SELECT id FROM activity_buckets WHERE {bucket_filter}
                )"
            ),
            params(),
        )?;
        let buckets = tx.execute(
            &format!("DELETE FROM activity_buckets WHERE {bucket_filter}"),
            params(),
        )?;
        tx.execute(
            &format!("DELETE FROM heartbeats WHERE {heartbeat_filter}"),
            params(),
        )?;
        buckets
    } else {
        tx.execute("DELETE FROM key_details", [])?;
        let buckets = tx.execute("DELETE FROM activity_buckets", [])?;
        tx.execute("DELETE FROM heartbeats", [])?;
        buckets
    };
    tx.commit()?;
    Ok(affected as u64)
}

#[derive(Serialize)]
pub struct ExportRow {
    pub input_available: bool,
    pub bucket_start: i64,
    pub duration_ms: i64,
    pub app_name: String,
    pub app_bundle_id: String,
    pub key_total: i64,
    pub mouse_left: i64,
    pub mouse_right: i64,
    pub mouse_middle: i64,
    pub mouse_back: i64,
    pub mouse_forward: i64,
    pub mouse_extra: i64,
    pub mouse_extra_buttons: Option<std::collections::BTreeMap<u16, u32>>,
    pub mouse_move_dist: i64,
    pub scroll_dist: i64,
}

#[tauri::command]
pub async fn export_data(
    state: State<'_, DbPath>,
    start_ms: Option<i64>,
    end_ms: Option<i64>,
) -> Result<Vec<ExportRow>, String> {
    with_connection(&state.0, move |conn| {
        let base = "SELECT bucket_start, duration_ms, app_name, app_bundle_id, key_total,
                           mouse_left, mouse_right, mouse_move_dist, scroll_dist,
                           mouse_middle, mouse_back, mouse_forward, mouse_extra, mouse_extra_buttons, input_available
                    FROM activity_buckets";
        let (filter, values) = match (start_ms, end_ms) {
            (Some(start), Some(end)) => (" WHERE bucket_start>=?1 AND bucket_start<?2", vec![start, end]),
            _ => ("", Vec::new()),
        };
        let mut stmt = conn.prepare(&format!("{base}{filter} ORDER BY bucket_start"))
            .map_err(|error| error.to_string())?;
        let rows = stmt.query_map(params_from_iter(values), |row| Ok(ExportRow {
            input_available: row.get(14)?,
            bucket_start: row.get(0)?, duration_ms: row.get(1)?,
            app_name: row.get(2)?, app_bundle_id: crate::app_identity_sql::read_id(row, 3)?,
            key_total: row.get(4)?, mouse_left: row.get(5)?,
            mouse_right: row.get(6)?, mouse_move_dist: row.get(7)?,
            scroll_dist: row.get(8)?, mouse_middle: row.get(9)?,
            mouse_back: row.get(10)?, mouse_forward: row.get(11)?,
            mouse_extra: row.get(12)?,
            mouse_extra_buttons: row.get::<_, Option<String>>(13)?
                .and_then(|json| serde_json::from_str(&json).ok()),
        })).map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|error| error.to_string())
    })
    .await
}

#[derive(Serialize)]
pub struct RecentApp {
    id: String,
    name: String,
}

fn recent_apps(conn: &Connection, ignored: &[String]) -> rusqlite::Result<Vec<RecentApp>> {
    // 从时间索引倒序读取，按稳定 ID 取最新名称。50 个应用的限制放在合并版本之后。
    let mut stmt = conn.prepare(
        "SELECT stable_app_id(app_bundle_id), app_name
         FROM activity_buckets WHERE app_bundle_id <> ''
         ORDER BY bucket_start DESC, id DESC",
    )?;
    let mut seen = std::collections::HashSet::new();
    let mut apps = Vec::new();
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        if seen.insert(id.clone()) {
            apps.push(RecentApp { id, name: row.get(1)? });
            if apps.len() == 50 {
                break;
            }
        }
    }
    // 忽略后不会再产生新记录，补齐已离开最近列表的应用名。只查每个路径最新一条。
    let missing: std::collections::HashSet<_> = ignored.iter().filter(|id| !seen.contains(*id)).collect();
    if apps.len() == 50 && !missing.is_empty() {
        let mut older = conn.prepare(&format!(
            "SELECT stable_app_id(app_bundle_id), app_name FROM activity_buckets
             WHERE id IN (SELECT (SELECT MAX(id) FROM activity_buckets WHERE app_bundle_id = paths.path)
                          FROM ({}) AS paths)
             ORDER BY bucket_start DESC, id DESC",
            crate::app_identity_sql::RAW_IDS_SQL
        ))?;
        let mut rows = older.query([])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            if missing.contains(&id) && seen.insert(id.clone()) {
                apps.push(RecentApp { id, name: row.get(1)? });
            }
        }
    }
    Ok(apps)
}

#[tauri::command]
pub async fn get_recent_apps(
    state: State<'_, DbPath>,
    settings: State<'_, SettingsState>,
) -> Result<Vec<RecentApp>, String> {
    let ignored = settings.get().ignore_list;
    with_connection(&state.0, move |conn| recent_apps(&conn, &ignored).map_err(|e| e.to_string()))
    .await
}

#[tauri::command]
pub async fn get_app_ranking(state: State<'_, DbPath>) -> Result<Vec<AppRank>, String> {
    with_connection(&state.0, |conn| app_ranking(&conn, None).map_err(|e| e.to_string())).await
}

#[tauri::command]
pub async fn get_app_icon(
    bundle_id: String,
    app: tauri::AppHandle,
) -> Result<Option<String>, String> {
    run_blocking(move || {
        let db = app.try_state::<DbPath>();
        let icons = app.state::<crate::icon_cache::IconCache>();
        Ok(icons.get_icon(&bundle_id, db.as_ref().map(|path| path.0.as_path())))
    })
    .await
}

#[tauri::command]
pub async fn clear_icon_cache(app: tauri::AppHandle) -> Result<(), String> {
    run_blocking(move || {
        app.state::<crate::icon_cache::IconCache>().clear();
        Ok(())
    })
    .await
}

// ─── Updater commands ─────────────────────────────────────────────────────────

#[tauri::command]
pub async fn check_update(app: tauri::AppHandle) {
    crate::updater::check_and_download(app).await;
}

#[tauri::command]
pub async fn get_update_state(state: State<'_, crate::updater::UpdaterState>) -> Result<crate::updater::UpdateState, String> {
    Ok(state.snapshot().await)
}

#[tauri::command]
pub fn install_pending_update(app: tauri::AppHandle) -> Result<(), String> {
    // Windows: 静默运行 NSIS installer 并退出当前进程接管重启
    // macOS: 打开雨云下载页,让用户手拖到 Applications
    #[cfg(target_os = "windows")]
    { crate::updater::run_pending_installer(&app) }
    #[cfg(target_os = "macos")]
    { crate::updater::open_manual_download(&app) }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    { let _ = app; Err("当前平台暂不支持自动更新".into()) }
}

#[tauri::command]
pub fn get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[tauri::command]
pub async fn list_all_bundle_ids(state: State<'_, DbPath>) -> Result<Vec<String>, String> {
    with_connection(&state.0, move |conn| {
        let mut stmt = conn
            .prepare(&format!(
                "SELECT DISTINCT stable_app_id(path) FROM ({})", crate::app_identity_sql::RAW_IDS_SQL
            ))
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    })
    .await
}

/// 范围内是否存在心跳记录：任一时刻有心跳即返回 true。
#[tauri::command]
pub async fn has_heartbeat_in_range(
    state: State<'_, DbPath>,
    start_ms: i64,
    end_ms: i64,
) -> Result<bool, String> {
    with_connection(&state.0, move |conn| {
        let exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM heartbeats WHERE timestamp >= ?1 AND timestamp < ?2)",
                [start_ms, end_ms],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        Ok(exists)
    })
    .await
}

/// 按本地时区小时分桶，返回每个小时是否有心跳（用于热力图三态判定）。
/// 返回 Vec<(hour_start_ms, has_heartbeat)>，hour_start_ms 是本地整点的 UTC 时间戳。
#[derive(Serialize)]
pub struct HourlyHeartbeat {
    pub hour_start: i64,
    pub has_heartbeat: bool,
}

#[tauri::command]
pub async fn get_hourly_heartbeats(
    state: State<'_, DbPath>,
    start_ms: i64,
    end_ms: i64,
) -> Result<Vec<HourlyHeartbeat>, String> {
    with_connection(&state.0, move |conn| {
        // 与 get_hourly_activity 类似，按本地整点分桶，看每桶是否存在心跳
        let mut stmt = conn
            .prepare(
                "SELECT
                    CAST(strftime('%s',
                        strftime('%Y-%m-%d %H:00:00',
                            datetime(timestamp/1000, 'unixepoch', 'localtime')),
                        'utc') AS INTEGER) * 1000 AS hour_start,
                    1
                 FROM heartbeats
                 WHERE timestamp >= ?1 AND timestamp < ?2
                 GROUP BY hour_start
                 ORDER BY hour_start ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([start_ms, end_ms], |row| {
                Ok(HourlyHeartbeat {
                    hour_start: row.get(0)?,
                    has_heartbeat: true,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    })
    .await
}

// ─── 未映射按键 ───────────────────────────────────────────────────────────────

#[derive(Serialize)]
pub struct UnmappedKey {
    pub raw_value: String,
    pub count: i64,
}

/// 列出采集层翻译失败、按平台原始键名累计的「未识别按键」（见【四】未映射兜底）。
/// 这些键不在自有 104 键配列里（媒体键 / Fn / 厂商专用键等），只在此累计展示。
#[tauri::command]
pub fn set_input_event_stream(enabled: bool) {
    crate::activity_tracker::set_input_event_stream(enabled);
}

#[tauri::command]
pub async fn get_unmapped_keys(state: State<'_, DbPath>) -> Result<Vec<UnmappedKey>, String> {
    with_connection(&state.0, move |conn| {
        let mut stmt = conn
            .prepare("SELECT raw_value, count FROM unmapped_keys ORDER BY count DESC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(UnmappedKey {
                    raw_value: row.get(0)?,
                    count: row.get(1)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    })
    .await
}

/// 清空未识别按键记录：删库 + 清采集线程的内存累计（否则下一次 writer flush
/// 又把内存里那批写回来）。返回清理前共删了多少条。
#[tauri::command]
pub async fn clear_unmapped_keys(state: State<'_, DbPath>) -> Result<usize, String> {
    with_connection(&state.0, move |conn| {
        let deleted = conn
            .execute("DELETE FROM unmapped_keys", [])
            .map_err(|e| e.to_string())?;
        crate::activity_tracker::clear_unmapped_memory();
        Ok(deleted)
    })
    .await
}

#[tauri::command]
pub async fn open_input_permission_settings(
    app: tauri::AppHandle,
    permission: crate::input_permission::InputPermission,
    title: String,
    hint: String,
) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        use tauri_plugin_opener::OpenerExt;
        let url = permission.settings_url(crate::platform::macos_major_version());
        app.opener()
            .open_url(url, None::<&str>)
            .map_err(|error| error.to_string())?;
        if !crate::platform::permission_panel::has_app_bundle() {
            return Ok(false);
        }
        app.run_on_main_thread(move || {
            crate::platform::permission_panel::show(permission, &title, &hint);
        })
        .map_err(|error| error.to_string())?;
        Ok(true)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, permission, title, hint);
        Err("仅 macOS 支持打开输入权限设置".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::{clear_activity_data, ClearRange, Connection};

    #[test]
    fn ranking_and_key_filter_keep_both_versions_and_exclude_other_namesakes() {
        let conn = Connection::open_in_memory().unwrap();
        crate::app_identity_sql::register(&conn).unwrap();
        conn.execute_batch(
            "CREATE TABLE activity_buckets (id INTEGER PRIMARY KEY, bucket_start INTEGER,
                 duration_ms INTEGER, app_name TEXT, app_bundle_id TEXT, source TEXT,
                 UNIQUE(bucket_start, app_bundle_id, source));
             CREATE TABLE key_details (bucket_id INTEGER, key_code TEXT, count INTEGER);
             INSERT INTO key_details VALUES (1,'KeyA',3), (2,'KeyA',4), (3,'KeyA',2);",
        ).unwrap();
        let old = r"C:\WindowsApps\OpenAI.Codex_1.0.0.0_x64__2p2nqsd0c76g0\app\ChatGPT.exe";
        let new = old.replace("1.0.0.0", "2.0.0.0");
        let stable = crate::app_identity::canonical_id(old);
        for path in [old, &new, r"D:\Tools\ChatGPT.exe"] {
            conn.execute(
                "INSERT INTO activity_buckets VALUES (NULL, 1000, 750, 'Codex', ?1, 'snoop')",
                [path],
            ).unwrap();
        }
        for range in [None, Some((1000, 2000))] {
            let rank = super::app_ranking(&conn, range).unwrap();
            assert_eq!(rank.len(), 2);
            assert_eq!(rank[0].app_bundle_id, stable);
            assert_eq!((rank[0].bucket_count, rank[0].total_sec), (2, 1));
        }
        assert!(super::app_ranking(&conn, Some((0, 1000))).unwrap().is_empty());
        for filter in [Some(old), Some(new.as_str()), Some(stable.as_ref()), None] {
            let keys = super::key_details_in_range(&conn, 1000, 2000, filter).unwrap();
            assert_eq!(keys.len(), 1);
            assert_eq!(keys[0].count, if filter.is_some() { 7 } else { 9 });
        }
        let raw_count: i64 = conn.query_row(
            "SELECT COUNT(DISTINCT app_bundle_id) FROM activity_buckets", [], |r| r.get(0),
        ).unwrap();
        assert_eq!(raw_count, 3);
    }

    #[test]
    fn recent_apps_merge_versions_and_keep_names_for_older_ignored_apps() {
        let conn = Connection::open_in_memory().unwrap();
        crate::app_identity_sql::register(&conn).unwrap();
        conn.execute_batch(
            "CREATE TABLE activity_buckets(id INTEGER PRIMARY KEY, bucket_start INTEGER,
                 app_bundle_id TEXT, app_name TEXT);
             CREATE INDEX idx_bucket_app ON activity_buckets(app_bundle_id);
             INSERT INTO activity_buckets VALUES(1, 0, 'older', 'Older App');",
        )
        .unwrap();
        let path = r"C:\WindowsApps\OpenAI.Codex_1.0.0.0_x64__2p2nqsd0c76g0\app\ChatGPT.exe";
        let new = path.replace("1.0.0.0", "2.0.0.0");
        conn.execute("INSERT INTO activity_buckets VALUES(2, 200, ?, 'Codex')", [new]).unwrap();
        conn.execute("INSERT INTO activity_buckets VALUES(3, 100, ?, 'Old name')", [path]).unwrap();
        for stamp in 1..=50 {
            conn.execute(
                "INSERT INTO activity_buckets VALUES(NULL, ?1, 'id' || ?1, 'Codex')",
                [stamp],
            ).unwrap();
        }
        let apps = super::recent_apps(&conn, &["older".into()]).unwrap();
        assert_eq!(apps.len(), 51);
        assert_eq!(apps[0].id, crate::app_identity::canonical_id(path));
        assert_eq!(apps[0].name, "Codex");
        assert_eq!(apps[1].id, "id50");
        assert_eq!(apps[49].id, "id2");
        assert_eq!(apps[50].name, "Older App");
    }

    fn activity_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;
             CREATE TABLE activity_buckets (id INTEGER PRIMARY KEY, bucket_start INTEGER NOT NULL);
             CREATE TABLE key_details (bucket_id INTEGER NOT NULL REFERENCES activity_buckets(id));
             CREATE TABLE heartbeats (timestamp INTEGER NOT NULL);
             INSERT INTO activity_buckets VALUES (1, 1000), (2, 2000), (3, 3000);
             INSERT INTO key_details VALUES (1), (2), (3);
             INSERT INTO heartbeats VALUES (1000), (1500), (2000), (2500), (3000);",
        )
        .unwrap();
        conn
    }

    fn assert_remaining(conn: &Connection, bucket_ids: &[i64], timestamps: &[i64]) {
        let values = |sql| {
            let mut stmt = conn.prepare(sql).unwrap();
            stmt.query_map([], |row| row.get::<_, i64>(0))
                .unwrap()
                .collect::<rusqlite::Result<Vec<_>>>()
                .unwrap()
        };
        assert_eq!(
            values("SELECT id FROM activity_buckets ORDER BY id"),
            bucket_ids
        );
        assert_eq!(
            values("SELECT bucket_id FROM key_details ORDER BY bucket_id"),
            bucket_ids
        );
        assert_eq!(
            values("SELECT timestamp FROM heartbeats ORDER BY timestamp"),
            timestamps
        );
    }

    #[test]
    fn clear_all_returns_the_number_of_activity_buckets() {
        let mut conn = activity_db();
        let range = ClearRange {
            start_ms: None,
            end_ms: None,
        };
        assert_eq!(clear_activity_data(&mut conn, range).unwrap(), 3);
        assert_remaining(&conn, &[], &[]);
    }

    #[test]
    fn clear_range_includes_start_and_excludes_end() {
        let mut conn = activity_db();
        let range = ClearRange {
            start_ms: Some(2000),
            end_ms: Some(3000),
        };
        assert_eq!(clear_activity_data(&mut conn, range).unwrap(), 1);
        assert_remaining(&conn, &[1, 3], &[1000, 1500, 3000]);
    }

    #[test]
    fn clear_one_sided_range_preserves_records_outside_its_bound() {
        let mut conn = activity_db();
        let from = ClearRange {
            start_ms: Some(2000),
            end_ms: None,
        };
        assert_eq!(clear_activity_data(&mut conn, from).unwrap(), 2);
        assert_remaining(&conn, &[1], &[1000, 1500]);

        let mut conn = activity_db();
        let until = ClearRange {
            start_ms: None,
            end_ms: Some(2000),
        };
        assert_eq!(clear_activity_data(&mut conn, until).unwrap(), 1);
        assert_remaining(&conn, &[2, 3], &[2000, 2500, 3000]);
    }

    #[test]
    fn clear_rolls_back_earlier_deletes_if_heartbeat_delete_fails() {
        let mut conn = activity_db();
        conn.execute_batch(
            "CREATE TRIGGER fail_heartbeat_delete BEFORE DELETE ON heartbeats
             BEGIN SELECT RAISE(ABORT, 'test failure'); END;",
        )
        .unwrap();
        let range = ClearRange {
            start_ms: None,
            end_ms: None,
        };
        assert!(clear_activity_data(&mut conn, range).is_err());
        assert_remaining(&conn, &[1, 2, 3], &[1000, 1500, 2000, 2500, 3000]);
    }
}
