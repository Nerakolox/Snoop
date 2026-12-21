use std::{mem::size_of, path::PathBuf};
use tauri::{AppHandle, Manager};
use tauri_plugin_autostart::AutoLaunchManager;
use windows::{
    core::{w, Interface, BSTR, HSTRING, PCWSTR, PWSTR, VARIANT},
    Win32::{
        Foundation::{
            CloseHandle, LocalFree, ERROR_CANCELLED, ERROR_FILE_NOT_FOUND, HANDLE, HLOCAL,
            VARIANT_FALSE, WAIT_OBJECT_0,
        },
        Security::{
            Authorization::ConvertSidToStringSidW, GetTokenInformation, TokenUser,
            SECURITY_MAX_SID_SIZE, TOKEN_QUERY, TOKEN_USER,
        },
        System::{
            Com::{
                CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
                COINIT_APARTMENTTHREADED,
            },
            TaskScheduler::*,
            Threading::{
                GetCurrentProcess, GetExitCodeProcess, OpenProcessToken, WaitForSingleObject,
                INFINITE,
            },
        },
        UI::Shell::{
            IsUserAnAdmin, ShellExecuteExW, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS,
            SHELLEXECUTEINFOW,
        },
    },
};

const HELPER: &str = "--configure-admin-autostart";
const CLEANUP: &str = "--remove-admin-autostart-tasks";
const PREFIX: &str = "Snoop - Login - ";
const ARGS: &str = "--autostart";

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

#[cfg(not(debug_assertions))]
pub(crate) fn admin_enabled() -> windows::core::Result<bool> {
    let _apartment = Apartment::init()?;
    Scheduler::connect()?.enabled()
}

#[tauri::command]
pub(crate) async fn windows_autostart(app: AppHandle, mode: Option<Mode>) -> Result<Mode, String> {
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
        Ok(if is_admin()? {
            Mode::Admin
        } else if is_normal()? {
            Mode::Normal
        } else {
            Mode::Off
        })
    })
    .await
    .map_err(|error| error.to_string())?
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
