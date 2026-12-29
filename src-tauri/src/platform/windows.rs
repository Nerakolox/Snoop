use super::{send_sample, ForegroundSample, FrontmostApp};

use std::collections::VecDeque;
use std::ffi::OsString;
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant, SystemTime};

use windows::core::PCWSTR;
use windows::Win32::Foundation::{HANDLE, HWND, LPARAM, WAIT_TIMEOUT, WPARAM};
use windows::Win32::Storage::FileSystem::{
    GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW,
};
use windows::Win32::System::SystemInformation::OSVERSIONINFOW;
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, WaitForSingleObject, PROCESS_NAME_WIN32,
    PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
};
use windows::Wdk::System::SystemServices::RtlGetVersion;
use windows::Win32::UI::Accessibility::{SetWinEventHook, HWINEVENTHOOK};
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, GetForegroundWindow, GetMessageW, GetWindowThreadProcessId,
    SystemParametersInfoW, TranslateMessage, EVENT_SYSTEM_FOREGROUND, MSG,
    SPI_GETSCREENSAVERRUNNING, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS, WINEVENT_OUTOFCONTEXT,
    WINEVENT_SKIPOWNPROCESS,
};

const DESKTOP_READOBJECTS: u32 = 0x0001;
const UOI_NAME: u32 = 2;

#[link(name = "user32")]
extern "system" {
    fn OpenInputDesktop(dwflags: u32, finherit: i32, dwdesiredaccess: u32) -> *mut core::ffi::c_void;
    fn CloseDesktop(hdesktop: *mut core::ffi::c_void) -> i32;
    fn GetUserObjectInformationW(
        hobj: *mut core::ffi::c_void,
        nindex: u32,
        pvinfo: *mut core::ffi::c_void,
        nlength: u32,
        lpnlengthneeded: *mut u32,
    ) -> i32;
}

fn is_locked_desktop_name(name: &str) -> bool {
    !name.is_empty() && !name.eq_ignore_ascii_case("Default")
}

/// 判定当前 Windows 会话是否处于锁屏、安全桌面（Winlogon/UAC）或屏保状态。
fn is_session_locked() -> bool {
    unsafe {
        let mut screensaver_running: i32 = 0;
        if SystemParametersInfoW(
            SPI_GETSCREENSAVERRUNNING,
            0,
            Some((&mut screensaver_running as *mut i32).cast()),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
        .is_ok()
            && screensaver_running != 0
        {
            return true;
        }

        let desktop = OpenInputDesktop(0, 0, DESKTOP_READOBJECTS);
        if desktop.is_null() {
            // Winlogon / 安全桌面下普通进程无权打开输入桌面，直接视作锁屏/非交互态。
            return true;
        }

        let mut buf = [0u16; 128];
        let mut needed: u32 = 0;
        let ok = GetUserObjectInformationW(
            desktop,
            UOI_NAME,
            buf.as_mut_ptr().cast(),
            (buf.len() * std::mem::size_of::<u16>()) as u32,
            &mut needed,
        );
        let _ = CloseDesktop(desktop);
        if ok != 0 {
            let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
            let name = String::from_utf16_lossy(&buf[..end]);
            if is_locked_desktop_name(&name) {
                return true;
            }
        }
        false
    }
}

const EXECUTABLE_CACHE_CAPACITY: usize = 128;
const EXECUTABLE_CACHE_TTL: Duration = Duration::from_secs(60);

struct CachedProcess {
    pid: u32,
    handle: OwnedHandle,
    exe_path: PathBuf,
}

struct CachedExecutable {
    path: PathBuf,
    file_stamp: Option<(SystemTime, u64)>,
    checked_at: Instant,
    app: FrontmostApp,
}

struct FrontmostCache {
    process: Option<CachedProcess>,
    executables: VecDeque<CachedExecutable>,
}

static FRONTMOST_CACHE: Mutex<FrontmostCache> = Mutex::new(FrontmostCache {
    process: None,
    executables: VecDeque::new(),
});

pub fn get_frontmost_app() -> FrontmostApp {
    // 原生通知和兜底查询共用缓存。先拿锁再读窗口，避免等待期间使用过时的前台快照。
    let mut cache = FRONTMOST_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if is_session_locked() {
        cache.process = None;
        return FrontmostApp::locked();
    }
    let hwnd = unsafe { GetForegroundWindow() };
    let mut pid = 0;
    if !hwnd.0.is_null() {
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    }
    let app = resolve_process(&mut cache, pid);
    drop(cache);
    super::windows_integrity::observe(hwnd, pid, &app);
    app
}

fn resolve_process(cache: &mut FrontmostCache, pid: u32) -> FrontmostApp {
    let FrontmostCache { process, executables } = cache;
    if pid == 0 {
        *process = None;
        return FrontmostApp::unknown();
    }

    if let Some(cached) = process.as_ref() {
        // 同一进程的多个窗口共享 exe。句柄关联进程实例，进程退出后不能仅凭 PID 命中。
        if cached.pid == pid
            && unsafe { WaitForSingleObject(HANDLE(cached.handle.as_raw_handle()), 0) }
                == WAIT_TIMEOUT
        {
            return resolve_executable(executables, &cached.exe_path, false);
        }
    }
    *process = None;

    let Some((handle, can_wait)) = open_foreground_process(pid) else {
        return FrontmostApp::unknown();
    };
    let Some(exe_path) = (unsafe { query_full_process_image_name(HANDLE(handle.as_raw_handle())) })
    else {
        return FrontmostApp::unknown();
    };
    let app = resolve_executable(executables, &exe_path, true);
    if can_wait {
        *process = Some(CachedProcess {
            pid,
            handle,
            exe_path,
        });
    }
    app
}

fn open_foreground_process(pid: u32) -> Option<(OwnedHandle, bool)> {
    // 某些进程允许查询路径但不允许等待。保留原本识别能力，且不缓存无法判断存活的句柄。
    let (handle, can_wait) = unsafe {
        match OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            false,
            pid,
        ) {
            Ok(handle) => (handle, true),
            Err(_) => (
                OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?,
                false,
            ),
        }
    };
    // OpenProcess 成功时返回独占的真实句柄，由 OwnedHandle 自动关闭。
    Some((unsafe { OwnedHandle::from_raw_handle(handle.0) }, can_wait))
}

fn executable_stamp(path: &Path) -> Option<(SystemTime, u64)> {
    let metadata = std::fs::metadata(path).ok()?;
    Some((metadata.modified().ok()?, metadata.len()))
}

fn resolve_executable(
    executables: &mut VecDeque<CachedExecutable>,
    path: &Path,
    check_file: bool,
) -> FrontmostApp {
    let cached = executables
        .iter()
        .position(|entry| entry.path == path)
        .and_then(|index| executables.remove(index));
    let entry = match cached {
        Some(entry)
            if entry.checked_at.elapsed() < EXECUTABLE_CACHE_TTL
                && (!check_file || entry.file_stamp == executable_stamp(path)) =>
        {
            entry
        }
        _ => {
            // 切进程时检查路径上的文件是否更新。固定过期兜底同时间戳、同大小的替换。
            let file_stamp = executable_stamp(path);
            let name = unsafe { read_file_description(path) }.unwrap_or_else(|| {
                path.file_name()
                    .map(|f| f.to_string_lossy().into_owned())
                    .unwrap_or_else(|| "Unknown".to_string())
            });
            CachedExecutable {
                path: path.to_path_buf(),
                file_stamp,
                checked_at: Instant::now(),
                app: FrontmostApp {
                    name,
                    // 继续按 exe 完整路径标识应用，跨进程去重。
                    bundle_id: path.to_string_lossy().into_owned(),
                },
            }
        }
    };
    let app = entry.app.clone();
    if executables.len() == EXECUTABLE_CACHE_CAPACITY {
        executables.pop_back();
    }
    executables.push_front(entry);
    app
}

pub(super) unsafe fn query_full_process_image_name(handle: HANDLE) -> Option<PathBuf> {
    let mut buf: Vec<u16> = vec![0; 1024];
    let mut size: u32 = buf.len() as u32;
    QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, PCWSTR_mut(&mut buf), &mut size).ok()?;
    Some(PathBuf::from(OsString::from_wide(&buf[..size as usize])))
}

// windows crate 中 QueryFullProcessImageNameW 需要 PWSTR，这里手动构造
#[allow(non_snake_case)]
unsafe fn PCWSTR_mut(buf: &mut [u16]) -> windows::core::PWSTR {
    windows::core::PWSTR(buf.as_mut_ptr())
}

unsafe fn read_file_description(exe_path: &Path) -> Option<String> {
    let wide: Vec<u16> = exe_path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let filename = PCWSTR(wide.as_ptr());

    let size = GetFileVersionInfoSizeW(filename, None);
    if size == 0 {
        return None;
    }

    let mut data: Vec<u8> = vec![0; size as usize];
    GetFileVersionInfoW(filename, 0, size, data.as_mut_ptr() as *mut _).ok()?;

    // 先读 \VarFileInfo\Translation 拿真实的 (lang, codepage)，避免猜 040904E4
    let translation_query: Vec<u16> = "\\VarFileInfo\\Translation\0"
        .encode_utf16()
        .collect();
    let mut tr_ptr: *mut core::ffi::c_void = std::ptr::null_mut();
    let mut tr_len: u32 = 0;
    let ok = VerQueryValueW(
        data.as_ptr() as *const _,
        PCWSTR(translation_query.as_ptr()),
        &mut tr_ptr,
        &mut tr_len,
    );
    if !ok.as_bool() || tr_ptr.is_null() || tr_len < 4 {
        return None;
    }

    // 每条 translation 是 2 个 u16：lang、codepage
    let lang = *(tr_ptr as *const u16);
    let codepage = *((tr_ptr as *const u16).offset(1));

    let subblock = format!(
        "\\StringFileInfo\\{:04x}{:04x}\\FileDescription\0",
        lang, codepage
    );
    let subblock_wide: Vec<u16> = subblock.encode_utf16().collect();

    let mut desc_ptr: *mut core::ffi::c_void = std::ptr::null_mut();
    let mut desc_len: u32 = 0;
    let ok = VerQueryValueW(
        data.as_ptr() as *const _,
        PCWSTR(subblock_wide.as_ptr()),
        &mut desc_ptr,
        &mut desc_len,
    );
    if !ok.as_bool() || desc_ptr.is_null() || desc_len == 0 {
        return None;
    }

    let slice = std::slice::from_raw_parts(desc_ptr as *const u16, desc_len as usize);
    // 去掉可能的结尾 \0
    let end = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
    let s = String::from_utf16_lossy(&slice[..end]).trim().to_string();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

pub fn spawn_switch_observer() {
    thread::spawn(|| {
        run_win_event_hook();
    });
}

unsafe extern "system" fn win_event_proc(
    _hook: HWINEVENTHOOK,
    _event: u32,
    _hwnd: HWND,
    _id_object: i32,
    _id_child: i32,
    _thread: u32,
    _time: u32,
) {
    // 直接取当前前台 App，避免 hwnd 是子控件的情况
    let _ = std::panic::catch_unwind(|| send_sample(ForegroundSample::capture(get_frontmost_app)));
}

fn run_win_event_hook() {
    unsafe {
        let hook = SetWinEventHook(
            EVENT_SYSTEM_FOREGROUND,
            EVENT_SYSTEM_FOREGROUND,
            None,
            Some(win_event_proc),
            0,
            0,
            WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
        );

        if hook.0.is_null() {
            eprintln!("⚠️ SetWinEventHook 失败，Windows 前台切换事件不可用（走 300ms 轮询兜底）");
            return;
        }

        println!("✅ Windows SetWinEventHook 观察者已注册");

        // WINEVENT_OUTOFCONTEXT 要求安装 hook 的线程有消息循环
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, HWND(std::ptr::null_mut()), 0, 0).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}

// LPARAM / WPARAM 仅用作签名占位，抑制未用警告
#[allow(dead_code)]
fn _keep_unused_types(_: LPARAM, _: WPARAM) {}

/// 当前系统的 build 号（如 Win10 22H2 = 19045，Win11 23H2 = 22631）。
///
/// 用 `RtlGetVersion` 而不是 `GetVersionExW`：后者受 manifest 里的
/// `supportedOS` 影响，在 Win10 上会撒谎报 6.2。
/// 读不到时返回 0，调用方按最保守的分支处理。
pub fn windows_build_number() -> u32 {
    let mut info = OSVERSIONINFOW {
        dwOSVersionInfoSize: std::mem::size_of::<OSVERSIONINFOW>() as u32,
        ..Default::default()
    };
    // NTSTATUS >= 0 即 STATUS_SUCCESS
    if unsafe { RtlGetVersion(&mut info) }.0 >= 0 {
        info.dwBuildNumber
    } else {
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_name_classifier_distinguishes_default_from_secure_desktops() {
        assert!(!is_locked_desktop_name("Default"));
        assert!(!is_locked_desktop_name("default"));
        assert!(!is_locked_desktop_name(""));
        assert!(is_locked_desktop_name("Winlogon"));
        assert!(is_locked_desktop_name("Screen-saver"));
    }
}
