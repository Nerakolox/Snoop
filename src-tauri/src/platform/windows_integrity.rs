//! A confirmed foreground integrity mismatch is a diagnostic only.
//! An inaccessible process is never evidence of missing input.
const HIGH: u32 = 0x3000;
const SYSTEM: u32 = 0x4000;

#[derive(Debug, PartialEq)]
enum Verdict {
    Unknown,
    Normal,
    Elevated,
}

fn confirmed_level(level: Option<u32>, active: bool, same_window: bool) -> Option<u32> {
    level.filter(|_| active && same_window)
}

fn classify(own: Option<u32>, executable: &str, probe: impl FnOnce() -> Option<u32>) -> Verdict {
    let Some(own) = own else {
        return Verdict::Unknown;
    };
    if own >= HIGH {
        return Verdict::Normal;
    }
    if matches!(
        executable.to_ascii_lowercase().as_str(),
        "" | "unknown.bundle.id"
            | "applicationframehost.exe"
            | "lockapp.exe"
            | "winlogon.exe"
            | "logonui.exe"
            | "consent.exe"
            | "shellexperiencehost.exe"
            | "startmenuexperiencehost.exe"
            | "dwm.exe"
    ) {
        return Verdict::Unknown;
    }
    match probe() {
        None | Some(SYSTEM..) => Verdict::Unknown,
        Some(level) if level >= HIGH && level > own => Verdict::Elevated,
        Some(_) => Verdict::Normal,
    }
}

use std::sync::Mutex;
use std::time::{Duration, Instant};

type Window = (usize, u32);

#[derive(Default)]
struct Observation {
    last: Option<Window>,
    confirmed: bool,
    retry_at: Option<Instant>,
    generation: u64,
}

// Keep token and process queries outside the cache lock. A newer observation
// (including a pause or ignore) supersedes any in-flight result.
fn should_notify(
    cache: &Mutex<Observation>,
    key: Window,
    now: Instant,
    eligible: impl Fn() -> bool,
    query: impl FnOnce() -> Verdict,
) -> bool {
    let generation = {
        let mut state = cache.lock().unwrap_or_else(|e| e.into_inner());
        let allowed = eligible();
        if state.last != Some(key) || !allowed {
            state.last = Some(key);
            state.confirmed = false;
            state.retry_at = None;
            state.generation += 1;
        }
        if !allowed || state.confirmed || state.retry_at.is_some_and(|due| now < due) {
            return false;
        }
        state.generation += 1;
        state.retry_at = Some(now + Duration::from_secs(2));
        state.generation
    };
    let result = query();
    let mut state = cache.lock().unwrap_or_else(|e| e.into_inner());
    if state.generation != generation {
        return false;
    }
    if !eligible() {
        state.retry_at = None;
        return false;
    }
    state.confirmed = result != Verdict::Unknown;
    result == Verdict::Elevated
}

#[cfg(windows)]
pub(crate) use native::{initialize, observe};

#[cfg(windows)]
mod native {
    use super::{classify, confirmed_level, should_notify, Observation, Verdict};
    use crate::platform::FrontmostApp;
    use std::mem::size_of;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::path::Path;
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    };
    use std::time::Instant;
    use windows::Win32::Foundation::{HANDLE, HWND, STILL_ACTIVE};
    use windows::Win32::Security::{
        GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, IsValidSid,
        TokenIntegrityLevel, TOKEN_MANDATORY_LABEL, TOKEN_QUERY,
    };
    use windows::Win32::System::Threading::{
        GetCurrentProcess, GetExitCodeProcess, GetProcessInformation, OpenProcess,
        OpenProcessToken, ProcessProtectionLevelInfo, PROCESS_PROTECTION_LEVEL_INFORMATION,
        PROCESS_QUERY_LIMITED_INFORMATION, PROTECTION_LEVEL_NONE,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetDesktopWindow, GetForegroundWindow, GetShellWindow,
        GetWindowThreadProcessId,
    };

    struct Monitor {
        app: tauri::AppHandle,
        paused: Arc<AtomicBool>,
        ignored: Arc<Mutex<Vec<String>>>,
        own: OnceLock<u32>,
        observations: Mutex<Observation>,
    }

    static MONITOR: OnceLock<Monitor> = OnceLock::new();

    pub fn initialize(
        app: tauri::AppHandle,
        paused: Arc<AtomicBool>,
        ignored: Arc<Mutex<Vec<String>>>,
    ) {
        if crate::admin_autostart::is_elevated() {
            return;
        }
        let _ = MONITOR.set(Monitor {
            app,
            paused,
            ignored,
            own: OnceLock::new(),
            observations: Mutex::default(),
        });
    }

    fn integrity(process: HANDLE) -> Option<u32> {
        unsafe {
            let mut token = HANDLE::default();
            OpenProcessToken(process, TOKEN_QUERY, &mut token).ok()?;
            let token = OwnedHandle::from_raw_handle(token.0);
            // Aligned storage for TOKEN_MANDATORY_LABEL and the inline SID.
            let mut buffer = [0usize; 32];
            let mut size = 0;
            GetTokenInformation(
                HANDLE(token.as_raw_handle()),
                TokenIntegrityLevel,
                Some(buffer.as_mut_ptr().cast()),
                std::mem::size_of_val(&buffer) as u32,
                &mut size,
            )
            .ok()?;
            if size < size_of::<TOKEN_MANDATORY_LABEL>() as u32 {
                return None;
            }
            let sid = (*buffer.as_ptr().cast::<TOKEN_MANDATORY_LABEL>()).Label.Sid;
            if sid.0.is_null() || !IsValidSid(sid).as_bool() {
                return None;
            }
            let last = (*GetSidSubAuthorityCount(sid)).checked_sub(1)?;
            Some(*GetSidSubAuthority(sid, last.into()))
        }
    }

    fn foreground_level(hwnd: HWND, pid: u32, path: &Path) -> Option<u32> {
        unsafe {
            if hwnd == GetDesktopWindow() || hwnd == GetShellWindow() {
                return None;
            }
            let mut class = [0; 256];
            let n = GetClassNameW(hwnd, &mut class);
            if n <= 0
                || matches!(
                    String::from_utf16_lossy(&class[..n as usize]).as_str(),
                    "Progman"
                        | "WorkerW"
                        | "Shell_TrayWnd"
                        | "Shell_SecondaryTrayWnd"
                        | "ApplicationFrameWindow"
                        | "Windows.UI.Core.CoreWindow"
                )
            {
                return None;
            }
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let owner = OwnedHandle::from_raw_handle(process.0);
            let process = HANDLE(owner.as_raw_handle());
            let protected = is_protected(process)?;
            if protected
                || crate::platform::windows::query_full_process_image_name(process)? != path
            {
                return None;
            }
            let level = integrity(process);
            let mut exit_code = 0;
            GetExitCodeProcess(process, &mut exit_code).ok()?;
            let mut current = 0;
            GetWindowThreadProcessId(hwnd, Some(&mut current));
            confirmed_level(
                level,
                exit_code == STILL_ACTIVE.0 as u32,
                current == pid && GetForegroundWindow() == hwnd,
            )
        }
    }

    fn is_protected(process: HANDLE) -> Option<bool> {
        unsafe {
            let mut protection = PROCESS_PROTECTION_LEVEL_INFORMATION::default();
            GetProcessInformation(
                process,
                ProcessProtectionLevelInfo,
                std::ptr::addr_of_mut!(protection).cast(),
                size_of::<PROCESS_PROTECTION_LEVEL_INFORMATION>() as u32,
            )
            .ok()?;
            Some(protection.ProtectionLevel != PROTECTION_LEVEL_NONE)
        }
    }

    pub fn observe(hwnd: HWND, pid: u32, app: &FrontmostApp) {
        let Some(monitor) = MONITOR.get() else { return };
        let eligible = || {
            if pid == 0 || pid == std::process::id() || monitor.paused.load(Ordering::Acquire) {
                return false;
            }
            let ignored = monitor.ignored.lock().unwrap_or_else(|e| e.into_inner());
            if crate::settings::is_ignored(&ignored, &app.bundle_id, &app.name) {
                return false;
            }
            drop(ignored);
            let mut current = 0;
            unsafe {
                GetWindowThreadProcessId(hwnd, Some(&mut current));
                current == pid && GetForegroundWindow() == hwnd
            }
        };
        let query = || {
            let path = Path::new(&app.bundle_id);
            let Some(exe) = path.file_name().and_then(|s| s.to_str()) else {
                return Verdict::Unknown;
            };
            // Cache only a successful token read. A transient failure during
            // startup must not permanently disable diagnostics for the process.
            let own = monitor.own.get().copied().or_else(|| {
                let level = integrity(unsafe { GetCurrentProcess() })?;
                let _ = monitor.own.set(level);
                Some(level)
            });
            classify(own, exe, || foreground_level(hwnd, pid, path))
        };
        if should_notify(
            &monitor.observations,
            (hwnd.0 as usize, pid),
            Instant::now(),
            eligible,
            query,
        ) {
            crate::input_status::elevated(&monitor.app, app.name.clone());
        }
    }

    #[test]
    fn reads_current_windows_token_level() {
        let handle =
            unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, std::process::id()) }
                .unwrap();
        let _owner = unsafe { OwnedHandle::from_raw_handle(handle.0) };
        assert_eq!(is_protected(handle), Some(false));
        let own = integrity(handle).unwrap();
        assert_eq!(integrity(unsafe { GetCurrentProcess() }), Some(own));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_window_retries_unknown_and_invalidates_on_pause_ignore_or_focus_change() {
        use std::cell::Cell;
        let cache = Mutex::default();
        let start = Instant::now();
        let paused = Cell::new(false);
        let ignored = Cell::new(false);
        let foreground = Cell::new(true);
        let eligible = || !paused.get() && !ignored.get() && foreground.get();
        let observe = |second, probe: &dyn Fn() -> Verdict| {
            should_notify(
                &cache,
                (42, 123),
                start + Duration::from_secs(second),
                eligible,
                probe,
            )
        };
        let skipped = || panic!("unexpected token query");
        paused.set(true);
        assert!(!observe(0, &skipped));
        paused.set(false);
        assert!(observe(1, &|| Verdict::Elevated));
        for tick in 2..10 {
            assert!(!observe(tick, &skipped));
        }
        ignored.set(true);
        assert!(!observe(10, &skipped));
        ignored.set(false);
        assert!(!observe(11, &|| Verdict::Unknown));
        assert!(!observe(12, &skipped));
        assert!(observe(13, &|| Verdict::Elevated));
        for gate in [&paused, &ignored, &foreground] {
            let initial = gate.get();
            gate.set(!initial);
            assert!(!observe(15, &skipped));
            gate.set(initial);
            assert!(!observe(16, &|| {
                gate.set(!initial);
                Verdict::Elevated
            }));
            gate.set(initial);
            assert!(observe(17, &|| Verdict::Elevated));
            assert!(!observe(20, &skipped));
        }
    }

    #[test]
    fn only_confirmed_high_foreground_is_reported() {
        let medium = Some(0x2000);
        assert_eq!(
            classify(medium, "test.exe", || Some(HIGH)),
            Verdict::Elevated
        );
        assert_eq!(classify(medium, "test.exe", || medium), Verdict::Normal);
        assert_eq!(
            classify(medium, "test.exe", || Some(SYSTEM)),
            Verdict::Unknown
        );
        assert_eq!(
            classify(Some(HIGH), "test.exe", || panic!()),
            Verdict::Normal
        );
        assert_eq!(classify(None, "test.exe", || panic!()), Verdict::Unknown);
        for host in [
            "ApplicationFrameHost.exe",
            "LOCKAPP.EXE",
            "LogonUI.exe",
            "unknown.bundle.id",
        ] {
            assert_eq!(classify(medium, host, || panic!()), Verdict::Unknown);
        }
        for (level, active, same_window) in [
            (None, true, true),        // access denied or protected process
            (Some(HIGH), false, true), // exited
            (Some(HIGH), true, false), // stale HWND/PID
        ] {
            assert_eq!(
                classify(medium, "test.exe", || confirmed_level(
                    level,
                    active,
                    same_window
                )),
                Verdict::Unknown
            );
        }
    }
}
