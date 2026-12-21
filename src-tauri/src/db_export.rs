use crate::commands::DbPath;
use crate::db::run_blocking;
use rusqlite::Connection;
use std::{io, path::Path};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;
use tempfile::NamedTempFile;

/// Metadata is added to the exported copy, not to the live encrypted database.
/// Older exports do not have this table and remain importable through the
/// structural compatibility path in `db_import`.
pub(crate) const EXPORT_METADATA_TABLE: &str = "snoop_export_metadata";
pub(crate) const EXPORT_FORMAT: &str = "snoop-sqlite-export";
pub(crate) const EXPORT_FORMAT_VERSION: i64 = 1;

#[tauri::command]
pub async fn export_database(app: AppHandle, state: State<'_, DbPath>) -> Result<bool, String> {
    let source = state.0.clone();
    run_blocking(move || {
        let now =
            chrono::DateTime::from_timestamp_millis(crate::time::now_ms()).unwrap_or_default();
        let Some(selection) = app
            .dialog()
            .file()
            .set_file_name(format!("snoop-{}.db", now.format("%Y%m%d-%H%M%SZ")))
            .add_filter("SQLite", &["db"])
            .blocking_save_file()
        else {
            return Ok(false);
        };
        let destination = selection.into_path().map_err(|error| error.to_string())?;
        export_snapshot(&source, &destination).map_err(|error| match error.kind() {
            io::ErrorKind::AlreadyExists => "destination_exists".to_owned(),
            _ => error.to_string(),
        })?;
        Ok(true)
    })
    .await
}

pub(crate) fn export_snapshot(source: &Path, destination: &Path) -> io::Result<()> {
    if destination.try_exists()? {
        return Err(io::ErrorKind::AlreadyExists.into());
    }
    let directory = destination.parent().ok_or(io::ErrorKind::InvalidInput)?;
    let snapshot = NamedTempFile::new_in(directory)?;
    crate::db::export_plaintext(source, snapshot.path()).map_err(io::Error::other)?;
    write_export_metadata(snapshot.path())?;
    snapshot.as_file().sync_all()?;
    snapshot.persist_noclobber(destination)?;
    Ok(())
}

fn write_export_metadata(path: &Path) -> io::Result<()> {
    let conn = Connection::open(path).map_err(io::Error::other)?;
    // Capture the source schema version before creating this metadata table;
    // otherwise writing the metadata would change SQLite's own schema counter.
    let schema_version: i64 = conn
        .pragma_query_value(None, "schema_version", |row| row.get(0))
        .map_err(io::Error::other)?;
    conn.execute_batch(&format!(
        "DROP TABLE IF EXISTS {EXPORT_METADATA_TABLE};
         CREATE TABLE {EXPORT_METADATA_TABLE} (
            format TEXT NOT NULL,
            format_version INTEGER NOT NULL,
            schema_version INTEGER NOT NULL,
            source_app_version TEXT NOT NULL,
            exported_at_ms INTEGER NOT NULL
        );"
    ))
    .map_err(io::Error::other)?;
    conn.execute(
        &format!(
            "INSERT INTO {EXPORT_METADATA_TABLE}
                (format, format_version, schema_version, source_app_version, exported_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5)"
        ),
        rusqlite::params![
            EXPORT_FORMAT,
            EXPORT_FORMAT_VERSION,
            schema_version,
            env!("CARGO_PKG_VERSION"),
            crate::time::now_ms(),
        ],
    )
    .map_err(io::Error::other)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::{Connection, OpenFlags};

    #[test]
    fn snapshot_includes_committed_wal_data_and_opens_on_its_own() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("snoop.db");
        let output = directory.path().join("Snoop 的快照.db");
        let writer = crate::db::open_connection(&source).unwrap();
        writer
            .execute_batch(
                "PRAGMA wal_autocheckpoint = 0;
                 CREATE TABLE activity_buckets (id INTEGER PRIMARY KEY, app_name TEXT);
                 CREATE TABLE key_details (bucket_id INTEGER REFERENCES activity_buckets, count INTEGER);
                 INSERT INTO activity_buckets VALUES (1, 'Editor');
                 INSERT INTO key_details VALUES (1, 42);
                 BEGIN IMMEDIATE;
                 INSERT INTO key_details VALUES (1, 99);",
            )
            .unwrap();
        export_snapshot(&source, &output).unwrap();
        writer.execute_batch("COMMIT").unwrap();

        let snapshot =
            Connection::open_with_flags(&output, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let total: i64 = snapshot
            .query_row(
                "SELECT SUM(count) FROM key_details JOIN activity_buckets ON id = bucket_id
                 WHERE app_name = 'Editor'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(total, 42);
        let check: String = snapshot
            .query_row("PRAGMA integrity_check", [], |row| row.get(0))
            .unwrap();
        assert_eq!(check, "ok");
        let metadata: (String, i64, String) = snapshot
            .query_row(
                "SELECT format, format_version, source_app_version
                 FROM snoop_export_metadata",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(metadata.0, EXPORT_FORMAT);
        assert_eq!(metadata.1, EXPORT_FORMAT_VERSION);
        assert_eq!(metadata.2, env!("CARGO_PKG_VERSION"));
    }

    #[test]
    fn export_never_replaces_existing_files_or_the_source() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("snoop.db");
        let output = directory.path().join("existing.db");
        Connection::open(&source).unwrap();
        std::fs::write(&output, b"original").unwrap();
        for destination in [&source, &output] {
            let error = export_snapshot(&source, destination).unwrap_err();
            assert_eq!(error.kind(), io::ErrorKind::AlreadyExists);
        }
        assert_eq!(std::fs::read(output).unwrap(), b"original");
    }

    #[test]
    fn export_refreshes_metadata_when_the_live_database_was_imported() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("snoop.db");
        let output = directory.path().join("export.db");
        let writer = crate::db::open_connection(&source).unwrap();
        writer
            .execute_batch(
                "CREATE TABLE snoop_export_metadata (
                    format TEXT NOT NULL,
                    format_version INTEGER NOT NULL,
                    schema_version INTEGER NOT NULL,
                    source_app_version TEXT NOT NULL,
                    exported_at_ms INTEGER NOT NULL
                );
                INSERT INTO snoop_export_metadata VALUES
                    ('snoop-sqlite-export', 1, 1, 'old', 0);",
            )
            .unwrap();
        drop(writer);

        export_snapshot(&source, &output).unwrap();
        let snapshot = Connection::open(output).unwrap();
        let rows: i64 = snapshot
            .query_row("SELECT COUNT(*) FROM snoop_export_metadata", [], |row| {
                row.get(0)
            })
            .unwrap();
        let source_version: String = snapshot
            .query_row(
                "SELECT source_app_version FROM snoop_export_metadata",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(rows, 1);
        assert_eq!(source_version, env!("CARGO_PKG_VERSION"));
    }

    #[test]
    fn failed_export_leaves_no_partial_snapshot() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("snoop.db");
        let output = directory.path().join("export.db");
        std::fs::write(&source, b"invalid database").unwrap();
        assert!(export_snapshot(&source, &output).is_err());
        assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
        assert!(source.is_file());
    }
}
