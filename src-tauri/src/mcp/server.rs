use super::{catalog::*, config::*, protocol::Handler, Audit, Mcp};
use axum::{
    body::{to_bytes, Body},
    extract::{Request, State},
    http::{HeaderMap, StatusCode as Status},
    response::{IntoResponse, Response},
    routing::post,
    Router,
};
use rmcp::transport::streamable_http_server::{
    session::local::LocalSessionManager, StreamableHttpServerConfig, StreamableHttpService,
};
use serde_json::Value;
use std::{
    sync::Arc,
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;
use tower::ServiceExt;

#[derive(Clone)]
struct Endpoint {
    service: Arc<Mcp>,
    stop: CancellationToken,
}
pub fn router(service: Arc<Mcp>, stop: CancellationToken) -> Router {
    Router::new()
        .route("/mcp", post(handle))
        .with_state(Endpoint { service, stop })
}
fn single<'a>(headers: &'a HeaderMap, key: &str) -> Option<&'a str> {
    let mut values = headers.get_all(key).iter();
    let v = values.next()?.to_str().ok()?;
    values.next().is_none().then_some(v)
}
fn range(args: &Value) -> Option<String> {
    if let (Some(s), Some(e)) = (args["start_ms"].as_i64(), args["end_ms"].as_i64()) {
        return Some(format!("{s} – {e}"));
    }
    let date = |key: &str| args[key].as_str()?.parse::<chrono::NaiveDate>().ok();
    if let Ok((start, end)) = super::reports::period(args) {
        return Some(format!("{start} – {end}"));
    }
    Some(format!(
        "{} – {}",
        date("from_date")?,
        date("to_date_exclusive")?
    ))
}
fn authorize(p: &Policy, req: &Request) -> Result<String, Status> {
    let h = req.headers();
    let host = single(h, "host").ok_or(Status::FORBIDDEN)?;
    let local = format!("127.0.0.1:{}", p.port);
    if !(host == local || (p.remote.enabled && p.remote.allowed_hosts.iter().any(|a| a == host)))
        || h.contains_key("origin")
        || req.uri().query().is_some()
        || req.uri().authority().is_some_and(|a| a.as_str() != host)
    {
        return Err(Status::FORBIDDEN);
    }
    let raw = single(h, "authorization")
        .and_then(|s| s.split_once(' '))
        .and_then(|(scheme, token)| scheme.eq_ignore_ascii_case("Bearer").then_some(token))
        .filter(|s| s.len() == 73 && s.starts_with("snoop_mc_"))
        .ok_or(Status::UNAUTHORIZED)?;
    Ok(digest(raw))
}
async fn handle(State(endpoint): State<Endpoint>, req: Request) -> Response {
    let mut audit = Audit {
        at_ms: crate::time::now_ms(),
        client: "—".into(),
        method: "POST".into(),
        range: None,
        status: 0,
    };
    let request = dispatch(&endpoint, req, &mut audit);
    let result = tokio::select! {
        biased;
        _ = endpoint.stop.cancelled() => Err(Status::SERVICE_UNAVAILABLE),
        res = tokio::time::timeout(Duration::from_secs(20), request) => {
            res.unwrap_or(Err(Status::REQUEST_TIMEOUT))
        }
    };
    let mut response = result.unwrap_or_else(|s| s.into_response());
    response
        .headers_mut()
        .insert("cache-control", "no-store".parse().unwrap());
    if response.status() == Status::UNAUTHORIZED {
        response
            .headers_mut()
            .insert("www-authenticate", "Bearer".parse().unwrap());
    }
    if audit.status == 0 {
        audit.status = response.status().as_u16()
    }
    let mut inner = endpoint.service.lock();
    inner.audit.push_front(audit);
    inner.audit.truncate(100);
    response
}
async fn dispatch(
    endpoint: &Endpoint,
    req: Request,
    audit: &mut Audit,
) -> Result<Response, Status> {
    let service = &endpoint.service;
    let (hash, client, scopes, generation, revision) = {
        let mut s = service.lock();
        let hash = authorize(&s.config.policy, &req)?;
        let (client, scopes) = s
            .config
            .authenticate(&hash, audit.at_ms)
            .ok_or(Status::UNAUTHORIZED)?;
        audit.client = client.name.clone();
        let id = client.id.clone();
        if s.config.policy.remote.enabled {
            let limit = s.config.policy.remote.rate_limit_rpm;
            let recent = s.rates.entry(id.clone()).or_default();
            while recent
                .front()
                .is_some_and(|t| t.elapsed() >= Duration::from_secs(60))
            {
                recent.pop_front();
            }
            if recent.len() >= limit as usize {
                return Err(Status::TOO_MANY_REQUESTS);
            }
            recent.push_back(Instant::now());
        }
        let revision = s
            .config
            .clients
            .iter()
            .find(|c| c.client.id == id)
            .ok_or(Status::UNAUTHORIZED)?
            .revision;
        (hash, id, scopes, s.generation, revision)
    };
    let (mut parts, body) = req.into_parts();
    let host = single(&parts.headers, "host")
        .ok_or(Status::FORBIDDEN)?
        .to_owned();
    parts.headers.remove("authorization");
    let bytes = to_bytes(body, 65536)
        .await
        .map_err(|_| Status::PAYLOAD_TOO_LARGE)?;
    let rpc: Value = serde_json::from_slice(&bytes).unwrap_or_default();
    if rpc["id"].as_str().is_some_and(|id| id.len() > 128) {
        return Err(Status::BAD_REQUEST);
    }
    let method = rpc["method"].as_str().unwrap_or("");
    let params = &rpc["params"];
    let name = params["name"].as_str().unwrap_or("");
    let args = &params["arguments"];
    // Unknown targets go to rmcp for protocol errors. Only record catalog names.
    let known_tool = method == "tools/call" && TOOLS.iter().any(|x| x.0 == name);
    let permitted = match method {
        "tools/call" if known_tool => {
            audit.method = name.into();
            audit.range = range(args);
            allowed(name, &scopes)
                && !(name == REPORT
                    && args["include_narrative"] == true
                    && !scopes.contains(NARRATIVE))
        }
        "resources/read" => {
            audit.method = method.into();
            let uri = params["uri"].as_str().unwrap_or("");
            !RESOURCES.iter().any(|x| x.0 == uri) || resource(uri, &scopes)
        }
        "prompts/get" => {
            audit.method = method.into();
            !PROMPTS.iter().any(|x| x.0 == name) || prompt(name, &scopes)
        }
        "tools/call"
        | "initialize"
        | "notifications/initialized"
        | "ping"
        | "server/discover"
        | "tools/list"
        | "resources/list"
        | "prompts/list" => {
            audit.method = method.into();
            true
        }
        _ => true,
    };
    if !permitted {
        if method == "tools/call" {
            return Ok(
                (Status::FORBIDDEN, "Insufficient permissions for this tool.").into_response(),
            );
        }
        return Err(Status::FORBIDDEN);
    }
    {
        let mut s = service.lock();
        if generation != s.generation || endpoint.stop.is_cancelled() {
            return Err(Status::FORBIDDEN);
        }
        let credential = s
            .config
            .clients
            .iter_mut()
            .find(|c| c.client.id == client)
            .ok_or(Status::UNAUTHORIZED)?;
        if credential.revision != revision {
            return Err(Status::FORBIDDEN);
        }
        let c = &mut credential.client;
        c.last_used_at_ms = Some(audit.at_ms);
        c.request_count = c.request_count.saturating_add(1);
        if known_tool {
            c.last_tool = Some(name.into())
        }
        s.dirty = true;
    }
    let ignored = service.rules();
    let cancel = endpoint.stop.child_token();
    let _guard = cancel.clone().drop_guard();
    let handler = Handler {
        service: service.clone(),
        scopes: scopes.clone(),
        ignored: ignored.clone(),
        generation,
        client: format!("{client}/{revision}"),
        stop: cancel.clone(),
    };
    let config = StreamableHttpServerConfig::default()
        .with_legacy_session_mode(false)
        .with_json_response(true)
        .with_allowed_hosts([host.clone()])
        .with_cancellation_token(cancel);
    let transport: StreamableHttpService<Handler, LocalSessionManager> =
        StreamableHttpService::new(move || Ok(handler.clone()), Default::default(), config);
    let req = Request::from_parts(parts, Body::from(bytes));
    let response = transport
        .oneshot(req)
        .await
        .map_err(|_| Status::INTERNAL_SERVER_ERROR)?;
    let (parts, body) = response.into_parts();
    let data = to_bytes(Body::new(body), 2 * 1024 * 1024)
        .await
        .map_err(|_| Status::PAYLOAD_TOO_LARGE)?;
    if serde_json::from_slice::<Value>(&data)
        .is_ok_and(|v| v.get("error").is_some() || v["result"]["isError"] == true)
    {
        audit.status = 400
    }
    let s = service.lock();
    let (_, current) = s
        .config
        .authenticate(&hash, crate::time::now_ms())
        .ok_or(Status::UNAUTHORIZED)?;
    let policy = &s.config.policy;
    let host_ok = host == format!("127.0.0.1:{}", policy.port)
        || (policy.remote.enabled && policy.remote.allowed_hosts.contains(&host));
    if !host_ok || current != scopes || service.rules() != ignored || endpoint.stop.is_cancelled() {
        return Err(Status::FORBIDDEN);
    }
    Ok(Response::from_parts(parts, Body::from(data)))
}
