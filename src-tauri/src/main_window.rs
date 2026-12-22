use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{
    tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconEvent},
    AppHandle, Manager,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    Show,
    Hide,
    Toggle,
}

// Windows 最小化后仍然可见；切到其他应用后也应先把 Snoop 带回前台。
fn toggle_action(visible: bool, minimized: bool, focused: bool) -> Action {
    if visible && !minimized && focused {
        Action::Hide
    } else {
        Action::Show
    }
}

// WebviewWindow::hide 只隐藏宿主 HWND。单独调用 Webview::hide 才会让
// Wry 同步 WebView2 的 IsVisible，停止隐藏窗口的画面合成。
#[cfg(windows)]
fn set_webview_visible(window: &tauri::WebviewWindow, visible: bool) {
    let webview = window.as_ref();
    let result = if visible {
        webview.show()
    } else {
        webview.hide()
    };
    if let Err(err) = result {
        eprintln!("[window] 同步 WebView2 可见性 ({visible}) 失败: {err}");
    } else if !visible {
        suspend_if_hidden(webview);
    }
}

// TrySuspend 保留页面，暂停脚本计时器和动画，并自动降低内存目标。
// Webview::show 设置 IsVisible 后会自动唤醒，不再手动切换内存目标。
#[cfg(windows)]
pub fn suspend_if_hidden(webview: &tauri::Webview) {
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::ICoreWebView2_3, TrySuspendCompletedHandler,
    };
    use windows_core::{Interface, BOOL};

    // 在主线程以控制器的实际状态为准，避免快速还原后执行过期的休眠请求。
    if let Err(err) = webview.with_webview(|platform| unsafe {
        let controller = platform.controller();
        let mut visible = BOOL::default();
        if controller.IsVisible(&mut visible).is_err() || visible.as_bool() {
            return;
        }
        let Ok(core) = controller
            .CoreWebView2()
            .and_then(|c| c.cast::<ICoreWebView2_3>())
        else {
            return;
        };
        let mut suspended = BOOL::default();
        if core.IsSuspended(&mut suspended).is_ok() && suspended.as_bool() {
            return;
        }
        let completed = TrySuspendCompletedHandler::create(Box::new(|result, success| {
            if let Err(err) = result {
                eprintln!("[window] WebView2 休眠失败: {err}");
            } else if !success {
                eprintln!("[window] WebView2 本次未进入休眠");
            }
            Ok(())
        }));
        if let Err(err) = core.TrySuspend(&completed) {
            eprintln!("[window] 请求 WebView2 休眠失败: {err}");
        }
    }) {
        eprintln!("[window] 无法访问 WebView2 控制器: {err}");
    }
}

#[cfg(windows)]
pub fn watch_minimize(window: &tauri::WebviewWindow) {
    let main = window.clone();
    let was_minimized = AtomicBool::new(false);
    window.on_window_event(move |event| {
        // Windows 的最小化和还原都经 WM_SIZE 上报，普通拖拽缩放不切换 WebView。
        if !matches!(event, tauri::WindowEvent::Resized(_)) {
            return;
        }
        let Ok(minimized) = main.is_minimized() else {
            return;
        };
        if was_minimized.swap(minimized, Ordering::Relaxed) != minimized
            && main.is_visible().unwrap_or(false)
        {
            set_webview_visible(&main, !minimized);
        }
    });
}

pub fn update(app: &AppHandle, action: Action) {
    let Some(window) = app.get_webview_window("main") else {
        eprintln!("[window] 无法执行 {action:?}，主窗口不存在");
        return;
    };

    let action = match action {
        Action::Toggle => toggle_action(
            window.is_visible().unwrap_or(false),
            window.is_minimized().unwrap_or(true),
            window.is_focused().unwrap_or(false),
        ),
        other => other,
    };
    let check = |operation: &str, result: tauri::Result<()>| {
        if let Err(err) = result {
            eprintln!("[window] {operation}失败: {err}");
        }
    };
    if action == Action::Hide {
        // macOS 上 window.hide()（orderOut:）已会更新遮挡态与 document.hidden；
        // 不调用 Webview::hide()，避免 WKWebView.setHidden 在恢复时触发额外的 CoreAnimation 表面重分配。
        if let Err(err) = window.hide() {
            eprintln!("[window] 隐藏失败: {err}");
            return;
        }
        #[cfg(target_os = "windows")]
        {
            set_webview_visible(&window, false);
            check("隐藏任务栏图标", window.set_skip_taskbar(true));
        }
    } else {
        // macOS 上经 ⌘H（NSApplication::hide:）隐藏后，点击托盘图标不会自动取消隐藏 NSApp；
        // 若不先调用 app.show()（unhide），ns_window.isVisible() 会保持 false，tao 的 set_focus() 也会跳过激活。
        #[cfg(target_os = "macos")]
        check("取消隐藏应用", app.show());
        // show 只改变可见性。先还原最小化状态，再请求焦点。
        check("显示", window.show());
        check("还原", window.unminimize());
        #[cfg(target_os = "windows")]
        {
            set_webview_visible(&window, true);
            check("恢复任务栏图标", window.set_skip_taskbar(false));
        }
        check("聚焦", window.set_focus());
    }
}

pub fn tray_handler() -> impl Fn(&TrayIcon, TrayIconEvent) {
    // Windows 双击的第二次抬起也会发 Click，不能把刚打开的窗口又隐藏。
    let double_click = AtomicBool::new(false);
    move |tray, event| match event {
        TrayIconEvent::DoubleClick {
            button: MouseButton::Left,
            ..
        } => {
            double_click.store(true, Ordering::Relaxed);
        }
        TrayIconEvent::Click {
            button: MouseButton::Left,
            button_state,
            ..
        } => {
            if button_state == MouseButtonState::Down {
                double_click.store(false, Ordering::Relaxed);
            } else {
                let action = if double_click.swap(false, Ordering::Relaxed) {
                    Action::Show
                } else {
                    Action::Toggle
                };
                update(tray.app_handle(), action);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::{toggle_action, Action};

    #[test]
    fn minimized_window_is_restored_even_if_reported_visible_or_focused() {
        assert_eq!(toggle_action(true, true, false), Action::Show);
        assert_eq!(toggle_action(true, true, true), Action::Show);
        assert_eq!(toggle_action(false, true, false), Action::Show);
    }

    #[test]
    fn only_a_visible_foreground_window_toggles_to_hidden() {
        assert_eq!(toggle_action(false, false, true), Action::Show);
        assert_eq!(toggle_action(true, false, false), Action::Show);
        assert_eq!(toggle_action(true, false, true), Action::Hide);
    }
}
