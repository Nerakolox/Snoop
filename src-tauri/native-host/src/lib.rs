use std::{
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

use serde_json::{json, Value};

#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
pub use windows::{connect, detect_parent_browser, Listener};

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub use macos::{connect, detect_parent_browser, Listener};

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
mod unsupported;
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub use unsupported::{connect, detect_parent_browser, Listener};

pub const MAX_FRAME: usize = 256 * 1024;
const MAX_BUNDLE_ID_LEN: usize = 512;

#[derive(Clone, PartialEq, Eq, Debug)]
pub struct BrowserHint {
    pub bundle_id: Option<String>,
    pub family: Option<String>,
}

impl BrowserHint {
    pub fn is_empty(&self) -> bool {
        self.bundle_id.is_none() && self.family.is_none()
    }

    pub fn to_value(&self) -> Value {
        let mut map = serde_json::Map::new();
        if let Some(bundle_id) = &self.bundle_id {
            map.insert("bundleId".to_owned(), json!(bundle_id));
        }
        if let Some(family) = &self.family {
            map.insert("family".to_owned(), json!(family));
        }
        Value::Object(map)
    }

    pub fn from_value(value: &Value) -> io::Result<Option<Self>> {
        let object = value.as_object().ok_or_else(invalid_data)?;
        for key in object.keys() {
            if key != "bundleId" && key != "family" {
                return Err(invalid_data());
            }
        }
        let bundle_id = match object.get("bundleId") {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) => {
                if s.is_empty()
                    || s.len() > MAX_BUNDLE_ID_LEN
                    || s.bytes().any(|b| b < 0x20 || b == 0x7f)
                {
                    return Err(invalid_data());
                }
                Some(s.clone())
            }
            _ => return Err(invalid_data()),
        };
        let family = match object.get("family") {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) if s == "chrome" || s == "edge" => Some(s.clone()),
            _ => return Err(invalid_data()),
        };
        let hint = Self { bundle_id, family };
        Ok((!hint.is_empty()).then_some(hint))
    }
}
pub const DEVELOPMENT_ORIGIN: &str = "chrome-extension://nofjpdpgmhlckijdgcpdclcncmngdial/";
pub const CHROME_STORE_ORIGIN: &str = "chrome-extension://kokhogibcaoohhblncojjaadhjgenohm/";
pub const EDGE_STORE_ORIGIN: &str = "chrome-extension://dajkcmfmjhlnjpnipidnabfhdhppkbab/";
pub const OFFLINE_ORIGIN: &str = "chrome-extension://igaieaoenbhagdmbffjnhemifofchbgi/";
const PRODUCTION_ORIGINS: &[&str] = &[CHROME_STORE_ORIGIN, EDGE_STORE_ORIGIN, OFFLINE_ORIGIN];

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

    pub fn host_name(self) -> &'static str {
        match self {
            Self::Development => "org.feedra.snoop.dev.browser",
            Self::Production => "org.feedra.snoop.browser",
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

pub fn read_handshake(
    input: &mut impl Read,
    env: Environment,
) -> io::Result<(String, Option<BrowserHint>)> {
    let value = read_frame(input)?.ok_or(io::ErrorKind::UnexpectedEof)?;
    let object = value.as_object().ok_or_else(invalid_data)?;
    for key in object.keys() {
        if key != "origin" && key != "browser" {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
    }
    let origin = object
        .get("origin")
        .and_then(Value::as_str)
        .ok_or_else(invalid_data)?;
    if !env.allows(origin) {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let browser = match object.get("browser") {
        None | Some(Value::Null) => None,
        Some(raw) => BrowserHint::from_value(raw)?,
    };
    Ok((origin.to_owned(), browser))
}

pub fn relay<S: Read + Write>(
    environment: Environment,
    origin: &str,
    input: &mut impl Read,
    output: &mut impl Write,
    connect: impl FnOnce() -> io::Result<S>,
) -> io::Result<()> {
    relay_with_browser(environment, origin, None, input, output, connect)
}

pub fn relay_with_browser<S: Read + Write>(
    environment: Environment,
    origin: &str,
    browser: Option<BrowserHint>,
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
    let mut handshake = serde_json::Map::new();
    handshake.insert("origin".to_owned(), json!(origin));
    if let Some(hint) = browser.filter(|hint| !hint.is_empty()) {
        handshake.insert("browser".to_owned(), hint.to_value());
    }
    if write_frame(&mut desktop, &Value::Object(handshake)).is_err() {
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
        assert!(!Environment::Development.allows(CHROME_STORE_ORIGIN));
        assert!(!Environment::Development.allows(EDGE_STORE_ORIGIN));
        assert!(!Environment::Development.allows(OFFLINE_ORIGIN));
        assert!(!Environment::Production.allows(DEVELOPMENT_ORIGIN));
        assert!(Environment::Production.allows(CHROME_STORE_ORIGIN));
        assert!(Environment::Production.allows(EDGE_STORE_ORIGIN));
        assert!(Environment::Production.allows(OFFLINE_ORIGIN));
        assert!(
            !Environment::Production.allows("chrome-extension://kokhogibcaoohhblncojjaadhjgenohm")
        );
        assert!(
            !Environment::Development.allows("chrome-extension://nofjpdpgmhlckijdgcpdclcncmngdial")
        );
        assert!(!Environment::Development
            .allows("chrome-extension://nofjpdpgmhlckijdgcpdclcncmngdial/path"));
        assert!(Environment::from_identifier("other").is_none());
        assert_eq!(
            Environment::Development.host_name(),
            "org.feedra.snoop.dev.browser"
        );
        assert_eq!(
            Environment::Production.host_name(),
            "org.feedra.snoop.browser"
        );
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
    fn handshake_accepts_optional_browser_hint_and_rejects_invalid_values() {
        let mut frame = Vec::new();
        write_frame(&mut frame, &json!({"origin": DEVELOPMENT_ORIGIN})).unwrap();
        assert_eq!(
            read_handshake(&mut frame.as_slice(), Environment::Development).unwrap(),
            (DEVELOPMENT_ORIGIN.to_owned(), None)
        );

        let hint = BrowserHint {
            bundle_id: Some("com.google.Chrome".to_owned()),
            family: Some("chrome".to_owned()),
        };
        frame.clear();
        write_frame(
            &mut frame,
            &json!({"origin": DEVELOPMENT_ORIGIN, "browser": hint.to_value()}),
        )
        .unwrap();
        assert_eq!(
            read_handshake(&mut frame.as_slice(), Environment::Development).unwrap(),
            (DEVELOPMENT_ORIGIN.to_owned(), Some(hint))
        );

        for bad in [
            json!({"origin": DEVELOPMENT_ORIGIN, "extra": 1}),
            json!({"origin": DEVELOPMENT_ORIGIN, "browser": "chrome"}),
            json!({"origin": DEVELOPMENT_ORIGIN, "browser": {"bundleId": "com.google.Chrome", "extra": true}}),
            json!({"origin": DEVELOPMENT_ORIGIN, "browser": {"family": "safari"}}),
            json!({"origin": DEVELOPMENT_ORIGIN, "browser": {"bundleId": ""}}),
            json!({"origin": DEVELOPMENT_ORIGIN, "browser": {"bundleId": "x".repeat(MAX_BUNDLE_ID_LEN + 1)}}),
            json!({"origin": DEVELOPMENT_ORIGIN, "browser": {"bundleId": "bad\nline"}}),
        ] {
            frame.clear();
            write_frame(&mut frame, &bad).unwrap();
            assert!(
                read_handshake(&mut frame.as_slice(), Environment::Development).is_err(),
                "{bad}"
            );
        }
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

    struct MockDesktop {
        written: Vec<u8>,
        replies: io::Cursor<Vec<u8>>,
    }

    impl Read for MockDesktop {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            self.replies.read(buf)
        }
    }

    impl Write for MockDesktop {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.written.extend_from_slice(buf);
            Ok(buf.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn relay_with_browser_sends_handshake_hint() {
        let mut input = Vec::new();
        write_frame(&mut input, &json!({"type": "hello"})).unwrap();
        let mut desktop_replies = Vec::new();
        write_frame(&mut desktop_replies, &json!({"type": "welcome"})).unwrap();
        let hint = BrowserHint {
            bundle_id: Some("com.microsoft.edgemac".to_owned()),
            family: Some("edge".to_owned()),
        };
        let captured = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let captured_clone = std::sync::Arc::clone(&captured);

        struct CapturingDesktop {
            inner: MockDesktop,
            sink: std::sync::Arc<std::sync::Mutex<Vec<u8>>>,
        }
        impl Read for CapturingDesktop {
            fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
                self.inner.read(buf)
            }
        }
        impl Write for CapturingDesktop {
            fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
                self.sink.lock().unwrap().extend_from_slice(buf);
                self.inner.write(buf)
            }
            fn flush(&mut self) -> io::Result<()> {
                self.inner.flush()
            }
        }

        let mut output = Vec::new();
        relay_with_browser(
            Environment::Development,
            DEVELOPMENT_ORIGIN,
            Some(hint.clone()),
            &mut input.as_slice(),
            &mut output,
            || {
                Ok(CapturingDesktop {
                    inner: MockDesktop {
                        written: Vec::new(),
                        replies: io::Cursor::new(desktop_replies),
                    },
                    sink: captured_clone,
                })
            },
        )
        .unwrap();

        assert_eq!(
            read_frame(&mut output.as_slice()).unwrap(),
            Some(json!({"type": "welcome"}))
        );
        let bytes = captured.lock().unwrap();
        let mut desktop_in = bytes.as_slice();
        assert_eq!(
            read_handshake(&mut desktop_in, Environment::Development).unwrap(),
            (DEVELOPMENT_ORIGIN.to_owned(), Some(hint))
        );
        assert_eq!(
            read_frame(&mut desktop_in).unwrap(),
            Some(json!({"type": "hello"}))
        );
    }
}
