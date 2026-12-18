use crate::commands::DbPath;
use crate::db::run_blocking;
use std::{io, path::Path};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;
use tempfile::NamedTempFile;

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

fn export_snapshot(source: &Path, destination: &Path) -> io::Result<()> {
    if destination.try_exists()? {
        return Err(io::ErrorKind::AlreadyExists.into());
    }
    let directory = destination.parent().ok_or(io::ErrorKind::InvalidInput)?;
    let snapshot = NamedTempFile::new_in(directory)?;
    crate::db::export_plaintext(source, snapshot.path()).map_err(io::Error::other)?;
    snapshot.as_file().sync_all()?;
    snapshot.persist_noclobber(destination)?;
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
