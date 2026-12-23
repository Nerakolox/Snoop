use super::*;
use std::{
    ffi::OsStr,
    fs::{self, File, OpenOptions},
    os::{
        fd::AsRawFd,
        unix::{
            ffi::OsStrExt,
            fs::{DirBuilderExt, FileTypeExt, MetadataExt, OpenOptionsExt, PermissionsExt},
            net::{UnixListener, UnixStream},
        },
    },
};

fn current_uid() -> libc::uid_t {
    unsafe { libc::geteuid() }
}

fn endpoint_dir(env: Environment, app_dir: &Path) -> io::Result<PathBuf> {
    // Darwin's sockaddr_un has only 104 bytes for its null-terminated path.
    // Prefer the persistent application directory, including when TMPDIR was
    // customized by the browser. A long home path uses Darwin's per-user
    // temporary directory as a shared, short endpoint location.
    let fits = |dir: &Path| dir.join("sock").as_os_str().as_bytes().len() < 104;
    let app_endpoint = app_dir.join("browser-ipc");
    if fits(&app_endpoint) {
        return Ok(app_endpoint);
    }
    let name = libc::_CS_DARWIN_USER_TEMP_DIR;
    let size = unsafe { libc::confstr(name, std::ptr::null_mut(), 0) };
    if size == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut bytes = vec![0u8; size];
    let written = unsafe { libc::confstr(name, bytes.as_mut_ptr().cast(), bytes.len()) };
    if written == 0 || written > bytes.len() || bytes[written - 1] != 0 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let temporary = Path::new(OsStr::from_bytes(&bytes[..written - 1]));
    let directory = temporary.join(format!("{}.browser", env.identifier()));
    if !directory.is_absolute() || !fits(&directory) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok(directory)
}

fn check_private_dir(dir: &Path) -> io::Result<()> {
    let info = fs::symlink_metadata(dir)?;
    if !info.is_dir() || info.uid() != current_uid() || info.mode() & 0o077 != 0 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

fn check_socket(path: &Path, private_mode: bool) -> io::Result<()> {
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.file_type().is_socket()
        || metadata.uid() != current_uid()
        || (private_mode && metadata.mode() & 0o077 != 0)
    {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

fn verify_peer(stream: &UnixStream, expected: &Path) -> io::Result<()> {
    let fd = stream.as_raw_fd();
    let mut uid = 0;
    let mut gid = 0;
    if unsafe { libc::getpeereid(fd, &mut uid, &mut gid) } != 0 || uid != current_uid() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let mut pid: libc::pid_t = 0;
    let mut size = std::mem::size_of::<libc::pid_t>() as libc::socklen_t;
    if unsafe {
        libc::getsockopt(
            fd,
            libc::SOL_LOCAL,
            libc::LOCAL_PEERPID,
            (&mut pid as *mut libc::pid_t).cast(),
            &mut size,
        )
    } != 0
        || pid <= 0
        || size as usize != std::mem::size_of::<libc::pid_t>()
    {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let mut bytes = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    let length = unsafe { libc::proc_pidpath(pid, bytes.as_mut_ptr().cast(), bytes.len() as u32) };
    if length <= 0 || length as usize > bytes.len() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let path_end = bytes
        .iter()
        .position(|&byte| byte == 0)
        .ok_or(io::ErrorKind::InvalidData)?;
    let actual = Path::new(OsStr::from_bytes(&bytes[..path_end])).canonicalize()?;
    if actual != expected.canonicalize()? {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

pub struct Listener {
    listener: UnixListener,
    socket: PathBuf,
    _lock: File,
    expected_host: PathBuf,
}

impl Listener {
    pub fn bind(env: Environment, app_dir: &Path, expected_host: PathBuf) -> io::Result<Self> {
        let dir = endpoint_dir(env, app_dir)?;
        match fs::DirBuilder::new().mode(0o700).create(&dir) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
        check_private_dir(&dir)?;

        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(dir.join("receiver.lock"))?;
        let metadata = lock.metadata()?;
        if !metadata.is_file() || metadata.uid() != current_uid() || metadata.mode() & 0o077 != 0 {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
            return Err(io::Error::last_os_error());
        }

        let socket = dir.join("sock");
        // If a previous desktop process crashed, its private socket inode may
        // survive. The exclusive lock prevents racing another Snoop listener.
        match check_socket(&socket, false) {
            Ok(()) => match UnixStream::connect(&socket) {
                Ok(_) => return Err(io::ErrorKind::AddrInUse.into()),
                Err(error) if error.kind() == io::ErrorKind::ConnectionRefused => {
                    fs::remove_file(&socket)?
                }
                Err(error) => return Err(error),
            },
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
        let listener = UnixListener::bind(&socket)?;
        if let Err(error) = fs::set_permissions(&socket, fs::Permissions::from_mode(0o600)) {
            let _ = fs::remove_file(&socket);
            return Err(error);
        }
        Ok(Self {
            listener,
            socket,
            _lock: lock,
            expected_host,
        })
    }

    pub fn accept(&mut self) -> io::Result<Option<UnixStream>> {
        let (stream, _) = self.listener.accept()?;
        if verify_peer(&stream, &self.expected_host).is_err() {
            return Ok(None);
        }
        Ok(Some(stream))
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.socket);
    }
}

pub fn connect(
    env: Environment,
    app_dir: PathBuf,
    expected_desktop: &Path,
) -> io::Result<UnixStream> {
    let dir = endpoint_dir(env, &app_dir)?;
    check_private_dir(&dir)?;
    let socket = dir.join("sock");
    check_socket(&socket, true)?;
    let stream = UnixStream::connect(&socket)?;
    verify_peer(&stream, expected_desktop)?;
    Ok(stream)
}

fn pid_path(pid: libc::pid_t) -> Option<PathBuf> {
    if pid <= 0 {
        return None;
    }
    let mut bytes = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    let length = unsafe { libc::proc_pidpath(pid, bytes.as_mut_ptr().cast(), bytes.len() as u32) };
    if length <= 0 || length as usize > bytes.len() {
        return None;
    }
    let path_end = bytes.iter().position(|&byte| byte == 0)?;
    Some(PathBuf::from(OsStr::from_bytes(&bytes[..path_end])))
}

fn enclosing_app_bundle(exe: &Path) -> Option<PathBuf> {
    let mut current = PathBuf::new();
    for component in exe.components() {
        current.push(component);
        if current
            .extension()
            .and_then(OsStr::to_str)
            .is_some_and(|ext| ext.eq_ignore_ascii_case("app"))
        {
            return Some(current);
        }
    }
    None
}

fn extract_plist_bundle_id(xml: &str) -> Option<String> {
    let after_key = xml.split_once("<key>CFBundleIdentifier</key>")?.1.trim_start();
    let after_open = after_key.strip_prefix("<string>")?;
    let value = after_open.split_once("</string>")?.0.trim();
    if value.is_empty()
        || value.len() > MAX_BUNDLE_ID_LEN
        || value.bytes().any(|b| b < 0x20 || b == 0x7f)
    {
        return None;
    }
    Some(value.to_owned())
}

fn read_plist_bundle_id(plist_path: &Path) -> Option<String> {
    const MAX_PLIST_BYTES: u64 = 512 * 1024;
    let meta = fs::metadata(plist_path).ok()?;
    if !meta.is_file() || meta.len() > MAX_PLIST_BYTES {
        return None;
    }
    let xml = fs::read_to_string(plist_path).ok()?;
    extract_plist_bundle_id(&xml)
}

fn well_known_bundle_id(app_name: &str) -> Option<&'static str> {
    match app_name {
        "Google Chrome.app" => Some("com.google.Chrome"),
        "Google Chrome Beta.app" => Some("com.google.Chrome.beta"),
        "Google Chrome Dev.app" => Some("com.google.Chrome.dev"),
        "Google Chrome Canary.app" => Some("com.google.Chrome.canary"),
        "Microsoft Edge.app" => Some("com.microsoft.edgemac"),
        "Microsoft Edge Beta.app" => Some("com.microsoft.edgemac.Beta"),
        "Microsoft Edge Dev.app" => Some("com.microsoft.edgemac.Dev"),
        "Microsoft Edge Canary.app" => Some("com.microsoft.edgemac.Canary"),
        _ => None,
    }
}

fn family_from_bundle_or_name(
    bundle_id: Option<&str>,
    app_name: Option<&str>,
) -> Option<&'static str> {
    if let Some(id) = bundle_id {
        let lower = id.to_ascii_lowercase();
        if lower == "com.google.chrome" || lower.starts_with("com.google.chrome.") {
            return Some("chrome");
        }
        if lower == "com.microsoft.edgemac" || lower.starts_with("com.microsoft.edgemac.") {
            return Some("edge");
        }
    }
    if let Some(name) = app_name {
        let lower = name.to_ascii_lowercase();
        if lower.contains("google chrome") {
            return Some("chrome");
        }
        if lower.contains("microsoft edge") {
            return Some("edge");
        }
    }
    None
}

fn browser_hint_from_path(exe: &Path) -> Option<BrowserHint> {
    let app_dir = enclosing_app_bundle(exe)?;
    let app_name = app_dir.file_name().and_then(OsStr::to_str);
    let bundle_id = read_plist_bundle_id(&app_dir.join("Contents/Info.plist"))
        .or_else(|| app_name.and_then(well_known_bundle_id).map(str::to_owned));
    let family = family_from_bundle_or_name(bundle_id.as_deref(), app_name).map(str::to_owned);
    let hint = BrowserHint { bundle_id, family };
    (!hint.is_empty()).then_some(hint)
}

pub fn detect_parent_browser() -> Option<BrowserHint> {
    let ppid = unsafe { libc::getppid() };
    if ppid <= 1 {
        return None;
    }
    let path = pid_path(ppid)?;
    browser_hint_from_path(&path)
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
    fn isolated_private_socket() {
        let dir = PathBuf::from(format!(
            "/tmp/snoop-ipc-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::DirBuilder::new().mode(0o700).create(&dir).unwrap();
        let exe = std::env::current_exe().unwrap();
        let mut listener = Listener::bind(Environment::Development, &dir, exe.clone()).unwrap();
        assert!(Listener::bind(Environment::Development, &dir, exe.clone()).is_err());
        let desktop = thread::spawn(move || {
            let mut stream = listener.accept().unwrap().unwrap();
            assert_eq!(
                read_origin(&mut stream, Environment::Development).unwrap(),
                DEVELOPMENT_ORIGIN
            );
            assert_eq!(
                read_frame(&mut stream).unwrap(),
                Some(json!({"type": "hello"}))
            );
            write_frame(&mut stream, &json!({"type": "welcome"})).unwrap();
        });
        let mut request = Vec::new();
        let mut reply = Vec::new();
        write_frame(&mut request, &json!({"type": "hello"})).unwrap();
        relay(
            Environment::Development,
            DEVELOPMENT_ORIGIN,
            &mut request.as_slice(),
            &mut reply,
            || connect(Environment::Development, dir.clone(), &exe),
        )
        .unwrap();
        assert_eq!(
            read_frame(&mut reply.as_slice()).unwrap(),
            Some(json!({"type": "welcome"}))
        );
        desktop.join().unwrap();
        let endpoint = endpoint_dir(Environment::Development, &dir).unwrap();
        assert!(!endpoint.join("sock").exists());
        fs::remove_file(endpoint.join("receiver.lock")).unwrap();
        fs::remove_dir(endpoint).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn long_app_paths_use_distinct_short_environment_endpoints() {
        let long_app_dir = PathBuf::from(format!(
            "/Users/{}/Library/Application Support",
            "a".repeat(100)
        ));
        let dev = endpoint_dir(Environment::Development, &long_app_dir).unwrap();
        let prod = endpoint_dir(Environment::Production, &long_app_dir).unwrap();
        assert_ne!(dev, prod);
        for dir in [dev, prod] {
            assert!(dir.join("sock").as_os_str().as_bytes().len() < 104);
            assert!(!dir.starts_with(&long_app_dir));
        }
    }

    #[test]
    fn detects_browser_hint_from_app_path_and_plist() {
        assert_eq!(
            browser_hint_from_path(Path::new(
                "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
            )),
            Some(BrowserHint {
                bundle_id: Some("com.google.Chrome".to_owned()),
                family: Some("chrome".to_owned()),
            })
        );
        assert_eq!(
            browser_hint_from_path(Path::new(
                "/Applications/Google Chrome Canary.app/Contents/Frameworks/Google Chrome Framework.framework/Helpers/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper"
            )),
            Some(BrowserHint {
                bundle_id: Some("com.google.Chrome.canary".to_owned()),
                family: Some("chrome".to_owned()),
            })
        );
        assert_eq!(
            browser_hint_from_path(Path::new(
                "/Applications/Microsoft Edge Beta.app/Contents/MacOS/Microsoft Edge Beta"
            )),
            Some(BrowserHint {
                bundle_id: Some("com.microsoft.edgemac.Beta".to_owned()),
                family: Some("edge".to_owned()),
            })
        );
        assert_eq!(browser_hint_from_path(Path::new("/usr/bin/env")), None);

        let dir = PathBuf::from(format!(
            "/tmp/snoop-plist-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let contents = dir.join("Custom Browser.app/Contents");
        fs::create_dir_all(&contents).unwrap();
        fs::write(
            contents.join("Info.plist"),
            r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key>
  <string>com.google.Chrome.custom</string>
</dict></plist>"#,
        )
        .unwrap();
        let exe = contents.join("MacOS/Custom Browser");
        assert_eq!(
            browser_hint_from_path(&exe),
            Some(BrowserHint {
                bundle_id: Some("com.google.Chrome.custom".to_owned()),
                family: Some("chrome".to_owned()),
            })
        );
        fs::remove_dir_all(&dir).unwrap();
    }
}
