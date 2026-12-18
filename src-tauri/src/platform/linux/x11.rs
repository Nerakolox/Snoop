use super::FrontmostApp;
use std::sync::Mutex;
use x11rb::connection::Connection;
use x11rb::errors::ReplyError;
use x11rb::protocol::xproto::{Atom, AtomEnum, ConnectionExt, GetPropertyReply, Window};
use x11rb::rust_connection::RustConnection;
use x11rb::NONE;

x11rb::atom_manager! {
    Atoms: AtomsCookie {
        _NET_ACTIVE_WINDOW,
        _GTK_APPLICATION_ID,
        UTF8_STRING,
    }
}

const MAX_PROPERTY_WORDS: u32 = 256;

struct Session {
    conn: RustConnection,
    root: Window,
    atoms: Atoms,
}

static SESSION: Mutex<Option<Session>> = Mutex::new(None);

pub(super) fn current() -> Option<FrontmostApp> {
    let mut session = SESSION.lock().unwrap_or_else(|err| err.into_inner());
    if session.is_none() {
        *session = Session::connect();
    }
    match session.as_ref()?.frontmost() {
        Ok(app) => app,
        Err(ReplyError::X11Error(_)) => None,
        Err(ReplyError::ConnectionError(_)) => {
            *session = None;
            None
        }
    }
}

impl Session {
    fn connect() -> Option<Self> {
        let (conn, screen) = x11rb::connect(None).ok()?;
        let root = conn.setup().roots.get(screen)?.root;
        let atoms = Atoms::new(&conn).ok()?.reply().ok()?;
        Some(Self { conn, root, atoms })
    }

    fn frontmost(&self) -> Result<Option<FrontmostApp>, ReplyError> {
        let active = self.conn.get_property(
            false,
            self.root,
            self.atoms._NET_ACTIVE_WINDOW,
            AtomEnum::WINDOW,
            0,
            1,
        )?;
        let Some(window) = active_window(&active.reply()?, self.root) else {
            return Ok(None);
        };

        let gtk = self.conn.get_property(
            false,
            window,
            self.atoms._GTK_APPLICATION_ID,
            self.atoms.UTF8_STRING,
            0,
            MAX_PROPERTY_WORDS,
        )?;
        let class = self.conn.get_property(
            false,
            window,
            AtomEnum::WM_CLASS,
            AtomEnum::STRING,
            0,
            MAX_PROPERTY_WORDS,
        )?;
        Ok(identify(
            property_bytes(&gtk.reply()?, self.atoms.UTF8_STRING),
            property_bytes(&class.reply()?, AtomEnum::STRING.into()),
        ))
    }
}

fn active_window(reply: &GetPropertyReply, root: Window) -> Option<Window> {
    if reply.type_ != Atom::from(AtomEnum::WINDOW) || reply.bytes_after != 0 || reply.value_len != 1
    {
        return None;
    }
    reply
        .value32()?
        .next()
        .filter(|&window| window != NONE && window != root)
}

fn property_bytes(reply: &GetPropertyReply, expected: Atom) -> &[u8] {
    if reply.type_ == expected && reply.format == 8 && reply.bytes_after == 0 {
        &reply.value
    } else {
        &[]
    }
}

fn identify(gtk: &[u8], wm_class: &[u8]) -> Option<FrontmostApp> {
    let class = wm_class
        .splitn(2, |&byte| byte == 0)
        .nth(1)
        .and_then(stable_id);
    let gtk_id = stable_id(gtk).filter(|id| {
        id.split('.').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        })
    });
    let bundle_id = gtk_id.or(class)?;
    Some(FrontmostApp {
        name: class.unwrap_or(bundle_id).to_owned(),
        bundle_id: bundle_id.to_owned(),
    })
}

fn stable_id(raw: &[u8]) -> Option<&str> {
    let raw = raw.strip_suffix(&[0]).unwrap_or(raw);
    let value = std::str::from_utf8(raw).ok()?.trim_matches(' ');
    let id = value.strip_suffix(".desktop").unwrap_or(value);
    (id != "unknown.bundle.id"
        && id.len() <= 255
        && id.chars().any(char::is_alphanumeric)
        && id
            .chars()
            .all(|ch| ch.is_alphanumeric() || matches!(ch, '.' | '-' | '_' | '+' | ' ')))
    .then_some(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uses_gtk_id_and_class_name_without_instance() {
        let app = identify(b"org.example.Editor.desktop\0", b"profile-1\0Editor\0").unwrap();
        assert_eq!(app.bundle_id, "org.example.Editor");
        assert_eq!(app.name, "Editor");
        assert_eq!(Some(app), identify(b"org.example.Editor", b"other\0Editor"));
    }

    #[test]
    fn accepts_either_identity_alone_and_preserves_case() {
        let app = identify(b"org.example.App", b"").unwrap();
        assert_eq!(app.name, "org.example.App");
        assert_eq!(app.bundle_id, app.name);
        let app = identify(b"", b"\xff\0Code - OSS.desktop\0").unwrap();
        assert_eq!(app.bundle_id, "Code - OSS");
        assert_eq!(app.name, app.bundle_id);
    }

    #[test]
    fn rejects_instances_and_malformed_identities() {
        for raw in [
            &b"instance"[..],
            b"instance\0\0",
            b"instance\0.desktop\0",
            b"instance\0app\0extra\0",
            b"instance\0/path/to/app\0",
            b"instance\0app\n\0",
            b"instance\0\xff\0",
        ] {
            assert!(identify(b"", raw).is_none());
        }
        assert!(identify(&[b'x'; 256], b"").is_none());
        assert!(identify(b"unknown.bundle.id", b"").is_none());
        assert!(identify(b"", b"instance\0unknown.bundle.id.desktop\0").is_none());
        let app = identify(b"not an id", b"term\0XTerm\0").unwrap();
        assert_eq!(app.bundle_id, "XTerm");
    }

    #[test]
    fn requires_one_nonzero_window_and_complete_typed_properties() {
        let mut reply = GetPropertyReply {
            type_: AtomEnum::WINDOW.into(),
            format: 32,
            value_len: 1,
            value: 42_u32.to_ne_bytes().to_vec(),
            ..Default::default()
        };
        assert_eq!(active_window(&reply, 1), Some(42));
        assert_eq!(active_window(&reply, 42), None);
        reply.bytes_after = 4;
        assert_eq!(active_window(&reply, 1), None);
        reply.bytes_after = 0;
        reply.value = NONE.to_ne_bytes().to_vec();
        assert_eq!(active_window(&reply, 1), None);
        reply.format = 8;
        reply.value = b"Test".to_vec();
        reply.value_len = 4;
        let string = AtomEnum::STRING.into();
        assert!(property_bytes(&reply, string).is_empty());
        reply.type_ = string;
        assert_eq!(property_bytes(&reply, string), b"Test");
        reply.bytes_after = 1;
        assert!(property_bytes(&reply, string).is_empty());
    }
}
