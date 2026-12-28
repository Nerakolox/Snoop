mod merge;
#[cfg(test)]
mod merge_tests;
pub(crate) mod tai;

use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, State};
use tempfile::NamedTempFile;

use crate::commands::DbPath;

const SQLITE_HEADER: &[u8; 16] = b"SQLite format 3\0";
const PENDING_IMPORT_FILE: &str = "snoop.db.pending-import";

/// 仅完整替换会将明文快照暂存于应用数据目录。
/// 只有启动阶段才会把它替换到正式路径，并由现有数据库迁移流程重新加密。
#[derive(Debug)]
pub(crate) struct ImportBackup {
    moved_files: Vec<(PathBuf, PathBuf)>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct ImportCounts {
    pub activity_rows: i64,
    pub key_detail_rows: i64,
    pub heartbeat_rows: i64,
    pub report_rows: i64,
    pub category_rows: i64,
    pub assignment_rows: i64,
    pub ai_audit_rows: i64,
    pub unmapped_rows: i64,
    pub imported_usage_rows: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct ImportSummary {
    #[serde(flatten)]
    pub totals: ImportCounts,
    pub size_bytes: u64,
    /// `None` means this is an older export created before export metadata was
    /// added. It is still checked through the legacy structural path.
    pub format_version: Option<i64>,
    pub schema_version: i64,
    pub source_app_version: Option<String>,
    pub compatibility: String,
}

#[derive(Debug, Serialize)]
pub struct ImportPreview {
    #[serde(flatten)]
    pub summary: ImportSummary,
    pub additions: ImportCounts,
    pub fingerprint: String,
}

#[derive(Debug)]
struct ExportMetadata {
    format_version: i64,
    schema_version: i64,
    source_app_version: String,
}

fn pending_path(db_path: &Path) -> Result<PathBuf, String> {
    let directory = db_path
        .parent()
        .ok_or_else(|| "数据库路径无效".to_owned())?;
    Ok(directory.join(PENDING_IMPORT_FILE))
}

fn is_sqlite_plaintext(path: &Path) -> io::Result<bool> {
    if path.is_symlink() {
        return Ok(false);
    }
    let mut file = File::open(path)?;
    let mut header = [0u8; 16];
    match file.read_exact(&mut header) {
        Ok(()) => Ok(&header == SQLITE_HEADER),
        Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => Ok(false),
        Err(error) => Err(error),
    }
}

fn table_exists(conn: &Connection, table: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS(
            SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?1
        )",
        [table],
        |row| row.get(0),
    )
}

fn count_table(conn: &Connection, table: &str) -> rusqlite::Result<i64> {
    if !table_exists(conn, table)? {
        return Ok(0);
    }
    let sql = format!("SELECT COUNT(*) FROM {table}");
    conn.query_row(&sql, [], |row| row.get(0))
}

fn has_column(conn: &Connection, table: &str, column: &str) -> rusqlite::Result<bool> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let name: String = row.get(1)?;
        if name == column {
            return Ok(true);
        }
    }
    Ok(false)
}

fn read_export_metadata(conn: &Connection) -> Result<Option<ExportMetadata>, String> {
    let table = crate::db_export::EXPORT_METADATA_TABLE;
    if !table_exists(conn, table).map_err(|error| error.to_string())? {
        return Ok(None);
    }
    for column in [
        "format",
        "format_version",
        "schema_version",
        "source_app_version",
        "exported_at_ms",
    ] {
        if !has_column(conn, table, column).map_err(|error| error.to_string())? {
            return Err("Snoop 导出文件的版本信息不完整".into());
        }
    }

    let metadata = conn
        .query_row(
            &format!(
                "SELECT format, format_version, schema_version, source_app_version
                 FROM {table} LIMIT 1"
            ),
            [],
            |row| {
                Ok(ExportMetadata {
                    format_version: row.get(1)?,
                    schema_version: row.get(2)?,
                    source_app_version: row.get(3)?,
                })
            },
        )
        .optional()
        .map_err(|error| format!("无法读取 Snoop 导出版本信息：{error}"))?;

    let Some(metadata) = metadata else {
        return Err("Snoop 导出文件缺少版本信息".into());
    };

    let format: String = conn
        .query_row(&format!("SELECT format FROM {table} LIMIT 1"), [], |row| {
            row.get(0)
        })
        .map_err(|error| format!("无法读取 Snoop 导出格式：{error}"))?;
    if format != crate::db_export::EXPORT_FORMAT {
        return Err("这不是 Snoop 导出的 SQLite 文件".into());
    }
    if metadata.format_version > crate::db_export::EXPORT_FORMAT_VERSION {
        return Err(format!(
            "该文件来自更新版 Snoop（导出格式 v{}），当前仅支持 v{}，请先升级 Snoop",
            metadata.format_version,
            crate::db_export::EXPORT_FORMAT_VERSION
        ));
    }
    if metadata.format_version < 1 {
        return Err(format!(
            "不支持的 Snoop 导出格式 v{}",
            metadata.format_version
        ));
    }

    Ok(Some(metadata))
}

// Snoop 导出的是独立快照。不能忽略日志文件中的提交，也不能给源文件创建日志。
fn snapshot_uri(path: &Path) -> Result<String, String> {
    for suffix in ["-wal", "-journal"] {
        let mut sidecar = path.as_os_str().to_owned();
        sidecar.push(suffix);
        if Path::new(&sidecar)
            .try_exists()
            .map_err(|e| e.to_string())?
        {
            return Err("请选择 Snoop 导出的独立 SQLite 快照，而不是正在使用的数据库".into());
        }
    }
    let mut url = tauri::Url::from_file_path(path).map_err(|_| "数据库路径无效")?;
    url.set_query(Some("mode=ro&immutable=1"));
    Ok(url.into())
}

fn fingerprint(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    let mut digest = Sha256::new();
    io::copy(&mut file, &mut digest).map_err(|e| e.to_string())?;
    Ok(hex::encode(digest.finalize()))
}

fn verify_snapshot(path: &Path, expected: &str) -> Result<(), String> {
    if fingerprint(path)? != expected {
        return Err("文件已更改，请重新选择文件并检查预览。".into());
    }
    Ok(())
}

fn inspect_plaintext(path: &Path) -> Result<ImportSummary, String> {
    if !path.is_file() {
        return Err("请选择一个 SQLite 文件".into());
    }
    if !is_sqlite_plaintext(path).map_err(|error| format!("无法读取文件：{error}"))? {
        return Err("只能导入 Snoop 导出的未加密 SQLite 文件".into());
    }

    let conn = Connection::open_with_flags(
        snapshot_uri(path)?,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
    )
    .map_err(|error| format!("SQLite 文件无法打开：{error}"))?;
    conn.pragma_update(None, "trusted_schema", false)
        .map_err(|e| e.to_string())?;
    let integrity: String = conn
        .query_row("PRAGMA integrity_check", [], |row| row.get(0))
        .map_err(|error| format!("无法校验 SQLite 文件：{error}"))?;
    if integrity != "ok" {
        return Err(format!("SQLite 完整性校验失败：{integrity}"));
    }

    let sqlite_schema_version: i64 = conn
        .pragma_query_value(None, "schema_version", |row| row.get(0))
        .map_err(|error| format!("无法读取 SQLite 结构版本：{error}"))?;
    let metadata = read_export_metadata(&conn)?;

    for table in ["activity_buckets", "key_details"] {
        if !table_exists(&conn, table).map_err(|error| error.to_string())? {
            return Err("这不是 Snoop 导出的 SQLite 数据库".into());
        }
    }
    for column in ["id", "bucket_start", "app_name", "app_bundle_id"] {
        if !has_column(&conn, "activity_buckets", column).map_err(|error| error.to_string())? {
            return Err(format!("Snoop 数据库缺少字段：activity_buckets.{column}"));
        }
    }
    // `duration_sec` is the pre-migration spelling used by older Snoop
    // databases. The startup migration converts it to `duration_ms`.
    if !has_column(&conn, "activity_buckets", "duration_ms").map_err(|error| error.to_string())?
        && !has_column(&conn, "activity_buckets", "duration_sec")
            .map_err(|error| error.to_string())?
    {
        return Err("Snoop 数据库缺少字段：activity_buckets.duration_ms".into());
    }
    for column in ["bucket_id", "key_code", "count"] {
        if !has_column(&conn, "key_details", column).map_err(|error| error.to_string())? {
            return Err(format!("Snoop 数据库缺少字段：key_details.{column}"));
        }
    }

    let is_versioned = metadata.is_some();
    let count = |table| count_table(&conn, table).map_err(|e| e.to_string());
    Ok(ImportSummary {
        totals: ImportCounts {
            activity_rows: if has_column(&conn, "activity_buckets", "source")
                .map_err(|e| e.to_string())?
            {
                conn.query_row(
                    "SELECT COUNT(*) FROM activity_buckets WHERE source <> 'tai' OR source IS NULL",
                    [],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?
            } else {
                count("activity_buckets")?
            },
            key_detail_rows: count("key_details")?,
            heartbeat_rows: count("heartbeats")?,
            report_rows: count("daily_reports")?,
            category_rows: count("categories")?,
            assignment_rows: count("app_categories")?,
            ai_audit_rows: count("ai_audit_log")?,
            unmapped_rows: count("unmapped_keys")?,
            imported_usage_rows: if has_column(&conn, "activity_buckets", "source")
                .map_err(|e| e.to_string())?
            {
                conn.query_row(
                    "SELECT COUNT(*) FROM activity_buckets WHERE source='tai'",
                    [],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?
            } else {
                0
            },
        },
        size_bytes: fs::metadata(path)
            .map_err(|error| format!("无法读取文件大小：{error}"))?
            .len(),
        format_version: metadata.as_ref().map(|value| value.format_version),
        schema_version: metadata
            .as_ref()
            .map(|value| value.schema_version)
            .unwrap_or(sqlite_schema_version),
        source_app_version: metadata.map(|value| value.source_app_version),
        compatibility: if is_versioned {
            "versioned".to_owned()
        } else {
            "legacy".to_owned()
        },
    })
}

fn preview_import(current: &Path, source: &Path) -> Result<ImportPreview, String> {
    if !source.is_file() || source.is_symlink() {
        return Err("请选择一个 SQLite 文件".into());
    }
    let fingerprint = fingerprint(source)?;
    let summary = inspect_plaintext(source)?;
    let additions = merge::run(
        current,
        source,
        &summary.totals,
        &fingerprint,
        merge::Mode::Preview,
    )?;
    Ok(ImportPreview {
        summary,
        additions,
        fingerprint,
    })
}

#[tauri::command]
pub async fn inspect_database(
    state: State<'_, DbPath>,
    path: String,
) -> Result<ImportPreview, String> {
    let current = state.0.clone();
    crate::db::run_blocking(move || preview_import(&current, Path::new(&path))).await
}

fn merge_import(current: &Path, source: &Path, fingerprint: &str) -> Result<ImportCounts, String> {
    if pending_path(current)?.exists() {
        return Err("已有待处理的数据库导入，请重启 Snoop 完成它".into());
    }
    let summary = inspect_plaintext(source)?;
    verify_snapshot(source, fingerprint)?;
    merge::run(
        current,
        source,
        &summary.totals,
        fingerprint,
        merge::Mode::Apply,
    )
}

#[tauri::command]
pub async fn merge_database(
    mcp: tauri::State<'_, std::sync::Arc<crate::mcp::Mcp>>,
    state: State<'_, DbPath>,
    path: String,
    fingerprint: String,
) -> Result<ImportCounts, String> {
    let _pause = mcp.inner().pause().await;
    let current = state.0.clone();
    crate::db::run_blocking(move || {
        let added = merge_import(&current, Path::new(&path), &fingerprint)?;
        if added.category_rows > 0 {
            if let Ok(conn) = crate::db::open_read_only(&current) {
                crate::app_classify::catalog::prime(&conn);
            }
        }
        if added.activity_rows + added.category_rows + added.assignment_rows > 0 {
            crate::app_classify::engine::invalidate_pending();
        }
        Ok(added)
    })
    .await
}

/// 暂存导入文件并请求重启。实际替换和重新加密只在下次启动阶段发生，
/// 避免采集线程继续持有旧数据库时覆盖 snoop.db。
#[tauri::command]
pub async fn stage_database_import(
    mcp: tauri::State<'_, std::sync::Arc<crate::mcp::Mcp>>,
    app: AppHandle,
    state: State<'_, DbPath>,
    path: String,
    fingerprint: String,
) -> Result<bool, String> {
    let _pause = mcp.inner().pause().await;
    let source = PathBuf::from(path);
    let current = state.0.clone();
    crate::db::run_blocking(move || stage_replacement(&current, &source, &fingerprint)).await?;
    mcp.shutdown();

    // 让当前 invoke 先有机会返回，再重启。启动阶段会把明文快照重新加密。
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(250)).await;
        app.request_restart();
    });
    Ok(true)
}

pub(crate) fn stage_replacement(
    current: &Path,
    source: &Path,
    fingerprint: &str,
) -> Result<(), String> {
    let pending = pending_path(current)?;
    if source == current {
        return Err("不能导入当前正在使用的数据库".into());
    }
    if pending.exists() {
        return Err("已有待处理的数据库导入，请重启 Snoop 完成它".into());
    }
    inspect_plaintext(source)?;
    let directory = pending.parent().ok_or("数据库路径无效")?;
    let mut staged = NamedTempFile::new_in(directory)
        .map_err(|error| format!("无法创建临时导入文件：{error}"))?;
    let mut input = File::open(source).map_err(|e| e.to_string())?;
    io::copy(&mut input, staged.as_file_mut())
        .map_err(|error| format!("复制导入文件失败：{error}"))?;
    verify_snapshot(staged.path(), fingerprint)?;
    staged
        .as_file()
        .sync_all()
        .map_err(|error| format!("同步导入文件失败：{error}"))?;
    staged
        .persist_noclobber(&pending)
        .map_err(|error| format!("保存待导入文件失败：{}", error.error))?;
    Ok(())
}

/// 在数据库初始化之前应用待导入文件。返回的旧库备份在成功后保留，
/// 初始化失败时由启动流程调用 rollback_pending_import 恢复。
pub(crate) fn apply_pending_import(db_path: &Path) -> Result<Option<ImportBackup>, String> {
    let pending = pending_path(db_path)?;
    if !pending.exists() {
        return Ok(None);
    }
    inspect_plaintext(&pending)?;

    let mut moved_files = Vec::new();
    let timestamp = crate::time::now_ms();
    let backup = db_path.with_file_name(format!(
        "{}.pre-import-{timestamp}.bak",
        db_path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("snoop.db")
    ));

    let sidecars = ["", "-wal", "-shm", "-journal"];
    let has_current = db_path.exists();
    if !has_current
        && sidecars[1..].iter().any(|suffix| {
            db_path
                .with_file_name(format!(
                    "{}{}",
                    db_path.file_name().unwrap().to_string_lossy(),
                    suffix
                ))
                .exists()
        })
    {
        return Err("数据库缺少主文件但仍有 SQLite 临时文件，请先关闭 Snoop 后重试".into());
    }

    if has_current {
        // 不能用错误的密钥完成一次看似成功、但原库备份实际无法打开的替换。
        if !is_sqlite_plaintext(db_path).map_err(|error| error.to_string())? {
            crate::db::open_read_only(db_path).map_err(|_| "无法验证原数据库密钥，已停止导入")?;
        }
        for suffix in sidecars {
            let original = if suffix.is_empty() {
                db_path.to_owned()
            } else {
                db_path.with_file_name(format!(
                    "{}{}",
                    db_path.file_name().unwrap().to_string_lossy(),
                    suffix
                ))
            };
            if !original.exists() {
                continue;
            }
            let backup_path = if suffix.is_empty() {
                backup.clone()
            } else {
                backup.with_file_name(format!(
                    "{}{}",
                    backup.file_name().unwrap().to_string_lossy(),
                    suffix
                ))
            };
            if let Err(error) = fs::rename(&original, &backup_path) {
                for (moved_backup, moved_original) in moved_files.iter().rev() {
                    let _ = fs::rename(moved_backup, moved_original);
                }
                return Err(format!(
                    "无法备份现有数据库 {}：{error}",
                    original.display()
                ));
            }
            moved_files.push((backup_path, original));
        }
    }

    if let Err(error) = fs::rename(&pending, db_path) {
        for (backup_path, original) in moved_files.iter().rev() {
            let _ = fs::rename(backup_path, original);
        }
        return Err(format!("无法准备数据库导入：{error}"));
    }

    Ok(Some(ImportBackup { moved_files }))
}

pub(crate) fn rollback_pending_import(db_path: &Path, backup: &ImportBackup) -> Result<(), String> {
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let path = if suffix.is_empty() {
            db_path.to_owned()
        } else {
            db_path.with_file_name(format!(
                "{}{}",
                db_path.file_name().unwrap().to_string_lossy(),
                suffix
            ))
        };
        if path.exists() {
            fs::remove_file(&path)
                .map_err(|error| format!("无法清理失败的导入文件 {}：{error}", path.display()))?;
        }
    }
    for (backup_path, original) in backup.moved_files.iter().rev() {
        fs::rename(backup_path, original)
            .map_err(|error| format!("无法恢复原数据库 {}：{error}", original.display()))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    fn make_export(path: &Path) {
        let conn = Connection::open(path).unwrap();
        conn.execute_batch(
            "CREATE TABLE activity_buckets (
                id INTEGER PRIMARY KEY,
                bucket_start INTEGER NOT NULL,
                duration_ms INTEGER NOT NULL,
                app_name TEXT NOT NULL,
                app_bundle_id TEXT NOT NULL
            );
            CREATE TABLE key_details (
                id INTEGER PRIMARY KEY,
                bucket_id INTEGER NOT NULL,
                key_code TEXT NOT NULL,
                count INTEGER NOT NULL
            );
            INSERT INTO activity_buckets VALUES (1, 10, 5000, 'Editor', 'editor');
            INSERT INTO key_details VALUES (1, 1, 'KeyA', 2);",
        )
        .unwrap();
    }

    #[test]
    fn inspect_accepts_plaintext_snoop_sqlite() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("export.db");
        make_export(&path);
        let summary = inspect_plaintext(&path).unwrap();
        assert_eq!(summary.totals.activity_rows, 1);
        assert_eq!(summary.totals.key_detail_rows, 1);
        assert_eq!(summary.compatibility, "legacy");
        assert_eq!(summary.format_version, None);
    }

    #[test]
    fn inspect_rejects_a_newer_export_format_before_import() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("future.db");
        make_export(&path);
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE snoop_export_metadata (
                format TEXT NOT NULL,
                format_version INTEGER NOT NULL,
                schema_version INTEGER NOT NULL,
                source_app_version TEXT NOT NULL,
                exported_at_ms INTEGER NOT NULL
            );
            INSERT INTO snoop_export_metadata VALUES
                ('snoop-sqlite-export', 2, 999, '2.0.0', 0);",
        )
        .unwrap();
        let error = inspect_plaintext(&path).unwrap_err();
        assert!(error.contains("更新版 Snoop"));
    }

    #[test]
    fn inspect_accepts_the_legacy_duration_column_for_startup_migration() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("legacy.db");
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE activity_buckets (
                id INTEGER PRIMARY KEY,
                bucket_start INTEGER NOT NULL,
                duration_sec INTEGER NOT NULL,
                app_name TEXT NOT NULL,
                app_bundle_id TEXT NOT NULL
            );
            CREATE TABLE key_details (
                id INTEGER PRIMARY KEY,
                bucket_id INTEGER NOT NULL,
                key_code TEXT NOT NULL,
                count INTEGER NOT NULL
            );",
        )
        .unwrap();
        let summary = inspect_plaintext(&path).unwrap();
        assert_eq!(summary.compatibility, "legacy");
    }

    #[test]
    fn pending_import_can_be_rolled_back_to_the_previous_database() {
        let directory = tempfile::tempdir().unwrap();
        let current = directory.path().join("snoop.db");
        make_export(&current);
        Connection::open(&current)
            .unwrap()
            .execute("UPDATE activity_buckets SET app_name = 'Current'", [])
            .unwrap();

        let pending = directory.path().join(PENDING_IMPORT_FILE);
        make_export(&pending);
        Connection::open(&pending)
            .unwrap()
            .execute("UPDATE activity_buckets SET app_name = 'Imported'", [])
            .unwrap();

        let backup = apply_pending_import(&current).unwrap().unwrap();
        let imported_name: String = Connection::open(&current)
            .unwrap()
            .query_row("SELECT app_name FROM activity_buckets", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(imported_name, "Imported");

        rollback_pending_import(&current, &backup).unwrap();
        let restored_name: String = Connection::open(&current)
            .unwrap()
            .query_row("SELECT app_name FROM activity_buckets", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(restored_name, "Current");
    }

    #[test]
    fn inspect_rejects_non_snoop_sqlite() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("other.db");
        Connection::open(&path)
            .unwrap()
            .execute_batch("CREATE TABLE other (id INTEGER)")
            .unwrap();
        assert!(inspect_plaintext(&path).is_err());
    }
}
