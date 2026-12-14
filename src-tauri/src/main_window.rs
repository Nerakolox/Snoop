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
        if let Err(err) = window.hide() {
            eprintln!("[window] 隐藏失败: {err}");
            return;
        }
        #[cfg(target_os = "windows")]
        check("隐藏任务栏图标", window.set_skip_taskbar(true));
    } else {
        // show 只改变可见性。先还原最小化状态，再请求焦点。
        check("显示", window.show());
        check("还原", window.unminimize());
        #[cfg(target_os = "windows")]
        check("恢复任务栏图标", window.set_skip_taskbar(false));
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
