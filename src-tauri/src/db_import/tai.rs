//! Tai (1.x/2.x) SQLite 导入。
//!
//! Tai 保存的是本地墙钟时间的小时汇总，而不是 Snoop 的原始活动桶。
//! 这里把每条汇总记录作为带来源标记的活动桶写入，所有原生 Snoop 记录优先。

mod reader;

use chrono::{NaiveDateTime, TimeZone};
use chrono_tz::Tz;
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::Path;

use super::snapshot_uri;
use crate::db;

const SQLITE_HEADER: &[u8; 16] = b"SQLite format 3\0";
const SOURCE: &str = "tai";

#[derive(Clone, Debug, Default, Serialize)]
pub struct TaiImportSummary {
    pub fingerprint: String,
    pub size_bytes: u64,
    pub first_date: Option<String>,
    pub last_date: Option<String>,
    pub app_count: i64,
    pub hourly_rows: i64,
    pub daily_rows: i64,
    pub invalid_rows: i64,
    pub web_rows: i64,
    pub added: i64,
    pub updated: i64,
    pub duplicates: i64,
    pub overlaps: i64,
    pub duration_ms: i64,
}

fn is_sqlite(path: &Path) -> io::Result<bool> {
    let mut f = File::open(path)?;
    let mut header = [0u8; 16];
    match f.read_exact(&mut header) {
        Ok(()) => Ok(&header == SQLITE_HEADER),
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => Ok(false),
        Err(e) => Err(e),
    }
}

fn fingerprint(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| format!("无法读取 Tai 文件：{e}"))?;
    let mut digest = Sha256::new();
    io::copy(&mut file, &mut digest).map_err(|e| e.to_string())?;
    Ok(hex::encode(digest.finalize()))
}

fn open_source(path: &Path) -> Result<Connection, String> {
    if !path.is_file() || path.is_symlink() {
        return Err("请选择 Tai 的未加密 SQLite 数据库".into());
    }
    if !is_sqlite(path).map_err(|e| format!("无法读取 Tai 文件：{e}"))? {
        return Err("请选择 Tai 的未加密 SQLite 数据库".into());
    }
    let conn = Connection::open_with_flags(
        snapshot_uri(path)?,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
    )
    .map_err(|_| "请选择 Tai 的未加密 SQLite 数据库".to_owned())?;
    conn.pragma_update(None, "trusted_schema", false)
        .map_err(|e| e.to_string())?;
    let integrity: String = conn
        .query_row("PRAGMA integrity_check", [], |r| r.get(0))
        .map_err(|e| format!("Tai 数据库无法校验：{e}"))?;
    if integrity != "ok" {
        return Err(format!("Tai 数据库完整性校验失败：{integrity}"));
    }
    Ok(conn)
}

fn read(path: &Path) -> Result<(reader::Snapshot, u64), String> {
    let conn = open_source(path)?;
    let snapshot = reader::read(&conn)?;
    let size = fs::metadata(path).map_err(|e| e.to_string())?.len();
    Ok((snapshot, size))
}

fn parse_timezone(value: &str) -> Result<Tz, String> {
    let name = if value.trim().is_empty() {
        "UTC"
    } else {
        value
    };
    name.parse::<Tz>()
        .map_err(|_| "无法识别来源时区".to_owned())
}

fn to_ms(naive: NaiveDateTime, tz: Tz) -> Result<i64, String> {
    tz.from_local_datetime(&naive)
        .single()
        .map(|value| value.timestamp_millis())
        .ok_or_else(|| "Tai 数据包含无法确定的夏令时本地时间".to_owned())
}

fn bundle_id(usage: &reader::Usage) -> String {
    usage.bundle.clone()
}

fn normalized_rows(snapshot: &reader::Snapshot, timezone: &str) -> Result<Vec<Normalized>, String> {
    let tz = parse_timezone(timezone)?;
    let mut rows = Vec::with_capacity(snapshot.rows.len());
    for usage in &snapshot.rows {
        if usage.duration_ms <= 0
            || usage.app_name.trim().is_empty()
            || usage.bundle.trim().is_empty()
        {
            continue;
        }
        rows.push(Normalized {
            start_ms: to_ms(usage.start, tz)?,
            source_start: usage.start,
            app_name: usage.app_name.trim().to_owned(),
            bundle: bundle_id(usage),
            duration_ms: usage.duration_ms,
            period: if usage.daily { "day" } else { "hour" },
        });
    }
    Ok(rows)
}

#[derive(Clone, Debug)]
struct Normalized {
    start_ms: i64,
    source_start: NaiveDateTime,
    duration_ms: i64,
    app_name: String,
    bundle: String,
    period: &'static str,
}

fn base_summary(
    path: &Path,
    snapshot: &reader::Snapshot,
    rows: &[Normalized],
) -> Result<TaiImportSummary, String> {
    let mut apps = BTreeSet::new();
    let mut dates = rows
        .iter()
        .map(|r| r.source_start.date())
        .collect::<Vec<_>>();
    dates.sort_unstable();
    for row in rows {
        apps.insert(row.bundle.as_str());
    }
    let first_date = dates.first().map(ToString::to_string);
    let last_date = dates.last().map(ToString::to_string);
    Ok(TaiImportSummary {
        fingerprint: fingerprint(path)?,
        size_bytes: fs::metadata(path).map_err(|e| e.to_string())?.len(),
        first_date,
        last_date,
        app_count: apps.len() as i64,
        hourly_rows: rows.iter().filter(|r| r.period == "hour").count() as i64,
        daily_rows: rows.iter().filter(|r| r.period == "day").count() as i64,
        invalid_rows: snapshot.invalid_rows,
        web_rows: snapshot.web_rows,
        duration_ms: rows.iter().map(|r| r.duration_ms).sum(),
        ..Default::default()
    })
}

fn current_counts(conn: &Connection, rows: &[Normalized]) -> Result<(i64, i64, i64, i64), String> {
    let mut added = 0;
    let mut updated = 0;
    let mut duplicates = 0;
    let mut overlaps = 0;
    let mut stmt = conn
        .prepare("SELECT source, duration_ms FROM activity_buckets WHERE bucket_start=?1 AND app_bundle_id=?2")
        .map_err(|e| e.to_string())?;
    for row in rows {
        let mut found_tai = false;
        let mut found_local = false;
        let mut same_tai = false;
        let mut matches = stmt
            .query(rusqlite::params![row.start_ms, row.bundle])
            .map_err(|e| e.to_string())?;
        while let Some(item) = matches.next().map_err(|e| e.to_string())? {
            let source: String = item.get(0).map_err(|e| e.to_string())?;
            let duration: i64 = item.get(1).map_err(|e| e.to_string())?;
            if source == SOURCE {
                found_tai = true;
                same_tai |= duration == row.duration_ms;
            } else {
                found_local = true;
            }
        }
        if found_local {
            overlaps += 1;
        } else if found_tai {
            if same_tai {
                duplicates += 1;
            } else {
                updated += 1;
            }
        } else {
            added += 1;
        }
    }
    Ok((added, updated, duplicates, overlaps))
}

fn summarize(
    path: &Path,
    timezone: &str,
    current: Option<&Path>,
) -> Result<TaiImportSummary, String> {
    let (snapshot, size) = read(path)?;
    let rows = normalized_rows(&snapshot, timezone)?;
    if rows.is_empty() {
        return Err("Tai 数据库中没有可导入的应用时长".into());
    }
    let mut summary = base_summary(path, &snapshot, &rows)?;
    summary.size_bytes = size;
    if let Some(current) = current {
        let conn = db::open_read_only(current).map_err(|e| e.to_string())?;
        (
            summary.added,
            summary.updated,
            summary.duplicates,
            summary.overlaps,
        ) = current_counts(&conn, &rows)?;
    }
    Ok(summary)
}

pub fn inspect(path: &Path, timezone: &str, current: &Path) -> Result<TaiImportSummary, String> {
    summarize(path, timezone, Some(current))
}

pub fn merge(
    path: &Path,
    timezone: &str,
    current: &Path,
    expected: &str,
) -> Result<TaiImportSummary, String> {
    let actual = fingerprint(path)?;
    if actual != expected {
        return Err("文件已更改，请重新选择文件并检查预览。".into());
    }
    let (snapshot, size) = read(path)?;
    let rows = normalized_rows(&snapshot, timezone)?;
    if rows.is_empty() {
        return Err("Tai 数据库中没有可导入的应用时长".into());
    }
    let mut summary = base_summary(path, &snapshot, &rows)?;
    summary.size_bytes = size;
    let conn = db::open_connection(current).map_err(|e| e.to_string())?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let (added, updated, duplicates, overlaps) = current_counts(&tx, &rows)?;
    summary.added = added;
    summary.updated = updated;
    summary.duplicates = duplicates;
    summary.overlaps = overlaps;
    {
        let mut stmt = tx
            .prepare(
                "SELECT source FROM activity_buckets WHERE bucket_start=?1 AND app_bundle_id=?2",
            )
            .map_err(|e| e.to_string())?;
        for row in &rows {
            let mut local = false;
            let mut matches = stmt
                .query(rusqlite::params![row.start_ms, row.bundle])
                .map_err(|e| e.to_string())?;
            while let Some(item) = matches.next().map_err(|e| e.to_string())? {
                let source: String = item.get(0).map_err(|e| e.to_string())?;
                if source != SOURCE {
                    local = true;
                    break;
                }
            }
            if local {
                continue;
            }
            tx.execute(
                "INSERT INTO activity_buckets
                 (bucket_start,duration_ms,app_name,app_bundle_id,key_total,mouse_left,mouse_right,mouse_middle,
                  mouse_back,mouse_forward,mouse_extra,mouse_extra_buttons,input_available,mouse_move_dist,scroll_dist,
                  long_press_count,long_press_duration_ms,source,imported_period)
                 VALUES (?1,?2,?3,?4,0,0,0,0,0,0,0,NULL,0,0,0,0,0,'tai',?5)
                 ON CONFLICT(bucket_start,app_bundle_id,source) DO UPDATE SET
                   duration_ms=excluded.duration_ms, app_name=excluded.app_name, imported_period=excluded.imported_period",
                rusqlite::params![row.start_ms, row.duration_ms, row.app_name, row.bundle, row.period],
            ).map_err(|e| format!("无法写入 Tai 数据：{e}"))?;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(summary)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn timezone_conversion_handles_december() {
        let naive =
            NaiveDateTime::parse_from_str("2020-12-14 09:00:00", "%Y-%m-%d %H:%M:%S").unwrap();
        assert_eq!(
            to_ms(naive, "America/Los_Angeles".parse().unwrap()).unwrap(),
            1607965200000
        );
    }

    #[test]
    #[ignore = "requires SNOOP_TEST_TAI_FILE"]
    fn imports_real_tai_fixture_and_is_idempotent() {
        let source = std::env::var("SNOOP_TEST_TAI_FILE").expect("SNOOP_TEST_TAI_FILE");
        let dir = tempfile::tempdir().unwrap();
        let current = dir.path().join("snoop.db");
        crate::db::Database::new(current.clone())
            .unwrap()
            .init_schema()
            .unwrap();
        let first = inspect(Path::new(&source), "America/Los_Angeles", &current).unwrap();
        assert_eq!(first.first_date.as_deref(), Some("2020-12-14"));
        assert_eq!(first.last_date.as_deref(), Some("2020-12-20"));
        assert!(first.hourly_rows > 0);
        let applied = merge(
            Path::new(&source),
            "America/Los_Angeles",
            &current,
            &first.fingerprint,
        )
        .unwrap();
        assert_eq!(applied.added, first.added);
        let second = inspect(Path::new(&source), "America/Los_Angeles", &current).unwrap();
        assert_eq!(second.added, 0);
        assert_eq!(second.updated, 0);
        assert_eq!(second.duplicates, first.hourly_rows + first.daily_rows);
    }
}

#[tauri::command]
pub async fn inspect_tai_database(
    state: tauri::State<'_, crate::commands::DbPath>,
    path: String,
    timezone: String,
) -> Result<TaiImportSummary, String> {
    let current = state.0.clone();
    crate::db::run_blocking(move || inspect(Path::new(&path), &timezone, &current)).await
}

#[tauri::command]
pub async fn merge_tai_database(
    mcp: tauri::State<'_, std::sync::Arc<crate::mcp::Mcp>>,
    state: tauri::State<'_, crate::commands::DbPath>,
    path: String,
    timezone: String,
    fingerprint: String,
) -> Result<TaiImportSummary, String> {
    let _pause = mcp.inner().pause().await;
    let current = state.0.clone();
    crate::db::run_blocking(move || merge(Path::new(&path), &timezone, &current, &fingerprint))
        .await
}
