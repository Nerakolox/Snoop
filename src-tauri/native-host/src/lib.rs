use std::{
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

use serde_json::{json, Value};

#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
pub use windows::{connect, Listener};

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub use macos::{connect, Listener};

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
mod unsupported;
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub use unsupported::{connect, Listener};

pub const MAX_FRAME: usize = 256 * 1024;
pub const DEVELOPMENT_ORIGIN: &str = "chrome-extension://nofjpdpgmhlckijdgcpdclcncmngdial/";
// Only add reviewed Chrome Web Store and Edge Add-ons IDs here after publication.
const PRODUCTION_ORIGINS: &[&str] = &[];

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Environment {
    Development,
    Production,
}

impl Environment {
    pub fn from_identifier(identifier: &str) -> Option<Self> {
        match identifier {
            "org.feedra.snoop.dev" => Some(Self::Development),
            "org.feedra.snoop" => Some(Self::Production),
            _ => None,
        }
    }

    pub fn identifier(self) -> &'static str {
        match self {
            Self::Development => "org.feedra.snoop.dev",
            Self::Production => "org.feedra.snoop",
        }
    }

    pub fn host_binary_stem(self) -> &'static str {
        match self {
            Self::Development => "snoop-browser-native-host-dev",
            Self::Production => "snoop-browser-native-host",
        }
    }

    pub fn origins(self) -> &'static [&'static str] {
        match self {
            Self::Development => &[DEVELOPMENT_ORIGIN],
            Self::Production => PRODUCTION_ORIGINS,
        }
    }

    pub fn allows(self, origin: &str) -> bool {
        !(self == Self::Production && origin == DEVELOPMENT_ORIGIN)
            && self.origins().contains(&origin)
    }

    pub fn host_executable(self, desktop_exe: &Path) -> io::Result<PathBuf> {
        sibling_executable(desktop_exe, self.host_binary_stem())
    }

    pub fn from_host_executable(exe: &Path) -> Option<Self> {
        [Self::Development, Self::Production]
            .into_iter()
            .find(|env| {
                exe.file_name().is_some_and(|name| {
                    name == std::ffi::OsStr::new(&executable_name(env.host_binary_stem()))
                })
            })
    }
}

pub fn sibling_executable(exe: &Path, name: &str) -> io::Result<PathBuf> {
    let parent = exe.parent().ok_or(io::ErrorKind::InvalidInput)?;
    Ok(parent.join(executable_name(name)))
}

fn executable_name(name: &str) -> String {
    format!("{name}{}", std::env::consts::EXE_SUFFIX)
}

pub fn desktop_executable(host_exe: &Path) -> io::Result<PathBuf> {
    sibling_executable(host_exe, "snoop")
}

fn invalid_data() -> io::Error {
    io::ErrorKind::InvalidData.into()
}

// Both native messaging and IPC use the browser's native-endian four-byte format.
// Reject oversized input before allocating and accept only one JSON object per frame.
pub fn read_frame(input: &mut impl Read) -> io::Result<Option<Value>> {
    let mut length = [0; 4];
    loop {
        match input.read(&mut length[..1]) {
            Ok(0) => return Ok(None),
            Ok(_) => break,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(err) => return Err(err),
        }
    }
    input.read_exact(&mut length[1..])?;
    let size = u32::from_ne_bytes(length) as usize;
    if size == 0 || size > MAX_FRAME {
        return Err(invalid_data());
    }
    let mut body = vec![0; size];
    input.read_exact(&mut body)?;
    let value: Value = serde_json::from_slice(&body).map_err(|_| invalid_data())?;
    if !value.is_object() {
        return Err(invalid_data());
    }
    Ok(Some(value))
}

pub fn write_frame(output: &mut impl Write, value: &Value) -> io::Result<()> {
    if !value.is_object() {
        return Err(invalid_data());
    }
    let body = serde_json::to_vec(value).map_err(|_| invalid_data())?;
    if body.len() > MAX_FRAME {
        return Err(invalid_data());
    }
    output.write_all(&(body.len() as u32).to_ne_bytes())?;
    output.write_all(&body)?;
    output.flush()
}

pub fn read_origin(input: &mut impl Read, env: Environment) -> io::Result<String> {
    let value = read_frame(input)?.ok_or(io::ErrorKind::UnexpectedEof)?;
    let object = value.as_object().ok_or_else(invalid_data)?;
    let origin = object
        .get("origin")
        .and_then(Value::as_str)
        .ok_or_else(invalid_data)?;
    if object.len() != 1 || !env.allows(origin) {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(origin.to_owned())
}

pub fn relay<S: Read + Write>(
    environment: Environment,
    origin: &str,
    input: &mut impl Read,
    output: &mut impl Write,
    connect: impl FnOnce() -> io::Result<S>,
) -> io::Result<()> {
    if !environment.allows(origin) {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let Some(mut request) = read_frame(input)? else {
        return Ok(());
    };
    let offline = json!({"type": "error", "code": "desktop_offline"});
    let mut desktop = match connect() {
        Ok(connection) => connection,
        Err(_) => return write_frame(output, &offline),
    };
    if write_frame(&mut desktop, &json!({"origin": origin})).is_err() {
        return write_frame(output, &offline);
    }
    loop {
        let reply = write_frame(&mut desktop, &request)
            .and_then(|()| read_frame(&mut desktop))
            .and_then(|value| value.ok_or(io::ErrorKind::UnexpectedEof.into()));
        match reply {
            Ok(reply) => write_frame(output, &reply)?,
            Err(_) => return write_frame(output, &offline),
        }
        match read_frame(input)? {
            Some(next) => request = next,
            None => return Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_reviewed_origin_and_environment() {
        assert!(Environment::Development.allows(DEVELOPMENT_ORIGIN));
        assert!(!Environment::Production.allows(DEVELOPMENT_ORIGIN));
        assert!(
            !Environment::Development.allows("chrome-extension://nofjpdpgmhlckijdgcpdclcncmngdial")
        );
        assert!(!Environment::Development
            .allows("chrome-extension://nofjpdpgmhlckijdgcpdclcncmngdial/path"));
        assert!(Environment::from_identifier("other").is_none());
        for env in [Environment::Development, Environment::Production] {
            assert_eq!(Environment::from_identifier(env.identifier()), Some(env));
            assert_eq!(
                Environment::from_host_executable(Path::new(&executable_name(
                    env.host_binary_stem()
                ))),
                Some(env)
            );
        }
    }

    #[test]
    fn framed_objects_round_trip_and_eof() {
        let mut frames = Vec::new();
        let objects = [
            json!({"type": "hello"}),
            json!({"type": "activity", "domain": "example.com"}),
        ];
        for object in &objects {
            write_frame(&mut frames, object).unwrap();
        }
        let mut input = frames.as_slice();
        for object in objects {
            assert_eq!(read_frame(&mut input).unwrap(), Some(object));
        }
        assert!(read_frame(&mut input).unwrap().is_none());
    }

    #[test]
    fn rejects_oversized_truncated_and_invalid_frames() {
        assert!(read_frame(&mut ((MAX_FRAME as u32 + 1).to_ne_bytes().as_slice())).is_err());
        assert!(read_frame(&mut [1, 2][..].as_ref()).is_err());
        assert!(read_frame(&mut 0u32.to_ne_bytes().as_slice()).is_err());
        for invalid in [b"[]".as_slice(), b"null", b"{", b"\xFF"] {
            let mut bytes = (invalid.len() as u32).to_ne_bytes().to_vec();
            bytes.extend_from_slice(invalid);
            assert!(read_frame(&mut bytes.as_slice()).is_err());
        }
        assert!(write_frame(&mut Vec::new(), &json!({"oversize": "x".repeat(MAX_FRAME)})).is_err());
        assert!(write_frame(&mut Vec::new(), &json!(true)).is_err());
    }

    #[test]
    fn internal_origin_is_strict() {
        let mut message = Vec::new();
        write_frame(&mut message, &json!({"origin": DEVELOPMENT_ORIGIN})).unwrap();
        assert_eq!(
            read_origin(&mut message.as_slice(), Environment::Development).unwrap(),
            DEVELOPMENT_ORIGIN
        );
        assert!(read_origin(&mut message.as_slice(), Environment::Production).is_err());
        message.clear();
        write_frame(
            &mut message,
            &json!({"origin": DEVELOPMENT_ORIGIN, "command": "extra"}),
        )
        .unwrap();
        assert!(read_origin(&mut message.as_slice(), Environment::Development).is_err());
    }

    #[test]
    fn offline_relay_and_invalid_origin() {
        let mut frame = Vec::new();
        write_frame(&mut frame, &json!({"type": "hello"})).unwrap();
        let mut response = Vec::new();
        relay::<io::Cursor<Vec<u8>>>(
            Environment::Development,
            DEVELOPMENT_ORIGIN,
            &mut frame.as_slice(),
            &mut response,
            || Err(io::ErrorKind::NotFound.into()),
        )
        .unwrap();
        assert_eq!(
            read_frame(&mut response.as_slice()).unwrap(),
            Some(json!({"type": "error", "code": "desktop_offline"}))
        );
        assert!(relay::<io::Cursor<Vec<u8>>>(
            Environment::Production,
            DEVELOPMENT_ORIGIN,
            &mut frame.as_slice(),
            &mut response,
            || panic!("unapproved origin must never connect")
        )
        .is_err());
    }
}
