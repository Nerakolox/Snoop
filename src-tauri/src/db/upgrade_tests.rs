use super::{export_plaintext, initialize, open_connection};
use crate::startup::Stage;
use rusqlite::Connection;
use std::cell::RefCell;
use std::path::Path;
use std::process::Command;
use std::{env, fs};

const STEP: &str = "SNOOP_TEST_NATIVE_UPGRADE_STEP";
const PREFIX: &str = "snoop-native-upgrade-";

fn service(directory: &Path) -> String {
    let name = directory.file_name().unwrap().to_str().unwrap();
    assert!(name.starts_with(PREFIX));
    format!("org.feedra.snoop.test.{name}")
}

struct Profile(tempfile::TempDir);

impl Profile {
    fn new() -> Self {
        let directory = tempfile::Builder::new()
            .prefix(PREFIX)
            .rand_bytes(24)
            .tempdir()
            .unwrap();
        assert_no_key(directory.path());
        Self(directory)
    }

    fn run(&self, step: &str, expected: i32) {
        let child = Command::new(env::current_exe().unwrap())
            .args([
                "--ignored",
                "--exact",
                "db::upgrade_tests::native_storage_round_trip",
                "--nocapture",
            ])
            .current_dir(self.0.path())
            .env(STEP, step)
            .output()
            .unwrap();
        assert_eq!(
            child.status.code(),
            Some(expected),
            "{step}: {}{}",
            String::from_utf8_lossy(&child.stdout),
            String::from_utf8_lossy(&child.stderr)
        );
    }
}

fn assert_no_key(directory: &Path) {
    #[cfg(target_os = "macos")]
    assert!(matches!(
        security_framework::passwords::get_generic_password(&service(directory), "snoop.db"),
        Err(error) if error.code() == -25300
    ));
    #[cfg(target_os = "windows")]
    assert!(!directory.join("db_key.dat").try_exists().unwrap());
}

#[cfg(target_os = "macos")]
impl Drop for Profile {
    fn drop(&mut self) {
        let result = security_framework::passwords::delete_generic_password(
            &service(self.0.path()),
            "snoop.db",
        );
        if !std::thread::panicking() {
            result.unwrap();
            assert_no_key(self.0.path());
        }
    }
}

fn check_records(conn: &Connection, count: i64) {
    let result: String = conn
        .query_row("PRAGMA integrity_check", [], |row| row.get(0))
        .unwrap();
    assert_eq!(result, "ok");
    let actual = conn
        .prepare("SELECT timestamp FROM heartbeats ORDER BY id")
        .unwrap()
        .query_map([], |row| row.get::<_, i64>(0))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    assert_eq!(actual, (101..=100 + count).collect::<Vec<_>>());
}

fn run_child(step: &str) {
    let directory = env::current_dir().unwrap();
    let identifier = service(&directory);
    let path = directory.join(if matches!(step, "missing" | "wrong") {
        "foreign.db"
    } else {
        "snoop.db"
    });
    if step == "legacy" {
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
             CREATE TABLE heartbeats(id INTEGER PRIMARY KEY AUTOINCREMENT, timestamp INTEGER NOT NULL);
             PRAGMA wal_checkpoint(TRUNCATE);
             INSERT INTO heartbeats(timestamp) VALUES(101),(102);
             BEGIN IMMEDIATE; INSERT INTO heartbeats(timestamp) VALUES(999);",
        ).unwrap();
        std::process::exit(81);
    }
    if matches!(step, "missing" | "wrong") {
        let before = fs::read(&path).unwrap();
        let error = initialize(
            &path,
            &identifier,
            |_| panic!("unexpected migration"),
            || panic!("unexpected authorization retry"),
        )
        .unwrap_err();
        let expected = if step == "missing" {
            "找不到原数据库密钥"
        } else {
            "数据库无法打开"
        };
        assert!(error.contains(expected), "{error}");
        assert!(fs::read(&path).unwrap() == before);
        return;
    }
    let stages = RefCell::new(Vec::new());
    initialize(
        &path,
        &identifier,
        |stage| {
            if step == "interrupt" && stage == Stage::Verifying {
                std::process::exit(82);
            }
            stages.borrow_mut().push(stage);
        },
        || false,
    )
    .unwrap();
    if matches!(step, "migrate" | "restore") {
        assert_eq!(stages.into_inner(), [Stage::Encrypting, Stage::Verifying]);
    } else {
        assert!(stages.into_inner().is_empty());
    }
    assert!(!fs::read(&path).unwrap().starts_with(b"SQLite format 3\0"));
    let conn = open_connection(&path).unwrap();
    check_records(&conn, if step == "migrate" { 2 } else { 3 });
    if step == "migrate" {
        conn.execute_batch(
            "PRAGMA wal_autocheckpoint=0;
             INSERT INTO heartbeats(timestamp) VALUES(103);
             BEGIN IMMEDIATE; DELETE FROM heartbeats;",
        )
        .unwrap();
        std::process::exit(83);
    } else if step == "export" {
        let export = directory.join("export.db");
        fs::File::create_new(&export).unwrap();
        export_plaintext(&path, &export).unwrap();
        check_records(&Connection::open(&export).unwrap(), 3);
    }
}

#[test]
#[ignore = "使用系统密钥存储和临时测试标识，单独执行"]
fn native_storage_round_trip() {
    #[cfg(target_os = "macos")]
    let _no_prompts =
        security_framework::os::macos::keychain::SecKeychain::disable_user_interaction().unwrap();
    if let Ok(step) = env::var(STEP) {
        return run_child(&step);
    }
    let source = Profile::new();
    source.run("legacy", 81);
    assert!(
        source
            .0
            .path()
            .join("snoop.db-wal")
            .metadata()
            .unwrap()
            .len()
            > 0
    );
    source.run("interrupt", 82);
    check_records(
        &Connection::open(source.0.path().join("snoop.db")).unwrap(),
        2,
    );
    source.run("migrate", 83);
    source.run("export", 0);

    let restored = Profile::new();
    fs::copy(
        source.0.path().join("snoop.db"),
        restored.0.path().join("foreign.db"),
    )
    .unwrap();
    restored.run("missing", 0);
    assert_no_key(restored.0.path());
    fs::copy(
        source.0.path().join("export.db"),
        restored.0.path().join("snoop.db"),
    )
    .unwrap();
    restored.run("restore", 0);
    restored.run("wrong", 0);
    restored.run("reopen", 0);
    source.run("reopen", 0);
}
