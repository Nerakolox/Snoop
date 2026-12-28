mod http;
use super::{
    catalog::*,
    config::*,
    protocol::Handler,
    query::{self, execute},
    *,
};
use crate::db;
use rusqlite::{params, Connection};
use std::time::Duration;
use tempfile::TempDir;

fn all() -> Scopes {
    [APPS, TIMELINE, INPUT, KEYS, REPORTS, NARRATIVE, WEB]
        .map(str::to_string)
        .into()
}
fn fixture() -> (TempDir, Handler, Connection) {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().to_path_buf();
    let service = Mcp::load(dir.clone(), Default::default());
    let path = dir.join("snoop.db");
    db::Database::new(path.clone())
        .unwrap()
        .init_schema()
        .unwrap();
    let c = db::open_connection(&path).unwrap();
    let h = Handler {
        service,
        scopes: all(),
        ignored: vec!["Secret".into()],
        generation: 0,
        client: "test".into(),
        stop: CancellationToken::new(),
    };
    (tmp, h, c)
}
fn bucket(c: &Connection, start: i64, duration: i64, name: &str, bundle: &str, keys: i64) -> i64 {
    c.execute("INSERT INTO activity_buckets (bucket_start,duration_ms,app_name,app_bundle_id,key_total,mouse_left,mouse_right,mouse_middle,mouse_move_dist,scroll_dist) VALUES(?1,?2,?3,?4,?5,0,0,0,900,0)",params![start,duration,name,bundle,keys]).unwrap();
    c.last_insert_rowid()
}
fn args() -> Value {
    json!({"start_ms":0,"end_ms":86400000,"timezone":"UTC"})
}
#[test]
fn union_active_coverage_import_and_visibility() {
    let (_tmp, h, c) = fixture();
    let path = r"C:\Users\Ada\Code.exe";
    let first = bucket(&c, 0, 5000, "Editor", path, 3);
    bucket(&c, 3000, 3000, "Editor", path, 0);
    bucket(&c, 6000, 3000, "Secret", "secret", 100);
    bucket(&c, 9000, 3000, "Editor", path, 0);
    bucket(&c, 12000, 1000, "Imported", "other", 0);
    c.execute(
        "UPDATE activity_buckets SET source='tai',input_available=0 WHERE app_name='Imported'",
        [],
    )
    .unwrap();
    c.execute(
        "UPDATE activity_buckets SET input_available=0 WHERE bucket_start=9000",
        [],
    )
    .unwrap();
    c.execute(
        "INSERT INTO key_details(bucket_id,key_code,count) VALUES(?1,'KeyX',3)",
        [first],
    )
    .unwrap();
    let overview = execute(&h, OVERVIEW, args()).unwrap();
    assert_eq!(overview["data"]["foreground_ms"], 9000);
    assert_eq!(overview["data"]["active_ms"], 5000);
    assert_eq!(overview["data"]["foreground_visits"], 2);
    assert_eq!(overview["meta"]["input_coverage"], 2. / 3.);
    assert_eq!(overview["meta"]["data_as_of_ms"], 12000);
    assert_eq!(overview["meta"]["applied_filters"]["top_n"], 5);
    for name in [
        OVERVIEW, USAGE, INPUTS, HEAT, SESSIONS, CATEGORIES, CAPS, METRICS,
    ] {
        let v = execute(&h, name, args()).unwrap().to_string();
        for forbidden in [
            "Ada",
            "Secret",
            "secret",
            "Imported",
            "Users",
            "ai_audit_log",
            "ignore_list",
        ] {
            assert!(!v.contains(forbidden), "{name} {forbidden}")
        }
    }
    let mut a = args();
    a["include_imported"] = true.into();
    assert_eq!(
        execute(&h, OVERVIEW, a).unwrap()["data"]["foreground_ms"],
        10000
    );
    for (tool, field, groups) in [
        (USAGE, "group_by", ["app", "day", "day_app"]),
        (INPUTS, "granularity", ["summary", "day", "hour"]),
        (HEAT, "group_by", ["key", "hour", "app"]),
    ] {
        for group in groups {
            let mut a = args();
            a[field] = group.into();
            let v = execute(&h, tool, a).unwrap();
            assert_eq!(v["meta"]["applied_filters"][field], group);
            let row = &v["data"]["items"][0];
            match tool {
                USAGE => assert_eq!(row["active_ms"], 5000),
                INPUTS => {
                    assert_eq!(row["key_total"], 3);
                    assert!(row.get("key_code").is_none())
                }
                _ => {
                    assert_eq!(row["count"], 3);
                    assert_eq!(row["key_code"], "KeyX")
                }
            }
        }
    }
    assert_eq!(
        execute(&h, CATEGORIES, args()).unwrap()["apps"][0]["app_id"],
        query::id(path)
    );
}
#[test]
fn filter_metadata_preserves_defaults_and_public_selectors() {
    let (_tmp, h, _c) = fixture();
    for (name, fields, expected) in [
        (
            SESSIONS,
            json!({"min_duration_sec":0}),
            json!({"min_duration_sec":0,"limit":30}),
        ),
        (
            INPUTS,
            json!({}),
            json!({"granularity":"summary","limit":20}),
        ),
        (
            HEAT,
            json!({"key_codes":["KeyX","snoop_mc_private"]}),
            json!({"group_by":"key","key_codes":["KeyX"],"limit":30}),
        ),
        (
            SITES,
            json!({"domains":["example.com","https://example.com/private"]}),
            json!({"group_by":"domain","domains":["example.com"],"limit":20}),
        ),
        (
            LIST,
            json!({"period_type":"monthly"}),
            json!({"period_type":"monthly","limit":20}),
        ),
        (
            REPORT,
            json!({"period_type":"weekly","period_key":"2026-W52","timezone":"UTC","include_narrative":true}),
            json!({"period_type":"weekly","period_key":"2026-W52","include_narrative":true}),
        ),
        (
            USAGE,
            json!({"app_ids":[r"C:\Users\Ada\Code.exe"]}),
            json!({"group_by":"app","limit":20}),
        ),
    ] {
        let mut arguments = if name == REPORT { json!({}) } else { args() };
        arguments
            .as_object_mut()
            .unwrap()
            .extend(fields.as_object().unwrap().clone());
        let result = execute(&h, name, arguments).unwrap();
        let mut expected = expected.as_object().unwrap().clone();
        expected.insert("ignored_apps_excluded".into(), true.into());
        expected.insert("ignored_domains_excluded".into(), true.into());
        expected.insert("imported_tai_included".into(), false.into());
        assert_eq!(
            result["meta"]["applied_filters"],
            Value::Object(expected),
            "{name}"
        );
    }
}
#[test]
fn hidden_and_filtered_sessions_break_links_before_pagination() {
    let (_tmp, h, c) = fixture();
    for (t, name) in [
        (0, "A"),
        (1100, "A"),
        (1200, "Secret"),
        (1200, "A"),
        (1300, "B"),
        (1400, "A"),
    ] {
        bucket(&c, t, 100, name, name, 0);
    }
    let mut a = args();
    a["min_duration_sec"] = 0.into();
    let v = execute(&h, SESSIONS, a.clone()).unwrap();
    let rows = v["data"]["items"].as_array().unwrap();
    assert_eq!(rows.len(), 4);
    assert_eq!(rows[0]["foreground_ms"], 200);
    assert_eq!(rows[1]["linked"], false);
    assert_eq!(rows[2]["from_app_id"], query::id("A"));
    a["app_ids"] = json!([query::id("A")]);
    a["limit"] = 2.into();
    let page = execute(&h, SESSIONS, a.clone()).unwrap();
    a["cursor"] = page["meta"]["next_cursor"].clone();
    let next = execute(&h, SESSIONS, a.clone()).unwrap();
    assert_eq!(next["data"]["items"][0]["start_ms"], 1400);
    assert_eq!(next["data"]["items"][0]["linked"], false);
    let mut changed = h.clone();
    changed.generation += 1;
    assert!(execute(&changed, SESSIONS, a.clone()).is_err());
    a["end_ms"] = 4500.into();
    assert!(execute(&h, SESSIONS, a).is_err());
}
#[test]
fn budget_and_boundaries() {
    let (_tmp, h, c) = fixture();
    for i in 0..120 {
        bucket(&c, i * 100, 100, &"测".repeat(80), &format!("app{i}"), 0);
    }
    let mut a = args();
    a["limit"] = 100.into();
    let mut ids = std::collections::HashSet::new();
    loop {
        let v = execute(&h, USAGE, a.clone()).unwrap();
        assert!(v.to_string().len() < 32768);
        let rows = v["data"]["items"].as_array().unwrap();
        assert!(rows.len() < 100);
        for row in rows {
            assert!(ids.insert(row["app_id"].as_str().unwrap().to_owned()))
        }
        if v["meta"]["truncated"] == false {
            break;
        }
        a["cursor"] = v["meta"]["next_cursor"].clone();
    }
    assert_eq!(ids.len(), 120);
    for (s, e, hours) in [
        ("2025-03-09", "2025-03-10", 23),
        ("2025-11-02", "2025-11-03", 25),
    ] {
        let range = query::Range::new(
            USAGE,
            &json!({"from_date":s,"to_date_exclusive":e,"timezone":"America/New_York"}),
        )
        .unwrap();
        assert_eq!(range.end - range.start, hours * 3600000);
        assert_ne!(range.offset(range.start), range.offset(range.end - 1));
    }
    for bad in [
        json!({"start_ms":0,"end_ms":1,"from_date":"2020-01-01"}),
        json!({"start_ms":0,"end_ms":864000000}),
        json!({"start_ms":0,"end_ms":1000,"sql":"select 1"}),
    ] {
        assert!(execute(&h, SESSIONS, bad).is_err())
    }
}
#[test]
fn browser_intersection_ignore_rules_and_cross_day() {
    let (tmp, h, c) = fixture();
    let side = db::open_side_database(&tmp.path().join("browser.db")).unwrap();
    side.execute_batch("CREATE TABLE browser_sources(source_id,detected_bundle_id,detected_family,manual_bundle_id,label,last_sync_at);
        CREATE TABLE site_facts(source_id,seq,part,domain,started_at,ended_at);
        CREATE TABLE desktop_ignored_domains(rule);
        INSERT INTO browser_sources VALUES('s','chrome.exe','chrome',NULL,NULL,1);
        INSERT INTO desktop_ignored_domains VALUES('*.secret.org');
        INSERT INTO site_facts VALUES('s',1,0,'example.com',86398000,86402000),('s',2,0,'secret.org',86402000,86403000);").unwrap();
    bucket(&c, 86399000, 4000, "Chrome", "chrome.exe", 0);
    for group in ["domain", "day", "day_domain"] {
        let mut a = args();
        a["group_by"] = group.into();
        a["end_ms"] = 172800000.into();
        let v = execute(&h, SITES, a.clone()).unwrap();
        assert!(!v.to_string().contains("secret.org"));
        assert_eq!(v["data"]["foreground_ms"], 3000);
        assert_eq!(
            v["data"]["items"].as_array().unwrap().len(),
            if group == "domain" { 1 } else { 2 }
        );
        let mut hidden = h.clone();
        hidden.ignored.push("Chrome".into());
        assert_eq!(
            execute(&hidden, SITES, a).unwrap()["data"]["foreground_ms"],
            0
        );
    }
}
fn reports(c: &Connection) {
    c.execute_batch(r#"INSERT INTO daily_reports(report_date,report_type,status,generated_at_ms,active_ms,foreground_ms,data_json,narrative) VALUES
    ('1970-01-01','day','ok',10000,100,200,'{"vs_7d":{"avg_active_ms":66},"top_apps":[{"name":"Public","bundle_id":"C:\\Users\\Ada\\a.exe"}],"private":"hidden"}','Review'),
    ('1970-01-02','day','too_little',20000,0,100,'{}',NULL);"#).unwrap()
}
#[test]
fn report_projections_are_read_only_and_fail_closed() {
    let (_tmp, mut h, c) = fixture();
    reports(&c);
    let mut a = json!({"period_type":"daily","period_key":"1970-01-01","timezone":"UTC"});
    let v = execute(&h, REPORT, a.clone()).unwrap();
    assert_eq!(v["data"]["comparison"]["avg_active_ms"], 66);
    assert!(v["data"].get("narrative").is_none());
    assert!(!v.to_string().contains("Ada") && !v.to_string().contains("hidden"));
    a["include_narrative"] = true.into();
    assert_eq!(
        execute(&h, REPORT, a.clone()).unwrap()["data"]["narrative"],
        "Review"
    );
    h.scopes.remove(NARRATIVE);
    assert!(execute(&h, REPORT, a.clone()).is_err());
    a["include_narrative"] = false.into();
    let mut list = args();
    list["end_ms"] = 259200000.into();
    assert_eq!(
        execute(&h, LIST, list).unwrap()["data"]["items"][0]["status"],
        "too_little"
    );
    h.ignored.push("Public".into());
    assert!(execute(&h, REPORT, a.clone()).is_err());
    a["period_key"] = "1970-01-03".into();
    assert_eq!(execute(&h, REPORT, a).unwrap()["data"]["status"], "missing");
    assert_eq!(
        c.query_row("SELECT count(snapshot_json) FROM daily_reports", [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap(),
        0
    );
}
#[cfg(windows)]
fn working_set() -> i64 {
    use windows::Win32::System::{
        ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS},
        Threading::GetCurrentProcess,
    };
    let mut counters = PROCESS_MEMORY_COUNTERS::default();
    let size = std::mem::size_of_val(&counters) as u32;
    // The pseudo-handle refers to this test process and the buffer is a full counters struct.
    unsafe {
        GetProcessMemoryInfo(GetCurrentProcess(), &mut counters, size).unwrap();
    }
    counters.WorkingSetSize as i64
}

#[test]
fn encrypted_wal_writes_continue_during_reads() {
    let (tmp, h, mut c) = fixture();
    reports(&c);
    let path = tmp.path().join("snoop.db");
    assert_ne!(&std::fs::read(&path).unwrap()[..16], b"SQLite format 3\0");
    assert_eq!(
        c.query_row("PRAGMA journal_mode", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "wal"
    );
    let ro = query::reader(&h, &path).unwrap();
    assert_eq!(
        ro.query_row("PRAGMA query_only", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert!(ro.execute("DELETE FROM daily_reports", []).is_err());
    drop(ro);
    let version = || {
        c.query_row("PRAGMA data_version", [], |r| r.get::<_, i64>(0))
            .unwrap()
    };
    let before = version();
    #[cfg(windows)]
    let rss = working_set();
    let barrier = std::sync::Barrier::new(4);
    std::thread::scope(|scope| {
        for _ in 0..3 {
            scope.spawn(|| {
                barrier.wait();
                let report =
                    json!({"period_type":"daily","period_key":"1970-01-01","timezone":"UTC"});
                for _ in 0..25 {
                    execute(&h, OVERVIEW, args()).unwrap();
                    let data = execute(&h, REPORT, report.clone()).unwrap();
                    assert_eq!(data["data"]["status"], "ok");
                }
            });
        }
        barrier.wait();
        let mut delays = vec![];
        for i in 0..60 {
            let start = Instant::now();
            let tx = c.transaction().unwrap();
            bucket(&tx, i * 5000, 5000, "Work", "work", 1);
            tx.execute("INSERT INTO heartbeats(timestamp) VALUES(?1)", [i])
                .unwrap();
            tx.execute(
                "UPDATE daily_reports SET generated_at_ms=?1 WHERE report_date='1970-01-01'",
                [i],
            )
            .unwrap();
            tx.commit().unwrap();
            delays.push(start.elapsed());
            std::thread::sleep(Duration::from_millis(1));
        }
        delays.sort();
        eprintln!("WAL commit p95 {:?}", delays[56]);
        assert!(delays[56] < Duration::from_secs(1));
    });
    #[cfg(windows)]
    eprintln!(
        "Test process working set delta {} bytes",
        working_set() - rss
    );
    // data_version changes only for writes from another database connection.
    assert_eq!(
        c.query_row("PRAGMA data_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        before
    );
    let counts: (i64, i64, i64, i64) = c
        .query_row(
            "SELECT (SELECT count(*) FROM heartbeats), (SELECT count(*) FROM activity_buckets),
                count(snapshot_json), count(*) FROM daily_reports",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .unwrap();
    assert_eq!(counts, (60, 60, 0, 2));
    assert_eq!(
        c.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn report_pagination_snapshot_rejection_and_period_formats() {
    let (_tmp, h, c) = fixture();
    reports(&c);
    for (ty, key, days) in [
        ("daily", "2026-12-28", 1),
        ("weekly", "2026-W01", 7),
        ("weekly", "2025-12-29", 7),
        ("monthly", "2024-02", 29),
        ("monthly", "2024-02-01", 29),
        ("annual", "2024", 366),
        ("annual", "2024-01-01", 366),
    ] {
        let (s, e) = reports::period(&json!({"period_type":ty,"period_key":key})).unwrap();
        assert_eq!((e - s).num_days(), days);
    }
    let text = "复盘".repeat(6000);
    c.execute(
        "UPDATE daily_reports SET narrative=?1 WHERE status='ok'",
        [&text],
    )
    .unwrap();
    let mut a = json!({"period_type":"daily","period_key":"1970-01-01","timezone":"UTC","include_narrative":true});
    let mut joined = String::new();
    loop {
        let page = execute(&h, REPORT, a.clone()).unwrap();
        assert!(page.to_string().len() < 32768);
        joined.push_str(page["data"]["narrative"].as_str().unwrap());
        if page["meta"]["truncated"] == false {
            break;
        }
        a["cursor"] = page["meta"]["next_cursor"].clone();
    }
    assert_eq!(joined, text);
    c.execute(
        "UPDATE daily_reports SET snapshot_json=?1",
        [r#"{"apps":[{"name":"Secret"}]}"#],
    )
    .unwrap();
    a.as_object_mut().unwrap().remove("cursor");
    assert!(execute(&h, REPORT, a).is_err());
}

#[test]
fn cancellation_interrupts_a_live_sqlite_statement() {
    let (tmp, h, _c) = fixture();
    let connection = query::reader(&h, &tmp.path().join("snoop.db")).unwrap();
    let (tx, rx) = std::sync::mpsc::channel();
    connection
        .create_scalar_function(
            "signal_start",
            0,
            rusqlite::functions::FunctionFlags::SQLITE_UTF8,
            move |_| {
                tx.send(()).unwrap();
                Ok(0_i64)
            },
        )
        .unwrap();
    let thread = std::thread::spawn(move || {
        connection.query_row("WITH RECURSIVE n(i) AS (VALUES(signal_start()) UNION ALL SELECT i+1 FROM n WHERE i<1000000000) SELECT max(i) FROM n",[],|r|r.get::<_,i64>(0))
    });
    rx.recv_timeout(Duration::from_secs(2)).unwrap();
    let start = Instant::now();
    h.stop.cancel();
    assert_eq!(
        thread.join().unwrap().unwrap_err().sqlite_error_code(),
        Some(rusqlite::ErrorCode::OperationInterrupted)
    );
    assert!(start.elapsed() < Duration::from_secs(2));
}

#[test]
fn report_privacy_checks_local_period_even_when_requested_zone_changes() {
    let (_tmp, h, c) = fixture();
    reports(&c);
    let start = c
        .query_row(
            "SELECT unixepoch('1970-01-01 23:30:00','utc')*1000",
            [],
            |row| row.get::<_, i64>(0),
        )
        .unwrap();
    bucket(&c, start, 3000, "Secret", "hidden", 0);
    for tz in ["Pacific/Kiritimati", "America/Los_Angeles", "Asia/Tokyo"] {
        assert!(execute(
            &h,
            REPORT,
            json!({"period_type":"daily","period_key":"1970-01-01","timezone":tz})
        )
        .is_err())
    }
}

#[test]
fn midnight_splits_day_visits_and_dst_hours_remain_distinct() {
    let (_tmp, h, c) = fixture();
    bucket(&c, 86399000, 3000, "Editor", "app", 1);
    bucket(&c, 86402000, 1000, "Editor", "app", 1);
    let v = execute(
        &h,
        USAGE,
        json!({"start_ms":0,"end_ms":172800000,"group_by":"day","timezone":"UTC"}),
    )
    .unwrap();
    assert_eq!(v["data"]["items"][0]["foreground_ms"], 3000);
    assert_eq!(v["data"]["items"][1]["foreground_visits"], 1);
    let mut a = json!({"from_date":"2025-11-02","to_date_exclusive":"2025-11-03","timezone":"America/New_York"});
    let r = query::Range::new(INPUTS, &a).unwrap();
    for i in [1, 2] {
        bucket(&c, r.start + i * 3600000, 1000, "Editor", "app", 1);
    }
    a["granularity"] = "hour".into();
    let v = execute(&h, INPUTS, a).unwrap();
    assert_eq!(v["data"]["items"].as_array().unwrap().len(), 2);
    assert_ne!(v["data"]["items"][0]["hour"], v["data"]["items"][1]["hour"]);
}
