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
}
