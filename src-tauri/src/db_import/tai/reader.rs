//! Tai SQLite reader.
//!
//! Tai writes local (timezone-free) timestamps and durations in seconds.  This
//! module deliberately keeps those semantics: it only reads, validates and
//! aggregates source rows.  It never opens a path stored in `AppModels.File`.

use std::collections::{HashMap, HashSet};

use chrono::{NaiveDate, NaiveDateTime, Timelike};
use rusqlite::{types::ValueRef, Connection, Row};

const HOUR_CAP_SECONDS: i64 = 3_600;
const DAY_CAP_SECONDS: i64 = 86_400;

#[derive(Debug)]
pub(super) struct Snapshot {
    pub rows: Vec<Usage>,
    pub invalid_rows: i64,
    pub web_rows: i64,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Usage {
    pub start: NaiveDateTime,
    pub daily: bool,
    pub duration_ms: i64,
    pub app_name: String,
    pub bundle: String,
}

#[derive(Clone, Debug)]
struct AppInfo {
    name: String,
    name_rank: u8,
    bundle: String,
    bundle_key: String,
}

#[derive(Debug)]
struct Aggregate {
    start: NaiveDateTime,
    daily: bool,
    duration_seconds: i64,
    app_name: String,
    bundle: String,
}

#[derive(Debug, Hash, PartialEq, Eq)]
struct GroupKey {
    start: NaiveDateTime,
    daily: bool,
    bundle_key: String,
}

/// Read a Tai database without touching any file path stored in its rows.
///
/// `HoursLogModels` is authoritative.  A daily row is used only when that app
/// has no hour row at all on the same local calendar day; this is needed for a
/// few old databases which contain only the daily cache for an app/day.
pub(super) fn read(conn: &Connection) -> Result<Snapshot, String> {
    let app_columns = require_app_table(conn)?;
    let apps = read_apps(conn, &app_columns)?;

    let hour_columns =
        require_log_table(conn, "HoursLogModels", ["DataTime", "Time", "AppModelID"])?;
    let (mut aggregates, hour_days, mut invalid_rows) = read_hours(conn, &hour_columns, &apps)?;

    if let Some(daily_columns) =
        optional_log_table(conn, "DailyLogModels", ["Date", "Time", "AppModelID"])?
    {
        invalid_rows = invalid_rows.saturating_add(read_daily(
            conn,
            &daily_columns,
            &apps,
            &hour_days,
            &mut aggregates,
        )?);
    }

    let mut rows = aggregates
        .into_values()
        .filter_map(|aggregate| {
            // Every aggregate is capped before this conversion, so this cannot
            // overflow for a valid group.  Keep the check in case the caps ever
            // change independently.
            let duration_ms = aggregate.duration_seconds.checked_mul(1_000)?;
            Some(Usage {
                start: aggregate.start,
                daily: aggregate.daily,
                duration_ms,
                app_name: aggregate.app_name,
                bundle: aggregate.bundle,
            })
        })
        .collect::<Vec<_>>();

    rows.sort_by(|a, b| {
        a.start
            .cmp(&b.start)
            .then_with(|| a.daily.cmp(&b.daily))
            .then_with(|| a.bundle.cmp(&b.bundle))
            .then_with(|| a.app_name.cmp(&b.app_name))
    });

    Ok(Snapshot {
        rows,
        invalid_rows,
        web_rows: count_web_rows(conn)?,
    })
}

#[derive(Debug)]
struct AppColumns {
    alias: bool,
    description: bool,
    file: bool,
}

fn require_app_table(conn: &Connection) -> Result<AppColumns, String> {
    require_ordinary_table(conn, "AppModels")?;
    let columns = table_columns(conn, "AppModels")?;
    require_column(&columns, "AppModels", "ID")?;
    require_column(&columns, "AppModels", "Name")?;
    Ok(AppColumns {
        alias: columns.contains("alias"),
        description: columns.contains("description"),
        file: columns.contains("file"),
    })
}

#[derive(Debug)]
struct LogColumns {
    first: &'static str,
    second: &'static str,
    third: &'static str,
}

fn require_log_table(
    conn: &Connection,
    table: &'static str,
    required: [&'static str; 3],
) -> Result<LogColumns, String> {
    require_ordinary_table(conn, table)?;
    let columns = table_columns(conn, table)?;
    for column in required {
        require_column(&columns, table, column)?;
    }
    Ok(LogColumns {
        first: required[0],
        second: required[1],
        third: required[2],
    })
}

fn optional_log_table(
    conn: &Connection,
    table: &'static str,
    required: [&'static str; 3],
) -> Result<Option<LogColumns>, String> {
    match table_kind(conn, table)? {
        None => Ok(None),
        Some(kind) if kind == "table" => Ok(Some(require_log_table(conn, table, required)?)),
        Some(_) => Err(format!("Tai 数据库结构无效：{table}")),
    }
}

fn require_ordinary_table(conn: &Connection, table: &str) -> Result<(), String> {
    match table_kind(conn, table)? {
        Some(kind) if kind == "table" => Ok(()),
        Some(_) => Err(format!("Tai 数据库结构无效：{table}")),
        None => Err(format!("Tai 数据库缺少表：{table}")),
    }
}

fn table_kind(conn: &Connection, table: &str) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT type FROM sqlite_schema WHERE lower(name)=lower(?1) LIMIT 1",
        [table],
        |row| row.get(0),
    )
    .map(Some)
    .or_else(|error| match error {
        rusqlite::Error::QueryReturnedNoRows => Ok(None),
        other => Err(format!("读取 Tai 数据库结构失败：{other}")),
    })
}

fn table_columns(conn: &Connection, table: &str) -> Result<HashSet<String>, String> {
    let pragma = format!("PRAGMA table_info(\"{}\")", table.replace('"', "\"\""));
    let mut statement = conn
        .prepare(&pragma)
        .map_err(|error| format!("读取 Tai 数据库结构失败：{error}"))?;
    let mut rows = statement
        .query([])
        .map_err(|error| format!("读取 Tai 数据库结构失败：{error}"))?;
    let mut columns = HashSet::new();
    while let Some(row) = rows
        .next()
        .map_err(|error| format!("读取 Tai 数据库结构失败：{error}"))?
    {
        let name: String = row
            .get(1)
            .map_err(|error| format!("读取 Tai 数据库结构失败：{error}"))?;
        columns.insert(name.to_ascii_lowercase());
    }
    Ok(columns)
}

fn require_column(columns: &HashSet<String>, table: &str, column: &str) -> Result<(), String> {
    if columns.contains(&column.to_ascii_lowercase()) {
        Ok(())
    } else {
        Err(format!("Tai 数据库缺少字段：{table}.{column}"))
    }
}

fn read_apps(conn: &Connection, columns: &AppColumns) -> Result<HashMap<i64, AppInfo>, String> {
    let alias = if columns.alias { "\"Alias\"" } else { "NULL" };
    let description = if columns.description {
        "\"Description\""
    } else {
        "NULL"
    };
    let file = if columns.file { "\"File\"" } else { "NULL" };
    let sql = format!(
        "SELECT \"ID\", \"Name\", {alias}, {description}, {file} FROM \"AppModels\" ORDER BY \"ID\""
    );
    let mut statement = conn
        .prepare(&sql)
        .map_err(|error| format!("读取 Tai 应用失败：{error}"))?;
    let mut rows = statement
        .query([])
        .map_err(|error| format!("读取 Tai 应用失败：{error}"))?;
    let mut apps = HashMap::new();

    while let Some(row) = rows
        .next()
        .map_err(|error| format!("读取 Tai 应用失败：{error}"))?
    {
        let Some(id) = integer(row, 0) else {
            continue;
        };
        if id <= 0 {
            continue;
        }

        let process_name = text(row, 1).unwrap_or_default();
        let alias = text(row, 2).unwrap_or_default();
        let description = text(row, 3).unwrap_or_default();
        let file = text(row, 4).unwrap_or_default();
        let Some(info) = make_app_info(&process_name, &alias, &description, &file) else {
            continue;
        };

        // A malformed database can contain duplicate IDs without a primary key.
        // Keep the most useful identity instead of depending on row order.
        apps.entry(id)
            .and_modify(|old: &mut AppInfo| {
                if info.name_rank > old.name_rank {
                    *old = info.clone();
                }
            })
            .or_insert(info);
    }
    Ok(apps)
}

fn read_hours(
    conn: &Connection,
    columns: &LogColumns,
    apps: &HashMap<i64, AppInfo>,
) -> Result<
    (
        HashMap<GroupKey, Aggregate>,
        HashSet<(String, NaiveDate)>,
        i64,
    ),
    String,
> {
    let sql = format!(
        "SELECT \"{}\", \"{}\", \"{}\" FROM \"HoursLogModels\"",
        columns.first, columns.second, columns.third
    );
    let mut statement = conn
        .prepare(&sql)
        .map_err(|error| format!("读取 Tai 小时记录失败：{error}"))?;
    let mut rows = statement
        .query([])
        .map_err(|error| format!("读取 Tai 小时记录失败：{error}"))?;
    let mut aggregates = HashMap::new();
    let mut hour_days = HashSet::new();
    let mut invalid_rows = 0_i64;

    while let Some(row) = rows
        .next()
        .map_err(|error| format!("读取 Tai 小时记录失败：{error}"))?
    {
        let app_id = integer(row, 2);
        let start = datetime(row, 0);
        let app = app_id.and_then(|id| apps.get(&id));

        // An identifiable hour row blocks the daily fallback even when its
        // duration is malformed: the source does have an hour record for that
        // app/day, and silently adding the daily cache would double count it.
        if let (Some(start), Some(app)) = (start, app) {
            hour_days.insert((app.bundle_key.clone(), start.date()));
        }

        let Some(app) = app else {
            invalid_rows = invalid_rows.saturating_add(1);
            continue;
        };
        let Some(start) = start else {
            invalid_rows = invalid_rows.saturating_add(1);
            continue;
        };
        let Some(seconds) = duration(row, 1) else {
            invalid_rows = invalid_rows.saturating_add(1);
            continue;
        };

        add_aggregate(
            &mut aggregates,
            app,
            floor_hour(start),
            false,
            seconds,
            HOUR_CAP_SECONDS,
        );
    }

    Ok((aggregates, hour_days, invalid_rows))
}

fn read_daily(
    conn: &Connection,
    columns: &LogColumns,
    apps: &HashMap<i64, AppInfo>,
    hour_days: &HashSet<(String, NaiveDate)>,
    aggregates: &mut HashMap<GroupKey, Aggregate>,
) -> Result<i64, String> {
    let sql = format!(
        "SELECT \"{}\", \"{}\", \"{}\" FROM \"DailyLogModels\"",
        columns.first, columns.second, columns.third
    );
    let mut statement = conn
        .prepare(&sql)
        .map_err(|error| format!("读取 Tai 每日记录失败：{error}"))?;
    let mut rows = statement
        .query([])
        .map_err(|error| format!("读取 Tai 每日记录失败：{error}"))?;
    let mut invalid_rows = 0_i64;

    while let Some(row) = rows
        .next()
        .map_err(|error| format!("读取 Tai 每日记录失败：{error}"))?
    {
        let app_id = integer(row, 2);
        let date = datetime(row, 0).map(|value| value.date());
        let app = app_id.and_then(|id| apps.get(&id));
        let Some(app) = app else {
            invalid_rows = invalid_rows.saturating_add(1);
            continue;
        };
        let Some(date) = date else {
            invalid_rows = invalid_rows.saturating_add(1);
            continue;
        };
        let Some(seconds) = duration(row, 1) else {
            invalid_rows = invalid_rows.saturating_add(1);
            continue;
        };

        if hour_days.contains(&(app.bundle_key.clone(), date)) {
            continue;
        }
        let start = date
            .and_hms_opt(0, 0, 0)
            .expect("a valid NaiveDate always has midnight");
        add_aggregate(aggregates, app, start, true, seconds, DAY_CAP_SECONDS);
    }

    Ok(invalid_rows)
}

fn add_aggregate(
    aggregates: &mut HashMap<GroupKey, Aggregate>,
    app: &AppInfo,
    start: NaiveDateTime,
    daily: bool,
    seconds: i64,
    cap: i64,
) {
    let key = GroupKey {
        start,
        daily,
        bundle_key: app.bundle_key.clone(),
    };
    let aggregate = aggregates.entry(key).or_insert_with(|| Aggregate {
        start,
        daily,
        duration_seconds: 0,
        app_name: app.name.clone(),
        bundle: app.bundle.clone(),
    });
    aggregate.duration_seconds = aggregate.duration_seconds.saturating_add(seconds).min(cap);
}

fn count_web_rows(conn: &Connection) -> Result<i64, String> {
    if table_kind(conn, "WebBrowseLogModels")? != Some("table".to_owned()) {
        return Ok(0);
    }
    conn.query_row("SELECT COUNT(*) FROM \"WebBrowseLogModels\"", [], |row| {
        row.get(0)
    })
    .map_err(|error| format!("读取 Tai 网站记录失败：{error}"))
}

fn integer(row: &Row<'_>, index: usize) -> Option<i64> {
    match row.get_ref(index).ok()? {
        ValueRef::Integer(value) => Some(value),
        _ => None,
    }
}

fn duration(row: &Row<'_>, index: usize) -> Option<i64> {
    integer(row, index).filter(|seconds| *seconds > 0)
}

fn text(row: &Row<'_>, index: usize) -> Option<String> {
    match row.get_ref(index).ok()? {
        ValueRef::Text(value) => std::str::from_utf8(value).ok().map(ToOwned::to_owned),
        _ => None,
    }
}

fn datetime(row: &Row<'_>, index: usize) -> Option<NaiveDateTime> {
    let value = text(row, index)?;
    parse_datetime(&value)
}

fn parse_datetime(value: &str) -> Option<NaiveDateTime> {
    let value = value.trim();
    for format in [
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d %H:%M:%S%.f",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%dT%H:%M:%S%.f",
    ] {
        if let Ok(value) = NaiveDateTime::parse_from_str(value, format) {
            return Some(value);
        }
    }
    NaiveDate::parse_from_str(value, "%Y-%m-%d")
        .ok()
        .and_then(|date| date.and_hms_opt(0, 0, 0))
}

fn floor_hour(value: NaiveDateTime) -> NaiveDateTime {
    value
        .date()
        .and_hms_opt(value.hour(), 0, 0)
        .expect("an existing hour is always valid")
}

fn make_app_info(
    process_name: &str,
    alias: &str,
    description: &str,
    file: &str,
) -> Option<AppInfo> {
    let process_name = process_basename(process_name).or_else(|| process_basename(file))?;
    let (name, name_rank) = if let Some(value) = first_non_empty(&[alias, description]) {
        let rank = if !alias.trim().is_empty() { 3 } else { 2 };
        (value.to_owned(), rank)
    } else {
        (process_name.clone(), 1)
    };
    let bundle = valid_local_exe_path(file)
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| format!("tai:{process_name}"));
    Some(AppInfo {
        name,
        name_rank,
        bundle_key: bundle_key(&bundle),
        bundle,
    })
}

fn first_non_empty<'a>(values: &[&'a str]) -> Option<&'a str> {
    values
        .iter()
        .map(|value| value.trim())
        .find(|value| !value.is_empty())
}

fn process_basename(value: &str) -> Option<String> {
    let value = value.trim();
    if value.is_empty() {
        return None;
    }
    let value = value.rsplit(['\\', '/']).next()?.trim();
    if value.is_empty() || value == "." || value == ".." || value.chars().any(char::is_control) {
        return None;
    }
    Some(value.to_owned())
}

/// Accept only a local Windows drive path ending in `.exe`.
///
/// This is intentionally lexical.  In particular, it does not call
/// `canonicalize`, `exists`, or any other filesystem API on an untrusted path.
fn valid_local_exe_path(value: &str) -> Option<&str> {
    let value = value.trim();
    let bytes = value.as_bytes();
    if bytes.len() < 4
        || !bytes[0].is_ascii_alphabetic()
        || bytes[1] != b':'
        || !matches!(bytes[2], b'\\' | b'/')
        || value.chars().any(char::is_control)
        || value[2..].contains(':')
    {
        return None;
    }

    let file_name = value.rsplit(['\\', '/']).next()?;
    if file_name.len() <= 4 || !file_name.to_ascii_lowercase().ends_with(".exe") {
        return None;
    }
    if value.split(['\\', '/']).any(|part| part == "..") {
        return None;
    }
    Some(value)
}

fn bundle_key(bundle: &str) -> String {
    bundle.to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    fn schema(conn: &Connection, with_alias: bool, with_daily: bool) {
        let alias = if with_alias { ", Alias TEXT" } else { "" };
        let daily = if with_daily {
            "CREATE TABLE DailyLogModels (Date TEXT, Time INTEGER, AppModelID INTEGER);"
        } else {
            ""
        };
        conn.execute_batch(&format!(
            "CREATE TABLE AppModels (
                ID INTEGER,
                Name TEXT,
                Description TEXT,
                File TEXT{alias}
            );
            CREATE TABLE HoursLogModels (DataTime TEXT, Time INTEGER, AppModelID INTEGER);
            {daily}
            CREATE TABLE WebBrowseLogModels (ID INTEGER);"
        ))
        .unwrap();
    }

    #[test]
    fn reads_real_shape_merges_hours_caps_and_fills_only_missing_days() {
        let conn = Connection::open_in_memory().unwrap();
        schema(&conn, true, true);
        conn.execute_batch(
            r#"
            INSERT INTO AppModels (ID, Name, Description, File, Alias) VALUES
                (1, 'chrome.exe', 'Google Chrome', 'C:\Program Files\Google\Chrome\chrome.exe', 'Chrome'),
                (2, 'editor.exe', 'Editor description', 'D:/Apps/editor.exe', 'Editor alias'),
                (3, 'same.exe', 'Same description', 'D:/Apps/editor.exe', '');
            INSERT INTO HoursLogModels VALUES
                ('2026-12-21 10:12:00', 1800, 2),
                ('2026-12-21 10:12:00', 2500, 2),
                ('2026-12-21 10:59:59', 100, 3);
            INSERT INTO DailyLogModels VALUES
                ('2026-12-21', 86400, 2),
                ('2026-12-22', 123, 1);
            INSERT INTO WebBrowseLogModels VALUES (1), (2), (3);
            "#,
        )
        .unwrap();

        let snapshot = read(&conn).unwrap();
        assert_eq!(snapshot.invalid_rows, 0);
        assert_eq!(snapshot.web_rows, 3);
        assert_eq!(snapshot.rows.len(), 2);
        assert_eq!(
            snapshot.rows[0],
            Usage {
                start: NaiveDate::from_ymd_opt(2026, 12, 21)
                    .unwrap()
                    .and_hms_opt(10, 0, 0)
                    .unwrap(),
                daily: false,
                duration_ms: 3_600_000,
                app_name: "Editor alias".to_owned(),
                bundle: "D:/Apps/editor.exe".to_owned(),
            }
        );
        assert_eq!(snapshot.rows[1].daily, true);
        assert_eq!(snapshot.rows[1].duration_ms, 123_000);
        assert_eq!(
            snapshot.rows[1].bundle,
            r"C:\Program Files\Google\Chrome\chrome.exe"
        );
    }

    #[test]
    fn missing_alias_and_unsafe_file_use_tai_bundle_without_touching_the_path() {
        let conn = Connection::open_in_memory().unwrap();
        schema(&conn, false, false);
        conn.execute_batch(
            r#"
            INSERT INTO AppModels (ID, Name, Description, File) VALUES (1, 'Code.exe', 'Code description', '/tmp/not-a-Tai-path.exe');
            INSERT INTO HoursLogModels VALUES ('2026-12-21 09:00:00', 12, 1);
            "#,
        )
        .unwrap();

        let snapshot = read(&conn).unwrap();
        assert_eq!(snapshot.invalid_rows, 0);
        assert_eq!(snapshot.rows[0].app_name, "Code description");
        assert_eq!(snapshot.rows[0].bundle, "tai:Code.exe");
    }

    #[test]
    fn malformed_usage_rows_are_counted_and_do_not_get_daily_fallback() {
        let conn = Connection::open_in_memory().unwrap();
        schema(&conn, true, true);
        conn.execute_batch(
            r#"
            INSERT INTO AppModels (ID, Name, Description, File, Alias) VALUES (1, 'app.exe', '', 'C:\app.exe', '');
            INSERT INTO HoursLogModels VALUES
                ('2026-12-21 09:00:00', 0, 1),
                (NULL, 12, 1),
                ('2026-12-21 09:00:00', 12, 99);
            INSERT INTO DailyLogModels VALUES ('2026-12-21', 600, 1);
            "#,
        )
        .unwrap();

        let snapshot = read(&conn).unwrap();
        assert_eq!(snapshot.invalid_rows, 3);
        assert!(snapshot.rows.is_empty());
    }

    #[test]
    fn malformed_structure_is_rejected() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE AppModels (ID INTEGER, Name TEXT);\
             CREATE VIEW HoursLogModels AS SELECT 1 AS DataTime, 1 AS Time, 1 AS AppModelID;",
        )
        .unwrap();
        let error = read(&conn).unwrap_err();
        assert!(error.contains("HoursLogModels"));
        assert!(error.contains("结构无效"));
    }

    #[test]
    fn datetime_parser_accepts_tai_variants_without_timezone_conversion() {
        let value = parse_datetime("2026-12-21T09:10:11.250").unwrap();
        assert_eq!(value.to_string(), "2026-12-21 09:10:11.250");
        assert_eq!(parse_datetime("2026-12-21").unwrap().hour(), 0);
    }
}
