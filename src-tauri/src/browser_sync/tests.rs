use super::*;
use rusqlite::Connection;

const ORIGIN: &str = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/";

struct Client<'a> {
    sync: &'a BrowserSync,
    client_id: &'a str,
    connection_id: String,
    profile: &'a str,
    ready: Value,
}

impl<'a> Client<'a> {
    fn connect(sync: &'a BrowserSync, client_id: &'a str, profile: &'a str) -> Self {
        Self::connect_with_hint(sync, client_id, profile, None)
    }

    fn connect_with_hint(
        sync: &'a BrowserSync,
        client_id: &'a str,
        profile: &'a str,
        hint: Option<&BrowserHint>,
    ) -> Self {
        let hello = sync.handle_with_browser(
            client_id,
            ORIGIN,
            hint,
            json!({"type":"hello", "supportedProtocolVersions":[1]}),
        );
        assert_eq!(hello["type"], "welcome", "{hello}");
        Self {
            sync,
            client_id,
            connection_id: hello["connectionId"].as_str().unwrap().to_owned(),
            profile,
            ready: Value::Null,
        }
    }

    fn request(&self, mut request: Value) -> Value {
        request["protocolVersion"] = json!(1);
        request["connectionId"] = json!(self.connection_id);
        if !self.ready.is_null() && request.get("streamId").is_none() {
            request["streamId"] = self.ready["streamId"].clone();
        }
        self.sync.handle(self.client_id, ORIGIN, request)
    }

    fn pair_request(&self) -> Value {
        self.request(json!({"type":"pair", "installationId":"installation", "profileInstanceId":self.profile}))
    }

    fn pair(&mut self) {
        let pending = self.pair_request();
        assert_eq!(pending["type"], "pending", "{pending}");
        assert_eq!(pending["code"].as_str().unwrap().len(), 6);
        assert_eq!(
            self.sync.status().unwrap()["pending"][0]["code"],
            pending["code"]
        );
        assert_eq!(
            self.request(json!({"type":"pairStatus"}))["type"],
            "pending"
        );
        self.sync.decide(&self.connection_id, true).unwrap();
        let ready = self.request(json!({"type":"pairStatus"}));
        assert_eq!(ready["type"], "ready", "{ready}");
        assert_eq!(ready["ackedThrough"], 0);
        self.ready = ready;
        self.ack_rules();
    }

    fn resume_request(&self, ready: &Value, token: Value) -> Value {
        self.request(json!({"type":"resume", "installationId":"installation", "profileInstanceId":self.profile,
            "sourceId":ready["sourceId"], "streamId":ready["streamId"], "token":token}))
    }

    fn resume(&mut self, ready: &Value) {
        let response = self.resume_request(ready, ready["token"].clone());
        assert_eq!(response["type"], "ready", "{response}");
        self.ready = response;
        self.ack_rules();
    }

    fn ack_rules(&self) {
        assert_eq!(
            self.request(
                json!({"type":"rulesAck", "rulesVersion":self.ready["rules"]["rulesVersion"]})
            )["type"],
            "state"
        );
    }

    fn batch(&self, items: Value) -> Value {
        self.request(json!({"type":"batch", "rulesVersion":self.ready["rules"]["rulesVersion"], "items":items}))
    }

    fn activity(&self, revision: i64, domain: &str) -> Value {
        self.request(json!({"type":"activity", "rulesVersion":self.ready["rules"]["rulesVersion"], "revision":revision,
            "observedAt":1000, "activity":{"domain":domain, "startedAt":500}}))
    }

    fn close(&self) {
        self.sync.disconnected(self.client_id);
    }
}

fn new_sync(dir: &tempfile::TempDir) -> BrowserSync {
    BrowserSync::new(dir.path(), Arc::new(AtomicBool::new(false))).unwrap()
}

fn fact(seq: i64, domain: &str, started_at: i64, ended_at: i64) -> Value {
    json!({"kind":"fact", "seq":seq, "domain":domain, "startedAt":started_at, "endedAt":ended_at})
}

fn local(time: &str) -> i64 {
    Connection::open_in_memory()
        .unwrap()
        .query_row(
            "SELECT CAST(strftime('%s', ?1, 'utc') AS INTEGER) * 1000",
            [time],
            |row| row.get(0),
        )
        .unwrap()
}

fn seed_snapshot(sync: &BrowserSync, date: &str, kind: &str) {
    sync.refresh_report_snapshot(date, kind, || Ok(Some((100, "{}".into()))))
        .unwrap();
}

fn facts(dir: &tempfile::TempDir, source: &Value) -> Vec<(String, i64, i64)> {
    let db = crate::db::open_read_only(&dir.path().join("browser.db")).unwrap();
    let mut stmt = db.prepare("SELECT domain,started_at,ended_at FROM site_facts WHERE source_id=?1 ORDER BY started_at").unwrap();
    let rows = stmt
        .query_map([source.as_str().unwrap()], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .unwrap();
    rows.collect::<rusqlite::Result<_>>().unwrap()
}

#[test]
fn website_source_appears_after_pairing_and_disappears_after_clear() {
    let dir = tempfile::tempdir().unwrap();
    let sync = new_sync(&dir);
    let client = Client::connect(&sync, "one", "profile");
    assert_eq!(client.pair_request()["type"], "pending");
    sync.decide(&client.connection_id, true).unwrap();
    assert_eq!(sync.availability().unwrap(), (false, false));

    assert_eq!(client.request(json!({"type":"pairStatus"}))["type"], "ready");
    assert_eq!(sync.availability().unwrap(), (true, false));
    client.close();
    assert_eq!(sync.availability().unwrap(), (true, false));

    sync.clear(None).unwrap();
    assert_eq!(sync.availability().unwrap(), (false, false));
}

#[test]
fn approved_pair_batch_replay_overlap_isolation_and_new_stream() {
    let dir = tempfile::tempdir().unwrap();
    let sync = new_sync(&dir);
    let mut first = Client::connect(&sync, "one", "profile-a");
    first.pair();
    let source = first.ready["sourceId"].clone();
    let old = first.ready.clone();
    let original = json!([
        fact(1, "example.com", 10, 20),
        fact(2, "example.org", 30, 40)
    ]);
    assert_eq!(first.batch(original.clone())["ackedThrough"], 2);
    assert_eq!(first.batch(original)["ackedThrough"], 2);
    assert_eq!(
        first.batch(json!([
            fact(2, "example.org", 30, 40),
            fact(3, "example.com", 5, 45)
        ]))["ackedThrough"],
        3
    );
    assert_eq!(
        facts(&dir, &source),
        vec![
            ("example.com".to_owned(), 5, 10),
            ("example.com".to_owned(), 10, 20),
            ("example.com".to_owned(), 20, 30),
            ("example.org".to_owned(), 30, 40),
            ("example.com".to_owned(), 40, 45),
        ]
    );
    assert_eq!(sync.status().unwrap()["sources"][0]["conflictMs"], 10);
    assert_eq!(
        first.batch(json!([{"seq":4,"kind":"skip"}]))["ackedThrough"],
        4
    );

    let mut second = Client::connect(&sync, "two", "profile-b");
    second.pair();
    assert_ne!(second.ready["sourceId"], source);
    assert_eq!(
        second.batch(json!([fact(1, "example.net", 5, 45)]))["ackedThrough"],
        1
    );
    assert_eq!(
        facts(&dir, &second.ready["sourceId"]),
        vec![("example.net".to_owned(), 5, 45)]
    );
    assert_eq!(
        first.request(json!({"type":"disconnect"}))["type"],
        "disconnected"
    );
    assert_eq!(
        first.batch(json!([fact(5, "example.com", 50, 60)]))["code"],
        "invalid_connection"
    );

    let mut rebound = Client::connect(&sync, "three", "profile-a");
    assert_eq!(
        rebound.resume_request(&old, old["token"].clone())["code"],
        "invalid_binding"
    );
    rebound.pair();
    assert_eq!(rebound.ready["sourceId"], source);
    assert_ne!(rebound.ready["streamId"], old["streamId"]);
    assert_eq!(
        rebound.batch(json!([fact(1, "example.com", 5, 45)]))["ackedThrough"],
        1
    );
    assert_eq!(facts(&dir, &source).len(), 5);
}

#[test]
fn invalid_batch_is_atomic_and_strict() {
    let dir = tempfile::tempdir().unwrap();
    let sync = new_sync(&dir);
    let mut client = Client::connect(&sync, "one", "profile-a");
    client.pair();
    for invalid in [
        fact(2, "docs.example.com", 10, 20),
        fact(2, "example.com/path", 10, 20),
        fact(2, "com", 10, 20),
        fact(2, "localhost.local", 10, 20),
        fact(2, "1.2.3.4", 10, 20),
        fact(2, "example.com", 20, 20),
        fact(2, "example.com", 10, -1),
        fact(2, "example.com", 20, MAX_TIMESTAMP + 1),
        json!({"seq":2,"kind":"skip","domain":"example.com"}),
        json!({"seq":2,"kind":"fact","domain":"example.com","startedAt":20,"endedAt":30,"host":"sub.example.com"}),
    ] {
        let result = client.batch(json!([fact(1, "example.com", 0, 10), invalid]));
        assert_eq!(result["type"], "error", "{result}");
        assert_eq!(result["seq"], 2, "{result}");
    }
    assert_eq!(
        client.batch(json!([
            fact(1, "example.com", 0, 10),
            fact(3, "example.com", 20, 30)
        ]))["expectedSeq"],
        2
    );
    assert_eq!(
        client.batch(json!([fact(2, "example.com", 10, 20)]))["expectedSeq"],
        1
    );
    assert!(facts(&dir, &client.ready["sourceId"]).is_empty());
    assert_eq!(
        client.batch(json!([fact(1, "some-account.github.io", 0, 10)]))["ackedThrough"],
        1
    );
    // A clock rollback must not strand an already-confirmed observation.
    let now = crate::time::now_ms();
    assert_eq!(
        client.batch(json!([fact(2, "example.com", now + 5000, now + 10000)]))["ackedThrough"],
        2
    );
    let live = client.request(json!({"type":"activity", "rulesVersion":1, "revision":1,
        "observedAt":now + MAX_CLOCK_SKEW_MS + 10_000, "activity":{"domain":"example.com", "startedAt":now + 5000}}));
    assert_eq!(live["code"], "invalid_activity");
    assert_eq!(sync.status().unwrap()["sources"][0]["domain"], Value::Null);
}

#[test]
fn reconnect_verifies_credential_and_source_then_clear_invalidates_all() {
    let dir = tempfile::tempdir().unwrap();
    let sync = new_sync(&dir);
    let mut first = Client::connect(&sync, "one", "profile-a");
    first.pair();
    assert_eq!(
        first.batch(json!([fact(1, "example.com", 0, 10)]))["ackedThrough"],
        1
    );
    let ready = first.ready.clone();
    let second = Client::connect(&sync, "two", "profile-a");
    assert_eq!(second.pair_request()["code"], "source_busy");
    let another_profile = Client::connect(&sync, "another", "profile-b");
    assert_eq!(
        another_profile.resume_request(&ready, ready["token"].clone())["code"],
        "invalid_binding"
    );
    first.close();
    drop(sync);

    let sync = new_sync(&dir);
    let mut second = Client::connect(&sync, "two", "profile-a");
    assert_eq!(
        second.resume_request(&ready, json!("0".repeat(64)))["code"],
        "invalid_binding"
    );
    second.resume(&ready);
    assert_eq!(second.ready["ackedThrough"], 1);
    assert_eq!(
        second.batch(json!([
            fact(1, "example.com", 0, 10),
            fact(2, "example.com", 10, 20)
        ]))["ackedThrough"],
        2
    );
    let source_id = second.ready["sourceId"].as_str().unwrap();
    sync.revoke(source_id).unwrap();
    assert_eq!(
        second.batch(json!([fact(3, "example.com", 20, 30)]))["code"],
        "invalid_connection"
    );
    assert_eq!(facts(&dir, &ready["sourceId"]).len(), 2);
    let mut third = Client::connect(&sync, "three", "profile-a");
    assert_eq!(
        third.resume_request(&ready, ready["token"].clone())["code"],
        "invalid_binding"
    );
    third.pair();
    let newest = third.ready.clone();
    sync.clear(Some(source_id)).unwrap();
    assert_eq!(
        third.batch(json!([fact(1, "example.com", 20, 30)]))["code"],
        "invalid_connection"
    );
    assert!(facts(&dir, &ready["sourceId"]).is_empty());
    assert_eq!(sync.status().unwrap()["sources"], json!([]));
    let fourth = Client::connect(&sync, "four", "profile-a");
    assert_eq!(
        fourth.resume_request(&newest, newest["token"].clone())["code"],
        "invalid_binding"
    );
    assert_eq!(fourth.pair_request()["type"], "pending");
    sync.clear(None).unwrap();
    assert_eq!(
        fourth.request(json!({"type":"pairStatus"}))["code"],
        "invalid_connection"
    );
}

#[test]
fn live_state_order_timeout_and_pause_rules() {
    let dir = tempfile::tempdir().unwrap();
    let sync = new_sync(&dir);
    let mut client = Client::connect(&sync, "one", "profile-a");
    client.pair();
    assert_eq!(client.activity(1, "example.com")["type"], "state");
    assert_eq!(client.activity(2, "example.org")["type"], "state");
    assert_eq!(client.activity(1, "example.com")["type"], "state");
    assert_eq!(
        sync.status().unwrap()["sources"][0]["domain"],
        "example.org"
    );
    {
        let mut receiver = sync.receiver.lock().unwrap();
        let session = receiver.sessions.get_mut("one").unwrap();
        let Phase::Bound(bound) = &mut session.phase else {
            panic!()
        };
        bound.live.as_mut().unwrap().received_at = Instant::now() - ACTIVITY_TIMEOUT;
    }
    assert_eq!(sync.status().unwrap()["sources"][0]["domain"], Value::Null);
    client.activity(3, "example.com");
    sync.paused.store(true, Ordering::SeqCst);
    let rules = client.request(json!({"type":"getRules"}))["rules"].clone();
    assert_eq!(rules["paused"], true);
    assert_eq!(sync.status().unwrap()["sources"][0]["domain"], Value::Null);
    assert_eq!(
        client.batch(json!([fact(1, "example.com", 0, 10)]))["type"],
        "state"
    );
    assert_eq!(
        client.request(json!({"type":"rulesAck", "rulesVersion":1}))["rules"],
        rules
    );
    client.ready["rules"] = rules;
    client.ack_rules();
    assert_eq!(
        client.batch(json!([fact(1, "example.com", 0, 10)]))["type"],
        "state"
    );
    sync.paused.store(false, Ordering::SeqCst);
    let rules = client.request(json!({"type":"getRules"}))["rules"].clone();
    assert_eq!(rules["paused"], false);
    assert_eq!(rules["rulesVersion"], 3);
    client.ready["rules"] = rules;
    assert_eq!(
        client.batch(json!([fact(1, "example.com", 0, 10)]))["type"],
        "state"
    );
    client.ack_rules();
    assert_eq!(
        client.batch(json!([fact(1, "example.com", 0, 10)]))["ackedThrough"],
        1
    );
    client.activity(4, "example.com");
    client.close();
    assert_eq!(sync.status().unwrap()["sources"][0]["domain"], Value::Null);
    assert_eq!(facts(&dir, &client.ready["sourceId"]).len(), 1);
}

#[test]
fn pairing_decline_expiry_and_invalid_messages_do_not_bind() {
    let dir = tempfile::tempdir().unwrap();
    let sync = new_sync(&dir);
    assert_eq!(
        sync.handle(
            "one",
            ORIGIN,
            json!({"type":"hello","supportedProtocolVersions":[2]})
        )["code"],
        "unsupported_protocol"
    );
    assert_eq!(
        sync.handle(
            "one",
            ORIGIN,
            json!({"type":"hello","supportedProtocolVersions":[1],"domain":"example.com"})
        )["code"],
        "invalid_message"
    );
    let client = Client::connect(&sync, "one", "profile");
    assert_eq!(client.pair_request()["type"], "pending");
    sync.decide(&client.connection_id, false).unwrap();
    assert_eq!(
        client.request(json!({"type":"pairStatus"}))["code"],
        "pair_declined"
    );
    assert!(sync.decide(&client.connection_id, true).is_err());
    client.close();
    let client = Client::connect(&sync, "two", "profile");
    assert_eq!(client.pair_request()["type"], "pending");
    {
        let mut receiver = sync.receiver.lock().unwrap();
        let Phase::Pending(pair) = &mut receiver.sessions.get_mut("two").unwrap().phase else {
            panic!()
        };
        pair.expires_at = Instant::now();
    }
    assert!(sync.decide(&client.connection_id, true).is_err());
    assert_eq!(
        client.request(json!({"type":"pairStatus"}))["code"],
        "pair_expired"
    );
    assert_eq!(sync.status().unwrap()["sources"], json!([]));
}

#[test]
fn website_database_is_encrypted_and_isolated_from_main_import_export() {
    let dir = tempfile::tempdir().unwrap();
    let sync = new_sync(&dir);
    let mut client = Client::connect(&sync, "one", "profile");
    client.pair();
    assert_eq!(
        client.batch(json!([fact(1, "example.com", 0, 100)]))["ackedThrough"],
        1
    );
    let website_path = dir.path().join("browser.db");
    let plain = Connection::open(&website_path).unwrap();
    assert!(plain
        .query_row("SELECT count(*) FROM sqlite_schema", [], |_| Ok(()))
        .is_err());
    drop(plain);
    let website_before = std::fs::read(&website_path).unwrap();

    let main_path = dir.path().join("snoop.db");
    crate::db::Database::new(main_path.clone())
        .unwrap()
        .init_schema()
        .unwrap();
    crate::db::open_connection(&main_path)
        .unwrap()
        .execute("INSERT INTO heartbeats(timestamp) VALUES (123)", [])
        .unwrap();
    let snapshot = dir.path().join("snapshot.db");
    crate::db_export::export_snapshot(&main_path, &snapshot).unwrap();
    let export = Connection::open(&snapshot).unwrap();
    let website_tables: i64 = export.query_row(
        "SELECT count(*) FROM sqlite_schema WHERE name IN ('browser_sources','site_facts','sync_streams','browser_meta','desktop_ignored_domains','browser_report_snapshots','site_icons')", [], |row| row.get(0),
    ).unwrap();
    assert_eq!(website_tables, 0);
    drop(export);

    // The ordinary import path must reject the encrypted website database,
    // and replacing the main database must leave the website file alone.
    let website_hash = hex::encode(Sha256::digest(&website_before));
    assert!(crate::db_import::stage_replacement(&main_path, &website_path, &website_hash).is_err());
    let snapshot_hash = hex::encode(Sha256::digest(std::fs::read(&snapshot).unwrap()));
    crate::db_import::stage_replacement(&main_path, &snapshot, &snapshot_hash).unwrap();
    let backup = crate::db_import::apply_pending_import(&main_path)
        .unwrap()
        .unwrap();
    assert_eq!(std::fs::read(&website_path).unwrap(), website_before);
    assert_eq!(facts(&dir, &client.ready["sourceId"]).len(), 1);
    crate::db_import::rollback_pending_import(&main_path, &backup).unwrap();
    assert_eq!(std::fs::read(&website_path).unwrap(), website_before);

    // Clearing website data and bindings must leave application records intact.
    sync.clear(None).unwrap();
    assert!(facts(&dir, &client.ready["sourceId"]).is_empty());
    let heartbeat: i64 = crate::db::open_read_only(&main_path)
        .unwrap()
        .query_row("SELECT timestamp FROM heartbeats", [], |row| row.get(0))
        .unwrap();
    assert_eq!(heartbeat, 123);

    let bad_dir = tempfile::tempdir().unwrap();
    let bad_path = bad_dir.path().join("browser.db");
    Connection::open(&bad_path)
        .unwrap()
        .execute_batch("CREATE TABLE untouched(id INTEGER)")
        .unwrap();
    let before = std::fs::read(&bad_path).unwrap();
    assert!(BrowserSync::new(bad_dir.path(), Arc::new(AtomicBool::new(false))).is_err());
    assert_eq!(std::fs::read(&bad_path).unwrap(), before);
}

#[test]
fn migrates_v1_database_losslessly_and_records_browser_hint() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("browser.db");
    let token = "a".repeat(64);
    let source_id = "1".repeat(32);
    let stream_id = "2".repeat(32);
    {
        let conn = crate::db::open_side_database(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE browser_meta (
                desktop_id TEXT NOT NULL,
                rules_version INTEGER NOT NULL CHECK (rules_version >= 1),
                paused INTEGER NOT NULL CHECK (paused IN (0, 1))
            );
            CREATE TABLE browser_sources (
                source_id TEXT PRIMARY KEY,
                origin TEXT NOT NULL,
                installation_id TEXT NOT NULL,
                profile_instance_id TEXT NOT NULL,
                last_sync_at INTEGER,
                conflict_ms INTEGER NOT NULL DEFAULT 0,
                UNIQUE (origin, installation_id, profile_instance_id)
            );
            CREATE TABLE sync_streams (
                source_id TEXT PRIMARY KEY REFERENCES browser_sources(source_id) ON DELETE CASCADE,
                stream_id TEXT UNIQUE NOT NULL,
                token_hash BLOB NOT NULL,
                acked_through INTEGER NOT NULL DEFAULT 0,
                rules_acked_through INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE site_facts (
                source_id TEXT NOT NULL REFERENCES browser_sources(source_id) ON DELETE CASCADE,
                stream_id TEXT NOT NULL,
                seq INTEGER NOT NULL,
                part INTEGER NOT NULL,
                domain TEXT NOT NULL,
                started_at INTEGER NOT NULL,
                ended_at INTEGER NOT NULL CHECK (ended_at > started_at),
                PRIMARY KEY (source_id, stream_id, seq, part)
            );
            CREATE INDEX idx_site_facts_source_start ON site_facts(source_id, started_at);",
        )
        .unwrap();
        conn.execute("INSERT INTO browser_meta VALUES ('desktop01', 1, 0)", [])
            .unwrap();
        conn.execute(
            "INSERT INTO browser_sources VALUES (?1, ?2, 'installation', 'profile-a', 100, 0)",
            rusqlite::params![source_id, ORIGIN],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO sync_streams VALUES (?1, ?2, ?3, 1, 1)",
            rusqlite::params![source_id, stream_id, token_digest(&token).as_slice()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO site_facts VALUES (?1, ?2, 1, 0, 'example.com', 1000, 5000)",
            rusqlite::params![source_id, stream_id],
        )
        .unwrap();
        conn.pragma_update(None, "application_id", 0x534E4252i64)
            .unwrap();
        conn.pragma_update(None, "user_version", 1i64).unwrap();
    }

    let sync = new_sync(&dir);
    {
        let ro = crate::db::open_read_only(&db_path).unwrap();
        let ver: i64 = ro
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .unwrap();
        assert_eq!(ver, 4);
        let idx: i64 = ro
            .query_row(
                "SELECT count(*) FROM sqlite_schema WHERE type='index' AND name='idx_site_facts_time'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(idx, 1);
        let icons_table: i64 = ro
            .query_row(
                "SELECT count(*) FROM sqlite_schema WHERE type='table' AND name='site_icons'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(icons_table, 1);
    }
    assert_eq!(
        facts(&dir, &json!(source_id)),
        vec![("example.com".to_owned(), 1000, 5000)]
    );

    // Resume with a native-host BrowserHint updates detected_bundle_id & detected_family.
    let hint = BrowserHint {
        bundle_id: Some("com.google.Chrome".to_owned()),
        family: Some("chrome".to_owned()),
    };
    let hello = sync.handle_with_browser(
        "c1",
        ORIGIN,
        Some(&hint),
        json!({"type":"hello","supportedProtocolVersions":[1]}),
    );
    let conn_id = hello["connectionId"].as_str().unwrap();
    let ready = sync.handle_with_browser(
        "c1",
        ORIGIN,
        Some(&hint),
        json!({
            "type":"resume", "protocolVersion":1, "connectionId":conn_id,
            "installationId":"installation", "profileInstanceId":"profile-a",
            "sourceId":source_id, "streamId":stream_id, "token":token
        }),
    );
    assert_eq!(ready["type"], "ready", "{ready}");
    let status = sync.status().unwrap();
    assert_eq!(status["sources"][0]["detectedBundleId"], "com.google.Chrome");
    assert_eq!(status["sources"][0]["detectedFamily"], "chrome");
}

#[test]
fn ignored_domains_normalize_dedup_and_bump_rules_version() {
    assert_eq!(
        normalize_ignored_domain("  Docs.Example.COM "),
        Some("docs.example.com".to_owned())
    );
    assert_eq!(
        normalize_ignored_domain("*.Example.COM"),
        Some("*.example.com".to_owned())
    );
    assert_eq!(
        normalize_ignored_domain("*.sub.github.io"),
        Some("*.sub.github.io".to_owned())
    );
    assert_eq!(
        normalize_ignored_domain("*.XN--BCHER-KVA.com"),
        Some("*.xn--bcher-kva.com".to_owned())
    );
    for invalid in [
        "",
        "   ",
        "com",
        "*.com",
        "co.uk",
        "github.io",
        "*.github.io",
        "localhost",
        "localhost.local",
        "1.2.3.4",
        "https://example.com",
        "example.com/path",
        "example.com:443",
        "bad host.com",
        "*.*.example.com",
        "example.com.",
        "xn--test.com",
        "*.xn--test.com",
    ] {
        assert_eq!(normalize_ignored_domain(invalid), None, "{invalid}");
    }

    let dir = tempfile::tempdir().unwrap();
    let sync = new_sync(&dir);
    let mut client = Client::connect(&sync, "one", "profile-a");
    client.pair();
    assert_eq!(client.ready["rules"]["rulesVersion"], 1);
    assert_eq!(client.ready["rules"]["ignoredDomains"], json!([]));

    let saved = sync
        .set_ignored_domains(vec![
            "Docs.Example.com".into(),
            "*.example.org".into(),
            "docs.example.com".into(),
        ])
        .unwrap();
    assert_eq!(saved, vec!["*.example.org", "docs.example.com"]);

    let rules = client.request(json!({"type":"getRules"}))["rules"].clone();
    assert_eq!(rules["rulesVersion"], 2);
    assert_eq!(
        rules["ignoredDomains"],
        json!(["*.example.org", "docs.example.com"])
    );

    // Same normalized set must NOT bump rules_version.
    let same = sync
        .set_ignored_domains(vec!["*.EXAMPLE.ORG".into(), "docs.example.com".into()])
        .unwrap();
    assert_eq!(same, saved);
    let rules_again = client.request(json!({"type":"getRules"}))["rules"].clone();
    assert_eq!(rules_again["rulesVersion"], 2);

    // Invalid entry rejects atomically without modifying existing rules or rules_version.
    assert!(sync
        .set_ignored_domains(vec!["example.com".into(), "1.2.3.4".into()])
        .is_err());
    let oversized = (0..MAX_IGNORED_DOMAINS)
        .map(|i| format!("{i}.{}.example.com", "a".repeat(60)))
        .collect();
    assert!(sync.set_ignored_domains(oversized).unwrap_err().contains("总长度"));
    let rules_after_err = client.request(json!({"type":"getRules"}))["rules"].clone();
    assert_eq!(rules_after_err["rulesVersion"], 2);
    assert_eq!(
        rules_after_err["ignoredDomains"],
        json!(["*.example.org", "docs.example.com"])
    );
}

#[test]
fn update_source_validates_and_clears_report_snapshots() {
    let dir = tempfile::tempdir().unwrap();
    let sync = new_sync(&dir);
    let mut client = Client::connect(&sync, "one", "profile-a");
    client.pair();
    let sid = client.ready["sourceId"].as_str().unwrap().to_owned();

    let start = local("2026-06-01 12:00:00");
    assert_eq!(client.batch(json!([fact(1, "example.org", start, start + 10)]))["ackedThrough"], 1);
    seed_snapshot(&sync, "2026-06-01", "day");
    seed_snapshot(&sync, "2026-06-02", "day");

    // Update label only -> snapshot stays.
    sync.update_source(&sid, Some(Some("  工作配置  ".into())), None)
        .unwrap();
    let s = sync.status().unwrap();
    assert_eq!(s["sources"][0]["label"], "工作配置");
    assert_eq!(s["sources"][0]["manualBundleId"], Value::Null);
    assert!(sync.get_report_snapshot("2026-06-01", "day").unwrap().is_some());

    // Update manual_bundle_id -> snapshot invalidated.
    sync.update_source(&sid, None, Some(Some("com.microsoft.edgemac".into())))
        .unwrap();
    let s = sync.status().unwrap();
    assert_eq!(s["sources"][0]["label"], "工作配置");
    assert_eq!(s["sources"][0]["manualBundleId"], "com.microsoft.edgemac");
    assert!(sync.get_report_snapshot("2026-06-01", "day").unwrap().is_none());
    assert!(sync.get_report_snapshot("2026-06-02", "day").unwrap().is_some());

    // Clear label with explicit None and manual_bundle_id with whitespace string.
    sync.update_source(&sid, Some(None), Some(Some("   ".into())))
        .unwrap();
    let s = sync.status().unwrap();
    assert_eq!(s["sources"][0]["label"], Value::Null);
    assert_eq!(s["sources"][0]["manualBundleId"], Value::Null);

    assert!(sync.update_source("nonexistent", Some(Some("x".into())), None).is_err());
    assert!(sync
        .update_source(&sid, Some(Some("a".repeat(MAX_LABEL_CHARS + 1))), None)
        .is_err());

    // Patch payload parser distinguishes omitted vs null vs value.
    let (id, lbl, man) =
        parse_update_source_payload(&json!({"sourceId": sid, "label": null})).unwrap();
    assert_eq!(id, sid);
    assert_eq!(lbl, Some(None));
    assert_eq!(man, None);
}

#[test]
fn clear_range_splits_trims_deletes_and_preserves_active_stream() {
    let dir = tempfile::tempdir().unwrap();
    let sync = new_sync(&dir);
    let mut client = Client::connect(&sync, "one", "profile-a");
    client.pair();
    let source = client.ready["sourceId"].clone();
    let sid = source.as_str().unwrap();

    assert_eq!(
        client.batch(json!([
            fact(1, "a.example.com", 5, 15),   // invalid subdomain check? use registrable domains!
        ]))["type"],
        "error"
    );
    assert_eq!(
        client.batch(json!([
            fact(1, "example.com", 5, 15),
            fact(2, "example.org", 20, 30),
            fact(3, "example.net", 45, 60),
            fact(4, "example.com", 100, 300),
        ]))["ackedThrough"],
        4
    );

    seed_snapshot(&sync, "2026-06-01", "day");

    // Clear [10, 50): deletes [20, 30), trims [5, 15)->[5, 10) and [45, 60)->[50, 60).
    let res = sync.clear_range(10, 50, Some(sid)).unwrap();
    assert_eq!(
        res,
        ClearRangeResult {
            deleted_records: 1,
            trimmed_records: 2,
        }
    );
    // The cleared interval is near the Unix epoch, far from this report.
    assert!(sync.get_report_snapshot("2026-06-01", "day").unwrap().is_some());

    // Split [100, 300) twice: remove [150, 200) then [220, 250).
    assert_eq!(
        sync.clear_range(150, 200, None).unwrap(),
        ClearRangeResult {
            deleted_records: 0,
            trimmed_records: 1,
        }
    );
    assert_eq!(
        sync.clear_range(220, 250, None).unwrap(),
        ClearRangeResult {
            deleted_records: 0,
            trimmed_records: 1,
        }
    );
    assert_eq!(
        facts(&dir, &source),
        vec![
            ("example.com".to_owned(), 5, 10),
            ("example.net".to_owned(), 50, 60),
            ("example.com".to_owned(), 100, 150),
            ("example.com".to_owned(), 200, 220),
            ("example.com".to_owned(), 250, 300),
        ]
    );

    // Active stream MUST still be connected and accept seq 5.
    assert_eq!(
        client.batch(json!([fact(5, "example.org", 400, 450)]))["ackedThrough"],
        5
    );
    assert!(sync.clear_range(50, 50, None).is_err());
    assert!(sync.clear_range(-1, 50, None).is_err());
}

#[test]
fn export_records_clips_filters_and_formats_json_and_csv() {
    let dir = tempfile::tempdir().unwrap();
    let sync = new_sync(&dir);
    let mut client = Client::connect(&sync, "one", "profile-a");
    client.pair();
    let sid = client.ready["sourceId"].as_str().unwrap().to_owned();
    sync.update_source(&sid, None, Some(Some("Browser, \"Test\"".into())))
        .unwrap();
    assert_eq!(
        client.batch(json!([
            fact(1, "example.com", 100, 200),
            fact(2, "example.org", 300, 400),
        ]))["ackedThrough"],
        2
    );

    let (today, clipped) = sync.export_records(Some(150), Some(350), Some(&sid)).unwrap();
    assert_eq!(today.len(), 10);
    assert_eq!(
        clipped,
        vec![
            ExportSiteRecord {
                source_id: sid.clone(),
                browser: "Browser, \"Test\"".to_owned(),
                domain: "example.com".to_owned(),
                started_at: 150,
                ended_at: 200,
                duration_ms: 50,
            },
            ExportSiteRecord {
                source_id: sid.clone(),
                browser: "Browser, \"Test\"".to_owned(),
                domain: "example.org".to_owned(),
                started_at: 300,
                ended_at: 350,
                duration_ms: 50,
            },
        ]
    );

    let json_text = format_export_json(999, &clipped).unwrap();
    let parsed: Value = serde_json::from_str(&json_text).unwrap();
    assert_eq!(parsed["exportedAt"], 999);
    assert_eq!(parsed["format"], "snoop-browser-sites");
    assert_eq!(parsed["schemaVersion"], 1);
    assert_eq!(parsed["records"].as_array().unwrap().len(), 2);

    let csv_text = format_export_csv(&clipped);
    assert!(csv_text.starts_with("\u{FEFF}source_id,browser,domain,started_at,ended_at,duration_ms\n"));
    assert!(csv_text.contains("\"Browser, \"\"Test\"\"\",example.com,150,200,50"));
}

fn minimal_png_bytes(width: u32, height: u32) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(67);
    bytes.extend_from_slice(b"\x89PNG\r\n\x1a\n");
    bytes.extend_from_slice(&13u32.to_be_bytes());
    bytes.extend_from_slice(b"IHDR");
    bytes.extend_from_slice(&width.to_be_bytes());
    bytes.extend_from_slice(&height.to_be_bytes());
    bytes.extend_from_slice(&[8, 6, 0, 0, 0]); // bit depth, color type, comp, filter, interlace
    bytes.extend_from_slice(&[0; 4]); // CRC placeholder (not validated by header check)
    bytes.extend_from_slice(&0u32.to_be_bytes());
    bytes.extend_from_slice(b"IEND");
    bytes.extend_from_slice(&[0; 4]);
    bytes
}

#[test]
fn activity_clamps_small_clock_skew_and_rejects_far_future_or_inverted() {
    let dir = tempfile::tempdir().unwrap();
    let sync = new_sync(&dir);
    let mut client = Client::connect(&sync, "one", "profile-a");
    client.pair();

    let before = crate::time::now_ms();
    let resp = client.request(json!({
        "type": "activity",
        "rulesVersion": 1,
        "revision": 1,
        "observedAt": before + 3_000,
        "activity": { "domain": "example.com", "startedAt": before + 2_000 }
    }));
    let after = crate::time::now_ms();
    assert_eq!(resp["type"], "state", "{resp}");
    let status = sync.status().unwrap();
    assert_eq!(status["sources"][0]["domain"], "example.com");
    let started = status["sources"][0]["startedAt"].as_i64().unwrap();
    assert!(started <= after, "startedAt {started} must be clamped to <= {after}");

    // Inverted startedAt > observedAt must still be rejected even within skew tolerance.
    let bad_order = client.request(json!({
        "type": "activity",
        "rulesVersion": 1,
        "revision": 2,
        "observedAt": after + 2_000,
        "activity": { "domain": "example.org", "startedAt": after + 3_000 }
    }));
    assert_eq!(bad_order["code"], "invalid_activity");

    // Beyond MAX_CLOCK_SKEW_MS must be rejected.
    let far_future = client.request(json!({
        "type": "activity",
        "rulesVersion": 1,
        "revision": 3,
        "observedAt": after + MAX_CLOCK_SKEW_MS + 5_000,
        "activity": { "domain": "example.org", "startedAt": after }
    }));
    assert_eq!(far_future["code"], "invalid_activity");
}

#[test]
fn valid_resume_takes_over_and_the_displaced_client_cannot_write() {
    let dir = tempfile::tempdir().unwrap();
    let sync = new_sync(&dir);
    let mut first = Client::connect(&sync, "one", "profile-a");
    first.pair();
    let ready = first.ready.clone();
    let source = ready["sourceId"].clone();
    assert_eq!(
        first.batch(json!([fact(1, "example.com", 10, 20)]))["ackedThrough"],
        1
    );

    // A wrong token must not evict the live session.
    let mut second = Client::connect(&sync, "two", "profile-a");
    assert_eq!(
        second.resume_request(&ready, json!("0".repeat(64)))["code"],
        "invalid_binding"
    );
    assert_eq!(first.activity(1, "example.com")["type"], "state");

    second.resume(&ready);
    assert_eq!(second.ready["ackedThrough"], 1);

    // The old client is told to stop for good, so two copies never take turns.
    let icon = base64::engine::general_purpose::STANDARD.encode(minimal_png_bytes(32, 32));
    for refused in [
        first.batch(json!([fact(2, "example.org", 30, 40)])),
        first.activity(2, "example.org"),
        first.request(json!({"type":"icons","icons":[{"domain":"example.com","pngBase64":icon}]})),
        first.resume_request(&ready, ready["token"].clone()),
    ] {
        assert_eq!(refused["code"], "source_busy", "{refused}");
        assert_eq!(refused["retryable"], false, "{refused}");
    }
    assert_eq!(
        facts(&dir, &source),
        vec![("example.com".to_owned(), 10, 20)]
    );
    assert!(sync
        .site_icons(&["example.com".to_owned()])
        .unwrap()
        .is_empty());

    // Closing the old socket late leaves the new session alone.
    first.close();
    assert_eq!(sync.status().unwrap()["sources"][0]["connected"], true);
    assert_eq!(
        second.batch(json!([fact(2, "example.org", 30, 40)]))["ackedThrough"],
        2
    );
}

#[test]
fn choosing_a_sync_range_may_take_longer_than_the_idle_timeout() {
    let dir = tempfile::tempdir().unwrap();
    let sync = new_sync(&dir);
    let mut client = Client::connect(&sync, "one", "profile-a");
    client.pair_request();
    sync.decide(&client.connection_id, true).unwrap();
    client.ready = client.request(json!({"type":"pairStatus"}));
    assert_eq!(client.ready["type"], "ready");
    let backdate = |age: Duration| {
        let mut receiver = sync.receiver.lock().unwrap();
        receiver.sessions.get_mut("one").unwrap().last_seen = Instant::now() - age;
    };

    // The settings page polls the status while the user is still choosing.
    backdate(SESSION_STALE_TIMEOUT + Duration::from_secs(60));
    sync.status().unwrap();
    client.ack_rules();

    // Once syncing, a silent session is stale after the shorter timeout again.
    backdate(SESSION_STALE_TIMEOUT + Duration::from_secs(1));
    assert_eq!(sync.status().unwrap()["sources"][0]["connected"], false);
}

#[test]
fn cleared_time_returns_only_through_a_later_explicit_import() {
    let dir = tempfile::tempdir().unwrap();
    let sync = new_sync(&dir);
    let mut client = Client::connect(&sync, "one", "profile-a");
    client.pair();
    let source = client.ready["sourceId"].clone();
    let imported = |seq: i64, start: i64, end: i64, at: i64| {
        let mut item = fact(seq, "example.com", start, end);
        item["importedAt"] = json!(at);
        item
    };
    sync.clear_range(100, 200, None).unwrap();

    // A page left open across the clearing uploads its whole visit afterwards.
    assert_eq!(
        client.batch(json!([fact(1, "example.com", 50, 250)]))["ackedThrough"],
        1
    );
    let kept = vec![
        ("example.com".to_owned(), 50, 100),
        ("example.com".to_owned(), 200, 250),
    ];
    assert_eq!(facts(&dir, &source), kept);
    assert_eq!(sync.status().unwrap()["sources"][0]["conflictMs"], 0);

    // An import requested before the clearing is just as outdated.
    assert_eq!(
        client.batch(json!([imported(2, 50, 250, 0)]))["ackedThrough"],
        2
    );
    assert_eq!(facts(&dir, &source), kept);
    assert_eq!(
        client.batch(json!([imported(3, 50, 250, crate::time::now_ms() + 1000)]))["ackedThrough"],
        3
    );
    assert_eq!(
        facts(&dir, &source),
        vec![
            ("example.com".to_owned(), 50, 100),
            ("example.com".to_owned(), 100, 200),
            ("example.com".to_owned(), 200, 250),
        ]
    );
    assert_eq!(client.batch(json!([imported(4, 300, 310, -1)]))["seq"], 4);

    // Clearing a range that ends later never blocks time that has not happened yet.
    let now = crate::time::now_ms();
    sync.clear_range(now - 1000, now + 3_600_000, None).unwrap();
    assert_eq!(
        client.batch(json!([fact(4, "example.org", now + 60_000, now + 120_000)]))["ackedThrough"],
        4
    );
    assert_eq!(facts(&dir, &source).len(), 4);
}

#[test]
fn stale_report_cannot_undo_a_clear_or_delete_a_newer_snapshot() {
    let dir = tempfile::tempdir().unwrap();
    let sync = new_sync(&dir);
    let mut client = Client::connect(&sync, "one", "profile-a");
    client.pair();
    let date = "2026-06-03";
    let start = local("2026-06-03 12:00:00");
    let end = start + 1000;
    assert_eq!(client.batch(json!([fact(1, "example.org", start, end)]))["ackedThrough"], 1);

    // Schedule each mutation precisely between reading inputs and publishing
    // the result. Even if a snapshot doesn't exist yet, the clear must win.
    sync.refresh_report_snapshot(date, "day", || {
        let (_, facts) = sync.load_fusion_inputs(start, end)?;
        assert_eq!(facts.len(), 1);
        sync.clear_range(start, end, None)?;
        Ok(Some((123, facts[0].domain.clone())))
    }).unwrap();
    assert!(sync.get_report_snapshot(date, "day").unwrap().is_none());

    sync.refresh_report_snapshot(date, "day", || {
        assert!(sync.load_fusion_inputs(start, end)?.1.is_empty());
        let late = fact(2, "example.net", end, end + 1000);
        assert_eq!(client.batch(json!([late]))["ackedThrough"], 2);
        seed_snapshot(&sync, date, "day");
        Ok(None)
    }).unwrap();
    assert!(sync.get_report_snapshot(date, "day").unwrap().is_some());
}

#[test]
fn targeted_clears_only_drop_snapshots_with_affected_facts() {
    let dir = tempfile::tempdir().unwrap();
    let sync = new_sync(&dir);
    let mut first = Client::connect(&sync, "one", "profile-a");
    let mut second = Client::connect(&sync, "two", "profile-b");
    first.pair();
    second.pair();
    let sid = first.ready["sourceId"].as_str().unwrap();
    let midnight = local("2026-06-04 00:00:00");
    let other = local("2026-06-05 12:00:00");
    let later = local("2026-06-06 12:00:00");
    assert_eq!(
        first.batch(json!([
            fact(1, "example.org", midnight - 1000, midnight + 1000),
            fact(2, "example.org", later, later + 1000)
        ]))["ackedThrough"],
        2
    );
    assert_eq!(second.batch(json!([fact(1, "example.net", other, other + 1000)]))["ackedThrough"], 1);
    let dates = ["2026-06-03", "2026-06-04", "2026-06-05", "2026-06-06"];
    let present = |date: &str, kind: &str| sync.get_report_snapshot(date, kind).unwrap().is_some();
    let days = || dates.map(|date| present(date, "day"));
    for date in dates {
        seed_snapshot(&sync, date, "day");
    }
    seed_snapshot(&sync, "2026-06-01", "week");
    seed_snapshot(&sync, "2026-06-01", "month");
    sync.clear_range(other, other + 1000, Some(sid)).unwrap();
    assert_eq!(days(), [true; 4]);
    assert!(present("2026-06-01", "month"));

    sync.clear_range(midnight, midnight + 1000, None).unwrap();
    assert_eq!(days(), [true, false, true, true]);
    assert!(!present("2026-06-01", "week"));
    assert!(!present("2026-06-01", "month"));

    sync.clear(Some(sid)).unwrap();
    assert_eq!(days(), [false, false, true, false]);
    sync.clear(None).unwrap();
    assert_eq!(days(), [false; 4]);
}

#[test]
fn old_source_paths_resolve_to_the_same_ids_in_settings_and_fusion() {
    let dir = tempfile::tempdir().unwrap();
    let sync = new_sync(&dir);
    let path = r"C:\Program Files\WindowsApps\Example.Browser_1.2.3.4_x64__8wekyb3d8bbwe\chrome.exe";
    let stable = r"msix:example.browser_8wekyb3d8bbwe\chrome.exe";
    let hint = BrowserHint {
        bundle_id: Some(path.to_owned()),
        family: Some("chrome".into()),
    };
    let mut client = Client::connect_with_hint(&sync, "one", "profile-a", Some(&hint));
    client.pair();
    let sid = client.ready["sourceId"].as_str().unwrap();
    sync.update_source(sid, None, Some(Some(path.replace("1.2.3.4", "1.2.3.5")))).unwrap();
    let source = &sync.status().unwrap()["sources"][0];
    assert_eq!(source["detectedBundleId"], stable);
    assert_eq!(source["manualBundleId"], stable);
    let (sources, _) = sync.load_fusion_inputs(0, 1_000).unwrap();
    assert_eq!(sources[0].detected_bundle_id.as_deref(), Some(stable));
    assert_eq!(sources[0].manual_bundle_id.as_deref(), Some(stable));
}

#[test]
fn changed_hints_invalidate_only_unmasked_source_periods() {
    let dir = tempfile::tempdir().unwrap();
    let sync = new_sync(&dir);
    let chrome = BrowserHint {
        bundle_id: Some(r"C:\Chrome\chrome.exe".into()),
        family: Some("chrome".into()),
    };
    let edge_only = BrowserHint { bundle_id: None, family: Some("edge".into()) };
    let connect = |hint| Client::connect_with_hint(&sync, "one", "profile-a", Some(hint));
    let mut first = connect(&chrome);
    first.pair();
    let ready = first.ready.clone();
    let sid = ready["sourceId"].as_str().unwrap();
    let start = local("2026-06-03 12:00:00");
    assert_eq!(first.batch(json!([fact(1, "example.org", start, start + 10)]))["ackedThrough"], 1);
    first.close();
    let date = "2026-06-03";
    let present = || sync.get_report_snapshot(date, "day").unwrap().is_some();
    seed_snapshot(&sync, date, "day");
    seed_snapshot(&sync, "2026-06-04", "day");

    let mut same = connect(&chrome);
    same.resume(&ready);
    same.close();
    assert!(present());
    let mut changed = connect(&edge_only);
    changed.resume(&ready);
    changed.close();
    assert!(!present());
    let source = &sync.status().unwrap()["sources"][0];
    assert_eq!(source["detectedBundleId"], Value::Null);
    assert_eq!(source["detectedFamily"], "edge");

    seed_snapshot(&sync, date, "day");
    let mut repaired = connect(&chrome);
    repaired.pair();
    repaired.close();
    assert!(!present());
    assert!(sync.get_report_snapshot("2026-06-04", "day").unwrap().is_some());

    sync.update_source(sid, None, Some(Some("com.google.Chrome".into()))).unwrap();
    seed_snapshot(&sync, date, "day");
    let mut masked = connect(&edge_only);
    masked.resume(&repaired.ready);
    assert!(present());
    sync.update_source(sid, None, Some(None)).unwrap();
    assert!(!present());
}

#[test]
fn late_facts_drop_only_the_report_snapshots_they_touch() {
    let dir = tempfile::tempdir().unwrap();
    let sync = new_sync(&dir);
    let mut client = Client::connect(&sync, "one", "profile-a");
    client.pair();
    let all = [
        ("2026-05-01", "month"),
        ("2026-06-01", "month"),
        ("2026-05-25", "week"),
        ("2026-06-01", "week"),
        ("2026-06-02", "day"),
        ("2026-06-03", "day"),
        ("2026-06-04", "day"),
        ("2026-06-05", "day"),
    ];
    let save = || {
        for (date, kind) in all {
            seed_snapshot(&sync, date, kind);
        }
    };
    let left = || -> Vec<(&str, &str)> {
        all.into_iter()
            .filter(|(date, kind)| sync.get_report_snapshot(date, kind).unwrap().is_some())
            .collect()
    };

    save();
    let noon = fact(1, "example.com", local("2026-06-03 12:00:00"), local("2026-06-03 12:30:00"));
    client.batch(json!([noon]));
    assert_eq!(
        left(),
        [
            ("2026-05-01", "month"),
            ("2026-05-25", "week"),
            ("2026-06-02", "day"),
            ("2026-06-04", "day"),
            ("2026-06-05", "day"),
        ]
    );

    // Neither a replay nor a fully covered record adds time.
    save();
    client.batch(json!([noon]));
    client.batch(json!([fact(2, "example.com", local("2026-06-03 12:10:00"), local("2026-06-03 12:20:00"))]));
    assert_eq!(left(), all);

    client.batch(json!([fact(3, "example.com", local("2026-06-04 23:50:00"), local("2026-06-05 00:10:00"))]));
    assert_eq!(
        left(),
        [
            ("2026-05-01", "month"),
            ("2026-05-25", "week"),
            ("2026-06-02", "day"),
            ("2026-06-03", "day"),
        ]
    );
}

#[test]
fn migrates_v2_database_losslessly() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("browser.db");
    let source_id = "3".repeat(32);
    let stream_id = "4".repeat(32);
    {
        let conn = crate::db::open_side_database(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE browser_meta (
                desktop_id TEXT NOT NULL,
                rules_version INTEGER NOT NULL CHECK (rules_version >= 1),
                paused INTEGER NOT NULL CHECK (paused IN (0, 1))
            );
            CREATE TABLE browser_sources (
                source_id TEXT PRIMARY KEY,
                origin TEXT NOT NULL,
                installation_id TEXT NOT NULL,
                profile_instance_id TEXT NOT NULL,
                last_sync_at INTEGER,
                conflict_ms INTEGER NOT NULL DEFAULT 0,
                detected_bundle_id TEXT,
                detected_family TEXT,
                manual_bundle_id TEXT,
                label TEXT,
                UNIQUE (origin, installation_id, profile_instance_id)
            );
            CREATE TABLE sync_streams (
                source_id TEXT PRIMARY KEY REFERENCES browser_sources(source_id) ON DELETE CASCADE,
                stream_id TEXT UNIQUE NOT NULL,
                token_hash BLOB NOT NULL,
                acked_through INTEGER NOT NULL DEFAULT 0,
                rules_acked_through INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE site_facts (
                source_id TEXT NOT NULL REFERENCES browser_sources(source_id) ON DELETE CASCADE,
                stream_id TEXT NOT NULL,
                seq INTEGER NOT NULL,
                part INTEGER NOT NULL,
                domain TEXT NOT NULL,
                started_at INTEGER NOT NULL,
                ended_at INTEGER NOT NULL CHECK (ended_at > started_at),
                PRIMARY KEY (source_id, stream_id, seq, part)
            );
            CREATE INDEX idx_site_facts_source_start ON site_facts(source_id, started_at);
            CREATE INDEX idx_site_facts_time ON site_facts(started_at, ended_at);
            CREATE TABLE desktop_ignored_domains (
                rule TEXT PRIMARY KEY,
                created_at INTEGER NOT NULL
            );
            CREATE TABLE browser_report_snapshots (
                report_date TEXT NOT NULL,
                report_type TEXT NOT NULL CHECK (report_type IN ('day', 'week', 'month')),
                generated_at_ms INTEGER NOT NULL,
                snapshot_json TEXT NOT NULL,
                PRIMARY KEY (report_date, report_type)
            );",
        )
        .unwrap();
        conn.execute("INSERT INTO browser_meta VALUES ('desktop02', 2, 0)", [])
            .unwrap();
        conn.execute(
            "INSERT INTO browser_sources VALUES (?1, ?2, 'inst', 'prof', 500, 0, 'com.google.Chrome', 'chrome', NULL, 'Work')",
            rusqlite::params![source_id, ORIGIN],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO site_facts VALUES (?1, ?2, 1, 0, 'example.com', 100, 200)",
            rusqlite::params![source_id, stream_id],
        )
        .unwrap();
        conn.pragma_update(None, "application_id", 0x534E4252i64)
            .unwrap();
        conn.pragma_update(None, "user_version", 2i64).unwrap();
    }

    let sync = new_sync(&dir);
    let ro = crate::db::open_read_only(&db_path).unwrap();
    let ver: i64 = ro
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .unwrap();
    assert_eq!(ver, 4);
    assert_eq!(
        facts(&dir, &json!(source_id)),
        vec![("example.com".to_owned(), 100, 200)]
    );
    assert!(sync
        .site_icons(&["example.com".to_owned()])
        .unwrap()
        .is_empty());
}

#[test]
fn icons_protocol_validates_pngs_serves_data_urls_and_prunes_orphans() {
    let dir = tempfile::tempdir().unwrap();
    let sync = new_sync(&dir);
    let mut client = Client::connect(&sync, "one", "profile-a");
    client.pair();
    let sid = client.ready["sourceId"].as_str().unwrap().to_owned();

    assert_eq!(
        client.batch(json!([
            fact(1, "example.com", 100, 200),
            fact(2, "example.org", 300, 400),
        ]))["ackedThrough"],
        2
    );

    let png32 = base64::engine::general_purpose::STANDARD.encode(minimal_png_bytes(32, 32));
    let png16 = base64::engine::general_purpose::STANDARD.encode(minimal_png_bytes(16, 16));
    let png_too_wide = base64::engine::general_purpose::STANDARD.encode(minimal_png_bytes(129, 32));
    let png_zero = base64::engine::general_purpose::STANDARD.encode(minimal_png_bytes(0, 32));
    let not_png = base64::engine::general_purpose::STANDARD.encode(vec![0u8; 64]);

    // Reject invalid payloads atomically.
    for bad in [
        json!({"type":"icons","icons":[]}),
        json!({"type":"icons","icons":[{"domain":"sub.example.com","pngBase64":png32}]}),
        json!({"type":"icons","icons":[{"domain":"example.com","pngBase64":"!!!bad!!!"}]}),
        json!({"type":"icons","icons":[{"domain":"example.com","pngBase64":not_png}]}),
        json!({"type":"icons","icons":[{"domain":"example.com","pngBase64":png_too_wide}]}),
        json!({"type":"icons","icons":[{"domain":"example.com","pngBase64":png_zero}]}),
        json!({"type":"icons","icons":[{"domain":"example.com","pngBase64":png32,"extra":1}]}),
        json!({"type":"icons","icons":(0..9).map(|_| json!({"domain":"example.com","pngBase64":png32})).collect::<Vec<_>>()}),
    ] {
        assert_eq!(client.request(bad)["code"], "invalid_message");
    }

    // Valid icons upsert succeeds and returns state.
    let ok = client.request(json!({
        "type": "icons",
        "icons": [
            { "domain": "example.com", "pngBase64": png32 },
            { "domain": "example.org", "pngBase64": png16 },
        ]
    }));
    assert_eq!(ok["type"], "state", "{ok}");

    let map = sync
        .site_icons(&[
            "example.com".to_owned(),
            "example.org".to_owned(),
            "missing.net".to_owned(),
        ])
        .unwrap();
    assert_eq!(map.len(), 2);
    assert_eq!(map["example.com"], format!("data:image/png;base64,{png32}"));
    assert_eq!(map["example.org"], format!("data:image/png;base64,{png16}"));

    // clear_range deleting example.org prunes example.org's icon while keeping example.com's icon.
    sync.clear_range(250, 450, Some(&sid)).unwrap();
    let after_range = sync
        .site_icons(&["example.com".to_owned(), "example.org".to_owned()])
        .unwrap();
    assert_eq!(after_range.len(), 1);
    assert!(after_range.contains_key("example.com"));
    assert!(!after_range.contains_key("example.org"));

    // clear(Some(sid)) prunes remaining orphan icon too.
    sync.clear(Some(&sid)).unwrap();
    let after_clear = sync.site_icons(&["example.com".to_owned()]).unwrap();
    assert!(after_clear.is_empty());
}

// Cross-language connector integration uses a fresh temporary encrypted store.
// The control messages are compiled exclusively into the unit-test executable.
#[test]
#[ignore]
fn connector_stdio() {
    use std::io::{BufRead, Write};

    let dir = tempfile::tempdir().unwrap();
    let sync = new_sync(&dir);
    for line in std::io::stdin().lock().lines() {
        let line = line.unwrap();
        let request: Value = serde_json::from_str(&line).unwrap();
        let response = match request["type"].as_str() {
            Some("testApprove") => {
                let pending = sync.status().unwrap()["pending"]
                    .as_array()
                    .unwrap()
                    .clone();
                assert_eq!(pending.len(), 1);
                sync.decide(pending[0]["connectionId"].as_str().unwrap(), true)
                    .unwrap();
                json!({"type":"testApproved"})
            }
            Some("testStatus") => sync.status().unwrap(),
            Some("testClearRange") => json!(sync.clear_range(
                request["from"].as_i64().unwrap(),
                request["to"].as_i64().unwrap(),
                None,
            ).unwrap()),
            Some("testExportRange") => json!({
                "records": sync.export_records(request["from"].as_i64(), request["to"].as_i64(), None).unwrap().1
            }),
            Some("testPaused") => {
                sync.paused
                    .store(request["value"].as_bool().unwrap(), Ordering::SeqCst);
                json!({"type":"testPaused"})
            }
            Some("testDrop") => {
                sync.disconnected("connector");
                json!({"type":"testDropped"})
            }
            _ => sync.handle("connector", ORIGIN, request),
        };
        println!("SYNC:{response}");
        std::io::stdout().flush().unwrap();
    }
}
