//! OpenAI v1 兼容的 chat completions 客户端（Task 1）。
//!
//! 只用 `/chat/completions` 一个端点，协议保持最简，不引入任何 AI SDK。
//! 只依赖项目已有的 `reqwest`(rustls) + `serde_json`。
//!
//! 错误分类是这一层最重要的产物：上层（信封层 / 设置页）需要据此决定
//! 是「静默降级到本地模板」还是「明确提示用户哪里配错了」。分类粒度与
//! 规范一一对应：未配置 / 网络失败 / 认证失败 / 限流 / 余额不足 / 模型不存在 / 其他。

use serde::Serialize;
use std::time::Duration;

use crate::http_client;

/// 默认服务地址（OpenAI v1）。用户可换成自建/DeepSeek 等兼容端点。
pub const DEFAULT_BASE_URL: &str = "https://api.openai.com/v1";
/// 请求超时（秒）。网络失败（含超时）会触发一次重试。
pub const TIMEOUT_SECS: u64 = 30;
/// 单次重试的固定退避（毫秒）。只对网络错误和暂时性 5xx 重试。
const RETRY_BACKOFF_MS: u64 = 800;
const MAX_RESPONSE_BODY_BYTES: usize = 2 * 1024 * 1024;
const MAX_ERROR_BODY_BYTES: usize = 16 * 1024;

/// 发起一次调用所需的运行期配置（不含 tier，那是信封层的概念）。
#[derive(Clone, Debug)]
pub struct AiServiceConfig {
    pub base_url: String,
    pub api_key: String,
    pub model: String,
}

impl AiServiceConfig {
    /// 「已配置」= 有 key 且有 model。base_url 缺省走默认值。
    pub fn is_configured(&self) -> bool {
        !self.api_key.trim().is_empty() && !self.model.trim().is_empty()
    }

    fn endpoint(&self) -> String {
        let base = if self.base_url.trim().is_empty() {
            DEFAULT_BASE_URL
        } else {
            self.base_url.trim()
        };
        format!("{}/chat/completions", base.trim_end_matches('/'))
    }
}

/// 一条 chat 消息。信封层负责把裁剪后的 payload 装进 messages。
#[derive(Clone, Debug, Serialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

/// 成功响应里上层关心的部分：正文 + token 用量（审计日志要用）。
#[derive(Clone, Debug)]
pub struct ChatResponse {
    pub content: String,
    pub prompt_tokens: Option<u64>,
    pub completion_tokens: Option<u64>,
    pub total_tokens: Option<u64>,
}

/// 错误分类。`kind` 用 snake_case 序列化，前端据此分支（降级 or 提示）。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AiErrorKind {
    NotConfigured,
    Network,
    Auth,
    RateLimit,
    InsufficientBalance,
    ModelNotFound,
    Other,
}

/// 对外返回的错误：分类 + 面向用户的详情文案。
#[derive(Clone, Debug, Serialize)]
pub struct AiFailure {
    pub kind: AiErrorKind,
    pub message: String,
}

impl AiFailure {
    fn new(kind: AiErrorKind, message: impl Into<String>) -> Self {
        AiFailure { kind, message: message.into() }
    }
}

impl AiErrorKind {
    /// snake_case 稳定标识，审计日志 / 前端分支共用。
    pub fn as_str(self) -> &'static str {
        match self {
            AiErrorKind::NotConfigured => "not_configured",
            AiErrorKind::Network => "network",
            AiErrorKind::Auth => "auth",
            AiErrorKind::RateLimit => "rate_limit",
            AiErrorKind::InsufficientBalance => "insufficient_balance",
            AiErrorKind::ModelNotFound => "model_not_found",
            AiErrorKind::Other => "other",
        }
    }
}

pub type AiResult<T> = Result<T, AiFailure>;

/// 把 HTTP 状态码 + 响应体文本归到某一类错误。
///
/// 判定顺序很重要：先看状态码做粗分类，再扫 body 里供应商特有的措辞做细分类。
/// 不同供应商的余额/模型错误码五花八门（402 / 404 / 400 + 特定文案），
/// 所以 body 关键词兜底是必须的，不能只靠状态码。
fn classify_http(status: u16, body: &str, retried: bool) -> AiFailure {
    let b = body.to_lowercase();
    match status {
        401 | 403 => AiFailure::new(AiErrorKind::Auth, format!("认证失败（HTTP {status}）：请检查 API Key 是否正确")),
        404 => AiFailure::new(
            AiErrorKind::ModelNotFound,
            format!("模型不存在（HTTP {status}）：请检查 model 名称，或服务地址是否为 OpenAI 兼容端点"),
        ),
        429 => {
            if b.contains("insufficient") || b.contains("quota") || b.contains("balance") {
                AiFailure::new(AiErrorKind::InsufficientBalance, "额度/余额不足：请到服务商处充值或更换 Key")
            } else {
                AiFailure::new(AiErrorKind::RateLimit, "触发限流（HTTP 429）：请求过于频繁，请稍后再试")
            }
        }
        // 有些供应商用 402 Payment Required 或 400 + 文案表达余额不足
        402 => AiFailure::new(AiErrorKind::InsufficientBalance, "余额不足：请到服务商处充值"),
        // 400 也可能是「模型不存在」，扫文案兜底
        400 if b.contains("model") && (b.contains("not found") || b.contains("not exist") || b.contains("does not exist")) => {
            AiFailure::new(AiErrorKind::ModelNotFound, "模型不存在：请检查 model 名称")
        }
        400 if b.contains("insufficient") || b.contains("quota") || b.contains("balance") || b.contains("billing") => {
            AiFailure::new(AiErrorKind::InsufficientBalance, "额度/余额不足：请到服务商处充值或更换 Key")
        }
        status if retried && is_transient_http(status) => AiFailure::new(
            AiErrorKind::Other,
            format!("服务端错误（HTTP {status}），已自动重试仍失败"),
        ),
        500..=599 => AiFailure::new(AiErrorKind::Other, format!("服务端错误（HTTP {status}）")),
        _ => AiFailure::new(AiErrorKind::Other, format!("请求失败（HTTP {status}）：{}", body)),
    }
}

fn is_transient_http(status: u16) -> bool {
    matches!(status, 500 | 502 | 503 | 504)
}

fn network_failure(error: reqwest::Error) -> AiFailure {
    let msg = if error.is_timeout() {
        "请求超时：请检查网络或服务端响应速度".to_string()
    } else {
        format!("网络请求失败：{error}")
    };
    AiFailure::new(AiErrorKind::Network, msg)
}

/// 流式读取响应体，返回正文和是否截断。即使服务端没有声明长度也应用上限。
async fn read_body(mut resp: reqwest::Response, limit: usize) -> reqwest::Result<(String, bool)> {
    let mut body = Vec::new();
    let mut truncated = false;
    while let Some(chunk) = resp.chunk().await? {
        let remaining = limit - body.len();
        if chunk.len() > remaining {
            body.extend_from_slice(&chunk[..remaining]);
            truncated = true;
            break;
        }
        body.extend_from_slice(&chunk);
    }
    Ok((String::from_utf8_lossy(&body).into_owned(), truncated))
}

async fn send_chat(
    cfg: &AiServiceConfig,
    body: &serde_json::Value,
    retry_on_transient_failure: bool,
) -> AiResult<String> {
    let client = if retry_on_transient_failure {
        http_client::client().cloned()
    } else {
        // 年报只提交一次，包括服务端要求重发 POST 的重定向。
        reqwest::Client::builder()
            .retry(reqwest::retry::never())
            .redirect(reqwest::redirect::Policy::none())
            .build()
    }
    .map_err(|e| AiFailure::new(AiErrorKind::Network, format!("构造 HTTP 客户端失败：{e}")))?;
    let endpoint = cfg.endpoint();
    let mut can_retry = retry_on_transient_failure;
    loop {
        let response = client
            .post(&endpoint)
            .timeout(Duration::from_secs(TIMEOUT_SECS))
            .bearer_auth(&cfg.api_key)
            .json(body)
            .send()
            .await;

        match response {
            Ok(resp) if can_retry && is_transient_http(resp.status().as_u16()) => {}
            Ok(resp) if !resp.status().is_success() => {
                let status = resp.status().as_u16();
                let (mut text, truncated) = read_body(resp, MAX_ERROR_BODY_BYTES)
                    .await
                    .unwrap_or_default();
                if truncated {
                    text.push('…');
                }
                return Err(classify_http(status, &text, retry_on_transient_failure && !can_retry));
            }
            Ok(resp) => match read_body(resp, MAX_RESPONSE_BODY_BYTES).await {
                Ok((text, false)) => return Ok(text),
                Ok((_, true)) => {
                    return Err(AiFailure::new(AiErrorKind::Other, "服务端响应正文超过大小上限"));
                }
                Err(error) if !can_retry => return Err(network_failure(error)),
                Err(_) => {}
            },
            Err(error) if !can_retry => return Err(network_failure(error)),
            Err(_) => {}
        }

        can_retry = false;
        tokio::time::sleep(Duration::from_millis(RETRY_BACKOFF_MS)).await;
    }
}

/// 发一次 chat 请求（含一次重试）。返回内容 + token 用量。
///
/// `messages` 是**已经裁剪到位的**最终消息；本层不再做任何数据加工，
/// 只负责协议与错误分类。
pub async fn chat_completion(
    cfg: &AiServiceConfig,
    messages: &[ChatMessage],
    json_mode: bool,
) -> AiResult<ChatResponse> {
    complete_chat(cfg, messages, json_mode, true).await
}

pub(crate) async fn chat_completion_once(
    cfg: &AiServiceConfig,
    messages: &[ChatMessage],
    json_mode: bool,
) -> AiResult<ChatResponse> {
    complete_chat(cfg, messages, json_mode, false).await
}

async fn complete_chat(
    cfg: &AiServiceConfig,
    messages: &[ChatMessage],
    json_mode: bool,
    retry_on_transient_failure: bool,
) -> AiResult<ChatResponse> {
    if !cfg.is_configured() {
        return Err(AiFailure::new(
            AiErrorKind::NotConfigured,
            "尚未配置 API：请先在设置里填写 API Key 与模型",
        ));
    }

    let mut body = serde_json::json!({
        "model": cfg.model,
        "messages": messages,
    });
    if json_mode {
        // JSON 模式：要求结构化输出，后续结构化功能依赖它。
        body["response_format"] = serde_json::json!({ "type": "json_object" });
    }

    let text = send_chat(cfg, &body, retry_on_transient_failure).await?;
    let parsed: serde_json::Value = serde_json::from_str(&text)
        .map_err(|e| AiFailure::new(AiErrorKind::Other, format!("响应不是合法 JSON：{e}")))?;

    let mut content = parsed
        .pointer("/choices/0/message/content")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    if content.is_empty() {
        // 兼容某些供应商把结果放在 choices[0].text 的写法
        let alt = parsed
            .pointer("/choices/0/text")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if alt.is_empty() {
            return Err(AiFailure::new(AiErrorKind::Other, "响应里没有可用的正文（choices[0].message.content 为空）"));
        }
        content = alt.to_string();
    }

    let usage = &parsed["usage"];
    let get_u64 = |key: &str| usage.get(key).and_then(|v| v.as_u64());

    Ok(ChatResponse {
        content,
        prompt_tokens: get_u64("prompt_tokens"),
        completion_tokens: get_u64("completion_tokens"),
        total_tokens: get_u64("total_tokens"),
    })
}

/// 「测试连接」：用最小请求验证配置，失败时返回具体原因。
///
/// 用 `max_tokens: 1` 把开销压到最小。成功只代表「配置能通」，
/// 不代表一定能处理长输入——那是后续功能自己的事。
pub async fn test_connection(cfg: &AiServiceConfig) -> AiResult<()> {
    if !cfg.is_configured() {
        return Err(AiFailure::new(
            AiErrorKind::NotConfigured,
            "尚未配置 API：请先填写 API Key 与模型",
        ));
    }

    let messages = [ChatMessage {
        role: "user".to_string(),
        content: "ping".to_string(),
    }];

    // 测试连接走最小请求体：messages + max_tokens 压小，不走 JSON 模式。
    let body = serde_json::json!({
        "model": cfg.model,
        "messages": messages,
        "max_tokens": 1,
    });

    send_chat(cfg, &body, true).await.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{self, BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::thread::{self, JoinHandle};
    use std::time::Instant;

    fn response(status: &str, body: &str) -> String {
        format!(
            "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        )
    }

    fn mock_server(responses: Vec<String>) -> (AiServiceConfig, JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let worker = thread::spawn(move || {
            for reply in responses {
                let deadline = Instant::now() + Duration::from_secs(5);
                let mut stream = loop {
                    match listener.accept() {
                        Ok((stream, _)) => break stream,
                        Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                            assert!(Instant::now() < deadline, "未收到预期 HTTP 请求");
                            thread::sleep(Duration::from_millis(10));
                        }
                        Err(error) => panic!("{error}"),
                    }
                };
                stream.set_nonblocking(false).unwrap();
                stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                let mut request = BufReader::new(&stream);
                let mut content_length = 0;
                loop {
                    let mut header = String::new();
                    assert!(request.read_line(&mut header).unwrap() > 0);
                    if header == "\r\n" {
                        break;
                    }
                    if let Some((name, value)) = header.split_once(':') {
                        if name.eq_ignore_ascii_case("content-length") {
                            content_length = value.trim().parse().unwrap();
                        }
                    }
                }
                io::copy(&mut request.take(content_length), &mut io::sink()).unwrap();
                stream.write_all(reply.as_bytes()).unwrap();
            }
        });
        let cfg = AiServiceConfig {
            base_url: format!("http://{address}"),
            api_key: "test-key".to_owned(),
            model: "test-model".to_owned(),
        };
        (cfg, worker)
    }

    #[test]
    fn retries_temporary_server_error_and_reads_second_response() {
        let (cfg, worker) = mock_server(vec![
            response("503 Service Unavailable", ""),
            response("200 OK", r#"{"choices":[{"message":{"content":"ok"}}]}"#),
        ]);
        let chat = tauri::async_runtime::block_on(chat_completion(&cfg, &[], false)).unwrap();
        worker.join().unwrap();
        assert_eq!(chat.content, "ok");
    }

    #[test]
    fn stops_after_one_server_error_retry() {
        let (cfg, worker) = mock_server(vec![
            response("502 Bad Gateway", ""),
            response("504 Gateway Timeout", ""),
        ]);
        let error = tauri::async_runtime::block_on(test_connection(&cfg)).unwrap_err();
        worker.join().unwrap();
        assert_eq!(error.kind, AiErrorKind::Other);
        assert!(error.message.contains("504"));
    }

    #[test]
    fn one_shot_completion_does_not_retry_or_follow_redirect() {
        let redirect = "HTTP/1.1 307 Temporary Redirect\r\nLocation: /duplicate\r\n\
                        Connection: close\r\nContent-Length: 0\r\n\r\n";
        for (reply, status) in [
            (response("503 Service Unavailable", ""), "503"),
            (redirect.to_owned(), "307"),
        ] {
            let (cfg, worker) = mock_server(vec![reply]);
            let error = tauri::async_runtime::block_on(chat_completion_once(&cfg, &[], true))
                .unwrap_err();
            worker.join().unwrap();
            assert_eq!(error.kind, AiErrorKind::Other);
            assert!(error.message.contains(status), "{}", error.message);
            assert!(!error.message.contains("重试"));
        }
    }

    #[test]
    fn limits_chunked_body_without_content_length() {
        let (cfg, worker) = mock_server(vec![String::from(
            "HTTP/1.1 200 OK\r\nConnection: close\r\nTransfer-Encoding: chunked\r\n\r\n\
             3\r\nabc\r\n4\r\ndefg\r\n0\r\n\r\n",
        )]);
        let body = tauri::async_runtime::block_on(async {
            let resp = http_client::client()
                .unwrap()
                .get(cfg.endpoint())
                .timeout(Duration::from_secs(5))
                .send()
                .await
                .unwrap();
            assert!(resp.content_length().is_none());
            read_body(resp, 5).await.unwrap()
        });
        worker.join().unwrap();
        assert_eq!(body, ("abcde".to_owned(), true));
    }
}
