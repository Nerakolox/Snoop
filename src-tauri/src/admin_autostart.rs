use std::{
    ffi::OsString,
    mem::size_of,
    os::windows::ffi::OsStrExt,
    path::{Path, PathBuf},
    process::Command,
    sync::mpsc,
    thread,
};
use tauri::{AppHandle, Manager};
use tauri_plugin_autostart::AutoLaunchManager;
use windows::{
    core::{w, Interface, BSTR, HSTRING, PCWSTR, PWSTR, VARIANT},
    Win32::{
        Foundation::{
            CloseHandle, GetLastError, LocalFree, ERROR_ALREADY_EXISTS, ERROR_CANCELLED,
            ERROR_FILE_NOT_FOUND, HANDLE, HLOCAL, VARIANT_FALSE, WAIT_ABANDONED, WAIT_OBJECT_0,
        },
        Security::{
            Authorization::{
                ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
                SDDL_REVISION_1,
            },
            DuplicateTokenEx, GetTokenInformation, SecurityImpersonation, TokenPrimary, TokenUser,
            PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, SECURITY_MAX_SID_SIZE, TOKEN_ADJUST_DEFAULT,
            TOKEN_ADJUST_SESSIONID, TOKEN_ASSIGN_PRIMARY, TOKEN_DUPLICATE, TOKEN_QUERY, TOKEN_USER,
        },
        System::{
            Com::{
                CoCreateInstance, CoInitializeEx, CoUninitialize, IDispatch, IServiceProvider,
                CLSCTX_INPROC_SERVER, CLSCTX_LOCAL_SERVER, COINIT_APARTMENTTHREADED,
            },
            TaskScheduler::*,
            Threading::{
                CreateEventW, CreateMutexW, CreateProcessWithTokenW, GetCurrentProcess,
                GetExitCodeProcess, OpenEventW, OpenMutexW, OpenProcess, OpenProcessToken,
                QueryFullProcessImageNameW, ReleaseMutex, SetEvent, WaitForSingleObject,
                CREATE_PROCESS_LOGON_FLAGS, EVENT_MODIFY_STATE, INFINITE, PROCESS_CREATION_FLAGS,
                PROCESS_INFORMATION, PROCESS_NAME_FORMAT, PROCESS_QUERY_LIMITED_INFORMATION,
                PROCESS_SYNCHRONIZE, STARTUPINFOW, SYNCHRONIZATION_ACCESS_RIGHTS,
            },
        },
        UI::{
            Shell::{
                IShellBrowser, IShellDispatch2, IShellFolderViewDual, IShellView, IShellWindows,
                IsUserAnAdmin, ShellExecuteExW, ShellWindows, CSIDL_DESKTOP, SEE_MASK_NOASYNC,
                SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW, SID_STopLevelBrowser, SVGIO_BACKGROUND,
                SWC_DESKTOP, SWFO_NEEDDISPATCH,
            },
            WindowsAndMessaging::{
                AllowSetForegroundWindow, GetShellWindow, GetWindowThreadProcessId, ASFW_ANY,
                SW_SHOWNORMAL,
            },
        },
    },
};

const HELPER: &str = "--configure-admin-autostart";
const CLEANUP: &str = "--remove-admin-autostart-tasks";
const WAIT_PID: &str = "--wait-pid";
const NO_AUTO_ELEVATE: &str = "--no-auto-elevate";
const PREFIX: &str = "Snoop - Login - ";
const ARGS: &str = "--autostart";
const WAIT_TIMEOUT_MS: u32 = 15_000;
const SYNCHRONIZE_RIGHT: SYNCHRONIZATION_ACCESS_RIGHTS =
    SYNCHRONIZATION_ACCESS_RIGHTS(PROCESS_SYNCHRONIZE.0);

struct OwnedHandle(HANDLE);

impl OwnedHandle {
    fn new(handle: HANDLE) -> Self {
        Self(handle)
    }

    fn into_raw(self) -> usize {
        let raw = self.0 .0 as usize;
        std::mem::forget(self);
        raw
    }
}

impl Drop for OwnedHandle {
    fn drop(&mut self) {
        if !self.0.is_invalid() && !self.0 .0.is_null() {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
}

struct SecurityDescriptor(PSECURITY_DESCRIPTOR);

impl SecurityDescriptor {
    fn from_sddl(sddl: &str) -> windows::core::Result<Self> {
        let mut raw = PSECURITY_DESCRIPTOR::default();
        let wide = HSTRING::from(sddl);
        unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                PCWSTR(wide.as_ptr()),
                SDDL_REVISION_1,
                &mut raw,
                None,
            )?;
        }
        Ok(Self(raw))
    }

    fn attributes(&self) -> SECURITY_ATTRIBUTES {
        SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: self.0 .0,
            bInheritHandle: false.into(),
        }
    }
}

impl Drop for SecurityDescriptor {
    fn drop(&mut self) {
        if !self.0 .0.is_null() {
            unsafe {
                let _ = LocalFree(HLOCAL(self.0 .0));
            }
        }
    }
}

pub(crate) fn is_elevated() -> bool {
    unsafe { IsUserAnAdmin().as_bool() }
}

struct Apartment;

impl Apartment {
    fn init() -> windows::core::Result<Self> {
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()? };
        Ok(Self)
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

fn current_sid() -> windows::core::Result<String> {
    #[repr(C)]
    struct UserBuffer {
        user: TOKEN_USER,
        sid: [u8; SECURITY_MAX_SID_SIZE as usize],
    }

    unsafe {
        let mut token = HANDLE::default();
        OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token)?;
        let mut buffer = UserBuffer {
            user: TOKEN_USER::default(),
            sid: [0; SECURITY_MAX_SID_SIZE as usize],
        };
        let result = GetTokenInformation(
            token,
            TokenUser,
            Some(std::ptr::addr_of_mut!(buffer).cast()),
            size_of::<UserBuffer>() as u32,
            &mut 0,
        );
        let _ = CloseHandle(token);
        result?;
        let mut sid = PWSTR::null();
        ConvertSidToStringSidW(buffer.user.User.Sid, &mut sid)?;
        let value = sid.to_string();
        let _ = LocalFree(HLOCAL(sid.0.cast()));
        Ok(value?)
    }
}

struct Scheduler {
    service: ITaskService,
    root: ITaskFolder,
    sid: String,
    name: BSTR,
    exe: PathBuf,
}

impl Scheduler {
    fn connect() -> windows::core::Result<Self> {
        let sid = current_sid()?;
        let name = BSTR::from(format!("{PREFIX}{sid}"));
        let exe = std::env::current_exe()?;
        let empty = VARIANT::default();
        unsafe {
            let service: ITaskService =
                CoCreateInstance(&TaskScheduler, None, CLSCTX_INPROC_SERVER)?;
            service.Connect(&empty, &empty, &empty, &empty)?;
            let root = service.GetFolder(&BSTR::from("\\"))?;
            Ok(Self {
                service,
                root,
                sid,
                name,
                exe,
            })
        }
    }

    fn matches_exe(&self, task: &IRegisteredTask) -> windows::core::Result<bool> {
        unsafe {
            let actions = task.Definition()?.Actions()?;
            let mut count = 0;
            actions.Count(&mut count)?;
            if count != 1 {
                return Ok(false);
            }
            let action: IExecAction = actions.get_Item(1)?.cast()?;
            let mut path = BSTR::new();
            let mut args = BSTR::new();
            action.Path(&mut path)?;
            action.Arguments(&mut args)?;
            Ok(path
                .to_string()
                .eq_ignore_ascii_case(&self.exe.to_string_lossy())
                && args.to_string() == ARGS)
        }
    }

    fn enabled(&self) -> windows::core::Result<bool> {
        unsafe {
            let task = match self.root.GetTask(&self.name) {
                Ok(task) => task,
                Err(error) if error.code() == ERROR_FILE_NOT_FOUND.to_hresult() => {
                    return Ok(false)
                }
                Err(error) => return Err(error),
            };
            let mut level = TASK_RUNLEVEL_TYPE::default();
            task.Definition()?.Principal()?.RunLevel(&mut level)?;
            Ok(task.Enabled()?.as_bool()
                && level == TASK_RUNLEVEL_HIGHEST
                && self.matches_exe(&task)?)
        }
    }

    fn definition(&self) -> windows::core::Result<ITaskDefinition> {
        let user = BSTR::from(self.sid.as_str());
        unsafe {
            let definition = self.service.NewTask(0)?;
            let principal = definition.Principal()?;
            principal.SetUserId(&user)?;
            principal.SetLogonType(TASK_LOGON_INTERACTIVE_TOKEN)?;
            principal.SetRunLevel(TASK_RUNLEVEL_HIGHEST)?;
            let trigger: ILogonTrigger =
                definition.Triggers()?.Create(TASK_TRIGGER_LOGON)?.cast()?;
            trigger.SetUserId(&user)?;
            let settings = definition.Settings()?;
            settings.SetDisallowStartIfOnBatteries(VARIANT_FALSE)?;
            settings.SetStopIfGoingOnBatteries(VARIANT_FALSE)?;
            settings.SetExecutionTimeLimit(&BSTR::from("PT0S"))?;
            settings.SetAllowDemandStart(VARIANT_FALSE)?;
            let action: IExecAction = definition.Actions()?.Create(TASK_ACTION_EXEC)?.cast()?;
            action.SetPath(&BSTR::from(self.exe.to_string_lossy().as_ref()))?;
            action.SetArguments(&BSTR::from(ARGS))?;
            Ok(definition)
        }
    }

    fn security_descriptor(&self) -> VARIANT {
        let security = format!("D:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FR;;;{})", self.sid);
        VARIANT::from(security.as_str())
    }

    fn change(&self, enable: bool) -> windows::core::Result<()> {
        unsafe {
            if enable {
                self.root.RegisterTaskDefinition(
                    &self.name,
                    &self.definition()?,
                    TASK_CREATE_OR_UPDATE.0 | TASK_DONT_ADD_PRINCIPAL_ACE.0,
                    &VARIANT::from(self.sid.as_str()),
                    &VARIANT::default(),
                    TASK_LOGON_INTERACTIVE_TOKEN,
                    &self.security_descriptor(),
                )?;
            } else if self.matches_exe(&self.root.GetTask(&self.name)?)? {
                self.root.DeleteTask(&self.name, 0)?;
            }
        }
        Ok(())
    }

    fn uninstall(&self) -> windows::core::Result<()> {
        unsafe {
            let tasks = self.root.GetTasks(0)?;
            for index in (1..=tasks.Count()?).rev() {
                let task = tasks.get_Item(&VARIANT::from(index))?;
                let name = task.Name()?;
                if name.to_string().starts_with(PREFIX) && self.matches_exe(&task).unwrap_or(false)
                {
                    self.root.DeleteTask(&name, 0)?;
                }
            }
        }
        Ok(())
    }
}

fn run_helper(action: &str, sid: Option<&str>) -> Result<(), String> {
    if cfg!(debug_assertions) || !unsafe { IsUserAnAdmin().as_bool() } {
        return Err("admin-required".into());
    }
    let _apartment = Apartment::init().map_err(|error| error.to_string())?;
    let scheduler = Scheduler::connect().map_err(|error| error.to_string())?;
    if action == CLEANUP {
        return scheduler.uninstall().map_err(|error| error.to_string());
    }
    if sid != Some(&scheduler.sid) {
        return Err("wrong-account".into());
    }
    scheduler
        .change(action == "enable")
        .map_err(|error| error.to_string())
}

pub(crate) fn helper_exit_code() -> Option<i32> {
    let mut args = std::env::args_os().skip(1);
    let command = args.next()?;
    let result = if command == CLEANUP && args.next().is_none() {
        run_helper(CLEANUP, None)
    } else if command == HELPER {
        let action = args.next().and_then(|arg| arg.into_string().ok());
        let sid = args.next().and_then(|arg| arg.into_string().ok());
        match action.as_deref() {
            Some(action @ ("enable" | "disable")) if args.next().is_none() => {
                run_helper(action, sid.as_deref())
            }
            _ => return Some(1),
        }
    } else {
        return None;
    };
    Some(match result {
        Ok(()) => 0,
        Err(error) if error == "wrong-account" => 2,
        Err(error) => {
            eprintln!("[autostart] {error}");
            1
        }
    })
}

impl Scheduler {
    fn request_change(&self, enable: bool) -> Result<(), String> {
        if unsafe { IsUserAnAdmin().as_bool() } {
            return self.change(enable).map_err(|error| error.to_string());
        }

        let action = if enable { "enable" } else { "disable" };
        let exe = HSTRING::from(self.exe.as_os_str());
        let params = HSTRING::from(format!("{HELPER} {action} {}", self.sid));
        let mut request = SHELLEXECUTEINFOW {
            cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC,
            lpVerb: w!("runas"),
            lpFile: PCWSTR(exe.as_ptr()),
            lpParameters: PCWSTR(params.as_ptr()),
            ..Default::default()
        };
        unsafe {
            if let Err(error) = ShellExecuteExW(&mut request) {
                return Err(if error.code() == ERROR_CANCELLED.to_hresult() {
                    "cancelled".into()
                } else {
                    error.to_string()
                });
            }
            let process = request.hProcess;
            let mut code = 1;
            let succeeded = WaitForSingleObject(process, INFINITE) == WAIT_OBJECT_0
                && GetExitCodeProcess(process, &mut code).is_ok();
            let _ = CloseHandle(process);
            match (succeeded, code) {
                (true, 0) => Ok(()),
                (true, 2) => Err("wrong-account".into()),
                _ => Err("task-change-failed".into()),
            }
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Mode {
    Off,
    Normal,
    Admin,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Serialize)]
pub(crate) struct Status {
    pub(crate) mode: Mode,
    pub(crate) elevated: bool,
}

fn switch_mode(
    normal: bool,
    admin: bool,
    target: Mode,
    set_normal: impl Fn(bool) -> Result<(), String>,
    set_admin: impl FnOnce(bool) -> Result<(), String>,
) -> Result<(), String> {
    let change_normal = normal != (target == Mode::Normal);
    if change_normal {
        set_normal(!normal)?;
    }
    if admin != (target == Mode::Admin) {
        if let Err(error) = set_admin(!admin) {
            if change_normal {
                set_normal(normal)?;
            }
            return Err(error);
        }
    }
    Ok(())
}

fn parse_wait_pid(args: impl IntoIterator<Item = OsString>) -> Option<u32> {
    let mut iter = args.into_iter();
    while let Some(arg) = iter.next() {
        if arg == WAIT_PID {
            return iter
                .next()
                .and_then(|value| value.into_string().ok())
                .and_then(|text| text.parse::<u32>().ok())
                .filter(|&pid| pid != 0);
        }
    }
    None
}

#[cfg(any(not(debug_assertions), test))]
fn should_auto_elevate(no_auto_elevate: bool, elevated: bool, admin_task_enabled: bool) -> bool {
    !no_auto_elevate && !elevated && admin_task_enabled
}

#[cfg(any(not(debug_assertions), test))]
fn auto_elevate_args(autostart: bool) -> &'static str {
    if autostart {
        "--autostart --no-auto-elevate"
    } else {
        "--no-auto-elevate"
    }
}

fn relaunch_args(pid: u32) -> String {
    format!("{WAIT_PID} {pid} {NO_AUTO_ELEVATE}")
}

fn sanitize_object_token(text: &str) -> String {
    text.chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_') {
                ch
            } else {
                '_'
            }
        })
        .collect()
}

fn restart_mutex_name(pid: u32) -> String {
    format!("Local\\Snoop-Restart-{pid}")
}

fn activation_event_name(identifier: &str, sid: &str) -> String {
    format!(
        "Local\\Snoop-Show-{}-{sid}",
        sanitize_object_token(identifier)
    )
}

fn restart_mutex_sddl(sid: &str) -> String {
    format!("D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;0x00100000;;;{sid})S:(ML;;NW;;;ME)")
}

fn activation_event_sddl(sid: &str) -> String {
    format!("D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;0x0002;;;{sid})S:(ML;;NW;;;ME)")
}

fn command_line_wide(exe: &Path, params: &str) -> Vec<u16> {
    let mut wide = Vec::new();
    wide.push(b'"' as u16);
    wide.extend(exe.as_os_str().encode_wide());
    wide.push(b'"' as u16);
    if !params.is_empty() {
        wide.push(b' ' as u16);
        wide.extend(params.encode_utf16());
    }
    wide.push(0);
    wide
}

fn process_matches_current_exe(process: HANDLE) -> bool {
    let Ok(current) = std::env::current_exe() else {
        return false;
    };
    let mut buffer = vec![0u16; 1024];
    let mut len = buffer.len() as u32;
    let ok = unsafe {
        QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_FORMAT(0),
            PWSTR(buffer.as_mut_ptr()),
            &mut len,
        )
        .is_ok()
    };
    if !ok || len == 0 {
        return false;
    }
    let path = String::from_utf16_lossy(&buffer[..len as usize]);
    path.eq_ignore_ascii_case(&current.to_string_lossy())
}

fn wait_for_restart_mutex(pid: u32, timeout_ms: u32) -> bool {
    let name = HSTRING::from(restart_mutex_name(pid));
    let Ok(raw) = (unsafe { OpenMutexW(SYNCHRONIZE_RIGHT, false, &name) }) else {
        return false;
    };
    let mutex = OwnedHandle::new(raw);
    let waited = unsafe { WaitForSingleObject(mutex.0, timeout_ms) };
    if waited == WAIT_OBJECT_0 || waited == WAIT_ABANDONED {
        unsafe {
            let _ = ReleaseMutex(mutex.0);
        }
    }
    true
}

pub(crate) fn wait_for_previous_instance() {
    let Some(pid) = parse_wait_pid(std::env::args_os().skip(1)) else {
        return;
    };
    if pid == std::process::id() {
        return;
    }
    // 先等待跨特权级别的退出哨兵互斥锁（支持管理员 -> 普通权限降权重启）。
    let _ = wait_for_restart_mutex(pid, WAIT_TIMEOUT_MS);
    // 再确认原进程句柄已完全终止，避免文件锁或单实例窗口尚未释放。
    if let Ok(raw) =
        unsafe { OpenProcess(PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }
    {
        let process = OwnedHandle::new(raw);
        if process_matches_current_exe(process.0) {
            unsafe {
                let _ = WaitForSingleObject(process.0, WAIT_TIMEOUT_MS);
            }
        }
    }
}

/// 跨完整性级别的单实例唤醒：已运行的管理员实例也能被普通权限双击唤起，无需弹 UAC。
pub(crate) fn try_activate_running_instance(identifier: &str, autostart: bool) -> bool {
    let Ok(sid) = current_sid() else {
        return false;
    };
    let name = HSTRING::from(activation_event_name(identifier, &sid));
    let Ok(raw) = (unsafe { OpenEventW(EVENT_MODIFY_STATE, false, &name) }) else {
        return false;
    };
    let event = OwnedHandle::new(raw);
    if !autostart {
        unsafe {
            let _ = AllowSetForegroundWindow(ASFW_ANY);
            let _ = SetEvent(event.0);
        }
    }
    true
}

pub(crate) fn start_activation_listener(app: &AppHandle) {
    let Ok(sid) = current_sid() else {
        return;
    };
    let Ok(sd) = SecurityDescriptor::from_sddl(&activation_event_sddl(&sid)) else {
        return;
    };
    let sa = sd.attributes();
    let name = HSTRING::from(activation_event_name(&app.config().identifier, &sid));
    let Ok(raw) = (unsafe { CreateEventW(Some(&sa), false, false, &name) }) else {
        return;
    };
    let event = OwnedHandle::new(raw);
    if unsafe { GetLastError() } == ERROR_ALREADY_EXISTS {
        return;
    }
    let handle_raw = event.into_raw();
    let app = app.clone();
    if let Err(error) = thread::Builder::new()
        .name("snoop-win-activate".into())
        .spawn(move || {
            let event = OwnedHandle::new(HANDLE(handle_raw as *mut _));
            loop {
                if unsafe { WaitForSingleObject(event.0, INFINITE) } != WAIT_OBJECT_0 {
                    break;
                }
                let target = app.clone();
                let _ = app.run_on_main_thread(move || {
                    crate::main_window::update(&target, crate::main_window::Action::Show);
                });
            }
        })
    {
        // 线程启动失败时收回句柄，避免泄漏。
        let _ = OwnedHandle::new(HANDLE(handle_raw as *mut _));
        eprintln!("[autostart] 启动单实例唤醒监听失败: {error}");
    }
}

struct ExitSentinel {
    decision: Option<mpsc::Sender<bool>>,
    worker: Option<thread::JoinHandle<()>>,
}

impl ExitSentinel {
    fn acquire(pid: u32) -> Result<Self, String> {
        let sid = current_sid().map_err(|error| error.to_string())?;
        let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
        let (decision_tx, decision_rx) = mpsc::channel::<bool>();
        let worker = thread::Builder::new()
            .name("snoop-restart-sentinel".into())
            .spawn(move || {
                let created = (|| -> Result<OwnedHandle, String> {
                    let sd = SecurityDescriptor::from_sddl(&restart_mutex_sddl(&sid))
                        .map_err(|error| error.to_string())?;
                    let sa = sd.attributes();
                    let name = HSTRING::from(restart_mutex_name(pid));
                    let handle = unsafe { CreateMutexW(Some(&sa), true, &name) }
                        .map_err(|error| error.to_string())?;
                    Ok(OwnedHandle::new(handle))
                })();
                let mutex = match created {
                    Ok(handle) => {
                        let _ = ready_tx.send(Ok(()));
                        handle
                    }
                    Err(error) => {
                        let _ = ready_tx.send(Err(error));
                        return;
                    }
                };
                if matches!(decision_rx.recv(), Ok(true)) {
                    // 保持拥有互斥锁直到整个进程终止，由内核在退出完成瞬间释放。
                    loop {
                        thread::park();
                    }
                }
                unsafe {
                    let _ = ReleaseMutex(mutex.0);
                }
            })
            .map_err(|error| error.to_string())?;
        ready_rx
            .recv()
            .map_err(|error| error.to_string())??;
        Ok(Self {
            decision: Some(decision_tx),
            worker: Some(worker),
        })
    }

    fn keep_until_exit(mut self) {
        if let Some(tx) = self.decision.take() {
            let _ = tx.send(true);
        }
        self.worker.take();
    }
}

impl Drop for ExitSentinel {
    fn drop(&mut self) {
        if let Some(tx) = self.decision.take() {
            let _ = tx.send(false);
        }
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

fn launch_direct(exe: &Path, params: &str) -> Result<(), String> {
    Command::new(exe)
        .args(params.split_whitespace())
        .spawn()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

fn launch_elevated(exe: &Path, params: &str) -> Result<(), String> {
    let file = HSTRING::from(exe.as_os_str());
    let parameters = HSTRING::from(params);
    let mut request = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOASYNC,
        lpVerb: w!("runas"),
        lpFile: PCWSTR(file.as_ptr()),
        lpParameters: PCWSTR(parameters.as_ptr()),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    unsafe {
        ShellExecuteExW(&mut request).map_err(|error| {
            if error.code() == ERROR_CANCELLED.to_hresult() {
                "cancelled".into()
            } else {
                error.to_string()
            }
        })
    }
}

fn desktop_shell_dispatch() -> windows::core::Result<IShellDispatch2> {
    let mut hwnd = 0i32;
    let loc = VARIANT::from(CSIDL_DESKTOP as i32);
    let empty = VARIANT::default();
    unsafe {
        let windows: IShellWindows = CoCreateInstance(&ShellWindows, None, CLSCTX_LOCAL_SERVER)?;
        let dispatch = windows.FindWindowSW(
            &loc,
            &empty,
            SWC_DESKTOP,
            &mut hwnd,
            SWFO_NEEDDISPATCH,
        )?;
        let provider: IServiceProvider = dispatch.cast()?;
        let browser: IShellBrowser = provider.QueryService(&SID_STopLevelBrowser)?;
        let view: IShellView = browser.QueryActiveShellView()?;
        let background: IDispatch = view.GetItemObject(SVGIO_BACKGROUND)?;
        let folder: IShellFolderViewDual = background.cast()?;
        folder.Application()?.cast()
    }
}

fn launch_unelevated_via_shell(exe: &Path, params: &str) -> windows::core::Result<()> {
    let _apartment = Apartment::init()?;
    let empty = VARIANT::default();
    let file = BSTR::from(exe.to_string_lossy().as_ref());
    let args = VARIANT::from(params);
    let verb = VARIANT::from("open");
    let show = VARIANT::from(SW_SHOWNORMAL.0);
    let shell = desktop_shell_dispatch()?;
    unsafe { shell.ShellExecute(&file, &args, &empty, &verb, &show) }
}

fn launch_unelevated_via_shell_token(exe: &Path, params: &str) -> windows::core::Result<()> {
    let shell_hwnd = unsafe { GetShellWindow() };
    if shell_hwnd.0.is_null() {
        return Err(ERROR_FILE_NOT_FOUND.into());
    }
    let mut shell_pid = 0u32;
    unsafe { GetWindowThreadProcessId(shell_hwnd, Some(&mut shell_pid)) };
    if shell_pid == 0 {
        return Err(ERROR_FILE_NOT_FOUND.into());
    }
    let shell_proc = OwnedHandle::new(unsafe {
        OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, shell_pid)?
    });
    let mut raw_shell_token = HANDLE::default();
    unsafe { OpenProcessToken(shell_proc.0, TOKEN_DUPLICATE, &mut raw_shell_token)? };
    let shell_token = OwnedHandle::new(raw_shell_token);
    let mut raw_primary = HANDLE::default();
    let access = TOKEN_ASSIGN_PRIMARY
        | TOKEN_DUPLICATE
        | TOKEN_QUERY
        | TOKEN_ADJUST_DEFAULT
        | TOKEN_ADJUST_SESSIONID;
    unsafe {
        DuplicateTokenEx(
            shell_token.0,
            access,
            None,
            SecurityImpersonation,
            TokenPrimary,
            &mut raw_primary,
        )?;
    }
    let primary_token = OwnedHandle::new(raw_primary);
    let exe_wide = HSTRING::from(exe.as_os_str());
    let mut cmdline = command_line_wide(exe, params);
    let startup = STARTUPINFOW {
        cb: size_of::<STARTUPINFOW>() as u32,
        ..Default::default()
    };
    let mut info = PROCESS_INFORMATION::default();
    unsafe {
        CreateProcessWithTokenW(
            primary_token.0,
            CREATE_PROCESS_LOGON_FLAGS(0),
            PCWSTR(exe_wide.as_ptr()),
            PWSTR(cmdline.as_mut_ptr()),
            PROCESS_CREATION_FLAGS(0),
            None,
            PCWSTR::null(),
            &startup,
            &mut info,
        )?;
    }
    let _proc = OwnedHandle::new(info.hProcess);
    let _thread = OwnedHandle::new(info.hThread);
    Ok(())
}

fn launch_unelevated(exe: &Path, params: &str) -> Result<(), String> {
    launch_unelevated_via_shell(exe, params)
        .or_else(|_| launch_unelevated_via_shell_token(exe, params))
        .map_err(|error| error.to_string())
}

#[cfg(any(not(debug_assertions), test))]
pub(crate) fn admin_enabled() -> windows::core::Result<bool> {
    let _apartment = Apartment::init()?;
    // Rust 2021 的尾表达式临时值比局部变量更晚析构。必须在 CoUninitialize 前释放任务计划接口。
    let scheduler = Scheduler::connect()?;
    scheduler.enabled()
}

/// 已开启管理员自启时，手动双击或更新后若落在普通权限，尝试自动以管理员重启保持权限。
/// 用户取消 UAC 时回退继续以普通权限运行，避免应用无法打开。
#[cfg(not(debug_assertions))]
pub(crate) fn auto_elevate_if_needed(autostart: bool) -> bool {
    let no_auto = std::env::args_os().any(|arg| arg == NO_AUTO_ELEVATE);
    if !should_auto_elevate(no_auto, is_elevated(), true) {
        return false;
    }
    let enabled = matches!(admin_enabled(), Ok(true));
    if !should_auto_elevate(no_auto, false, enabled) {
        return false;
    }
    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    launch_elevated(&exe, auto_elevate_args(autostart)).is_ok()
}

#[tauri::command]
pub(crate) async fn windows_autostart(
    app: AppHandle,
    mode: Option<Mode>,
) -> Result<Status, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let normal = app
            .try_state::<AutoLaunchManager>()
            .ok_or("autostart-unavailable")?;
        let _apartment = Apartment::init().map_err(|error| error.to_string())?;
        let scheduler = Scheduler::connect().map_err(|error| error.to_string())?;
        let is_normal = || normal.is_enabled().map_err(|error| error.to_string());
        let is_admin = || scheduler.enabled().map_err(|error| error.to_string());
        if let Some(target) = mode {
            switch_mode(
                is_normal()?,
                is_admin()?,
                target,
                |enabled| {
                    if enabled {
                        normal.enable()
                    } else {
                        normal.disable()
                    }
                    .map_err(|error| error.to_string())
                },
                |enabled| scheduler.request_change(enabled),
            )?;
        }
        let actual = if is_admin()? {
            Mode::Admin
        } else if is_normal()? {
            Mode::Normal
        } else {
            Mode::Off
        };
        Ok(Status {
            mode: actual,
            elevated: is_elevated(),
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn windows_relaunch(app: AppHandle, elevated: bool) -> Result<(), String> {
    if app.state::<crate::startup::Startup>().migrating() {
        return Err("busy".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let exe = std::env::current_exe().map_err(|error| error.to_string())?;
        let pid = std::process::id();
        let params = relaunch_args(pid);
        let sentinel = ExitSentinel::acquire(pid)?;
        let launched = match (elevated, is_elevated()) {
            (true, false) => launch_elevated(&exe, &params),
            (false, true) => launch_unelevated(&exe, &params),
            _ => launch_direct(&exe, &params),
        };
        launched?;
        sentinel.keep_until_exit();
        Ok::<(), String>(())
    })
    .await
    .map_err(|error| error.to_string())??;

    app.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn switching_modes_leaves_only_the_requested_startup_entry() {
        for current in [Mode::Off, Mode::Normal, Mode::Admin] {
            for target in [Mode::Off, Mode::Normal, Mode::Admin] {
                let normal = Cell::new(current == Mode::Normal);
                let admin = Cell::new(current == Mode::Admin);
                switch_mode(
                    normal.get(),
                    admin.get(),
                    target,
                    |enabled| {
                        assert_ne!(normal.replace(enabled), enabled);
                        Ok(())
                    },
                    |enabled| {
                        assert_ne!(admin.replace(enabled), enabled);
                        Ok(())
                    },
                )
                .unwrap();
                assert_eq!(normal.get(), target == Mode::Normal);
                assert_eq!(admin.get(), target == Mode::Admin);
            }
        }
    }

    #[test]
    fn cancelled_permission_keeps_the_previous_mode() {
        for (normal, target) in [
            (true, Mode::Admin),
            (false, Mode::Normal),
            (false, Mode::Off),
        ] {
            let entry = Cell::new(normal);
            let result = switch_mode(
                normal,
                !normal,
                target,
                |enabled| {
                    entry.set(enabled);
                    Ok(())
                },
                |_| Err("cancelled".into()),
            );
            assert_eq!(result, Err("cancelled".into()));
            assert_eq!(entry.get(), normal);
        }
    }

    #[test]
    fn regular_autostart_error_does_not_change_the_task() {
        let result = switch_mode(
            true,
            false,
            Mode::Admin,
            |_| Err("registry".into()),
            |_| panic!("should not request elevation"),
        );
        assert_eq!(result, Err("registry".into()));
    }

    #[test]
    fn parses_wait_pid_and_auto_elevate_decisions() {
        let args = |items: &[&str]| items.iter().map(OsString::from).collect::<Vec<_>>();
        assert_eq!(parse_wait_pid(args(&[])), None);
        assert_eq!(parse_wait_pid(args(&["--wait-pid"])), None);
        assert_eq!(parse_wait_pid(args(&["--wait-pid", "0"])), None);
        assert_eq!(parse_wait_pid(args(&["--wait-pid", "abc"])), None);
        assert_eq!(
            parse_wait_pid(args(&["--autostart", "--wait-pid", "4242", "--no-auto-elevate"])),
            Some(4242)
        );

        assert!(should_auto_elevate(false, false, true));
        assert!(!should_auto_elevate(true, false, true));
        assert!(!should_auto_elevate(false, true, true));
        assert!(!should_auto_elevate(false, false, false));

        assert_eq!(auto_elevate_args(false), "--no-auto-elevate");
        assert_eq!(auto_elevate_args(true), "--autostart --no-auto-elevate");
        assert_eq!(relaunch_args(9876), "--wait-pid 9876 --no-auto-elevate");
    }

    #[test]
    fn quotes_executable_path_with_spaces_for_token_launch() {
        let wide = command_line_wide(
            Path::new(r"C:\Program Files\Snoop\snoop.exe"),
            "--wait-pid 12 --no-auto-elevate",
        );
        assert_eq!(wide.last(), Some(&0));
        let text = String::from_utf16_lossy(&wide[..wide.len() - 1]);
        assert_eq!(
            text,
            r#""C:\Program Files\Snoop\snoop.exe" --wait-pid 12 --no-auto-elevate"#
        );
    }

    #[test]
    fn exit_sentinel_and_activation_event_accept_medium_integrity_sddl() {
        let sid = current_sid().unwrap();
        let test_pid = std::process::id().wrapping_add(900_000);
        let sentinel = ExitSentinel::acquire(test_pid).unwrap();
        let waiter = thread::spawn(move || wait_for_restart_mutex(test_pid, 5_000));
        thread::sleep(std::time::Duration::from_millis(40));
        drop(sentinel);
        assert!(waiter.join().unwrap());

        let sd = SecurityDescriptor::from_sddl(&activation_event_sddl(&sid)).unwrap();
        let sa = sd.attributes();
        let id = format!("com.snoop.test.{}", std::process::id());
        let name = HSTRING::from(activation_event_name(&id, &sid));
        let created = OwnedHandle::new(
            unsafe { CreateEventW(Some(&sa), false, false, &name) }.unwrap(),
        );
        let opened = OwnedHandle::new(
            unsafe { OpenEventW(EVENT_MODIFY_STATE, false, &name) }.unwrap(),
        );
        unsafe {
            SetEvent(opened.0).unwrap();
            assert_eq!(WaitForSingleObject(created.0, 1_000), WAIT_OBJECT_0);
        }
    }

    #[test]
    fn resolves_explorer_shell_dispatch_when_desktop_is_present() {
        if unsafe { GetShellWindow() }.0.is_null() {
            return;
        }
        let _apartment = Apartment::init().unwrap();
        let _shell = desktop_shell_dispatch().unwrap();
    }

    #[test]
    fn startup_can_query_admin_autostart_on_a_fresh_thread() {
        thread::spawn(|| {
            admin_enabled().unwrap();
        })
        .join()
        .unwrap();
    }

    #[test]
    fn scheduler_validates_the_definition_without_registering_it() {
        let _apartment = Apartment::init().unwrap();
        let scheduler = Scheduler::connect().unwrap();
        let name = BSTR::from(format!("Snoop - Validate - {}", std::process::id()));
        unsafe {
            let validation = scheduler.root.RegisterTaskDefinition(
                &name,
                &scheduler.definition().unwrap(),
                TASK_VALIDATE_ONLY.0,
                &VARIANT::from(scheduler.sid.as_str()),
                &VARIANT::default(),
                TASK_LOGON_INTERACTIVE_TOKEN,
                &scheduler.security_descriptor(),
            );
            if let Err(no_task) = validation {
                assert_eq!(no_task.code(), windows::Win32::Foundation::S_OK);
            }
            assert_eq!(
                scheduler.root.GetTask(&name).unwrap_err().code(),
                ERROR_FILE_NOT_FOUND.to_hresult()
            );
        }
    }

    #[test]
    fn logon_definition_is_scoped_to_this_account_and_executable() {
        let _apartment = Apartment::init().unwrap();
        let scheduler = Scheduler::connect().unwrap();
        let definition = scheduler.definition().unwrap();
        unsafe {
            let mut xml = BSTR::new();
            definition.XmlText(&mut xml).unwrap();
            let xml = xml.to_string();
            assert!(xml.contains("<LogonTrigger>"), "{xml}");
            assert!(xml.contains(&format!("<UserId>{}</UserId>", scheduler.sid)));
            assert!(xml.contains("<RunLevel>HighestAvailable</RunLevel>"));
            assert!(xml.contains("<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>"));
            assert!(xml.contains("<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>"));
            assert!(xml.contains("<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>"));
            assert!(xml.contains("<AllowStartOnDemand>false</AllowStartOnDemand>"));
            let action: IExecAction = definition
                .Actions()
                .unwrap()
                .get_Item(1)
                .unwrap()
                .cast()
                .unwrap();
            let mut path = BSTR::new();
            let mut arguments = BSTR::new();
            action.Path(&mut path).unwrap();
            action.Arguments(&mut arguments).unwrap();
            assert_eq!(PathBuf::from(path.to_string()), scheduler.exe);
            assert_eq!(arguments.to_string(), "--autostart");
        }
    }
}
