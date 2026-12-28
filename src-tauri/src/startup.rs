use crate::{ai, app_classify, commands, db, report};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tokio::sync::watch;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Stage {
    Opening,
    Encrypting,
    Verifying,
    Ready,
    Failed,
}

pub(crate) struct Startup(watch::Sender<Stage>);

impl Default for Startup {
    fn default() -> Self {
        Self(watch::Sender::new(Stage::Opening))
    }
}

impl Startup {
    pub(crate) fn migrating(&self) -> bool {
        matches!(*self.0.borrow(), Stage::Encrypting | Stage::Verifying)
    }

    async fn after(&self, previous: Stage) -> Result<Stage, String> {
        let mut receiver = self.0.subscribe();
        let stage = receiver
            .wait_for(|stage| *stage != previous || matches!(stage, Stage::Ready | Stage::Failed))
            .await
            .map_err(|error| error.to_string())?;
        Ok(*stage)
    }
}

#[tauri::command]
pub(crate) async fn database_startup(
    state: State<'_, Startup>,
    previous: Stage,
) -> Result<Stage, String> {
    state.after(previous).await
}

// 配置和数据库都不存在才算首次使用。升级、单独重建配置或数据库都不重置自启。
#[cfg(any(not(debug_assertions), test))]
fn default_autostart(settings: &crate::settings::SettingsState, db_path: &std::path::Path) -> bool {
    settings.new_config && matches!(db_path.try_exists(), Ok(false))
}

#[cfg(not(debug_assertions))]
fn configure_autostart(app: &AppHandle, first_launch: bool) {
    use tauri_plugin_autostart::ManagerExt;

    let autostart = app.autolaunch();
    // Windows 已开启的旧自启项可能仍指向开发版，沿用原有的路径修复逻辑。
    if first_launch || (cfg!(windows) && matches!(autostart.is_enabled(), Ok(true))) {
        #[cfg(windows)]
        if matches!(crate::admin_autostart::admin_enabled(), Ok(true)) {
            if matches!(autostart.is_enabled(), Ok(true)) {
                if let Err(error) = autostart.disable() {
                    eprintln!("[autostart] 清理重复自启项失败: {error}");
                }
            }
            return;
        }
        if let Err(error) = autostart.enable() {
            eprintln!("[autostart] 设置开机自启失败: {error}");
        }
    }
}

pub(crate) fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let startup = app.state::<Startup>();
        let status = startup.0.clone();
        let handle = app.clone();
        let result = db::run_blocking(move || {
            let path = handle
                .path()
                .app_data_dir()
                .map_err(|error| error.to_string())?
                .join("snoop.db");
            #[cfg(not(debug_assertions))]
            let first_launch = default_autostart(&handle.state::<crate::settings::SettingsState>(), &path);
            let cancelled = std::cell::Cell::new(false);
            let opened = db::initialize(&path, &handle.config().identifier, |stage| {
                status.send_replace(stage);
            }, || {
                let retry = handle.dialog()
                    .message("Snoop 需要访问钥匙串才能打开本地数据库。请解锁钥匙串，点击「重新授权」，然后在系统提示中选择「允许」。也可以退出，稍后再试。")
                    .title("Snoop · 需要钥匙串授权")
                    .kind(MessageDialogKind::Warning)
                    .buttons(MessageDialogButtons::OkCancelCustom("重新授权".into(), "退出".into()))
                    .blocking_show();
                cancelled.set(!retry);
                retry
            });
            if cancelled.get() {
                return Ok(None);
            }
            opened?;
            // 仅在数据库成功初始化后设置，调试版不注册系统登录项。
            #[cfg(not(debug_assertions))]
            configure_autostart(&handle, first_launch);
            app_classify::engine::refresh_pending(&path);
            if let Ok(conn) = db::open_connection(&path) {
                app_classify::catalog::prime(&conn);
            }
            Ok(Some(path))
        })
        .await;

        let path = match result {
            Ok(Some(path)) => path,
            Ok(None) => {
                startup.0.send_replace(Stage::Failed);
                app.exit(0);
                return;
            }
            Err(error) => {
                startup.0.send_replace(Stage::Failed);
                let handle = app.clone();
                app.dialog()
                    .message(format!("{error}\n请勿删除数据库或密钥文件。"))
                    .title("Snoop · 数据库无法打开")
                    .kind(MessageDialogKind::Error)
                    .show(move |_| handle.exit(1));
                return;
            }
        };

        app.manage(commands::DbPath(path.clone()));
        let tracking = app.clone();
        if let Err(error) =
            app.run_on_main_thread(move || crate::start_deferred_tracking(&tracking))
        {
            eprintln!("无法启动活动采集：{error}");
        }
        startup.0.send_replace(Stage::Ready);
        app.state::<Arc<crate::mcp::Mcp>>().inner().ready();

        let ai = app.state::<Arc<ai::AiState>>().inner().clone();
        let report_ai = ai.clone();
        let report_path = path.clone();
        let report_app = app.clone();
        tauri::async_runtime::spawn(async move {
            // 网站库使用主库已解锁的密钥，但独立建库。桥接失败不能影响正常采集。
            #[cfg(any(windows, target_os = "macos"))]
            let browser_sync = {
                let desktop = report_app.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    if start_browser_sync(&desktop).is_err() {
                        eprintln!("[browser] 浏览器同步不可用，应用采集照常运行");
                    }
                    desktop
                        .try_state::<Arc<crate::browser_sync::BrowserSync>>()
                        .map(|state| Arc::clone(state.inner()))
                })
                .await
                .ok()
                .flatten()
            };
            #[cfg(not(any(windows, target_os = "macos")))]
            let browser_sync: Option<Arc<crate::browser_sync::BrowserSync>> = None;
            let _ = report_app;

            report::maybe_generate_on_startup(
                &report_ai.config,
                &report_ai.code_map,
                &report_path,
                browser_sync,
            )
            .await;
        });
        loop {
            tokio::time::sleep(Duration::from_secs(10 * 60)).await;
            let _ = app_classify::engine::poll_once(&ai.config, &ai.code_map, &path).await;
        }
    });
}

#[cfg(any(windows, target_os = "macos"))]
fn start_browser_sync(app: &AppHandle) -> Result<(), String> {
    let id = &app.config().identifier;
    if !snoop_browser_native_bridge::Environment::from_identifier(id)
        .is_some_and(|environment| !environment.origins().is_empty())
    {
        return Ok(());
    }
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    let paused = app.state::<crate::settings::SettingsState>().paused.clone();
    let receiver = Arc::new(crate::browser_sync::BrowserSync::new(&dir, paused)?);
    // The user's existing records must remain visible and erasable even when
    // a listener cannot be started (for example, the endpoint is in use).
    let started = crate::browser_bridge::start(receiver.clone(), app.clone(), &dir);
    app.manage(receiver);
    crate::browser_bridge::notify_sources_changed(app);
    started
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn autostart_defaults_on_only_for_a_fresh_profile() {
        use crate::settings::SettingsState;

        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("settings.json");
        let db = dir.path().join("snoop.db");
        let load = || SettingsState::load(config.clone());

        assert!(default_autostart(&load(), &db));
        assert!(!default_autostart(&load(), &db));
        std::fs::write(&db, b"existing").unwrap();
        assert!(!default_autostart(&load(), &db));
        std::fs::remove_file(&config).unwrap();
        assert!(!default_autostart(&load(), &db));
    }

    #[test]
    fn startup_reports_latest_stage_even_for_late_subscribers() {
        tauri::async_runtime::block_on(async {
            let startup = Startup::default();
            assert!(!startup.migrating());
            startup.0.send_replace(Stage::Encrypting);
            assert!(startup.migrating());
            assert_eq!(
                startup.after(Stage::Opening).await.unwrap(),
                Stage::Encrypting
            );
            startup.0.send_replace(Stage::Verifying);
            assert!(startup.migrating());
            assert_eq!(
                startup.after(Stage::Opening).await.unwrap(),
                Stage::Verifying
            );
            startup.0.send_replace(Stage::Ready);
            assert!(!startup.migrating());
            assert_eq!(startup.after(Stage::Verifying).await.unwrap(), Stage::Ready);
            assert_eq!(startup.after(Stage::Opening).await.unwrap(), Stage::Ready);
        });
    }

    #[test]
    fn failed_upgrade_allows_exit_and_never_reports_ready() {
        let startup = Startup::default();
        startup.0.send_replace(Stage::Encrypting);
        startup.0.send_replace(Stage::Failed);
        assert!(!startup.migrating());
        let result = tauri::async_runtime::block_on(startup.after(Stage::Encrypting));
        assert_eq!(result.unwrap(), Stage::Failed);
    }
}
