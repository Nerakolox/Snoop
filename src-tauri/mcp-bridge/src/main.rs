use serde_json::{json, Value};
use std::{
    env,
    io::{self, BufRead, Read, Write},
    time::Duration,
};

const DEFAULT: &str = "http://127.0.0.1:47821/mcp";
const OFFLINE: &str = "Cannot reach Snoop. Start Snoop, enable MCP and check the configured port.";
fn endpoint() -> Result<String, &'static str> {
    let args: Vec<_> = env::args().skip(1).collect();
    let url = match &args[..] {
        [] => DEFAULT,
        [flag, url] if flag == "--url" => url,
        _ => return Err("Usage: snoop-mcp [--url http://127.0.0.1:47821/mcp]"),
    };
    let port = url
        .strip_prefix("http://127.0.0.1:")
        .and_then(|s| s.strip_suffix("/mcp"))
        .and_then(|s| s.parse::<u16>().ok());
    if !port.is_some_and(|p| p != 0 && format!("http://127.0.0.1:{p}/mcp") == url) {
        return Err("Only the local Snoop MCP endpoint is allowed.");
    }
    Ok(url.to_string())
}
struct Bridge {
    agent: ureq::Agent,
    url: String,
    auth: String,
    legacy: Option<String>,
}
impl Bridge {
    fn new() -> Result<Self, &'static str> {
        let token = env::var("SNOOP_MCP_TOKEN")
            .ok()
            .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_graphic()))
            .ok_or("Set SNOOP_MCP_TOKEN to your client token.")?;
        let config = ureq::Agent::config_builder()
            .proxy(None)
            .max_redirects(0)
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(22)))
            .build();
        Ok(Self {
            agent: config.into(),
            url: endpoint()?,
            auth: format!("Bearer {token}"),
            legacy: None,
        })
    }
    fn forward(&mut self, v: &Value) -> Result<Option<Value>, &'static str> {
        let method = v["method"].as_str().ok_or("Expected a JSON-RPC method.")?;
        let p = &v["params"];
        let mut req = self
            .agent
            .post(&self.url)
            .header("Authorization", &self.auth)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream")
            .header("Mcp-Method", method);
        let name = match method {
            "resources/read" => p["uri"].as_str(),
            "tools/call" | "prompts/get" => p["name"].as_str(),
            _ => None,
        };
        if let Some(name) = name {
            req = req.header("Mcp-Name", name)
        }
        let version = p["_meta"]["io.modelcontextprotocol/protocolVersion"]
            .as_str()
            .or(self.legacy.as_deref());
        if let Some(ver) = version {
            req = req.header("Mcp-Protocol-Version", ver)
        }
        let mut reply = req.send(v.to_string().as_bytes()).map_err(|_| OFFLINE)?;
        match reply.status().as_u16() {
            202 | 204 => return Ok(None),
            401 => {
                return Err(
                    "Snoop denied authentication. Check SNOOP_MCP_TOKEN, expiry and client status.",
                )
            }
            403 => return Err("Snoop denied the request. Check permissions and allowed hosts."),
            429 => return Err("Snoop rate limit reached. Retry later."),
            200 | 400 => {}
            _ => return Err("Snoop rejected this MCP request."),
        }
        let body = reply
            .body_mut()
            .with_config()
            .limit(2 * 1024 * 1024)
            .read_to_vec()
            .map_err(|_| "Cannot read the Snoop response.")?;
        let frame: Value =
            serde_json::from_slice(&body).map_err(|_| "Snoop returned invalid JSON.")?;
        if frame["jsonrpc"] != "2.0"
            || frame["id"] != v["id"]
            || (!frame["result"].is_object() && !frame["error"].is_object())
        {
            return Err("Unexpected Snoop response.");
        }
        if method == "initialize" {
            self.legacy = frame["result"]["protocolVersion"]
                .as_str()
                .map(str::to_owned)
        }
        Ok(Some(frame))
    }
}
fn error(id: &Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}
fn main() -> io::Result<()> {
    let mut bridge = Bridge::new();
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    loop {
        let mut line = Vec::new();
        let n = input.by_ref().take(65538).read_until(b'\n', &mut line)?;
        if n == 0 {
            break;
        }
        if n > 65537 {
            eprintln!("MCP frame exceeds 64 KiB");
            break;
        }
        let frame = match serde_json::from_slice::<Value>(&line) {
            Err(_) => error(&Value::Null, -32700, "Invalid JSON"),
            Ok(v) if v["jsonrpc"] != "2.0" || !v["method"].is_string() => {
                error(&v["id"], -32600, "Invalid request")
            }
            Ok(v) => match bridge.as_mut().map_err(|s| *s).and_then(|b| b.forward(&v)) {
                Ok(Some(frame)) if v.get("id").is_some() => frame,
                Err(msg) if v.get("id").is_some() => error(&v["id"], -32000, msg),
                Err(msg) => {
                    eprintln!("{msg}");
                    continue;
                }
                _ => continue,
            },
        };
        writeln!(output, "{frame}")?;
        output.flush()?;
    }
    Ok(())
}
