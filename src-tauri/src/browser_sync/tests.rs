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
        let hello = sync.handle(
            client_id,
            ORIGIN,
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
        "observedAt":now+10000, "activity":{"domain":"example.com", "startedAt":now+5000}}));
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
    assert_eq!(
        second.resume_request(&ready, ready["token"].clone())["code"],
        "source_busy"
    );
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
        "SELECT count(*) FROM sqlite_schema WHERE name IN ('browser_sources','site_facts','sync_streams','browser_meta')", [], |row| row.get(0),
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
