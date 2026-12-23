use super::*;
use crate::db::{self, Database};

fn local(path: &Path) -> Connection {
    Database::new(path.to_owned())
        .unwrap()
        .init_schema()
        .unwrap();
    db::open_connection(path).unwrap()
}

fn number(conn: &Connection, sql: &str) -> i64 {
    conn.query_row(sql, [], |r| r.get(0)).unwrap()
}

fn legacy(path: &Path) {
    Connection::open(path).unwrap().execute_batch(
        "CREATE TABLE activity_buckets (id INTEGER PRIMARY KEY, bucket_start INTEGER, duration_sec INTEGER,
             app_name TEXT, app_bundle_id TEXT, key_total INTEGER);
         CREATE TABLE key_details (id INTEGER PRIMARY KEY, bucket_id INTEGER, key_code TEXT, count INTEGER);
         INSERT INTO activity_buckets VALUES
           (1,100,2,'Snoop','com.snoop.app',3), (2,100,4,'Other','other',5),
           (3,100,5,'Snoop','org.feedra.snoop',6), (4,200,1,'New','new',1);
         INSERT INTO key_details VALUES (1,1,'Num1',3), (2,2,'KeyB',5), (3,3,'KeyC',6), (4,4,'KeyD',1);
         CREATE TABLE heartbeats (timestamp INTEGER);
         INSERT INTO heartbeats VALUES (100),(200),(200);").unwrap();
}

#[test]
fn legacy_merge_maps_new_bucket_ids_and_rechecks_local_conflicts() {
    let dir = tempfile::tempdir().unwrap();
    let current = dir.path().join("snoop.db");
    let source = dir.path().join("旧快照 #1 %.sqlite");
    let conn = local(&current);
    legacy(&source);
    let before = fs::read(&source).unwrap();
    conn.execute_batch("INSERT INTO activity_buckets
        (bucket_start,duration_ms,app_name,app_bundle_id,key_total,mouse_left,mouse_right,mouse_middle,mouse_move_dist,scroll_dist)
        VALUES (100,999,'Local','other',7,1,0,0,0,0);
        INSERT INTO key_details(bucket_id,key_code,count) VALUES(1,'KeyX',7);
        INSERT INTO heartbeats(timestamp) VALUES(100);").unwrap();
    let preview = preview_import(&current, &source).unwrap();
    assert_eq!(
        preview.additions,
        ImportCounts {
            activity_rows: 2,
            key_detail_rows: 2,
            heartbeat_rows: 1,
            ..Default::default()
        }
    );
    assert_eq!(number(&conn, "SELECT count(*) FROM activity_buckets"), 1);
    conn.execute("INSERT INTO heartbeats(timestamp) VALUES(200)", [])
        .unwrap();
    let added = merge_import(&current, &source, &preview.fingerprint).unwrap();
    assert_eq!(
        added,
        ImportCounts {
            heartbeat_rows: 0,
            ..preview.additions
        }
    );
    assert_eq!(number(&conn, "SELECT count(*) FROM activity_buckets"), 3);
    assert_eq!(number(&conn, "SELECT count(*) FROM key_details"), 3);
    assert_eq!(number(&conn, "SELECT count(*) FROM heartbeats"), 2);
    assert_eq!(number(&conn,"SELECT duration_ms FROM activity_buckets WHERE id=1 AND app_name='Local' AND key_total=7"),999);
    assert_eq!(
        number(
            &conn,
            "SELECT count FROM key_details WHERE bucket_id=1 AND key_code='KeyX'"
        ),
        7
    );
    assert_eq!(number(&conn,"SELECT duration_ms FROM activity_buckets a JOIN key_details k ON k.bucket_id=a.id
                  WHERE app_bundle_id='org.feedra.snoop' AND k.key_code='Digit1' AND k.count=3 AND input_available=1"),2000);
    assert_eq!(
        number(&conn, "SELECT count(*) FROM pragma_foreign_key_check"),
        0
    );
    assert_eq!(
        preview_import(&current, &source).unwrap().additions,
        ImportCounts::default()
    );
    assert_eq!(
        merge_import(&current, &source, &preview.fingerprint).unwrap(),
        ImportCounts::default()
    );
    assert_eq!(fs::read(source).unwrap(), before);
    assert!(!pending_path(&current).unwrap().exists());
}

#[test]
fn legacy_unknown_keys_and_optional_columns_follow_migration_rules() {
    let dir = tempfile::tempdir().unwrap();
    let current = dir.path().join("snoop.db");
    let source = dir.path().join("export.db");
    let conn = local(&current);
    legacy(&source);
    conn.execute("INSERT INTO unmapped_keys VALUES ('Fn',8)", [])
        .unwrap();
    Connection::open(&source).unwrap().execute_batch(
        "INSERT INTO key_details VALUES (5,1,'Unknown(1)',2), (6,2,'Unknown(1)',5),
            (7,3,'Unknown(1)',7), (8,4,'Fn',1);
         CREATE TABLE daily_reports (report_date TEXT, generated_at_ms INTEGER,
             active_ms INTEGER, foreground_ms INTEGER, data_json TEXT);
         INSERT INTO daily_reports VALUES('2026-11-18',1,2,3,'{}');
         CREATE TABLE ai_audit_log (created_at_ms INTEGER, feature_id TEXT, tier TEXT, sent INTEGER, success INTEGER);
         INSERT INTO ai_audit_log VALUES (1,'x','t',1,0);").unwrap();
    let p = preview_import(&current, &source).unwrap();
    assert_eq!(p.additions.key_detail_rows, 4);
    assert_eq!(
        merge_import(&current, &source, &p.fingerprint).unwrap(),
        p.additions
    );
    assert_eq!(number(&conn, "SELECT count(*) FROM key_details"), 3);
    assert_eq!(
        number(
            &conn,
            "SELECT count FROM unmapped_keys WHERE raw_value='Unknown(1)'"
        ),
        7
    );
    assert_eq!(
        number(
            &conn,
            "SELECT count FROM unmapped_keys WHERE raw_value='Fn'"
        ),
        8
    );
    assert_eq!(
        number(
            &conn,
            "SELECT count(*) FROM daily_reports WHERE report_type='day' AND narrative IS NULL"
        ),
        1
    );
    assert_eq!(
        number(
            &conn,
            "SELECT count(*) FROM ai_audit_log WHERE request_json IS NULL"
        ),
        1
    );
    assert_eq!(
        preview_import(&current, &source).unwrap().additions,
        ImportCounts::default()
    );
}

#[test]
fn versioned_assignments_merge_once_and_never_overwrite_local_choices() {
    let dir = tempfile::tempdir().unwrap();
    let current = dir.path().join("snoop.db");
    let source = dir.path().join("legacy.db");
    let conn = local(&current);
    legacy(&source);
    let old = r"C:\Program Files\WindowsApps\OpenAI.Codex_26.1215.8310.0_x64__2p2nqsd0c76g0\app\ChatGPT.exe";
    let new = old.replace("26.1215.8310.0", "26.1218.5643.0");
    let stable = crate::app_identity::canonical_id(old);
    let old_helper = old.replace("ChatGPT.exe", "Helper.exe");
    let helper_id = crate::app_identity::canonical_id(&old_helper);
    conn.execute(
        "INSERT INTO app_categories VALUES (?1, 'development', 'ai', 0.9, 1)",
        [helper_id.as_ref()],
    )
    .unwrap();
    {
        let snapshot = Connection::open(&source).unwrap();
        snapshot
            .execute_batch(
                "CREATE TABLE app_categories (app_id TEXT PRIMARY KEY, category TEXT, source TEXT,
                                         confidence REAL, classified_at_ms INTEGER);",
            )
            .unwrap();
        snapshot
            .execute(
                "INSERT INTO app_categories VALUES
                 (?1, 'design', 'manual', NULL, 5), (?2, 'other', 'ai', 0.8, 10),
                 (?3, 'other', 'manual', NULL, 30)",
                [old, new.as_str(), old_helper.as_str()],
            )
            .unwrap();
    }
    let p = preview_import(&current, &source).unwrap();
    assert_eq!(p.additions.assignment_rows, 1);
    assert_eq!(
        merge_import(&current, &source, &p.fingerprint).unwrap(),
        p.additions
    );
    let category = |id: &str| {
        conn.query_row(
            "SELECT category FROM app_categories WHERE app_id=?1",
            [id],
            |r| r.get::<_, String>(0),
        )
        .unwrap()
    };
    assert_eq!(category(&stable), "design");
    assert_eq!(category(&helper_id), "development");
    assert_eq!(
        preview_import(&current, &source)
            .unwrap()
            .additions
            .assignment_rows,
        0
    );
}

#[test]
fn current_export_preserves_local_reports_assignments_and_nullable_logs() {
    let dir = tempfile::tempdir().unwrap();
    let current = dir.path().join("snoop.db");
    let source = dir.path().join("export.db");
    let origin = dir.path().join("origin.db");
    let conn = local(&current);
    let old = local(&origin);
    old.execute_batch("INSERT INTO categories(id,name,hue,sort_order) VALUES('new','Imported',18,0);
        INSERT INTO app_categories VALUES ('A','new','manual',NULL,15),('B','new','ai',0.9,16);
        INSERT INTO daily_reports(report_date,report_type,generated_at_ms,active_ms,foreground_ms,data_json)
          VALUES('2026-11-01','day',10,2,9,'{}'),('2026-11-01','week',11,6,9,'{}');
        INSERT INTO ai_audit_log(created_at_ms,feature_id,tier,sent,success,request_json) VALUES
          (1,'x','t',1,0,NULL),(1,'x','t',1,0,'{}'),(1,'x','t',1,0,'{}');
        INSERT INTO unmapped_keys VALUES ('a',10),('b',12);").unwrap();
    crate::db_export::export_snapshot(&origin, &source).unwrap();
    conn.execute_batch("UPDATE categories SET name='local' WHERE id='development';
        INSERT INTO app_categories VALUES ('A','development','manual',NULL,1);
        INSERT INTO daily_reports(report_date,report_type,generated_at_ms,active_ms,foreground_ms,data_json)
          VALUES('2026-11-01','day',12,8,9,'{}');
        INSERT INTO ai_audit_log(created_at_ms,feature_id,tier,sent,success) VALUES (1,'x','t',1,0);
        INSERT INTO unmapped_keys VALUES ('a',99);").unwrap();
    let p = preview_import(&current, &source).unwrap();
    assert_eq!(p.summary.compatibility, "versioned");
    assert_eq!(
        p.additions,
        ImportCounts {
            category_rows: 1,
            assignment_rows: 1,
            report_rows: 1,
            ai_audit_rows: 1,
            unmapped_rows: 1,
            ..Default::default()
        }
    );
    assert_eq!(
        merge_import(&current, &source, &p.fingerprint).unwrap(),
        p.additions
    );
    assert_eq!(
        number(&conn, "SELECT count(*) FROM categories WHERE name='local'"),
        1
    );
    assert_eq!(number(&conn,"SELECT count(*) FROM app_categories WHERE (app_id='A' AND category='development') OR (app_id='B' AND category='new')"),2);
    assert_eq!(
        number(&conn, "SELECT sum(active_ms) FROM daily_reports"),
        14
    );
    assert_eq!(number(&conn, "SELECT count(*) FROM ai_audit_log"), 2);
    assert_eq!(number(&conn, "SELECT sum(count) FROM unmapped_keys"), 111);
    assert_eq!(
        merge_import(&current, &source, &p.fingerprint).unwrap(),
        ImportCounts::default()
    );
}

#[test]
fn changed_snapshot_and_late_failure_do_not_leave_partial_data() {
    let dir = tempfile::tempdir().unwrap();
    let current = dir.path().join("snoop.db");
    let source = dir.path().join("export.db");
    let conn = local(&current);
    legacy(&source);
    let p = preview_import(&current, &source).unwrap();
    Connection::open(&source)
        .unwrap()
        .execute("INSERT INTO heartbeats VALUES (333)", [])
        .unwrap();
    assert!(merge_import(&current, &source, &p.fingerprint)
        .unwrap_err()
        .contains("已更改"));
    let p = preview_import(&current, &source).unwrap();
    conn.execute_batch("CREATE TRIGGER fail BEFORE INSERT ON heartbeats BEGIN SELECT RAISE(ABORT,'test rollback'); END;").unwrap();
    assert!(merge_import(&current, &source, &p.fingerprint)
        .unwrap_err()
        .contains("test rollback"));
    assert_eq!(number(&conn, "SELECT count(*) FROM activity_buckets"), 0);
    assert_eq!(number(&conn, "SELECT count(*) FROM key_details"), 0);
    assert_eq!(number(&conn, "SELECT count(*) FROM heartbeats"), 0);
}

#[test]
#[ignore = "Set SNOOP_TEST_IMPORT_FILE to a plaintext export; only a temporary encrypted target is modified"]
fn merge_external_snapshot_and_fill_gaps() {
    let source = PathBuf::from(std::env::var_os("SNOOP_TEST_IMPORT_FILE").unwrap());
    let dir = tempfile::tempdir().unwrap();
    let current = dir.path().join("snoop.db");
    let conn = local(&current);
    let start = std::time::Instant::now();
    let p = preview_import(&current, &source).unwrap();
    println!("Preview: {:?} in {:?}", p.additions, start.elapsed());
    let start = std::time::Instant::now();
    let added = merge_import(&current, &source, &p.fingerprint).unwrap();
    println!("Merged: {added:?} in {:?}", start.elapsed());
    assert_eq!(p.additions, added);
    assert_eq!(
        number(&conn, "SELECT count(*) FROM activity_buckets"),
        added.activity_rows
    );
    assert_eq!(
        number(&conn, "SELECT count(*) FROM key_details"),
        added.key_detail_rows
    );
    assert_eq!(
        number(&conn, "SELECT count(*) FROM pragma_foreign_key_check"),
        0
    );
    assert_eq!(
        number(
            &conn,
            "SELECT count(*) FROM pragma_integrity_check WHERE integrity_check != 'ok'"
        ),
        0
    );
    let totals = || {
        (
            number(
                &conn,
                "SELECT coalesce(sum(duration_ms),0) FROM activity_buckets",
            ),
            number(&conn, "SELECT coalesce(sum(count),0) FROM key_details"),
        )
    };
    let once = totals();
    let p2 = preview_import(&current, &source).unwrap();
    assert_eq!(p.fingerprint, p2.fingerprint);
    assert_eq!(p2.additions, ImportCounts::default());
    let again = merge_import(&current, &source, &p.fingerprint).unwrap();
    println!("Second merge: {again:?}");
    assert_eq!(again, ImportCounts::default());
    assert_eq!(totals(), once);

    // 只在临时加密库中挖出一小段缺口，验证不会重写其余历史记录。
    conn.execute_batch("CREATE TEMP TABLE gap AS SELECT DISTINCT bucket_id FROM key_details ORDER BY bucket_id LIMIT 10").unwrap();
    let keys = conn
        .execute("DELETE FROM key_details WHERE bucket_id IN gap", [])
        .unwrap();
    let buckets = conn
        .execute("DELETE FROM activity_buckets WHERE id IN gap", [])
        .unwrap();
    let expected = ImportCounts {
        activity_rows: buckets as i64,
        key_detail_rows: keys as i64,
        ..Default::default()
    };
    let p3 = preview_import(&current, &source).unwrap();
    assert_eq!(p3.additions, expected);
    let filled = merge_import(&current, &source, &p3.fingerprint).unwrap();
    println!("Filled gap: {filled:?}");
    assert_eq!(filled, expected);
    assert_eq!(totals(), once);
    assert_eq!(
        number(&conn, "SELECT count(*) FROM pragma_foreign_key_check"),
        0
    );
    assert_eq!(p3.fingerprint, p.fingerprint);
    assert!(!is_sqlite_plaintext(&current).unwrap());
}
