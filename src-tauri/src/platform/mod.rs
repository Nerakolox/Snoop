use std::sync::mpsc::Sender;
use std::sync::OnceLock;

pub const LOCKED_BUNDLE_ID: &str = "snoop.session.locked";

#[derive(Debug, Clone, PartialEq)]
pub struct FrontmostApp {
    pub name: String,
    pub bundle_id: String,
}

impl FrontmostApp {
    pub fn unknown() -> Self {
        FrontmostApp {
            name: "Unknown".to_string(),
            bundle_id: "unknown.bundle.id".to_string(),
        }
    }

    pub fn locked() -> Self {
        FrontmostApp {
            name: "Locked".to_string(),
            bundle_id: LOCKED_BUNDLE_ID.to_string(),
        }
    }

    pub fn is_locked(&self) -> bool {
        self.bundle_id == LOCKED_BUNDLE_ID
    }

    pub fn is_unknown_placeholder(&self) -> bool {
        self.bundle_id == "unknown.bundle.id" && self.name == "Unknown"
    }
}

pub(crate) struct ForegroundSample {
    pub sequence: u64,
    pub app: FrontmostApp,
}

impl ForegroundSample {
    pub fn capture(query: impl FnOnce() -> FrontmostApp) -> Self {
        use std::sync::atomic::{AtomicU64, Ordering};
        static SEQUENCE: AtomicU64 = AtomicU64::new(0);
        // Stamp before querying, so a slow probe cannot replay a pre-start switch.
        let sequence = SEQUENCE.fetch_add(1, Ordering::Relaxed);
        Self { sequence, app: query() }
    }
}

static SWITCH_SENDER: OnceLock<Sender<ForegroundSample>> = OnceLock::new();

pub(crate) fn set_switch_sender(sender: Sender<ForegroundSample>) {
    let _ = SWITCH_SENDER.set(sender);
}

#[cfg(target_os = "linux")]
pub(crate) fn send_switch(app: FrontmostApp) {
    send_sample(ForegroundSample::capture(|| app));
}

pub(crate) fn send_sample(sample: ForegroundSample) {
    if let Some(sender) = SWITCH_SENDER.get() {
        let _ = sender.send(sample);
    }
}

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub mod permission_panel;
#[cfg(target_os = "macos")]
pub use macos::{
    configure_titlebar, get_frontmost_app, is_accessibility_trusted, macos_major_version,
    spawn_switch_observer,
};

#[cfg(target_os = "windows")]
mod windows;
#[cfg(any(windows, test))]
pub(crate) mod windows_integrity;
#[cfg(target_os = "windows")]
pub use windows::{get_frontmost_app, spawn_switch_observer, windows_build_number};

#[cfg(target_os = "linux")]
pub(crate) mod linux;
#[cfg(target_os = "linux")]
pub use linux::get_frontmost_app;

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
mod fallback;
#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
pub use fallback::{get_frontmost_app, spawn_switch_observer};
