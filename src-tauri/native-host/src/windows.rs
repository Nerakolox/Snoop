use super::*;
use std::{
    ffi::{c_void, OsStr, OsString},
    fs::File,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::{
        LocalFree, ERROR_NO_DATA, ERROR_PIPE_BUSY, ERROR_PIPE_CONNECTED, GENERIC_READ,
        GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE,
    },
    Security::{
        Authorization::{
            ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
            SDDL_REVISION_1,
        },
        GetTokenInformation, TokenUser, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER,
    },
    Storage::FileSystem::{
        CreateFileW, FILE_FLAG_FIRST_PIPE_INSTANCE, OPEN_EXISTING, PIPE_ACCESS_DUPLEX,
        SECURITY_IDENTIFICATION, SECURITY_SQOS_PRESENT,
    },
    System::{
        Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
            TH32CS_SNAPPROCESS,
        },
        Pipes::{
            ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, GetNamedPipeClientProcessId,
            GetNamedPipeServerProcessId, WaitNamedPipeW, PIPE_READMODE_BYTE,
            PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_WAIT,
        },
        Threading::{
            GetCurrentProcess, OpenProcess, OpenProcessToken, QueryFullProcessImageNameW,
            PROCESS_QUERY_LIMITED_INFORMATION,
        },
    },
};

fn wide(value: impl AsRef<OsStr>) -> Vec<u16> {
    value.as_ref().encode_wide().chain([0]).collect()
}

fn checked_handle(handle: HANDLE) -> io::Result<OwnedHandle> {
    if handle.is_null() || handle == INVALID_HANDLE_VALUE {
        Err(io::Error::last_os_error())
    } else {
        // Both CreateNamedPipe and OpenProcess return independently owned handles.
        Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
    }
}

struct LocalMemory(*mut c_void);

impl Drop for LocalMemory {
    fn drop(&mut self) {
        unsafe {
            LocalFree(self.0);
        }
    }
}

fn process_sid(process: HANDLE) -> io::Result<String> {
    let mut token = null_mut();
    if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let token = checked_handle(token)?;
    let mut size = 0;
    unsafe {
        GetTokenInformation(token.as_raw_handle(), TokenUser, null_mut(), 0, &mut size);
    }
    if size == 0 {
        return Err(io::Error::last_os_error());
    }
    // usize storage provides the alignment required for TOKEN_USER.
    let mut buffer = vec![0usize; (size as usize).div_ceil(std::mem::size_of::<usize>())];
    if unsafe {
        GetTokenInformation(
            token.as_raw_handle(),
            TokenUser,
            buffer.as_mut_ptr().cast(),
            size,
            &mut size,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    let sid = unsafe { (*(buffer.as_ptr().cast::<TOKEN_USER>())).User.Sid };
    let mut string = null_mut();
    if unsafe { ConvertSidToStringSidW(sid, &mut string) } == 0 || string.is_null() {
        return Err(io::Error::last_os_error());
    }
    let _memory = LocalMemory(string.cast());
    let length = (0..)
        .find(|offset| unsafe { *string.add(*offset) } == 0)
        .unwrap();
    String::from_utf16(unsafe { std::slice::from_raw_parts(string, length) })
        .map_err(|_| io::ErrorKind::InvalidData.into())
}

fn current_sid() -> io::Result<String> {
    process_sid(unsafe { GetCurrentProcess() })
}

fn pipe_endpoint(env: Environment, sid: &str) -> Vec<u16> {
    wide(format!(r"\\.\pipe\{}.browser.{}", env.identifier(), sid))
}

fn verify_peer(
    handle: &OwnedHandle,
    expected: &Path,
    sid: &str,
    server_side: bool,
) -> io::Result<()> {
    let mut pid = 0;
    let ok = unsafe {
        if server_side {
            GetNamedPipeClientProcessId(handle.as_raw_handle(), &mut pid)
        } else {
            GetNamedPipeServerProcessId(handle.as_raw_handle(), &mut pid)
        }
    };
    if ok == 0 || pid == 0 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let process =
        checked_handle(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) })?;
    if process_sid(process.as_raw_handle())? != sid {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    // Query a handle to the process identified by the pipe, never a path in a message.
    if process_image(&process)?.canonicalize()? != expected.canonicalize()? {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

fn process_image(process: &OwnedHandle) -> io::Result<PathBuf> {
    let mut image = vec![0u16; 32768];
    let mut length = image.len() as u32;
    if unsafe {
        QueryFullProcessImageNameW(process.as_raw_handle(), 0, image.as_mut_ptr(), &mut length)
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(PathBuf::from(OsString::from_wide(
        &image[..length as usize],
    )))
}

pub struct Listener {
    endpoint: Vec<u16>,
    sid: String,
    expected_host: PathBuf,
    pending: Option<OwnedHandle>,
}

impl Listener {
    pub fn bind(env: Environment, _app_dir: &Path, expected_host: PathBuf) -> io::Result<Self> {
        let sid = current_sid()?;
        Self::bind_named(pipe_endpoint(env, &sid), sid, expected_host)
    }

    fn bind_named(endpoint: Vec<u16>, sid: String, expected_host: PathBuf) -> io::Result<Self> {
        let mut listener = Self {
            endpoint,
            sid,
            expected_host,
            pending: None,
        };
        listener.pending = Some(listener.create_instance(true)?);
        Ok(listener)
    }

    fn create_instance(&self, first: bool) -> io::Result<OwnedHandle> {
        // A protected DACL permits only this account. Medium-integrity clients
        // may connect even if the desktop was started with administrative rights.
        let sddl = wide(format!("D:P(A;;GA;;;{})S:(ML;;NW;;;ME)", self.sid));
        let mut descriptor = null_mut();
        if unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                SDDL_REVISION_1,
                &mut descriptor,
                null_mut(),
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        let _memory = LocalMemory(descriptor.cast());
        let attributes = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor.cast(),
            bInheritHandle: 0,
        };
        let flags = PIPE_ACCESS_DUPLEX
            | if first {
                FILE_FLAG_FIRST_PIPE_INSTANCE
            } else {
                0
            };
        checked_handle(unsafe {
            CreateNamedPipeW(
                self.endpoint.as_ptr(),
                flags,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                32,
                64 * 1024,
                64 * 1024,
                0,
                &attributes,
            )
        })
    }

    pub fn accept(&mut self) -> io::Result<Option<File>> {
        let pending = self.pending.as_ref().ok_or(io::ErrorKind::NotConnected)?;
        let result = unsafe { ConnectNamedPipe(pending.as_raw_handle(), null_mut()) };
        if result == 0 {
            let error = io::Error::last_os_error();
            match error.raw_os_error().map(|code| code as u32) {
                Some(ERROR_PIPE_CONNECTED) => {}
                Some(ERROR_NO_DATA) => {
                    unsafe {
                        DisconnectNamedPipe(pending.as_raw_handle());
                    }
                    return Ok(None);
                }
                _ => return Err(error),
            }
        }
        // Reserve the next pipe instance while this one is still open, so a
        // disconnect cannot release ownership of the per-user pipe name.
        let next = self.create_instance(false)?;
        let connected = self.pending.replace(next).expect("pipe instance");
        if verify_peer(&connected, &self.expected_host, &self.sid, true).is_err() {
            return Ok(None);
        }
        Ok(Some(File::from(connected)))
    }
}

fn open_pipe(endpoint: &[u16], sid: &str, expected_desktop: &Path) -> io::Result<File> {
    let open = || {
        checked_handle(unsafe {
            CreateFileW(
                endpoint.as_ptr(),
                GENERIC_READ | GENERIC_WRITE,
                0,
                null(),
                OPEN_EXISTING,
                SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION,
                null_mut(),
            )
        })
    };
    let handle = match open() {
        Err(error) if error.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) => {
            // Another browser profile may be connecting while the listener is
            // reserving a new instance. Never wait indefinitely for a server.
            if unsafe { WaitNamedPipeW(endpoint.as_ptr(), 500) } == 0 {
                return Err(io::Error::last_os_error());
            }
            open()?
        }
        result => result?,
    };
    verify_peer(&handle, expected_desktop, sid, false)?;
    Ok(File::from(handle))
}

pub fn connect(env: Environment, _app_dir: PathBuf, expected_desktop: &Path) -> io::Result<File> {
    let sid = current_sid()?;
    open_pipe(&pipe_endpoint(env, &sid), &sid, expected_desktop)
}

fn parent_pid(snapshot: &OwnedHandle, pid: u32) -> Option<u32> {
    let mut entry = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    let mut found = unsafe { Process32FirstW(snapshot.as_raw_handle(), &mut entry) };
    while found != 0 {
        if entry.th32ProcessID == pid {
            return (entry.th32ParentProcessID != 0).then_some(entry.th32ParentProcessID);
        }
        found = unsafe { Process32NextW(snapshot.as_raw_handle(), &mut entry) };
    }
    None
}

fn browser_hint_from_path(path: &Path) -> Option<BrowserHint> {
    let family = match path.file_name()?.to_str()?.to_ascii_lowercase().as_str() {
        "chrome.exe" => "chrome",
        "msedge.exe" => "edge",
        _ => return None,
    };
    // Match the foreground collector's Win32 path. A long or non-UTF8 path
    // must not invalidate the handshake when we still know the browser family.
    let bundle_id = path
        .to_str()
        .filter(|s| s.len() <= MAX_BUNDLE_ID_LEN && !s.chars().any(char::is_control))
        .map(str::to_owned);
    Some(BrowserHint {
        bundle_id,
        family: Some(family.to_owned()),
    })
}

/// Chromium can launch the host directly or via a single cmd.exe intermediary.
/// This is only an attribution hint, independent of the IPC peer checks.
pub fn detect_parent_browser() -> Option<BrowserHint> {
    let snapshot =
        checked_handle(unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }).ok()?;
    let image_for = |pid| {
        let process =
            checked_handle(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) })
                .ok()?;
        process_image(&process).ok()
    };
    let parent = parent_pid(&snapshot, std::process::id())?;
    let mut image = image_for(parent)?;
    if image.file_name()?.eq_ignore_ascii_case("cmd.exe") {
        image = image_for(parent_pid(&snapshot, parent)?)?;
    }
    browser_hint_from_path(&image)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{
        thread,
        time::{SystemTime, UNIX_EPOCH},
    };

    #[test]
    fn browser_hint_keeps_the_collector_path_and_only_matches_browser_executables() {
        for (path, family) in [
            (
                r"C:\Program Files\Google\Chrome\Application\Chrome.EXE",
                "chrome",
            ),
            (r"D:\浏览器\Edge\Application\msedge.exe", "edge"),
        ] {
            let hint = browser_hint_from_path(Path::new(path)).unwrap();
            assert_eq!(hint.bundle_id.as_deref(), Some(path));
            assert_eq!(hint.family.as_deref(), Some(family));
            assert_eq!(
                BrowserHint::from_value(&hint.to_value()).unwrap(),
                Some(hint)
            );
        }
        for path in [
            r"C:\otherchrome.exe",
            r"C:\Edge\msedgewebview2.exe",
            r"C:\cmd.exe",
        ] {
            assert!(browser_hint_from_path(Path::new(path)).is_none());
        }
        let long_path = format!(r"C:\{}\chrome.exe", "x".repeat(MAX_BUNDLE_ID_LEN));
        let hint = browser_hint_from_path(Path::new(&long_path)).unwrap();
        assert_eq!(hint.family.as_deref(), Some("chrome"));
        assert!(hint.bundle_id.is_none());
    }

    #[test]
    fn process_snapshot_resolves_current_parent() {
        let snapshot =
            checked_handle(unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }).unwrap();
        let parent = parent_pid(&snapshot, std::process::id()).unwrap();
        assert_ne!(parent, std::process::id());
        let process =
            checked_handle(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, parent) })
                .unwrap();
        assert!(process_image(&process).unwrap().is_absolute());
    }

    #[test]
    fn isolated_real_pipe_accepts_verified_peer_only() {
        let sid = current_sid().unwrap();
        let endpoint = wide(format!(
            r"\\.\pipe\snoop-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let exe = std::env::current_exe().unwrap();
        let mut listener =
            Listener::bind_named(endpoint.clone(), sid.clone(), exe.clone()).unwrap();
        assert!(Listener::bind_named(endpoint.clone(), sid.clone(), exe.clone()).is_err());
        let thread = thread::spawn(move || {
            let mut pipe = listener.accept().unwrap().unwrap();
            assert_eq!(
                read_origin(&mut pipe, Environment::Development).unwrap(),
                DEVELOPMENT_ORIGIN
            );
            assert_eq!(
                read_frame(&mut pipe).unwrap(),
                Some(json!({"type": "hello"}))
            );
            write_frame(&mut pipe, &json!({"type": "welcome"})).unwrap();
            assert_eq!(
                read_frame(&mut pipe).unwrap(),
                Some(json!({"type": "resume"}))
            );
            write_frame(&mut pipe, &json!({"type": "ready"})).unwrap();
        });
        let mut requests = Vec::new();
        let mut replies = Vec::new();
        write_frame(&mut requests, &json!({"type": "hello"})).unwrap();
        write_frame(&mut requests, &json!({"type": "resume"})).unwrap();
        relay(
            Environment::Development,
            DEVELOPMENT_ORIGIN,
            &mut requests.as_slice(),
            &mut replies,
            || open_pipe(&endpoint, &sid, &exe),
        )
        .unwrap();
        let mut replies = replies.as_slice();
        assert_eq!(
            read_frame(&mut replies).unwrap(),
            Some(json!({"type": "welcome"}))
        );
        assert_eq!(
            read_frame(&mut replies).unwrap(),
            Some(json!({"type": "ready"}))
        );
        assert!(read_frame(&mut replies).unwrap().is_none());
        thread.join().unwrap();

        let wrong_exe = exe.with_file_name("invalid-host.exe");
        let mut listener = Listener::bind_named(endpoint.clone(), sid.clone(), wrong_exe).unwrap();
        let peer = thread::spawn(move || listener.accept().unwrap().is_none());
        let pipe = open_pipe(&endpoint, &sid, &exe).unwrap();
        assert!(peer.join().unwrap());
        drop(pipe);

        let _listener = Listener::bind_named(endpoint.clone(), sid.clone(), exe).unwrap();
        assert!(open_pipe(&endpoint, &sid, Path::new("invalid-desktop.exe")).is_err());
    }
}
