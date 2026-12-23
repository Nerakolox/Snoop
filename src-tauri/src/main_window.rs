use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{
    tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconEvent},
    AppHandle, Manager,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    Show,
    Hide,
    StartHidden,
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

#[cfg(any(windows, test))]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Phase {
    #[default]
    Visible,
    Warm(u64),
    // 控制器已隐藏。TrySuspend 是异步请求，不保证一定成功。
    Hidden,
}

#[cfg(any(windows, test))]
#[derive(Default)]
struct Lifecycle {
    phase: Phase,
    generation: u64,
}

#[cfg(any(windows, test))]
impl Lifecycle {
    fn hide(&mut self, immediate: bool) -> Option<Phase> {
        if self.phase != Phase::Visible {
            return None;
        }
        self.generation = self.generation.wrapping_add(1);
        self.phase = if immediate {
            Phase::Hidden
        } else {
            Phase::Warm(self.generation)
        };
        Some(self.phase)
    }

    fn expire(&mut self, generation: u64) -> bool {
        if self.phase != Phase::Warm(generation) {
            return false;
        }
        self.phase = Phase::Hidden;
        true
    }

    fn show(&mut self) -> Phase {
        std::mem::take(&mut self.phase)
    }
}

#[cfg(windows)]
type WindowState = std::sync::Mutex<Lifecycle>;

// 短暂隐藏时保留 WebView2 的合成表面。前端单独暂停绘制和轮询，
// 不伪造浏览器的 visibilitychange（该事件还负责释放 WebGL 资源）。
#[cfg(windows)]
fn pause_ui(webview: &tauri::Webview, paused: bool) {
    if let Err(err) = webview.eval(format!(
        "document.documentElement.toggleAttribute('data-window-hidden', {paused});
         document.dispatchEvent(new Event('snoop-window-visibility'));"
    )) {
        eprintln!("[window] 同步前端可见性失败: {err}");
    }
}

#[cfg(windows)]
fn hide_webview(webview: &tauri::Webview) {
    if let Err(err) = webview.hide() {
        eprintln!("[window] 隐藏 WebView2 失败: {err}");
        return;
    }
    suspend_if_hidden(webview);
}

#[cfg(windows)]
fn background(window: &tauri::WebviewWindow, immediate: bool) {
    let next = window
        .state::<WindowState>()
        .lock()
        .unwrap()
        .hide(immediate);
    match next {
        Some(Phase::Hidden) => hide_webview(window.as_ref()),
        Some(Phase::Warm(generation)) => {
            pause_ui(window.as_ref(), true);
            let main = window.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(10)).await;
                let app = main.app_handle().clone();
                let _ = app.run_on_main_thread(move || {
                    // 还原再隐藏时，上一轮定时器不能提前休眠新一轮窗口。
                    if !matches!(main.is_visible(), Ok(false))
                        && !matches!(main.is_minimized(), Ok(true))
                    {
                        return;
                    }
                    let expired = main
                        .state::<WindowState>()
                        .lock()
                        .unwrap()
                        .expire(generation);
                    if expired {
                        hide_webview(main.as_ref());
                    }
                });
            });
        }
        _ => {}
    }
}

#[cfg(windows)]
fn foreground(window: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_3;
    use windows_core::Interface;

    let previous = window.state::<WindowState>().lock().unwrap().show();
    if previous == Phase::Visible {
        return;
    }
    let webview = window.as_ref();
    if previous == Phase::Hidden {
        // 先唤醒控制器，再恢复子窗口。旧运行时仍可通过 IsVisible 自动唤醒。
        let _ = webview.with_webview(|platform| unsafe {
            if let Ok(core) = platform
                .controller()
                .CoreWebView2()
                .and_then(|c| c.cast::<ICoreWebView2_3>())
            {
                if let Err(err) = core.Resume() {
                    eprintln!("[window] 唤醒 WebView2 失败: {err}");
                }
            }
        });
        if let Err(err) = webview.show() {
            eprintln!("[window] 显示 WebView2 失败: {err}");
        }
    }
    pause_ui(webview, false);
}

#[cfg(windows)]
pub fn page_loaded(webview: &tauri::Webview) {
    // 首次加载可能早于 setup 中的 watch_minimize。此时尚未发起隐藏请求。
    let Some(state) = webview.try_state::<WindowState>() else {
        return;
    };
    let phase = state.lock().unwrap().phase;
    match phase {
        Phase::Visible => {}
        Phase::Warm(_) => pause_ui(webview, true),
        Phase::Hidden => suspend_if_hidden(webview),
    }
}

// TrySuspend 保留页面，暂停脚本计时器和动画，并自动降低内存目标。
#[cfg(windows)]
fn suspend_if_hidden(webview: &tauri::Webview) {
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
    window.manage(WindowState::default());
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
            if minimized {
                background(&main, false);
            } else {
                foreground(&main);
            }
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
    if matches!(action, Action::Hide | Action::StartHidden) {
        // macOS 上 window.hide()（orderOut:）已会更新遮挡态与 document.hidden；
        // 不调用 Webview::hide()，避免 WKWebView.setHidden 在恢复时触发额外的 CoreAnimation 表面重分配。
        if let Err(err) = window.hide() {
            eprintln!("[window] 隐藏失败: {err}");
            return;
        }
        #[cfg(target_os = "windows")]
        {
            background(&window, action == Action::StartHidden);
            check("隐藏任务栏图标", window.set_skip_taskbar(true));
        }
    } else {
        // macOS 上经 ⌘H（NSApplication::hide:）隐藏后，点击托盘图标不会自动取消隐藏 NSApp；
        // 若不先调用 app.show()（unhide），ns_window.isVisible() 会保持 false，tao 的 set_focus() 也会跳过激活。
        #[cfg(target_os = "macos")]
        check("取消隐藏应用", app.show());
        #[cfg(windows)]
        foreground(&window);
        // show 只改变可见性。先还原最小化状态，再请求焦点。
        check("显示", window.show());
        check("还原", window.unminimize());
        #[cfg(target_os = "windows")]
        {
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
    use super::{toggle_action, Action, Lifecycle, Phase};

    #[test]
    fn quick_restore_cancels_only_the_previous_sleep() {
        let mut state = Lifecycle::default();
        let Some(Phase::Warm(first)) = state.hide(false) else {
            panic!()
        };
        assert_eq!(state.hide(false), None);
        assert_eq!(state.show(), Phase::Warm(first));
        assert!(!state.expire(first));
        let Some(Phase::Warm(second)) = state.hide(false) else {
            panic!()
        };
        assert!(!state.expire(first));
        assert!(state.expire(second));
        assert!(!state.expire(second));
        assert_eq!(state.show(), Phase::Hidden);
        assert_eq!(state.show(), Phase::Visible);
    }

    #[test]
    fn silent_start_skips_grace_period() {
        let mut state = Lifecycle::default();
        assert_eq!(state.hide(true), Some(Phase::Hidden));
        assert_eq!(state.show(), Phase::Hidden);
        assert!(matches!(state.hide(false), Some(Phase::Warm(_))));
    }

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
