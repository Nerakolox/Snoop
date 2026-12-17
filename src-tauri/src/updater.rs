//! 应用自更新：latest.json 检查 + 限速下载 + SHA256 校验 + pending 状态持久化。
//!
//! Windows 后台下载到应用数据目录的 `updates/Snoop-Setup.exe`，写入 pending 记录。
//! 手动安装或下次启动时重新验包，用户同意 UAC 后退出，由 NSIS 在安装成功后重启应用。
//!
//! 限速：`RATE_LIMIT_BPS = 1MB/s`，reqwest 流式循环内 sleep 控速。
//! 校验：HTTPS + SHA256，签名验证后续再叠。

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
#[cfg(any(target_os = "windows", test))]
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::fs;
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex;

use crate::http_client;

const UPDATE_BASE_URL: &str = "https://snoop.cn-nb1.rains3.com";
const RATE_LIMIT_BPS: u64 = 1024 * 1024; // 1 MB/s
const PROGRESS_INTERVAL: Duration = Duration::from_millis(150);
const UPDATE_EVENT: &str = "updater://state";
const INSTALLER_NAME: &str = "Snoop-Setup.exe";
const LEGACY_INSTALLER_NAME: &str = "pending.exe";

/// 远端 `latest.json` 的 schema。
///
/// 结构与 Tauri 官方 updater 对齐,按 `target_os-target_arch` 三元组分平台。
/// 支持平台级独立版本号（三平台发版进度不同步时用）,platforms.*.version 优先,
/// 缺失则 fallback 到顶层 version:
/// ```json
/// {
///   "version": "0.1.6",
///   "notes": "...",
///   "platforms": {
///     "windows-x86_64":  { "version": "0.1.6", "url": "...", "sha256": "..." },
///     "darwin-x86_64":   { "version": "0.1.5", "url": "...", "sha256": "..." },
///     "darwin-aarch64":  { "version": "0.1.6", "url": "...", "sha256": "..." }
///   }
/// }
/// ```
#[derive(Debug, Deserialize)]
struct RemoteManifest {
    /// 顶层默认版本号,平台条目缺 version 时用作 fallback。
    version: String,
    #[serde(default)]
    #[allow(dead_code)]
    notes: Option<String>,
    #[serde(default)]
    platforms: std::collections::HashMap<String, PlatformAsset>,
}

#[derive(Debug, Deserialize)]
struct PlatformAsset {
    /// installer 相对 UPDATE_BASE_URL 的路径,或完整 URL 也支持。
    url: String,
    /// installer 的 SHA256(hex,小写);Mac 手动下载分支可选。
    #[serde(default)]
    sha256: Option<String>,
    /// 平台级版本号,优先于顶层 version 使用,缺失时 fallback 到顶层。
    #[serde(default)]
    version: Option<String>,
}

/// 返回当前平台在 manifest.platforms 里的 key。
fn current_platform_key() -> &'static str {
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    { "windows-x86_64" }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    { "darwin-x86_64" }
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    { "darwin-aarch64" }
    #[cfg(not(any(
        all(target_os = "windows", target_arch = "x86_64"),
        all(target_os = "macos", target_arch = "x86_64"),
        all(target_os = "macos", target_arch = "aarch64"),
    )))]
    { "unsupported" }
}

/// 本地 `pending_update.json` 的持久化 schema。
#[derive(Debug, Serialize, Deserialize)]
struct PendingRecord {
    version: String,
    installer_path: PathBuf,
    sha256: String,
}

/// 前端可见的更新状态。用 tag = "status" 与 TS discriminated union 对齐。
///
/// - Windows 走完整 checking → downloading → ready 链路,ready 后可静默安装。
/// - macOS 因为 dmg 无法真静默,只走 checking → manual_download,前端渲染一个
///   「打开下载页」按钮把用户送到雨云 dmg 链接,不下不装。
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum UpdateState {
    Idle,
    Checking,
    UpToDate { current: String },
    Downloading { version: String, done: u64, total: u64 },
    Ready { version: String },
    /// macOS 分支:只提示,不下载。前端点按钮 openUrl 到 url。
    #[allow(dead_code)]
    ManualDownload { version: String, url: String },
    Error { message: String },
}

/// AppHandle 里 manage 的运行时状态。所有对状态的写入都要走 `set_state`
/// 以保证 emit 事件同步到前端。
pub struct UpdaterState {
    inner: Mutex<UpdateState>,
    running: AtomicBool,
}

impl UpdaterState {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(UpdateState::Idle),
            running: AtomicBool::new(false),
        }
    }

    pub async fn snapshot(&self) -> UpdateState {
        self.inner.lock().await.clone()
    }
}

async fn set_state(app: &AppHandle, state: UpdateState) {
    if let Some(s) = app.try_state::<UpdaterState>() {
        *s.inner.lock().await = state.clone();
    }
    let _ = app.emit(UPDATE_EVENT, &state);
}

fn updates_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法获取应用数据目录: {e}"))?;
    let dir = data.join("updates");
    Ok(dir)
}

fn pending_json_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(updates_dir(app)?.join("pending_update.json"))
}

/// 简单的语义化版本比较：仅比 `major.minor.patch` 三段数字，忽略预发布后缀。
/// 用于判断远端是否比本地新。
fn version_gt(a: &str, b: &str) -> bool {
    fn parse(v: &str) -> (u32, u32, u32) {
        let core = v.split(['-', '+']).next().unwrap_or(v);
        let mut it = core.split('.').map(|s| s.parse::<u32>().unwrap_or(0));
        (it.next().unwrap_or(0), it.next().unwrap_or(0), it.next().unwrap_or(0))
    }
    parse(a) > parse(b)
}

fn build_installer_url(url_field: &str) -> String {
    if url_field.starts_with("http://") || url_field.starts_with("https://") {
        url_field.to_string()
    } else {
        format!("{}/{}", UPDATE_BASE_URL.trim_end_matches('/'), url_field.trim_start_matches('/'))
    }
}

/// 安装前逐块重算摘要，内存占用不随安装包大小变化。
#[cfg(any(target_os = "windows", test))]
fn verify_sha256(path: &Path, expected: &str) -> io::Result<bool> {
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        match file.read(&mut buffer) {
            Ok(0) => break,
            Ok(n) => hasher.update(&buffer[..n]),
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
    Ok(hex::encode(hasher.finalize()).eq_ignore_ascii_case(expected))
}

/// 校验 pending 安装包是否仍有效；若文件缺失或 SHA256 不匹配则清理脏记录和损坏文件。
#[cfg(any(target_os = "windows", test))]
fn cleanup_if_invalid_pending(
    pending_json: &Path,
    installer: &Path,
    expected_sha: &str,
) -> Result<(), String> {
    if !installer.exists() {
        let _ = std::fs::remove_file(pending_json);
        return Err("安装包文件不存在".into());
    }
    match verify_sha256(installer, expected_sha) {
        Ok(true) => Ok(()),
        Ok(false) => {
            let _ = std::fs::remove_file(pending_json);
            let _ = std::fs::remove_file(installer);
            Err("安装包 SHA256 校验失败".into())
        }
        Err(e) => Err(format!("无法校验安装包: {e}")),
    }
}

async fn fetch_manifest() -> Result<RemoteManifest, String> {
    let url = format!("{}/latest.json", UPDATE_BASE_URL.trim_end_matches('/'));
    let client = http_client::client().map_err(|e| format!("构造 HTTP 客户端失败: {e}"))?;
    let resp = client
        .get(&url)
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| format!("请求 latest.json 失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("latest.json 返回 {}", resp.status()));
    }
    let text = resp.text().await.map_err(|e| format!("读取响应体失败: {e}"))?;
    serde_json::from_str::<RemoteManifest>(&text).map_err(|e| format!("解析 latest.json 失败: {e}"))
}

/// 限速流式下载 + SHA256 计算。
///
/// 限速实现：按 1 秒时间片累计发送字节数，超过配额就 sleep 到下一个时间片。
/// 简单可靠，且 reqwest 的 chunk 通常在几十 KB 量级，粒度足够细。
async fn download_with_rate_limit(
    app: &AppHandle,
    version: &str,
    url: &str,
    dst: &Path,
    expected_sha: &str,
    running: Arc<AtomicBool>,
) -> Result<(), String> {
    let client = http_client::client().map_err(|e| format!("构造 HTTP 客户端失败: {e}"))?;

    let resp = client
        .get(url)
        .timeout(Duration::from_secs(60 * 30))
        .send()
        .await
        .map_err(|e| format!("请求 installer 失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("installer 返回 {}", resp.status()));
    }
    let total = resp.content_length().unwrap_or(0);
    let mut stream = resp.bytes_stream();

    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).await.map_err(|e| format!("创建下载目录失败: {e}"))?;
    }
    // 先写到 .part,校验通过再原子重命名
    let tmp_path = dst.with_extension("part");
    let _ = fs::remove_file(&tmp_path).await;
    let mut file = fs::File::create(&tmp_path)
        .await
        .map_err(|e| format!("创建下载文件失败: {e}"))?;

    let mut hasher = Sha256::new();
    let mut done: u64 = 0;
    let mut window_start = Instant::now();
    let mut window_bytes: u64 = 0;
    let mut last_progress = window_start;

    while let Some(chunk_res) = stream.next().await {
        if !running.load(Ordering::Relaxed) {
            let _ = fs::remove_file(&tmp_path).await;
            return Err("已取消".into());
        }
        let chunk = chunk_res.map_err(|e| format!("下载中断: {e}"))?;
        hasher.update(&chunk);
        file.write_all(&chunk).await.map_err(|e| format!("写入文件失败: {e}"))?;
        done += chunk.len() as u64;
        window_bytes += chunk.len() as u64;

        // 只节流中间进度，Ready / Error 由调用方立即发送。
        if last_progress.elapsed() >= PROGRESS_INTERVAL {
            last_progress = Instant::now();
            set_state(
                app,
                UpdateState::Downloading {
                    version: version.to_string(),
                    done,
                    total,
                },
            )
            .await;
        }

        // 限速：当前 1 秒窗口内超配额就 sleep
        if window_bytes >= RATE_LIMIT_BPS {
            let elapsed = window_start.elapsed();
            if elapsed < Duration::from_secs(1) {
                tokio::time::sleep(Duration::from_secs(1) - elapsed).await;
            }
            window_start = Instant::now();
            window_bytes = 0;
        }
    }

    file.flush().await.map_err(|e| format!("flush 失败: {e}"))?;
    drop(file);

    let actual = hex::encode(hasher.finalize());
    if !actual.eq_ignore_ascii_case(expected_sha) {
        let _ = fs::remove_file(&tmp_path).await;
        return Err(format!("SHA256 不匹配: expected {expected_sha}, got {actual}"));
    }

    // 原子重命名,避免半写文件被后续启动认成 ready
    let _ = fs::remove_file(dst).await;
    fs::rename(&tmp_path, dst)
        .await
        .map_err(|e| format!("重命名下载文件失败: {e}"))?;
    Ok(())
}

async fn write_pending(app: &AppHandle, rec: &PendingRecord) -> Result<(), String> {
    let path = pending_json_path(app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).await.map_err(|e| format!("创建目录失败: {e}"))?;
    }
    let json = serde_json::to_string_pretty(rec).map_err(|e| format!("序列化失败: {e}"))?;
    fs::write(&path, json).await.map_err(|e| format!("写 pending 记录失败: {e}"))
}

/// 只接受更新目录中约定的文件名，避免按记录中的任意路径提权或删除文件。
fn read_pending_blocking(path: &Path) -> Option<PendingRecord> {
    let dir = path.parent()?;
    let text = std::fs::read_to_string(path).ok()?;
    let Ok(rec) = serde_json::from_str::<PendingRecord>(&text) else {
        let _ = std::fs::remove_file(path);
        return None;
    };
    if rec.installer_path != dir.join(INSTALLER_NAME)
        && rec.installer_path != dir.join(LEGACY_INSTALLER_NAME)
    {
        let _ = std::fs::remove_file(path);
        return None;
    }
    if !version_gt(&rec.version, env!("CARGO_PKG_VERSION")) {
        let _ = std::fs::remove_file(path);
        let _ = std::fs::remove_file(&rec.installer_path);
        return None;
    }
    Some(rec)
}

/// 核心流程：检查 → 下载 → 校验 → 写 pending。全程 emit 状态事件。
///
/// `running` 用于取消（目前只在应用退出时可能触发，接口保留给未来手动取消用）。
pub async fn check_and_download(app: AppHandle) {
    let state = match app.try_state::<UpdaterState>() {
        Some(s) => s,
        None => return,
    };
    if state.running.swap(true, Ordering::AcqRel) {
        // 已有一次在跑,直接返回
        return;
    }
    let running_flag = Arc::new(AtomicBool::new(true));

    set_state(&app, UpdateState::Checking).await;
    let current = env!("CARGO_PKG_VERSION").to_string();

    let result: Result<(), String> = async {
        let manifest = fetch_manifest().await?;

        let key = current_platform_key();
        let asset = manifest
            .platforms
            .get(key)
            .ok_or_else(|| format!("latest.json 缺少当前平台 {key} 的更新条目"))?;

        // 优先使用平台级 version,没有则 fallback 到顶层 version
        let remote_version = asset.version.as_deref().unwrap_or(&manifest.version);

        if !version_gt(remote_version, &current) {
            set_state(&app, UpdateState::UpToDate { current: current.clone() }).await;
            return Ok(());
        }

        let url = build_installer_url(&asset.url);

        // macOS 分支：dmg 无法真静默,只把下载链接送到前端,让用户点按钮跳浏览器
        #[cfg(target_os = "macos")]
        {
            let _ = running_flag;
            set_state(
                &app,
                UpdateState::ManualDownload {
                    version: remote_version.to_string(),
                    url: url.clone(),
                },
            )
            .await;
            let _ = app.emit("updater://ready", remote_version);
            return Ok(());
        }

        #[cfg(target_os = "windows")]
        {
            let sha = asset
                .sha256
                .as_deref()
                .ok_or_else(|| "latest.json 当前平台条目缺少 sha256".to_string())?;

            // 已经下载过同版本 pending? 校验完好后再直接跳到 Ready，损坏或摘要不符则清理重下
            let pending_json = pending_json_path(&app)?;
            if let Some(existing) = read_pending_blocking(&pending_json) {
                let installer_path = existing.installer_path;
                if existing.version == remote_version
                    && existing.sha256.eq_ignore_ascii_case(sha)
                    && installer_path.exists()
                {
                    let verify_path = installer_path.clone();
                    let expected = sha.to_string();
                    let valid = tauri::async_runtime::spawn_blocking(move || {
                        verify_sha256(&verify_path, &expected)
                    })
                    .await
                    .ok()
                    .and_then(Result::ok)
                    .unwrap_or(false);
                    if valid {
                        set_state(&app, UpdateState::Ready { version: remote_version.to_string() }).await;
                        let _ = app.emit("updater://ready", remote_version);
                        return Ok(());
                    }
                    let _ = std::fs::remove_file(&pending_json);
                    let _ = std::fs::remove_file(&installer_path);
                }
            }

            let dir = updates_dir(&app)?;
            fs::create_dir_all(&dir).await.map_err(|e| format!("创建下载目录失败: {e}"))?;
            let installer = dir.join(INSTALLER_NAME);

            set_state(
                &app,
                UpdateState::Downloading {
                    version: remote_version.to_string(),
                    done: 0,
                    total: 0,
                },
            )
            .await;

            download_with_rate_limit(
                &app,
                remote_version,
                &url,
                &installer,
                sha,
                running_flag.clone(),
            )
            .await?;

            let rec = PendingRecord {
                version: remote_version.to_string(),
                installer_path: installer,
                sha256: sha.to_string(),
            };
            write_pending(&app, &rec).await?;

            set_state(&app, UpdateState::Ready { version: remote_version.to_string() }).await;
            let _ = app.emit("updater://ready", remote_version);
        }

        Ok(())
    }
    .await;

    if let Err(e) = result {
        eprintln!("[updater] {e}");
        set_state(&app, UpdateState::Error { message: e }).await;
    }
    state.running.store(false, Ordering::Release);
}

/// macOS 分支:打开雨云 dmg 下载页,由前端「打开下载页」按钮 / 托盘菜单触发。
/// 从当前 UpdaterState 里取 ManualDownload.url,若状态不匹配就直接回退到 UPDATE_BASE_URL。
#[cfg(target_os = "macos")]
pub fn open_manual_download(app: &AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let url = if let Some(state) = app.try_state::<UpdaterState>() {
        // try_lock 避免阻塞事件循环;拿不到锁就走 fallback
        match state.inner.try_lock() {
            Ok(guard) => match &*guard {
                UpdateState::ManualDownload { url, .. } => url.clone(),
                _ => UPDATE_BASE_URL.to_string(),
            },
            Err(_) => UPDATE_BASE_URL.to_string(),
        }
    } else {
        UPDATE_BASE_URL.to_string()
    };
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| format!("打开下载链接失败: {e}"))
}

/// 旧版缓存也使用带产品名的文件发起 UAC。若用户拒绝，更新后的记录仍可重试。
#[cfg(any(target_os = "windows", test))]
fn verified_pending_installer(pending: &Path) -> Result<PathBuf, String> {
    let mut rec = read_pending_blocking(pending).ok_or_else(|| "没有待安装的更新".to_string())?;
    cleanup_if_invalid_pending(pending, &rec.installer_path, &rec.sha256)?;

    let installer = pending.with_file_name(INSTALLER_NAME);
    if rec.installer_path != installer {
        std::fs::rename(&rec.installer_path, &installer)
            .map_err(|e| format!("重命名旧版安装包失败: {e}"))?;
        rec.installer_path = installer;
        let json = serde_json::to_vec_pretty(&rec).map_err(|e| format!("序列化失败: {e}"))?;
        std::fs::write(pending, json).map_err(|e| format!("更新安装记录失败: {e}"))?;
    }
    Ok(rec.installer_path)
}

/// Tauri NSIS 只在静默安装成功且传入 /R 时以桌面用户身份重新启动应用。
#[cfg(any(target_os = "windows", test))]
fn installer_args(autostart: bool) -> &'static str {
    if autostart {
        "/S /UPDATE /R /ARGS --autostart"
    } else {
        "/S /UPDATE /R"
    }
}

#[cfg(target_os = "windows")]
fn launch_installer(installer: &Path, autostart: bool) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;

    // perMachine 安装需要管理员权限。通过 runas 请求 UAC，避免 CreateProcessW 返回 740。
    let file: Vec<u16> = installer.as_os_str().encode_wide().chain([0]).collect();
    let params: Vec<u16> = installer_args(autostart)
        .encode_utf16()
        .chain([0])
        .collect();
    let hinst = unsafe {
        ShellExecuteW(
            HWND::default(),
            w!("runas"),
            PCWSTR(file.as_ptr()),
            PCWSTR(params.as_ptr()),
            PCWSTR::null(),
            SW_HIDE,
        )
    };
    let code = hinst.0 as isize;
    if code <= 32 {
        return Err(format!(
            "启动安装程序失败（Shell 错误码 {code}），可能已取消 UAC 或安装包被拦截"
        ));
    }
    Ok(())
}

/// 弹窗、设置和托盘中的手动安装始终重新打开主窗口。
#[cfg(target_os = "windows")]
pub fn run_pending_installer(app: &AppHandle) -> Result<(), String> {
    let installer = verified_pending_installer(&pending_json_path(app)?).map_err(|message| {
        let app = app.clone();
        let error = UpdateState::Error {
            message: message.clone(),
        };
        tauri::async_runtime::spawn(async move {
            set_state(&app, error).await;
        });
        message
    })?;

    launch_installer(&installer, false)?;
    // Shell 已接管安装，立即释放旧进程，避免 NSIS 强制结束仍在运行的应用。
    app.exit(0);
    Ok(())
}

/// Tauri 初始化前没有 AppHandle，按当前构建对应的应用目录查找待安装更新。
/// 只有 Shell 成功接管时才退出，取消 UAC 仍可进入应用并重试。
#[cfg(target_os = "windows")]
pub fn try_install_pending_on_startup(autostart: bool) -> bool {
    let Some(base) = std::env::var_os("APPDATA") else {
        return false;
    };
    #[cfg(debug_assertions)]
    let identifier = "org.feedra.snoop.dev";
    #[cfg(not(debug_assertions))]
    let identifier = "org.feedra.snoop";
    let pending = PathBuf::from(base)
        .join(identifier)
        .join("updates")
        .join("pending_update.json");
    let Ok(installer) = verified_pending_installer(&pending) else {
        return false;
    };
    if let Err(e) = launch_installer(&installer, autostart) {
        eprintln!("[updater] {e}");
        return false;
    }
    // 启动时只自动接管一次，防止安装包实际版本低于清单时反复重启。
    let _ = std::fs::remove_file(pending);
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn silent_update_restarts_and_preserves_autostart_only_when_requested() {
        assert_eq!(installer_args(false), "/S /UPDATE /R");
        assert_eq!(installer_args(true), "/S /UPDATE /R /ARGS --autostart");
    }

    fn pending_fixture(name: &str, version: &str) -> (PathBuf, PathBuf) {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "snoop-update-{}-{stamp}-{name}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let pending = dir.join("pending_update.json");
        let installer = dir.join(name);
        let data = b"test installer";
        std::fs::write(&installer, data).unwrap();
        let record = serde_json::json!({
            "version": version,
            "installer_path": installer,
            "sha256": hex::encode(Sha256::digest(data)),
        });
        std::fs::write(&pending, record.to_string()).unwrap();
        (pending, installer)
    }

    #[test]
    fn legacy_installer_uses_product_name_and_remains_retryable() {
        let (pending, legacy) = pending_fixture("pending.exe", "99.0.0");
        let setup = pending.with_file_name("Snoop-Setup.exe");
        assert_eq!(verified_pending_installer(&pending).unwrap(), setup);
        assert!(!legacy.exists());
        // 模拟 UAC 取消后重试，必须能用更新后的记录再次验包。
        assert_eq!(verified_pending_installer(&pending).unwrap(), setup);
        std::fs::remove_dir_all(pending.parent().unwrap()).unwrap();
    }

    #[test]
    fn installed_update_is_cleaned_without_restarting_again() {
        let (pending, setup) = pending_fixture(INSTALLER_NAME, env!("CARGO_PKG_VERSION"));
        assert!(verified_pending_installer(&pending).is_err());
        assert!(!pending.exists());
        assert!(!setup.exists());
        std::fs::remove_dir(pending.parent().unwrap()).unwrap();
    }

    #[test]
    fn unexpected_installer_is_never_launched_or_deleted() {
        let (pending, other) = pending_fixture("other.exe", "99.0.0");
        assert!(verified_pending_installer(&pending).is_err());
        assert!(!pending.exists());
        assert!(other.exists());
        std::fs::remove_dir_all(pending.parent().unwrap()).unwrap();
    }

    #[test]
    fn verifies_sha256_across_multiple_reads() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "snoop-sha256-test-{}-{stamp}",
            std::process::id()
        ));
        let data = vec![0x7b; 64 * 1024 + 17];
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .unwrap();
        file.write_all(&data).unwrap();
        drop(file);

        let expected = hex::encode_upper(Sha256::digest(&data));
        let matching = verify_sha256(&path, &expected);
        let mismatching = verify_sha256(&path, &"0".repeat(64));
        std::fs::remove_file(&path).unwrap();

        assert!(matching.unwrap());
        assert!(!mismatching.unwrap());
        assert_eq!(
            verify_sha256(&path, &expected).unwrap_err().kind(),
            io::ErrorKind::NotFound
        );
    }

    #[test]
    fn invalid_pending_installer_cleans_up_corrupted_files() {
        let (pending, installer) = pending_fixture("pending.exe", "99.0.0");
        std::fs::write(&installer, b"corrupted-installer").unwrap();

        let err = verified_pending_installer(&pending).unwrap_err();
        assert!(err.contains("SHA256"));
        assert!(!pending.exists(), "校验失败应清理 pending_update.json");
        assert!(!installer.exists(), "校验失败应清理损坏的安装包");
        assert!(!pending.with_file_name(INSTALLER_NAME).exists());
        std::fs::remove_dir(pending.parent().unwrap()).unwrap();

        // 缺失安装包时也应清理残留 pending_update.json
        let (pending, installer) = pending_fixture(INSTALLER_NAME, "99.0.0");
        std::fs::remove_file(installer).unwrap();
        let missing_err = verified_pending_installer(&pending).unwrap_err();
        assert!(missing_err.contains("不存在"));
        assert!(!pending.exists(), "安装包缺失时应清理 pending_update.json");
        std::fs::remove_dir(pending.parent().unwrap()).unwrap();
    }
}
