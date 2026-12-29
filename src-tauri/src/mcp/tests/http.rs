use super::*;
use reqwest::{Client as Http, RequestBuilder};
use std::net::TcpListener;
const LEGACY: &str = "2025-11-25";
const CURRENT: &str = "2026-07-28";

fn create(m: &Arc<Mcp>, days: Option<u8>) -> String {
    m.apply(Action::Create {
        name: "Local".into(),
        days,
        scopes: all(),
    })
    .unwrap()
    .unwrap()
}
async fn wait_for(f: impl Fn() -> bool) {
    tokio::time::timeout(Duration::from_secs(5), async {
        while !f() {
            tokio::time::sleep(Duration::from_millis(15)).await
        }
    })
    .await
    .unwrap();
}
fn request(port: u16, token: &str, method: &str, params: Value) -> RequestBuilder {
    Http::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap()
        .post(format!("http://127.0.0.1:{port}/mcp"))
        .bearer_auth(token)
        .header("Accept", "application/json, text/event-stream")
        .json(&json!({"jsonrpc":"2.0","id":1,"method":method,"params":params}))
}
async fn rpc(port: u16, token: &str, method: &str, params: Value) -> Value {
    let mut req = request(port, token, method, params);
    if method != "initialize" {
        req = req.header("MCP-Protocol-Version", LEGACY)
    }
    let resp = req.send().await.unwrap();
    let status = resp.status();
    let text = resp.text().await.unwrap();
    assert!(status.is_success(), "{method}: {status} {text}");
    let frame: Value = serde_json::from_str(&text).unwrap();
    assert!(frame.get("result").is_some(), "{method}: {text}");
    frame["result"].clone()
}
fn policy(port: u16) -> Policy {
    Policy {
        enabled: true,
        port,
        global_scopes: all(),
        ..Policy::default()
    }
}
fn configure(m: &Arc<Mcp>, policy: Policy) {
    m.apply(Action::Configure { policy }).unwrap();
}
fn free() -> u16 {
    TcpListener::bind(("127.0.0.1", 0))
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

#[tokio::test]
async fn legacy_modern_discovery_and_live_grants() {
    let (tmp, h, c) = fixture();
    bucket(&c, 0, 1000, "Editor", "editor", 1);
    let m = h.service;
    let port = free();
    configure(&m, policy(port));
    let token = create(&m, Some(30));
    assert!(!m.lock().running);
    assert!(!std::fs::read_to_string(tmp.path().join("mcp.json"))
        .unwrap()
        .contains(&token));
    assert!(Config::load(&tmp.path().join("mcp.json"))
        .unwrap()
        .authenticate(&digest(&token), crate::time::now_ms())
        .is_some());
    m.ready();
    wait_for(|| m.lock().running).await;
    let info = json!({"name":"client","version":"1"});
    let init = rpc(
        port,
        &token,
        "initialize",
        json!({"clientInfo":info,"capabilities":{},"protocolVersion":LEGACY}),
    )
    .await;
    assert_eq!(init["protocolVersion"], LEGACY);
    let notification = request(port, &token, "ping", json!({}))
        .json(&json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
        .send()
        .await
        .unwrap();
    assert_eq!(notification.status(), 202);
    let metadata = json!({"io.modelcontextprotocol/protocolVersion":CURRENT,"io.modelcontextprotocol/clientInfo":info,"io.modelcontextprotocol/clientCapabilities":{}});
    for method in ["server/discover", "tools/list", "tools/call"] {
        let mut params = json!({"_meta":metadata});
        if method == "tools/call" {
            params["name"] = OVERVIEW.into();
            params["arguments"] = args()
        }
        let mut req = request(port, &token, method, params)
            .header("Mcp-Method", method)
            .header("MCP-Protocol-Version", CURRENT);
        if method == "tools/call" {
            req = req.header("Mcp-Name", OVERVIEW)
        }
        let response = req.send().await.unwrap().json::<Value>().await.unwrap();
        assert!(response.get("result").is_some(), "{method}: {response}");
        if method == "tools/call" {
            assert_eq!(
                response["result"]["structuredContent"]["data"]["foreground_ms"],
                1000
            )
        }
    }
    for (method, key, n) in [
        ("tools/list", "tools", 8),
        ("resources/list", "resources", 3),
        ("prompts/list", "prompts", 3),
    ] {
        assert_eq!(
            rpc(port, &token, method, json!({})).await[key]
                .as_array()
                .unwrap()
                .len(),
            n
        )
    }
    for (name, _) in PROMPTS {
        let v = rpc(
            port,
            &token,
            "prompts/get",
            json!({"name":name,"arguments":{"date":"2026-01-01"}}),
        )
        .await;
        assert!(v["messages"][0]["content"]["text"]
            .as_str()
            .unwrap()
            .contains("2026-01-01"))
    }
    for (uri, _) in RESOURCES {
        let v = rpc(port, &token, "resources/read", json!({"uri":uri})).await;
        assert_eq!(v["contents"][0]["uri"], uri)
    }
    let call = json!({"name":OVERVIEW,"arguments":args()});
    assert_eq!(
        rpc(port, &token, "tools/call", call.clone()).await["structuredContent"]["data"]
            ["foreground_ms"],
        1000
    );
    *m.ignored.lock().unwrap() = vec!["Editor".into()];
    assert_eq!(
        rpc(port, &token, "tools/call", call.clone()).await["structuredContent"]["data"]
            ["foreground_ms"],
        0
    );
    let mut p = policy(port);
    p.global_scopes = [TIMELINE.into()].into();
    configure(&m, p);
    assert_eq!(
        rpc(port, &token, "tools/list", json!({})).await["tools"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        rpc(port, &token, "resources/list", json!({})).await["resources"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        request(port, &token, "tools/call", call)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    assert_eq!(
        request(port, &token, "resources/read", json!({"uri":CATEGORIES}))
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    assert_eq!(
        request(port, &token, "prompts/get", json!({"name":"daily-review"}))
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    let id = m.lock().config.clients[0].client.id.clone();
    m.apply(Action::Edit {
        id,
        enabled: true,
        scopes: [APPS.into()].into(),
    })
    .unwrap();
    assert_eq!(
        rpc(port, &token, "tools/list", json!({})).await["tools"],
        json!([])
    );
    m.shutdown();
    wait_for(|| TcpListener::bind(("127.0.0.1", port)).is_ok()).await;
}
#[tokio::test]
async fn unknown_targets_return_protocol_errors() {
    let (_tmp, h, _c) = fixture();
    let m = h.service;
    let port = free();
    configure(&m, policy(port));
    let token = create(&m, Some(30));
    m.ready();
    wait_for(|| m.lock().running).await;

    for (method, name, legacy_code) in [
        ("tools/call", "unknown-tool", -32602),
        ("tools/call", METRICS, -32602),
        ("resources/read", "snoop://unknown", -32002),
        ("prompts/get", "unknown-prompt", -32602),
    ] {
        for version in [LEGACY, CURRENT] {
            let mut params = if method == "resources/read" {
                json!({"uri":name})
            } else {
                json!({"name":name})
            };
            if version == CURRENT {
                params["_meta"] = json!({
                    "io.modelcontextprotocol/protocolVersion":CURRENT,
                    "io.modelcontextprotocol/clientInfo":{"name":"client","version":"1"},
                    "io.modelcontextprotocol/clientCapabilities":{}
                });
            }
            let response = request(port, &token, method, params)
                .header("MCP-Protocol-Version", version)
                .header("Mcp-Method", method)
                .header("Mcp-Name", name)
                .send()
                .await
                .unwrap();
            assert_eq!(response.status(), 200, "{method} {version}");
            let frame = response.json::<Value>().await.unwrap();
            let code = if version == LEGACY {
                legacy_code
            } else {
                -32602
            };
            assert_eq!(frame["jsonrpc"], "2.0");
            assert_eq!(frame["id"], 1);
            assert_eq!(frame["error"]["code"], code, "{method} {version}: {frame}");
            assert!(frame.get("result").is_none());
            assert_eq!(m.lock().audit.front().unwrap().method, method);
        }
    }
    assert!(m.lock().config.clients[0].client.last_tool.is_none());
    m.shutdown();
}

#[tokio::test]
async fn tool_schemas_filters_and_parameter_errors() {
    let (_tmp, h, c) = fixture();
    let first = bucket(&c, 0, 1000, "Editor", "editor", 1);
    c.execute(
        "INSERT INTO key_details(bucket_id,key_code,count) VALUES(?1,'KeyX',1)",
        [first],
    )
    .unwrap();
    reports(&c);
    let app_id = query::id("editor");
    let m = h.service;
    let port = free();
    configure(&m, policy(port));
    let token = create(&m, Some(30));
    let limited = m
        .apply(Action::Create {
            name: "Apps only".into(),
            days: Some(30),
            scopes: [APPS.into()].into(),
        })
        .unwrap()
        .unwrap();
    m.ready();
    wait_for(|| m.lock().running).await;

    let listed = rpc(port, &token, "tools/list", json!({})).await;
    let tools = listed["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 8);
    for (name, _, _) in TOOLS {
        let tool = tools.iter().find(|tool| tool["name"] == name).unwrap();
        let output = &tool["outputSchema"];
        assert_eq!(output["type"], "object", "{name}");
        assert_eq!(output["required"], json!(["data", "meta"]), "{name}");
        assert_eq!(
            output["properties"]["meta"]["properties"]["applied_filters"]["type"], "object",
            "{name}"
        );
        let data = &output["properties"]["data"];
        match name {
            REPORT => {
                assert_eq!(data["oneOf"].as_array().unwrap().len(), 2);
                for field in [
                    &tool["description"],
                    &tool["inputSchema"]["properties"]["period_key"]["description"],
                ] {
                    for format in [
                        "daily: YYYY-MM-DD",
                        "weekly: YYYY-Www",
                        "monthly: YYYY-MM",
                        "annual: YYYY",
                    ] {
                        assert!(field.as_str().unwrap().contains(format), "{field}");
                    }
                }
            }
            OVERVIEW => assert_eq!(data["properties"]["top_apps"]["type"], "array"),
            _ => assert_eq!(data["properties"]["items"]["type"], "array"),
        }

        let mut arguments = args();
        if name == REPORT {
            arguments = json!({"period_type":"daily","period_key":"1970-01-01","timezone":"UTC","include_narrative":true});
        } else if name == SESSIONS {
            arguments["min_duration_sec"] = 0.into();
        }
        let result = rpc(
            port,
            &token,
            "tools/call",
            json!({"name":name,"arguments":arguments}),
        )
        .await;
        let payload = &result["structuredContent"];
        for property in output["required"].as_array().unwrap() {
            assert!(
                payload[property.as_str().unwrap()].is_object(),
                "{name}: {payload}"
            );
        }
        assert_eq!(
            payload["meta"]["schema_version"],
            output["properties"]["meta"]["properties"]["schema_version"]["const"]
        );
    }

    for (name, field, value, expected) in [
        (
            USAGE,
            "limit",
            json!(101),
            "limit must be an integer between 1 and 100",
        ),
        (
            USAGE,
            "timezone",
            json!("Mars/Olympus"),
            "timezone must be a valid IANA time zone",
        ),
        (
            USAGE,
            "end_ms",
            json!(32 * 86400000_i64),
            "date_range may span at most 31 calendar days",
        ),
        (
            USAGE,
            "app_ids",
            json!(vec!["app"; 21]),
            "app_ids must be an array of at most 20",
        ),
        (
            HEAT,
            "key_codes",
            json!(vec!["KeyX"; 21]),
            "key_codes must be an array of at most 20",
        ),
        (
            SITES,
            "domains",
            json!(vec!["example.com"; 21]),
            "domains must be an array of at most 20",
        ),
        (
            REPORT,
            "period_key",
            json!("2026-W99"),
            "period_key must identify a valid period",
        ),
        (USAGE, "cursor", json!("bad cursor"), "Restart the query."),
    ] {
        let mut arguments = if name == REPORT {
            json!({"period_type":"weekly"})
        } else {
            args()
        };
        arguments[field] = value;
        let response = request(
            port,
            &token,
            "tools/call",
            json!({"name":name,"arguments":arguments}),
        )
        .header("MCP-Protocol-Version", LEGACY)
        .send()
        .await
        .unwrap();
        assert_eq!(response.status(), 200);
        let frame = response.json::<Value>().await.unwrap();
        assert_eq!(frame["error"]["code"], -32602, "{frame}");
        assert!(
            frame["error"]["message"]
                .as_str()
                .unwrap()
                .contains(expected),
            "{frame}"
        );
    }

    let mut arguments = args();
    arguments["group_by"] = "day_app".into();
    arguments["app_ids"] = json!([app_id]);
    arguments["categories"] = json!(["uncategorized"]);
    arguments["include_imported"] = true.into();
    arguments["limit"] = 3.into();
    let result = rpc(
        port,
        &limited,
        "tools/call",
        json!({"name":USAGE,"arguments":arguments}),
    )
    .await;
    let content = &result["structuredContent"];
    assert_eq!(content["data"]["items"][0]["app_id"], app_id);
    assert_eq!(
        content["meta"]["applied_filters"],
        json!({
            "ignored_apps_excluded":true,"ignored_domains_excluded":true,"imported_tai_included":true,
            "group_by":"day_app","app_ids":[app_id],"categories":["uncategorized"],"limit":3
        })
    );

    let response = request(
        port,
        &limited,
        "tools/call",
        json!({"name":HEAT,"arguments":args()}),
    )
    .header("MCP-Protocol-Version", LEGACY)
    .send()
    .await
    .unwrap();
    assert_eq!(response.status(), 403);
    assert_eq!(
        response.text().await.unwrap(),
        "Insufficient permissions for this tool."
    );
    m.shutdown();
}

#[tokio::test]
async fn lifecycle_auth_remote_rate_and_revocation() {
    let (_tmp, h, _c) = fixture();
    let m = h.service;
    let busy = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = busy.local_addr().unwrap().port();
    m.ready();
    configure(&m, policy(port));
    wait_for(|| m.lock().error == Some("conflict")).await;
    assert!(!m.lock().running);
    drop(busy);
    configure(&m, policy(port));
    wait_for(|| m.lock().running).await;
    let token = create(&m, Some(30));
    let other = create(&m, Some(90));
    let indefinite = create(&m, None);
    let ping = |t: &str| request(port, t, "ping", json!({}));
    let url = format!("http://127.0.0.1:{port}/mcp");
    let http = Http::builder().no_proxy().build().unwrap();
    for (scheme, credential, status) in [
        ("bearer", token.clone(), 200),
        ("BeArEr", token.clone(), 200),
        ("Basic", token.clone(), 401),
        ("bearer", token.to_ascii_uppercase(), 401),
    ] {
        let response = http
            .post(&url)
            .header("Authorization", format!("{scheme} {credential}"))
            .header("Accept", "application/json, text/event-stream")
            .json(&json!({"jsonrpc":"2.0","id":1,"method":"ping","params":{}}))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), status, "{scheme}");
    }
    assert_eq!(http.post(&url).send().await.unwrap().status(), 401);
    assert_eq!(
        ping(&format!("snoop_mc_{}", "0".repeat(64)))
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
    for (k, v) in [
        ("Host", "example.org"),
        ("Host", "127.0.0.1"),
        ("Origin", "https://example.org"),
    ] {
        assert_eq!(
            ping(&token).header(k, v).send().await.unwrap().status(),
            403
        );
    }
    let id = m.lock().config.clients[0].client.id.clone();
    m.apply(Action::Edit {
        id: id.clone(),
        scopes: all(),
        enabled: false,
    })
    .unwrap();
    assert_eq!(ping(&token).send().await.unwrap().status(), 401);
    m.apply(Action::Edit {
        id: id.clone(),
        scopes: all(),
        enabled: true,
    })
    .unwrap();
    m.lock().config.clients[0].client.expires_at_ms = Some(0);
    assert_eq!(ping(&token).send().await.unwrap().status(), 401);
    let new = m
        .apply(Action::Rotate {
            id: id.clone(),
            days: Some(30),
        })
        .unwrap()
        .unwrap();
    assert_eq!(ping(&token).send().await.unwrap().status(), 401);
    assert_eq!(ping(&new).send().await.unwrap().status(), 200);
    m.apply(Action::Revoke { id }).unwrap();
    assert_eq!(ping(&new).send().await.unwrap().status(), 401);
    assert_eq!(ping(&other).send().await.unwrap().status(), 200);
    let mut p = policy(port);
    p.remote = Remote {
        enabled: true,
        allowed_hosts: vec!["mcp.example.org".into()],
        rate_limit_rpm: 1,
    };
    configure(&m, p.clone());
    assert!(m
        .apply(Action::Create {
            name: "no expiry".into(),
            days: None,
            scopes: all()
        })
        .is_err());
    assert_eq!(ping(&indefinite).send().await.unwrap().status(), 401);
    assert_eq!(
        ping(&other)
            .header("Host", "mcp.example.org")
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    assert_eq!(ping(&other).send().await.unwrap().status(), 429);
    assert_eq!(m.lock().audit.front().unwrap().status, 429);
    assert!(!serde_json::to_string(&m.lock().audit)
        .unwrap()
        .contains(&other));
    let stop = m.lock().cancel.clone();
    let pause = m.pause().await;
    assert!(stop.is_cancelled());
    wait_for(|| TcpListener::bind(("127.0.0.1", port)).is_ok()).await;
    drop(pause);
    wait_for(|| m.lock().running).await;
    p.enabled = false;
    configure(&m, p);
    wait_for(|| TcpListener::bind(("127.0.0.1", port)).is_ok()).await;
    assert!(!m.lock().running);
    m.shutdown()
}

#[tokio::test]
async fn wire_budget_cursor_isolation_and_audit_capacity() {
    let (_tmp, h, c) = fixture();
    for i in 0..125 {
        bucket(&c, i * 100, 100, &"测".repeat(75), &format!("bundle{i}"), 0);
    }
    let m = h.service;
    let port = free();
    configure(&m, policy(port));
    let token = create(&m, Some(90));
    let _other = create(&m, Some(30));
    m.ready();
    wait_for(|| m.lock().running).await;
    let mut arguments = args();
    arguments["limit"] = 100.into();
    let call = |a: &Value| {
        request(
            port,
            &token,
            "tools/call",
            json!({"name":USAGE,"arguments":a}),
        )
        .header("MCP-Protocol-Version", LEGACY)
    };
    let page = call(&arguments)
        .send()
        .await
        .unwrap()
        .bytes()
        .await
        .unwrap();
    assert!(page.len() <= 32 * 1024);
    let frame: Value = serde_json::from_slice(&page).unwrap();
    let structured = &frame["result"]["structuredContent"];
    assert_eq!(structured["meta"]["truncated"], true);
    assert_eq!(
        serde_json::from_str::<Value>(frame["result"]["content"][0]["text"].as_str().unwrap())
            .unwrap(),
        *structured
    );
    arguments["cursor"] = structured["meta"]["next_cursor"].clone();
    let id = m.lock().config.clients[1].client.id.clone();
    m.apply(Action::Rotate { id, days: Some(90) }).unwrap();
    let next = call(&arguments)
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert!(next.get("result").is_some());
    let pause = m.pause().await;
    drop(pause);
    wait_for(|| m.lock().running).await;
    let stale = call(&arguments)
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert!(stale["error"]["message"]
        .as_str()
        .unwrap()
        .contains("Cursor"));
    let req = Http::builder().no_proxy().build().unwrap();
    for _ in 0..102 {
        assert_eq!(
            req.post(format!("http://127.0.0.1:{port}/mcp"))
                .send()
                .await
                .unwrap()
                .status(),
            401
        );
    }
    assert_eq!(m.lock().audit.len(), 100);
    assert!(m.lock().audit.iter().all(|v| v.status == 401));
    m.shutdown();
}

#[tokio::test]
async fn stdio_bridge_to_encrypted_database() {
    // The isolated target avoids the parent test command's Cargo lock.
    let binary = std::env::var_os("SNOOP_TEST_MCP_BRIDGE")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("mcp-bridge");
            let target = root.join("target");
            let built = std::process::Command::new(env!("CARGO"))
                .args(["build", "--quiet", "--locked", "--manifest-path"])
                .arg(root.join("Cargo.toml"))
                .arg("--target-dir")
                .arg(&target)
                .status()
                .unwrap();
            assert!(built.success());
            target
                .join("debug")
                .join(format!("snoop-mcp{}", std::env::consts::EXE_SUFFIX))
        });
    let (_tmp, h, c) = fixture();
    bucket(&c, 0, 2000, "Editor", "example", 1);
    let m = h.service;
    let port = free();
    configure(&m, policy(port));
    let token = create(&m, Some(30));
    m.ready();
    wait_for(|| m.lock().running).await;
    let output = tokio::task::spawn_blocking(move || {
        use std::{process::{Command, Stdio}, io::Write};
        let mut child = Command::new(binary)
            .args(["--url", &format!("http://127.0.0.1:{port}/mcp")])
            .env("SNOOP_MCP_TOKEN", token)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut stdin = child.stdin.take().unwrap();
        for frame in [
            json!({"id":1,"jsonrpc":"2.0","method":"initialize","params":{"clientInfo":{"name":"Test","version":"1"},"capabilities":{},"protocolVersion":LEGACY}}),
            json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
            json!({"id":2,"jsonrpc":"2.0","method":"tools/list","params":{}}),
            json!({"id":3,"jsonrpc":"2.0","method":"tools/call","params":{"name":OVERVIEW,"arguments":args()}}),
        ] {
            writeln!(stdin, "{frame}").unwrap();
        }
        drop(stdin);
        child.wait_with_output().unwrap()
    }).await.unwrap();
    assert!(output.status.success() && output.stderr.is_empty());
    let frames = String::from_utf8(output.stdout)
        .unwrap()
        .lines()
        .map(|s| serde_json::from_str::<Value>(s).unwrap())
        .collect::<Vec<_>>();
    assert_eq!(frames.len(), 3);
    assert_eq!(frames[0]["result"]["protocolVersion"], LEGACY);
    assert_eq!(frames[1]["result"]["tools"].as_array().unwrap().len(), 8);
    assert_eq!(
        frames[2]["result"]["structuredContent"]["data"]["foreground_ms"],
        2000
    );
    m.shutdown();
}
