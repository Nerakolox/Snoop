use super::FrontmostApp;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

mod bus;
mod x11;

const POLL: Duration = Duration::from_millis(300);
const FOCUS_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Session {
    X11,
    Wayland,
    Unsupported,
}

fn detect(kind: &str, display: bool, wayland: bool) -> Session {
    if wayland || kind.eq_ignore_ascii_case("wayland") {
        Session::Wayland
    } else if display && kind.eq_ignore_ascii_case("x11") {
        Session::X11
    } else {
        Session::Unsupported
    }
}

fn session() -> Session {
    static SESSION: OnceLock<Session> = OnceLock::new();
    *SESSION.get_or_init(|| {
        let present = |key| std::env::var_os(key).is_some_and(|value| !value.is_empty());
        detect(
            &std::env::var("XDG_SESSION_TYPE").unwrap_or_default(),
            present("DISPLAY"),
            present("WAYLAND_DISPLAY") || present("WAYLAND_SOCKET"),
        )
    })
}

#[derive(Default)]
struct Focus {
    app: Option<FrontmostApp>,
    seen: Option<Instant>,
}

impl Focus {
    fn current(&self) -> Option<&FrontmostApp> {
        self.seen.filter(|seen| seen.elapsed() < FOCUS_TIMEOUT)?;
        self.app.as_ref()
    }

    fn update(&mut self, app: Option<FrontmostApp>) {
        self.app = app;
        self.seen = Some(Instant::now());
    }
}

static FOCUS: Mutex<Focus> = Mutex::new(Focus {
    app: None,
    seen: None,
});
static INPUT_FAILED: AtomicBool = AtomicBool::new(false);
static INPUT_BUCKET_READY: AtomicBool = AtomicBool::new(false);

pub(crate) fn select_bucket(app: &FrontmostApp) {
    let focus = FOCUS.lock().unwrap_or_else(|error| error.into_inner());
    let matches = focus
        .current()
        .is_some_and(|current| current.bundle_id == app.bundle_id);
    INPUT_BUCKET_READY.store(matches, Ordering::Release);
}

pub(crate) fn accepts_input() -> bool {
    INPUT_BUCKET_READY.load(Ordering::Acquire) && has_focus()
}

pub fn get_frontmost_app() -> FrontmostApp {
    FOCUS
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .current()
        .cloned()
        .unwrap_or_else(FrontmostApp::unknown)
}

pub(crate) fn has_focus() -> bool {
    FOCUS
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .current()
        .is_some()
}

pub(crate) fn native_x11() -> bool {
    session() == Session::X11
}

pub(crate) fn input_failed() {
    INPUT_FAILED.store(true, Ordering::Relaxed);
}

pub(crate) fn input_available() -> bool {
    native_x11() && !INPUT_FAILED.load(Ordering::Relaxed)
}

pub(crate) fn status() -> (bool, &'static str) {
    let reason = match session() {
        Session::Unsupported => "linux_unsupported",
        Session::Wayland if has_focus() => "linux_wayland_focus",
        Session::Wayland => "linux_wayland_waiting",
        Session::X11 if !has_focus() => "linux_x11_unavailable",
        Session::X11 if !input_available() => "linux_input_unavailable",
        Session::X11 => "granted",
    };
    (reason == "granted", reason)
}

pub(crate) fn observe(paused: Arc<AtomicBool>, ignored: Arc<Mutex<Vec<String>>>) {
    let kind = session();
    if kind == Session::Unsupported {
        return;
    }
    std::thread::spawn(move || {
        let mut guard = bus::SessionGuard::default();
        let mut bridge = None;
        loop {
            if kind == Session::X11 {
                std::thread::sleep(POLL);
            }
            let available = !paused.load(Ordering::Relaxed) && guard.unlocked();
            let app = match kind {
                Session::X11 => available.then(x11::current).flatten(),
                Session::Wayland => bus::poll(&mut bridge, available),
                Session::Unsupported => return,
            };
            let app = app.filter(|app| {
                !paused.load(Ordering::Relaxed)
                    && !ignored
                        .lock()
                        .unwrap_or_else(|error| error.into_inner())
                        .iter()
                        .any(|entry| entry == &app.bundle_id || entry == &app.name)
            });
            let mut focus = FOCUS.lock().unwrap_or_else(|error| error.into_inner());
            let changed = focus.app.as_ref().map(|item| &item.bundle_id)
                != app.as_ref().map(|item| &item.bundle_id);
            if changed {
                INPUT_BUCKET_READY.store(false, Ordering::Release);
            }
            focus.update(app.clone());
            drop(focus);
            if changed {
                super::send_switch(app.unwrap_or_else(FrontmostApp::unknown));
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn xwayland_never_enables_the_x11_listener() {
        assert_eq!(detect("wayland", true, false), Session::Wayland);
        assert_eq!(detect("x11", true, true), Session::Wayland);
        assert_eq!(detect("", true, true), Session::Wayland);
        assert_eq!(detect("", true, false), Session::Unsupported);
        assert_eq!(detect("x11", false, false), Session::Unsupported);
        assert_eq!(detect("x11", true, false), Session::X11);
    }

    #[test]
    fn focus_expires_and_can_be_revoked() {
        let mut focus = Focus::default();
        focus.update(Some(FrontmostApp {
            name: "Editor".into(),
            bundle_id: "editor".into(),
        }));
        assert!(focus.current().is_some());
        focus.seen = Some(Instant::now() - FOCUS_TIMEOUT);
        assert!(focus.current().is_none());
        focus.update(None);
        assert!(focus.current().is_none());
    }
}
