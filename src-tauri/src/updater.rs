//! 自更新：验证清单签名，Windows 限速下载，手动或启动安装前重新验签和校验 SHA256。

use base64::{engine::general_purpose::STANDARD, Engine};
#[cfg(target_os = "windows")]
use futures_util::StreamExt;
use minisign_verify::{PublicKey, Signature};
use serde::{Deserialize, Serialize};
#[cfg(any(target_os = "windows", test))]
use sha2::{Digest, Sha256};
#[cfg(any(target_os = "windows", test))]
use std::io::{self, Read};
#[cfg(any(target_os = "windows", test))]
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(target_os = "windows")]
use std::sync::Arc;
use std::time::Duration;
#[cfg(target_os = "windows")]
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager};
#[cfg(target_os = "windows")]
use tokio::fs;
#[cfg(target_os = "windows")]
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex;

use crate::http_client;

#[cfg(any(windows, target_os = "macos"))]
pub(crate) mod notification;

const UPDATE_BASE_URL: &str = "https://snoop.cn-nb1.rains3.com";
const UPDATE_PUBLIC_KEY: &str = include_str!("../snoop.key.pub");
const MAX_MANIFEST_BYTES: usize = 256 * 1024;
const MAX_SIGNATURE_BYTES: usize = 4096;
#[cfg(target_os = "windows")]
const RATE_LIMIT_BPS: u64 = 1024 * 1024; // 1 MB/s
#[cfg(target_os = "windows")]
const PROGRESS_INTERVAL: Duration = Duration::from_millis(150);
const UPDATE_EVENT: &str = "updater://state";
#[cfg(any(target_os = "windows", test))]
const WINDOWS_PLATFORM: &str = "windows-x86_64";
#[cfg(any(target_os = "windows", test))]
const INSTALLER_NAME: &str = "Snoop-Setup.exe";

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
    {
        WINDOWS_PLATFORM
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        "darwin-x86_64"
    }
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        "darwin-aarch64"
    }
    #[cfg(not(any(
        all(target_os = "windows", target_arch = "x86_64"),
        all(target_os = "macos", target_arch = "x86_64"),
        all(target_os = "macos", target_arch = "aarch64"),
    )))]
    {
        "unsupported"
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct SignedManifest {
    manifest: String,
    signature: String,
}

#[derive(Debug, PartialEq)]
struct VerifiedUpdate {
    version: String,
    url: String,
    sha256: String,
}

fn decode_signing_text(encoded: &str) -> Result<String, String> {
    let bytes = STANDARD
        .decode(encoded.trim())
        .map_err(|_| "更新签名编码无效")?;
    String::from_utf8(bytes).map_err(|_| "更新签名格式无效".into())
}

impl SignedManifest {
    fn verified_update(
        &self,
        public_key: &str,
        platform: &str,
        current: &str,
    ) -> Result<Option<VerifiedUpdate>, String> {
        let key =
            PublicKey::decode(&decode_signing_text(public_key)?).map_err(|_| "内置更新公钥无效")?;
        let signature = Signature::decode(&decode_signing_text(&self.signature)?)
            .map_err(|_| "更新清单签名无效")?;
        key.verify(self.manifest.as_bytes(), &signature, false)
            .map_err(|_| "更新清单签名验证失败")?;

        let mut manifest: RemoteManifest = serde_json::from_str(&self.manifest)
            .map_err(|err| format!("解析 latest.json 失败: {err}"))?;
        let asset = manifest
            .platforms
            .remove(platform)
            .ok_or_else(|| format!("latest.json 缺少当前平台 {platform} 的更新条目"))?;
        let version = asset.version.unwrap_or(manifest.version);
        if !version_gt(&version, current) {
            return Ok(None);
        }
        let sha256 = asset.sha256.unwrap_or_default();
        if platform.starts_with("windows-")
            && (sha256.len() != 64 || !sha256.bytes().all(|byte| byte.is_ascii_hexdigit()))
        {
            return Err("更新清单缺少有效的 SHA256".into());
        }
        let url = build_installer_url(&asset.url)?;
        Ok(Some(VerifiedUpdate {
            version,
            url,
            sha256,
        }))
    }
}

/// 前端可见的更新状态。用 tag = "status" 与 TS discriminated union 对齐。
///
/// - Windows 走完整 checking → downloading → ready 链路，可立即安装或下次启动时安装。
/// - macOS 因为 dmg 无法真静默,只走 checking → manual_download,前端渲染一个
///   「打开下载页」按钮把用户送到雨云 dmg 链接,不下不装。
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum UpdateState {
    Idle,
    Checking,
    UpToDate {
        current: String,
    },
    Downloading {
        version: String,
        done: u64,
        total: u64,
    },
    Ready {
        version: String,
    },
    /// macOS 分支:只提示,不下载。前端点按钮 openUrl 到 url。
    #[allow(dead_code)]
    ManualDownload {
        version: String,
        url: String,
    },
    Error {
        message: String,
    },
}

/// AppHandle 里 manage 的运行时状态。所有对状态的写入都要走 `set_state`
/// 以保证 emit 事件同步到前端。
pub struct UpdaterState {
    inner: Mutex<UpdateState>,
    running: AtomicBool,
    #[cfg(any(windows, target_os = "macos"))]
    notifications: notification::Notifications,
}

impl UpdaterState {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(UpdateState::Idle),
            running: AtomicBool::new(false),
            #[cfg(any(windows, target_os = "macos"))]
            notifications: notification::Notifications::default(),
        }
    }

    pub async fn snapshot(&self) -> UpdateState {
        self.inner.lock().await.clone()
    }

    #[cfg(any(windows, target_os = "macos"))]
    pub fn set_locale(&self, payload: &str) {
        self.notifications.set_locale(payload);
    }
}

async fn set_state(app: &AppHandle, state: UpdateState) {
    if let Some(s) = app.try_state::<UpdaterState>() {
        *s.inner.lock().await = state.clone();
    }
    let _ = app.emit(UPDATE_EVENT, &state);
}

#[cfg(target_os = "windows")]
fn updates_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法获取应用数据目录: {e}"))?;
    let dir = data.join("updates");
    Ok(dir)
}

#[cfg(target_os = "windows")]
fn pending_json_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(updates_dir(app)?.join("pending_update.json"))
}

/// 简单的语义化版本比较：仅比 `major.minor.patch` 三段数字，忽略预发布后缀。
/// 用于判断远端是否比本地新。
fn version_gt(a: &str, b: &str) -> bool {
    fn parse(v: &str) -> (u32, u32, u32) {
        let core = v.split(['-', '+']).next().unwrap_or(v);
        let mut it = core.split('.').map(|s| s.parse::<u32>().unwrap_or(0));
        (
            it.next().unwrap_or(0),
            it.next().unwrap_or(0),
            it.next().unwrap_or(0),
        )
    }
    parse(a) > parse(b)
}

fn build_installer_url(url_field: &str) -> Result<String, String> {
    if url_field.trim().is_empty() {
        return Err("更新清单缺少下载地址".into());
    }
    let base = reqwest::Url::parse(UPDATE_BASE_URL).expect("更新地址应为合法 URL");
    let url = base.join(url_field).map_err(|_| "更新下载地址无效")?;
    if url.scheme() != "https" {
        return Err("更新下载地址必须使用 HTTPS".into());
    }
    Ok(url.into())
}

/// 安装前逐块重算摘要，内存占用不随安装包大小变化。
#[cfg(any(target_os = "windows", test))]
fn verify_sha256(mut file: &std::fs::File, expected: &str) -> io::Result<bool> {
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

async fn fetch_update_file(name: &str, limit: usize) -> Result<String, String> {
    let client = http_client::client().map_err(|err| format!("构造 HTTP 客户端失败: {err}"))?;
    let mut response = client
        .get(format!("{UPDATE_BASE_URL}/{name}"))
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|err| format!("请求 {name} 失败: {err}"))?;
    if !response.status().is_success() {
        return Err(format!("{name} 返回 {}", response.status()));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|err| format!("读取 {name} 失败: {err}"))?
    {
        if chunk.len() > limit - bytes.len() {
            return Err(format!("{name} 超出大小限制"));
        }
        bytes.extend_from_slice(&chunk);
    }
    String::from_utf8(bytes).map_err(|_| format!("{name} 不是有效的 UTF-8"))
}

async fn fetch_manifest() -> Result<SignedManifest, String> {
    Ok(SignedManifest {
        manifest: fetch_update_file("latest.json", MAX_MANIFEST_BYTES).await?,
        signature: fetch_update_file("latest.json.sig", MAX_SIGNATURE_BYTES).await?,
    })
}

/// 限速流式下载 + SHA256 计算。
///
/// 限速实现：按 1 秒时间片累计发送字节数，超过配额就 sleep 到下一个时间片。
/// 简单可靠，且 reqwest 的 chunk 通常在几十 KB 量级，粒度足够细。
#[cfg(target_os = "windows")]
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
        fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("创建下载目录失败: {e}"))?;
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
        file.write_all(&chunk)
            .await
            .map_err(|e| format!("写入文件失败: {e}"))?;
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
        return Err(format!(
            "SHA256 不匹配: expected {expected_sha}, got {actual}"
        ));
    }

    // 原子重命名,避免半写文件被后续启动认成 ready
    let _ = fs::remove_file(dst).await;
    fs::rename(&tmp_path, dst)
        .await
        .map_err(|e| format!("重命名下载文件失败: {e}"))?;
    Ok(())
}

#[cfg(any(target_os = "windows", test))]
struct VerifiedInstaller {
    update: VerifiedUpdate,
    path: PathBuf,
    _file: std::fs::File,
}

#[cfg(any(target_os = "windows", test))]
fn verified_pending_installer(
    pending: &Path,
    public_key: &str,
) -> Result<VerifiedInstaller, String> {
    let path = pending.with_file_name(INSTALLER_NAME);
    let record = std::fs::File::open(pending).map_err(|_| "没有待安装的更新")?;
    let signed = serde_json::from_reader::<_, SignedManifest>(
        record.take((MAX_MANIFEST_BYTES * 6 + MAX_SIGNATURE_BYTES) as u64),
    );
    let update = signed
        .map_err(|_| "待安装记录缺少有效的签名清单".to_string())
        .and_then(|signed| {
            signed.verified_update(public_key, WINDOWS_PLATFORM, env!("CARGO_PKG_VERSION"))
        })
        .and_then(|update| update.ok_or_else(|| "没有更高版本的更新".to_string()))
        .inspect_err(|_| {
            let _ = std::fs::remove_file(pending);
            let _ = std::fs::remove_file(&path);
            let _ = std::fs::remove_file(pending.with_file_name("pending.exe"));
        })?;

    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows::Win32::Storage::FileSystem::FILE_SHARE_READ;
        options.share_mode(FILE_SHARE_READ.0);
    }
    let file = options.open(&path).map_err(|err| {
        if err.kind() == io::ErrorKind::NotFound {
            let _ = std::fs::remove_file(pending);
            return "安装包文件不存在".to_string();
        }
        format!("无法打开安装包: {err}")
    })?;
    if !verify_sha256(&file, &update.sha256).map_err(|err| format!("无法校验安装包: {err}"))?
    {
        drop(file);
        let _ = std::fs::remove_file(pending);
        let _ = std::fs::remove_file(&path);
        return Err("安装包 SHA256 校验失败".into());
    }
    Ok(VerifiedInstaller {
        update,
        path,
        _file: file,
    })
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
    #[cfg(target_os = "windows")]
    let running_flag = Arc::new(AtomicBool::new(true));

    set_state(&app, UpdateState::Checking).await;
    let current = env!("CARGO_PKG_VERSION").to_string();

    let result: Result<(), String> = async {
        #[cfg(target_os = "windows")]
        let cached = {
            let pending = pending_json_path(&app)?;
            tauri::async_runtime::spawn_blocking(move || {
                verified_pending_installer(&pending, UPDATE_PUBLIC_KEY)
                    .ok()
                    .map(|installer| installer.update)
            })
            .await
            .map_err(|err| format!("读取待安装更新失败: {err}"))?
        };

        let signed = fetch_manifest().await?;
        let Some(update) =
            signed.verified_update(UPDATE_PUBLIC_KEY, current_platform_key(), &current)?
        else {
            set_state(&app, UpdateState::UpToDate { current }).await;
            return Ok(());
        };

        #[cfg(target_os = "macos")]
        set_state(
            &app,
            UpdateState::ManualDownload {
                version: update.version.clone(),
                url: update.url,
            },
        )
        .await;

        #[cfg(target_os = "windows")]
        {
            if cached.as_ref() != Some(&update) {
                let installer = updates_dir(&app)?.join(INSTALLER_NAME);
                set_state(
                    &app,
                    UpdateState::Downloading {
                        version: update.version.clone(),
                        done: 0,
                        total: 0,
                    },
                )
                .await;
                download_with_rate_limit(
                    &app,
                    &update.version,
                    &update.url,
                    &installer,
                    &update.sha256,
                    running_flag,
                )
                .await?;
                let record =
                    serde_json::to_vec(&signed).map_err(|err| format!("序列化失败: {err}"))?;
                fs::write(pending_json_path(&app)?, record)
                    .await
                    .map_err(|err| format!("写 pending 记录失败: {err}"))?;
            }
            set_state(
                &app,
                UpdateState::Ready {
                    version: update.version.clone(),
                },
            )
            .await;
        }
        let _ = app.emit("updater://ready", &update.version);
        // 只从已验证的更新流程发送；通知授权和投递不阻塞下一次检查。
        #[cfg(any(windows, target_os = "macos"))]
        notification::send(app.clone(), update.version);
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
#[cfg(target_os = "macos")]
pub fn open_manual_download(app: &AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let state = app.state::<UpdaterState>();
    let url = match state.inner.try_lock().as_deref() {
        Ok(UpdateState::ManualDownload { url, .. }) => url.clone(),
        _ => return Err("没有已验证的下载地址".into()),
    };
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| format!("打开下载链接失败: {e}"))
}

#[cfg(target_os = "windows")]
pub fn try_install_pending_on_startup(identifier: &str, autostart: bool) -> bool {
    let Some(base) = std::env::var_os("APPDATA").map(PathBuf::from) else {
        return false;
    };
    if !base.is_absolute() || current_platform_key() != WINDOWS_PLATFORM {
        return false;
    }
    let pending = base
        .join(identifier)
        .join("updates")
        .join("pending_update.json");
    install_on_startup(&pending, UPDATE_PUBLIC_KEY, autostart, launch_installer)
}

#[cfg(any(target_os = "windows", test))]
fn install_on_startup(
    pending: &Path,
    public_key: &str,
    autostart: bool,
    launch: impl FnOnce(&VerifiedInstaller, &str) -> Result<(), String>,
) -> bool {
    let Ok(installer) = verified_pending_installer(pending, public_key) else {
        return false;
    };
    if let Err(error) = launch(&installer, installer_args(autostart)) {
        eprintln!("[updater] {error}");
        return false;
    }
    let _ = std::fs::remove_file(pending);
    true
}

#[cfg(any(target_os = "windows", test))]
fn installer_args(autostart: bool) -> &'static str {
    if autostart {
        "/S /UPDATE /R /ARGS --autostart"
    } else {
        "/S /UPDATE /R"
    }
}

#[cfg(target_os = "windows")]
fn launch_installer(installer: &VerifiedInstaller, args: &str) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;

    // perMachine 安装需要管理员权限。通过 runas 请求 UAC，避免 CreateProcessW 返回 740。
    let file: Vec<u16> = installer
        .path
        .as_os_str()
        .encode_wide()
        .chain([0])
        .collect();
    let params: Vec<u16> = args.encode_utf16().chain([0]).collect();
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
    let installer = verified_pending_installer(&pending_json_path(app)?, UPDATE_PUBLIC_KEY)
        .map_err(|message| {
            let app = app.clone();
            let error = UpdateState::Error {
                message: message.clone(),
            };
            tauri::async_runtime::spawn(async move {
                set_state(&app, error).await;
            });
            message
        })?;

    launch_installer(&installer, installer_args(false))?;
    // Shell 已接管安装，立即释放旧进程，避免 NSIS 强制结束仍在运行的应用。
    app.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests;
