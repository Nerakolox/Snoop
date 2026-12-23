use super::UpdaterState;
use crate::{main_window, ui_text};
use std::{path::Path, sync::Mutex};
use tauri::{AppHandle, Manager};
use tokio::fs;

#[derive(Default)]
pub(super) struct Notifications {
    locale: Mutex<String>,
    last_version: tokio::sync::Mutex<Option<String>>,
}

impl Notifications {
    pub(super) fn set_locale(&self, payload: &str) {
        *self.locale.lock().unwrap() = payload.to_owned();
    }

    fn locale(&self) -> String {
        self.locale.lock().unwrap().clone()
    }

    // 手动检查可能和首次授权重叠。串行投递，系统接受后才记住版本。
    async fn send_once(
        &self,
        record: &Path,
        version: &str,
        show: impl AsyncFnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        let mut last = self.last_version.lock().await;
        if last.is_none() {
            *last = fs::read_to_string(record).await.ok();
        }
        if last.as_deref() == Some(version) {
            return Ok(());
        }
        show().await?;
        *last = Some(version.to_owned());
        fs::write(record, version)
            .await
            .map_err(|err| format!("保存更新通知版本失败: {err}"))
    }
}

pub(super) fn send(app: AppHandle, version: String) {
    tauri::async_runtime::spawn(async move {
        let state = app.state::<UpdaterState>();
        let Ok(dir) = app.path().app_data_dir() else {
            return;
        };
        let record = dir.join("last_notified_update");
        let result = state
            .notifications
            .send_once(&record, &version, async || {
                show(
                    &app,
                    &format!("Snoop v{version}"),
                    &state.notifications.locale(),
                )
                .await
            })
            .await;
        if let Err(err) = result {
            eprintln!("[updater] {err}");
        }
    });
}

/// 预览只复用系统投递，不改变更新状态，也不读写正式通知的去重记录。
#[tauri::command]
pub(crate) async fn preview_update_notification(
    app: AppHandle,
    version: [u32; 3],
) -> Result<(), String> {
    // 与弹窗预览的倒计时一致。窗口最小化后 WebView 可能暂停计时。
    tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
    let locale = app.state::<UpdaterState>().notifications.locale();
    let preview = ui_text(&locale, ["预览", "Preview", "プレビュー", "미리 보기"]);
    let [major, minor, patch] = version;
    let title = format!("Snoop v{major}.{minor}.{patch} · {preview}");
    show(&app, &title, &locale).await
}

fn open_window(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || main_window::update(&handle, main_window::Action::Show));
}

#[cfg(windows)]
async fn show(app: &AppHandle, title: &str, locale: &str) -> Result<(), String> {
    use tauri_winrt_notification::Toast;

    let body = ui_text(locale, [
        "更新已下载并通过校验。打开 Snoop 即可重启安装。",
        "Update downloaded and verified. Open Snoop to restart and install.",
        "更新のダウンロードと検証が完了しました。Snoop を開いて再起動するとインストールできます。",
        "업데이트 다운로드와 검증이 완료되었습니다. Snoop을 열고 다시 시작하여 설치하세요.",
    ]);
    let app = app.clone();
    let title = title.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        // 安装版使用开始菜单快捷方式的 AppUserModelID。开发版没有注册快捷方式。
        let id = if tauri::is_dev() {
            Toast::POWERSHELL_APP_ID
        } else {
            &app.config().identifier
        };
        Toast::new(id)
            .title(&title)
            .text1(body)
            .on_activated(move |_| {
                open_window(&app);
                Ok(())
            })
            .show()
            .map_err(|err| format!("发送更新通知失败: {err}"))
    })
    .await
    .map_err(|err| err.to_string())?
}

#[cfg(target_os = "macos")]
async fn show(app: &AppHandle, title: &str, locale: &str) -> Result<(), String> {
    use mac_usernotifications::{request_auth, Action, Notification};

    if !request_auth().await.map_err(|err| err.to_string())? {
        return Err("未获系统通知权限".into());
    }
    let body = ui_text(
        locale,
        [
            "新版本已发布。打开 Snoop 前往下载页获取 macOS 安装包。",
            "An update is available. Open Snoop to download the macOS installer.",
            "新しいバージョンがあります。Snoop を開いて macOS 版をダウンロードしてください。",
            "새 버전이 출시되었습니다. Snoop을 열어 macOS 설치 파일을 다운로드하세요.",
        ],
    );
    let open = ui_text(
        locale,
        ["打开 Snoop", "Open Snoop", "Snoop を開く", "Snoop 열기"],
    );
    let notification = Notification::new()
        .title(title)
        .message(body)
        .action(Action::button("open", open))
        .send()
        .await
        .map_err(|err| format!("发送更新通知失败: {err}"))?;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Ok(response) = notification.response().await {
            if response.is_default_action() || response.action_identifier == "open" {
                open_window(&app);
            }
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::async_runtime::block_on;

    #[test]
    fn simultaneous_checks_and_restarts_notify_only_once_per_version() {
        let dir = tempfile::tempdir().unwrap();
        let record = dir.path().join("last_notified_update");
        let notifications = Notifications::default();
        block_on(async {
            let (first, repeated) = futures_util::future::join(
                notifications.send_once(&record, "1.1.0", async || Ok(())),
                notifications.send_once(&record, "1.1.0", async || panic!("重复通知")),
            )
            .await;
            first.unwrap();
            repeated.unwrap();

            let restarted = Notifications::default();
            restarted
                .send_once(&record, "1.1.0", async || panic!("重启后重复通知"))
                .await
                .unwrap();
            restarted
                .send_once(&record, "1.2.0", async || Ok(()))
                .await
                .unwrap();
            assert_eq!(fs::read_to_string(&record).await.unwrap(), "1.2.0");
        });
    }

    #[test]
    fn failed_notification_can_be_retried() {
        let dir = tempfile::tempdir().unwrap();
        let record = dir.path().join("last_notified_update");
        let notifications = Notifications::default();
        block_on(async {
            assert!(notifications
                .send_once(&record, "1.1.0", async || Err("未授权".into()))
                .await
                .is_err());
            assert!(!record.exists());
            notifications
                .send_once(&record, "1.1.0", async || Ok(()))
                .await
                .unwrap();
            assert_eq!(fs::read_to_string(&record).await.unwrap(), "1.1.0");
        });
    }
}
