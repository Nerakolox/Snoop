use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    process::{Command, Stdio},
    thread,
};
const TOKEN: &str = "snoop_mc_test_local";
fn run(url: &str, frames: &[Value]) -> Vec<Value> {
    let mut child = Command::new(env!("CARGO_BIN_EXE_snoop-mcp"))
        .args(["--url", url])
        .env("SNOOP_MCP_TOKEN", TOKEN)
        .env("HTTP_PROXY", "http://127.0.0.1:1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    for frame in frames {
        writeln!(stdin, "{frame}").unwrap()
    }
    drop(stdin);
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success());
    for b in [&out.stdout, &out.stderr] {
        assert!(!String::from_utf8_lossy(b).contains(TOKEN))
    }
    String::from_utf8(out.stdout)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}
fn ping() -> Value {
    json!({"id":42,"jsonrpc":"2.0","method":"ping"})
}
#[test]
fn forward_notifications_auth_and_clean_stdout() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/mcp", listener.local_addr().unwrap());
    let server = thread::spawn(move || {
        for (method, status, body) in [
            ("ping", "200 OK", r#"{"jsonrpc":"2.0","id":42,"result":{}}"#),
            ("notifications/initialized", "202 Accepted", ""),
            ("ping", "401 Unauthorized", ""),
        ] {
            let (mut socket, _) = listener.accept().unwrap();
            let mut input = BufReader::new(&socket);
            let mut headers = String::new();
            while !headers.ends_with("\r\n\r\n") {
                assert_ne!(input.read_line(&mut headers).unwrap(), 0)
            }
            assert!(headers.starts_with("POST /mcp HTTP/1.1"));
            let h = headers.to_ascii_lowercase();
            assert!(h.contains(&format!("authorization: bearer {TOKEN}")));
            assert!(h.contains(&format!("mcp-method: {method}")));
            let n = h
                .lines()
                .find_map(|s| s.strip_prefix("content-length: "))
                .unwrap()
                .parse()
                .unwrap();
            let mut bytes = vec![0; n];
            input.read_exact(&mut bytes).unwrap();
            assert_eq!(
                serde_json::from_slice::<Value>(&bytes).unwrap()["method"],
                method
            );
            write!(
                socket,
                "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
        }
    });
    let frames = run(
        &url,
        &[
            ping(),
            json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
            ping(),
        ],
    );
    assert_eq!(frames.len(), 2);
    assert_eq!(frames[0], json!({"jsonrpc":"2.0","id":42,"result":{}}));
    assert!(frames[1]["error"]["message"]
        .as_str()
        .unwrap()
        .contains("authentication"));
    server.join().unwrap();
}
#[test]
fn offline_and_disallowed_destinations_are_protocol_errors() {
    let local = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/mcp", local.local_addr().unwrap());
    drop(local);
    for (dest, reason) in [
        (url.as_str(), "Start Snoop"),
        ("http://example.org:80/mcp", "Only the local"),
        ("http://127.0.0.1:80/mcp?token=x", "Only the local"),
    ] {
        let v = run(dest, &[ping()]);
        assert_eq!(v.len(), 1);
        assert_eq!(v[0]["id"], 42);
        assert!(v[0]["error"]["message"].as_str().unwrap().contains(reason));
    }
}
