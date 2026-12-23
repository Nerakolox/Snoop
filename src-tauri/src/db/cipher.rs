use super::{key, Database};
use crate::startup::Stage;
use rusqlite::{params, Connection, OpenFlags};
use std::fs::File;
use std::io::{self, Read};
use std::path::Path;
use tempfile::NamedTempFile;

#[derive(PartialEq, Eq)]
enum Format {
    New,
    Empty,
    Plaintext,
    Encrypted,
}

fn detect(path: &Path) -> io::Result<Format> {
    if path.is_symlink() {
        return Err(io::Error::other("数据库路径不能是符号链接"));
    }
    let mut file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            ensure_no_sidecars(path)?;
            return Ok(Format::New);
        }
        Err(error) => return Err(error),
    };
    if file.metadata()?.len() == 0 {
        ensure_no_sidecars(path)?;
        return Ok(Format::Empty);
    }
    let mut header = [0u8; 16];
    file.read_exact(&mut header)?;
    Ok(if &header == b"SQLite format 3\0" {
        Format::Plaintext
    } else {
        Format::Encrypted
    })
}

fn lock_startup(path: &Path) -> Result<File, String> {
    let lock = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path.with_extension("db.init.lock"))
        .map_err(|error| format!("无法打开数据库启动锁：{error}"))?;
    lock.try_lock()
        .map_err(|error| format!("无法独占初始化数据库，请关闭其他 Snoop 实例后重试：{error}"))?;
    Ok(lock)
}

pub(crate) fn initialize(
    path: &Path,
    identifier: &str,
    progress: impl Fn(Stage),
    retry_access: impl Fn() -> bool,
) -> Result<(), String> {
    let _lock = lock_startup(path)?;
    let format = detect(path).map_err(|_| "无法读取数据库文件，请检查权限及文件完整性")?;
    if format == Format::Plaintext {
        progress(Stage::Encrypting);
    }
    key::initialize(path, identifier, format != Format::Encrypted, &retry_access)?;
    prepare_with_import(path, format, progress, || {
        key::verify_saved(path, identifier, &retry_access)
    })
}

// 在启动锁内、读取原库密钥之后才允许移动旧库。取消授权或启动竞争不会替换文件。
fn prepare_with_import(
    path: &Path,
    format: Format,
    progress: impl Fn(Stage),
    verify_saved_key: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let backup = crate::db_import::apply_pending_import(path)?;
    let format = if backup.is_some() {
        progress(Stage::Encrypting);
        Format::Plaintext
    } else {
        format
    };
    let hint = match format {
        Format::Plaintext => "旧数据库升级失败。请关闭占用数据库的程序，检查磁盘空间后重试。",
        Format::Encrypted => "数据库无法打开。请检查原密钥，并关闭占用数据库的程序后重试。",
        Format::New | Format::Empty => "数据库创建失败。请检查磁盘空间和目录权限后重试。",
    };
    if let Err(error) = prepare(path, format, progress, verify_saved_key) {
        if let Some(backup) = backup {
            crate::db_import::rollback_pending_import(path, &backup)
                .map_err(|rollback| format!("导入失败：{error}\n无法恢复原数据库：{rollback}"))?;
            return Err(format!("导入失败，已恢复原数据库：{error}"));
        }
        return Err(format!("{hint}\n{error}"));
    }
    Ok(())
}

fn open(path: &Path, flags: OpenFlags) -> rusqlite::Result<Connection> {
    let key = key::active()?;
    // 让导入时 ATTACH 的只读 file: URI 能正确应用 mode=ro 和 immutable。
    let conn = Connection::open_with_flags(path, flags | OpenFlags::SQLITE_OPEN_URI)?;
    conn.pragma_update(None, "key", key.raw())
        .map_err(|_| rusqlite::Error::InvalidQuery)?;
    conn.pragma_update(None, "temp_store", "MEMORY")?;
    conn.query_row("SELECT count(*) FROM sqlite_schema", [], |_| Ok(()))?;
    crate::app_identity_sql::register(&conn)?;
    Ok(conn)
}

pub(crate) fn open_read_only(path: &Path) -> rusqlite::Result<Connection> {
    open(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
}

// Independently open a feature database with the loaded SQLCipher key. Never
// apply the main database's migrations or pending import to a side database.
pub(crate) fn open_side_database(path: &Path) -> rusqlite::Result<Connection> {
    match detect(path).map_err(|_| rusqlite::Error::InvalidPath(path.into()))? {
        Format::Plaintext => return Err(rusqlite::Error::InvalidQuery),
        Format::New | Format::Empty | Format::Encrypted => {}
    }
    let conn = open(
        path,
        OpenFlags::SQLITE_OPEN_CREATE | OpenFlags::SQLITE_OPEN_READ_WRITE,
    )?;
    conn.pragma_update(None, "foreign_keys", true)?;
    conn.pragma_update(None, "secure_delete", true)?;
    conn.pragma_update(None, "journal_mode", "DELETE")?;
    conn.pragma_update(None, "synchronous", "FULL")?;
    Ok(conn)
}

pub(super) fn open_existing(path: &Path) -> rusqlite::Result<Connection> {
    #[cfg(test)]
    if !path.exists() {
        return open(path, OpenFlags::default());
    }
    open(path, OpenFlags::SQLITE_OPEN_READ_WRITE)
}

fn check(conn: &Connection) -> rusqlite::Result<()> {
    let result: String = conn.query_row("PRAGMA integrity_check", [], |row| row.get(0))?;
    if result != "ok" {
        return Err(rusqlite::Error::InvalidQuery);
    }
    Ok(())
}

fn ensure_absent(path: &Path, suffix: &str) -> io::Result<()> {
    let mut sidecar = path.as_os_str().to_owned();
    sidecar.push(suffix);
    if Path::new(&sidecar).try_exists()? {
        return Err(io::Error::other(format!(
            "数据库仍有未清理的 {suffix} 文件"
        )));
    }
    Ok(())
}

fn ensure_no_journals(path: &Path) -> io::Result<()> {
    ensure_absent(path, "-wal")?;
    ensure_absent(path, "-journal")
}

fn ensure_no_sidecars(path: &Path) -> io::Result<()> {
    ensure_no_journals(path)?;
    ensure_absent(path, "-shm")
}

fn prepare(
    path: &Path,
    format: Format,
    progress: impl Fn(Stage),
    verify_saved_key: impl FnOnce() -> Result<(), String>,
) -> io::Result<()> {
    if format == Format::Encrypted {
        let database = Database::new(path.to_owned()).map_err(io::Error::other)?;
        return database.init_schema().map_err(io::Error::other);
    }
    let directory = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    let staged = NamedTempFile::new_in(directory)?;
    let original = if format == Format::Plaintext {
        let source = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)
            .map_err(io::Error::other)?;
        source
            .execute_batch(
                "PRAGMA temp_store=MEMORY;
                SELECT count(*) FROM sqlite_schema;
                PRAGMA journal_mode=PERSIST; PRAGMA journal_mode=DELETE;
                PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;",
            )
            .map_err(io::Error::other)?;
        check(&source).map_err(io::Error::other)?;
        copy(
            &source,
            staged.path(),
            key::active().map_err(io::Error::other)?.raw(),
        )
        .map_err(io::Error::other)?;
        Some(source)
    } else {
        None
    };
    {
        let conn = open_existing(staged.path()).map_err(io::Error::other)?;
        conn.pragma_update(None, "foreign_keys", true)
            .map_err(io::Error::other)?;
        let database = Database {
            conn,
            db_path: path.to_owned(),
        };
        database.init_schema().map_err(io::Error::other)?;
    }
    if format == Format::Plaintext {
        progress(Stage::Verifying);
    }
    if detect(staged.path())? != Format::Encrypted {
        return Err(io::Error::other("加密校验失败"));
    }
    let verified = open_read_only(staged.path()).map_err(io::Error::other)?;
    check(&verified).map_err(io::Error::other)?;
    drop(verified);
    ensure_no_sidecars(staged.path())?;
    staged.as_file().sync_all()?;
    verify_saved_key().map_err(io::Error::other)?;
    drop(original);
    if format == Format::Plaintext {
        ensure_no_journals(path)?;
    } else {
        ensure_no_sidecars(path)?;
    }
    if format == Format::New {
        staged.persist_noclobber(path)?;
    } else {
        staged.persist(path)?;
    }
    #[cfg(unix)]
    File::open(directory)?.sync_all()?;
    super::open_connection(path).map_err(io::Error::other)?;
    Ok(())
}

fn verify_counts(conn: &Connection) -> rusqlite::Result<()> {
    let mut tables = conn.prepare(
        "SELECT name FROM main.sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'",
    )?;
    for table in tables.query_map([], |row| row.get::<_, String>(0))? {
        let name = table?.replace('"', "\"\"");
        let sql = format!(
            r#"SELECT (SELECT COUNT(*) FROM main."{name}") = (SELECT COUNT(*) FROM snapshot."{name}")"#
        );
        if !conn.query_row(&sql, [], |row| row.get::<_, bool>(0))? {
            return Err(rusqlite::Error::InvalidQuery);
        }
    }
    Ok(())
}

fn copy(source: &Connection, target: &Path, raw: &str) -> rusqlite::Result<()> {
    let target = target
        .to_str()
        .ok_or_else(|| rusqlite::Error::InvalidPath(target.into()))?;
    source.execute(
        "ATTACH DATABASE ?1 AS snapshot KEY ?2",
        params![target, raw],
    )?;
    let transaction = source.unchecked_transaction()?;
    transaction.query_row("SELECT sqlcipher_export('snapshot')", [], |_| Ok(()))?;
    verify_counts(&transaction)?;
    for name in ["user_version", "application_id"] {
        let value: i32 = transaction.pragma_query_value(None, name, |row| row.get(0))?;
        transaction.pragma_update(Some("snapshot"), name, value)?;
    }
    transaction.commit()?;
    source.execute_batch("DETACH DATABASE snapshot")
}

pub(super) fn backup_keycodes(source: &Connection, path: &Path) -> rusqlite::Result<()> {
    let directory = path.parent().ok_or(rusqlite::Error::InvalidQuery)?;
    let staged =
        NamedTempFile::new_in(directory).map_err(|_| rusqlite::Error::InvalidPath(path.into()))?;
    copy(source, staged.path(), key::active()?.raw())?;
    let backup = path.with_extension(format!("pre-keycodes-{}.bak", crate::time::now_ms()));
    staged
        .persist_noclobber(&backup)
        .map_err(|_| rusqlite::Error::InvalidPath(backup))?;
    Ok(())
}

pub(crate) fn export_plaintext(source: &Path, target: &Path) -> rusqlite::Result<()> {
    let conn = open(source, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    copy(&conn, target, "")?;
    check(&Connection::open_with_flags(
        target,
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn prepare(path: &Path, format: Format, progress: impl Fn(Stage)) -> io::Result<()> {
        super::prepare(path, format, progress, || Ok(()))
    }

    fn upgrade(path: &Path) -> io::Result<()> {
        prepare(path, detect(path)?, |_| {})
    }

    fn assert_locked(path: &Path) {
        assert!(detect(path).unwrap() == Format::Encrypted);
        let plain = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        assert!(plain
            .query_row("SELECT count(*) FROM sqlite_schema", [], |_| Ok(()))
            .is_err());
    }

    #[test]
    fn new_database_is_encrypted_and_reopens() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("snoop.db");
        let no_progress = |_| panic!("非旧库升级不应显示加密弹窗");
        prepare(&path, detect(&path).unwrap(), no_progress).unwrap();
        assert_locked(&path);
        let writer = crate::db::open_connection(&path).unwrap();
        writer
            .execute("INSERT INTO heartbeats(timestamp) VALUES (123)", [])
            .unwrap();
        drop(writer);
        prepare(&path, detect(&path).unwrap(), no_progress).unwrap();
        let reader = open_read_only(&path).unwrap();
        let timestamp: i64 = reader
            .query_row("SELECT timestamp FROM heartbeats", [], |row| row.get(0))
            .unwrap();
        assert_eq!(timestamp, 123);
    }

    #[test]
    fn staged_import_rolls_back_on_error_and_reencrypts_on_success() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("snoop.db");
        let snapshot = dir.path().join("export.db");
        let pending = dir.path().join("snoop.db.pending-import");
        upgrade(&path).unwrap();
        let set_timestamp = |timestamp: i64| {
            super::open_existing(&path)
                .unwrap()
                .execute("INSERT INTO heartbeats(timestamp) VALUES(?1)", [timestamp])
                .unwrap();
        };
        let count = |path: &Path| {
            open_read_only(path)
                .unwrap()
                .query_row("SELECT count(*) FROM heartbeats", [], |r| {
                    r.get::<_, i64>(0)
                })
                .unwrap()
        };
        set_timestamp(100);
        crate::db_export::export_snapshot(&path, &snapshot).unwrap();
        let fingerprint = hex::encode(<sha2::Sha256 as sha2::Digest>::digest(
            fs::read(&snapshot).unwrap(),
        ));
        set_timestamp(200);
        let stage = |hash| crate::db_import::stage_replacement(&path, &snapshot, hash);
        assert!(stage("changed").is_err());
        assert!(!pending.exists());
        stage(&fingerprint).unwrap();
        assert!(stage(&fingerprint).is_err());
        assert_eq!(count(&path), 2);
        let result = prepare_with_import(
            &path,
            detect(&path).unwrap(),
            |_| {},
            || Err("key unavailable".into()),
        );
        assert!(result.unwrap_err().contains("key unavailable"));
        assert_locked(&path);
        assert_eq!(count(&path), 2);
        assert!(!pending.exists());
        stage(&fingerprint).unwrap();
        prepare_with_import(&path, detect(&path).unwrap(), |_| {}, || Ok(())).unwrap();
        assert_locked(&path);
        assert_eq!(count(&path), 1);
        assert!(!pending.exists());
        let backup = fs::read_dir(dir.path())
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .find(|path| path.extension().is_some_and(|ext| ext == "bak"))
            .unwrap();
        assert_locked(&backup);
        assert_eq!(count(&backup), 2);
    }

    #[test]
    fn lost_key_before_replacement_preserves_plaintext() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("snoop.db");
        Connection::open(&path)
            .unwrap()
            .execute_batch("CREATE TABLE legacy(value TEXT); INSERT INTO legacy VALUES('preserve')")
            .unwrap();
        let before = fs::read(&path).unwrap();
        let result = super::prepare(
            &path,
            detect(&path).unwrap(),
            |_| {},
            || Err("key unavailable".into()),
        );
        assert_eq!(result.unwrap_err().to_string(), "key unavailable");
        assert_eq!(before, fs::read(&path).unwrap());
        upgrade(&path).unwrap();
        assert_locked(&path);
    }

    #[test]
    fn interrupted_migration_is_retryable() {
        const CHILD_DIR: &str = "SNOOP_TEST_INTERRUPTED_MIGRATION_DIR";
        const SCENARIO: &str = "SNOOP_TEST_INTERRUPTION";
        if let Some(directory) = std::env::var_os(CHILD_DIR) {
            let path = Path::new(&directory).join("legacy-test.db");
            match std::env::var(SCENARIO).unwrap().as_str() {
                "before_replace" => {
                    let _lock = lock_startup(&path).unwrap();
                    super::prepare(
                        &path,
                        detect(&path).unwrap(),
                        |_| {},
                        || std::process::exit(83),
                    )
                    .unwrap();
                }
                "uncommitted" => {
                    let conn = Connection::open(&path).unwrap();
                    conn.execute_batch(
                        "PRAGMA journal_mode=DELETE; PRAGMA cache_size=5; BEGIN IMMEDIATE;
                        UPDATE legacy SET value=99; INSERT INTO legacy VALUES(zeroblob(200000));",
                    )
                    .unwrap();
                    std::process::exit(84);
                }
                "old_exclusive" => {
                    let conn = Connection::open(&path).unwrap();
                    conn.execute_batch(
                        "PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=DELETE;
                        BEGIN EXCLUSIVE; COMMIT;",
                    )
                    .unwrap();
                    std::process::exit(85);
                }
                _ => unreachable!(),
            }
            panic!("migration did not reach the interruption point");
        }
        for (scenario, code) in [
            ("before_replace", 83),
            ("uncommitted", 84),
            ("old_exclusive", 85),
        ] {
            let directory = tempfile::tempdir().unwrap();
            let path = directory.path().join("legacy-test.db");
            Connection::open(&path).unwrap().execute_batch(
            "PRAGMA journal_mode=WAL; CREATE TABLE legacy(value INTEGER); INSERT INTO legacy VALUES(42)",
        ).unwrap();
            let child = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "db::cipher::tests::interrupted_migration_is_retryable",
                    "--nocapture",
                ])
                .env(CHILD_DIR, directory.path())
                .env(SCENARIO, scenario)
                .output()
                .unwrap();
            assert_eq!(
                child.status.code(),
                Some(code),
                "{scenario}: {}",
                String::from_utf8_lossy(&child.stderr)
            );
            if scenario != "before_replace" {
                assert!(path.with_extension("db-journal").exists(), "{scenario}");
            }
            let _lock = lock_startup(&path).unwrap();
            assert!(lock_startup(&path).is_err());
            assert!(detect(&path).unwrap() == Format::Plaintext);
            upgrade(&path).unwrap();
            assert_locked(&path);
            let conn = open_read_only(&path).unwrap();
            let values: (i64, i64) = conn
                .query_row("SELECT count(*), min(value) FROM legacy", [], |row| {
                    Ok((row.get(0)?, row.get(1)?))
                })
                .unwrap();
            assert_eq!(values, (1, 42), "{scenario}");
        }
    }

    #[test]
    fn pending_journals_still_block_plaintext_replacement() {
        for extension in ["db-wal", "db-journal"] {
            let directory = tempfile::tempdir().unwrap();
            let path = directory.path().join("snoop.db");
            Connection::open(&path)
                .unwrap()
                .execute_batch("CREATE TABLE legacy(value INTEGER)")
                .unwrap();
            let journal = path.with_extension(extension);
            let before = fs::read(&path).unwrap();
            let result = prepare(&path, detect(&path).unwrap(), |_| {
                fs::write(&journal, b"pending").unwrap();
            });
            assert!(result.is_err());
            assert_eq!(before, fs::read(&path).unwrap());
            assert_eq!(fs::read(journal).unwrap(), b"pending");
        }
    }

    #[test]
    fn stale_shm_does_not_block_a_plaintext_upgrade() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("snoop.db");
        Connection::open(&path)
            .unwrap()
            .execute_batch("CREATE TABLE legacy(value INTEGER); INSERT INTO legacy VALUES (42)")
            .unwrap();
        fs::write(path.with_extension("db-shm"), [0u8; 32768]).unwrap();
        upgrade(&path).unwrap();
        assert_locked(&path);
        upgrade(&path).unwrap();
        let conn = open_read_only(&path).unwrap();
        let value: i64 = conn
            .query_row("SELECT value FROM legacy", [], |row| row.get(0))
            .unwrap();
        assert_eq!(value, 42);
    }

    #[test]
    fn legacy_wal_and_schema_upgrades_survive_encryption_and_export() {
        let directory = tempfile::tempdir().unwrap();
        let legacy = directory.path().join("legacy.db");
        let path = directory.path().join("snoop.db");
        let writer = Connection::open(&legacy).unwrap();
        writer.execute_batch(
            "PRAGMA journal_mode=WAL;
             PRAGMA wal_autocheckpoint=0;
             PRAGMA user_version=17;
             CREATE TABLE heartbeats(id INTEGER PRIMARY KEY AUTOINCREMENT, timestamp INTEGER NOT NULL);
             INSERT INTO heartbeats VALUES (1, 123), (99, 456);
             DELETE FROM heartbeats WHERE id=99;
             CREATE TABLE activity_buckets (
                id INTEGER PRIMARY KEY AUTOINCREMENT, bucket_start INTEGER NOT NULL,
                duration_ms INTEGER NOT NULL, app_name TEXT NOT NULL, app_bundle_id TEXT NOT NULL,
                key_total INTEGER NOT NULL, mouse_left INTEGER NOT NULL, mouse_right INTEGER NOT NULL,
                mouse_middle INTEGER NOT NULL, mouse_back INTEGER NOT NULL DEFAULT 0,
                mouse_forward INTEGER NOT NULL DEFAULT 0, mouse_move_dist INTEGER NOT NULL, scroll_dist INTEGER NOT NULL
             );
             INSERT INTO activity_buckets VALUES(1, 1000, 2500, 'Editor', 'app.editor', 8, 0, 0, 0, 0, 0, 0, 0);
             CREATE TABLE key_details(id INTEGER PRIMARY KEY, bucket_id INTEGER, key_code TEXT, count INTEGER);
             INSERT INTO key_details VALUES(1, 1, 'Num1', 8);",
        ).unwrap();
        fs::copy(&legacy, &path).unwrap();
        fs::copy(
            legacy.with_extension("db-wal"),
            path.with_extension("db-wal"),
        )
        .unwrap();
        fs::copy(
            legacy.with_extension("db-shm"),
            path.with_extension("db-shm"),
        )
        .unwrap();
        drop(writer);
        let verified = std::cell::Cell::new(false);
        prepare(&path, detect(&path).unwrap(), |stage| {
            assert_eq!(stage, Stage::Verifying);
            assert!(detect(&path).unwrap() == Format::Plaintext);
            verified.set(true);
        })
        .unwrap();
        assert!(verified.get());
        assert_locked(&path);
        let backup = fs::read_dir(directory.path())
            .unwrap()
            .flatten()
            .map(|file| file.path())
            .find(|path| path.extension().is_some_and(|ext| ext == "bak"))
            .unwrap();
        assert_locked(&backup);
        let old_code: String = open_read_only(&backup)
            .unwrap()
            .query_row("SELECT key_code FROM key_details", [], |row| row.get(0))
            .unwrap();
        assert_eq!(old_code, "Num1");
        upgrade(&path).unwrap();
        let snapshot = NamedTempFile::new_in(directory.path()).unwrap();
        export_plaintext(&path, snapshot.path()).unwrap();
        assert!(detect(snapshot.path()).unwrap() == Format::Plaintext);
        let plain = Connection::open(snapshot.path()).unwrap();
        let row: (String, i64, i64) = plain.query_row(
            "SELECT key_code, count, long_press_count FROM key_details JOIN activity_buckets ON bucket_id=activity_buckets.id",
            [], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        ).unwrap();
        assert_eq!(row, ("Digit1".to_owned(), 8, 0));
        let version: i64 = plain
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, 17);
        let timestamp: i64 = plain
            .query_row("SELECT timestamp FROM heartbeats", [], |row| row.get(0))
            .unwrap();
        assert_eq!(timestamp, 123);
        plain
            .execute("INSERT INTO heartbeats(timestamp) VALUES(789)", [])
            .unwrap();
        assert_eq!(plain.last_insert_rowid(), 100);
    }

    #[test]
    fn schema_failure_leaves_plaintext_usable_for_retry() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("snoop.db");
        Connection::open(&path).unwrap().execute_batch(
            "CREATE TABLE activity_buckets(broken TEXT); INSERT INTO activity_buckets VALUES ('preserve');",
        ).unwrap();
        assert!(upgrade(&path).is_err());
        let plain = Connection::open(&path).unwrap();
        let row: String = plain
            .query_row("SELECT broken FROM activity_buckets", [], |row| row.get(0))
            .unwrap();
        assert_eq!(row, "preserve");
        plain
            .execute_batch("ALTER TABLE activity_buckets RENAME TO old_data")
            .unwrap();
        drop(plain);
        upgrade(&path).unwrap();
        assert_locked(&path);
    }

    #[test]
    fn wrong_key_never_replaces_an_encrypted_database() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("snoop.db");
        let other = Connection::open(&path).unwrap();
        other
            .pragma_update(None, "key", format!("x'{}'", "ab".repeat(32)))
            .unwrap();
        other
            .execute_batch("CREATE TABLE private_data(value TEXT)")
            .unwrap();
        drop(other);
        let before = fs::read(&path).unwrap();
        assert!(upgrade(&path).is_err());
        assert!(before == fs::read(&path).unwrap());
    }

    #[test]
    fn orphaned_journal_does_not_become_a_fresh_database() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("snoop.db");
        let wal = path.with_extension("db-wal");
        fs::write(&wal, b"pending").unwrap();
        assert!(upgrade(&path).is_err());
        assert!(!path.exists());
        assert_eq!(fs::read(wal).unwrap(), b"pending");
    }

    #[test]
    fn active_legacy_writer_blocks_replacement() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("snoop.db");
        let writer = Connection::open(&path).unwrap();
        writer.execute_batch("CREATE TABLE old_data(id INTEGER); BEGIN IMMEDIATE; INSERT INTO old_data VALUES(1)").unwrap();
        assert!(upgrade(&path).is_err());
        writer.execute_batch("COMMIT").unwrap();
        drop(writer);
        upgrade(&path).unwrap();
        let reader = open_read_only(&path).unwrap();
        let count: i64 = reader
            .query_row("SELECT count(*) FROM old_data", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 1);
    }
}
