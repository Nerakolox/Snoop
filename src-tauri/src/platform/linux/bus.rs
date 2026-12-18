use super::{Focus, FrontmostApp, POLL};
use dbus::blocking::stdintf::org_freedesktop_dbus::{Properties, RequestNameReply};
use dbus::blocking::Connection;
use dbus::channel::{default_reply, Sender};
use dbus::message::MatchRule;
use dbus::{Message, MethodErr};
use std::time::Duration;

const SERVICE: &str = "org.feedra.Snoop.Focus";
const PATH: &str = "/org/feedra/Snoop/Focus";
const TIMEOUT: Duration = Duration::from_millis(200);

#[derive(Default)]
pub(super) struct SessionGuard {
    system: Option<Connection>,
    desktop: Option<Connection>,
}

impl SessionGuard {
    fn logind(&mut self) -> Option<bool> {
        if self
            .system
            .as_ref()
            .is_none_or(|bus| !bus.channel().is_connected())
        {
            self.system = Connection::new_system().ok();
        }
        let system = self.system.as_ref()?;
        let proxy = system.with_proxy(
            "org.freedesktop.login1",
            "/org/freedesktop/login1/session/auto",
            TIMEOUT,
        );
        let props = proxy.get_all("org.freedesktop.login1.Session").ok()?;
        let active = dbus::arg::prop_cast::<bool>(&props, "Active")?;
        let locked = dbus::arg::prop_cast::<bool>(&props, "LockedHint")?;
        Some(*active && !*locked)
    }

    fn screensaver(&mut self) -> Option<bool> {
        if self
            .desktop
            .as_ref()
            .is_none_or(|bus| !bus.channel().is_connected())
        {
            self.desktop = Connection::new_session().ok();
        }
        let desktop = self.desktop.as_ref()?;
        for (service, path) in [
            (
                "org.freedesktop.ScreenSaver",
                "/org/freedesktop/ScreenSaver",
            ),
            ("org.freedesktop.ScreenSaver", "/ScreenSaver"),
            ("org.gnome.ScreenSaver", "/org/gnome/ScreenSaver"),
        ] {
            let proxy = desktop.with_proxy(service, path, TIMEOUT);
            if let Ok((locked,)) = proxy.method_call::<(bool,), _, _, _>(service, "GetActive", ()) {
                return Some(!locked);
            }
        }
        None
    }

    pub(super) fn unlocked(&mut self) -> bool {
        self.logind()
            .or_else(|| self.screensaver())
            .unwrap_or(false)
    }
}

pub(super) struct Bridge {
    connection: Connection,
    focus: Focus,
}

fn identity(id: &str, name: &str) -> Option<FrontmostApp> {
    let id = id.trim().strip_suffix(".desktop").unwrap_or(id.trim());
    let name = name.trim();
    if id == "unknown.bundle.id"
        || [id, name].iter().any(|value| {
            value.is_empty()
                || value.len() > 255
                || value.contains(['/', '\\'])
                || value.chars().any(char::is_control)
        })
    {
        return None;
    }
    Some(FrontmostApp {
        bundle_id: id.into(),
        name: name.into(),
    })
}

impl Bridge {
    fn connect() -> Option<Self> {
        let connection = Connection::new_session().ok()?;
        let reply = connection.request_name(SERVICE, false, false, true).ok()?;
        (reply == RequestNameReply::PrimaryOwner).then(|| Self {
            connection,
            focus: Focus::default(),
        })
    }

    fn authorized(&self, message: &Message) -> bool {
        let Some(sender) = message.sender() else {
            return false;
        };
        let bus =
            self.connection
                .with_proxy("org.freedesktop.DBus", "/org/freedesktop/DBus", TIMEOUT);
        ["org.gnome.Shell", "org.kde.KWin"].iter().any(|service| {
            let owner: Result<(String,), _> =
                bus.method_call("org.freedesktop.DBus", "GetNameOwner", (*service,));
            owner.is_ok_and(|(owner,)| owner == &*sender)
        })
    }

    fn receive(&mut self, message: &Message, available: bool) -> Option<Message> {
        let update = MatchRule::new_method_call()
            .with_path(PATH)
            .with_interface(SERVICE)
            .with_member("Update");
        if !update.matches(message) {
            return default_reply(message);
        }
        if !self.authorized(message) {
            return Some(
                MethodErr::failed("Expected a desktop focus provider").to_message(message),
            );
        }
        let Ok((id, name)) = message.read2::<&str, &str>() else {
            self.focus.update(None);
            return Some(MethodErr::no_arg().to_message(message));
        };
        self.focus
            .update(if available { identity(id, name) } else { None });
        Some(message.method_return())
    }
}

pub(super) fn poll(bridge: &mut Option<Bridge>, available: bool) -> Option<FrontmostApp> {
    if bridge.is_none() {
        *bridge = Bridge::connect();
    }
    let Some(active) = bridge.as_mut() else {
        std::thread::sleep(Duration::from_secs(2));
        return None;
    };
    if !available {
        active.focus.update(None);
    }
    match active.connection.channel().blocking_pop_message(POLL) {
        Ok(Some(message)) => {
            if let Some(reply) = active.receive(&message, available) {
                if !message.get_no_reply() {
                    let _ = active.connection.send(reply);
                }
            }
        }
        Ok(None) => {}
        Err(_) => {
            *bridge = None;
            return None;
        }
    }
    active.focus.current().cloned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_application_identity_and_empty_update_revokes_it() {
        assert_eq!(
            identity("org.example.Editor.desktop", "Editor")
                .unwrap()
                .bundle_id,
            "org.example.Editor"
        );
        assert!(identity("", "").is_none());
        assert!(identity("unknown.bundle.id", "Unknown").is_none());
        assert!(identity("/tmp/editor", "Editor").is_none());
        assert!(identity("editor", "bad\nname").is_none());
        assert!(identity(&"a".repeat(256), "Editor").is_none());
    }

    #[test]
    fn accepts_updates_only_from_the_desktop_on_a_private_bus() {
        if std::env::var_os("SNOOP_PRIVATE_TEST_BUS").is_none() {
            let result = std::process::Command::new("dbus-run-session")
                .arg("--").arg(std::env::current_exe().unwrap())
                .arg("--exact").arg("platform::linux::bus::tests::accepts_updates_only_from_the_desktop_on_a_private_bus")
                .env("SNOOP_PRIVATE_TEST_BUS", "1").status().unwrap();
            assert!(result.success());
            return;
        }
        let mut bridge = Some(Bridge::connect().unwrap());
        let client = std::thread::spawn(|| {
            let conn = Connection::new_session().unwrap();
            let proxy = conn.with_proxy(SERVICE, PATH, Duration::from_secs(3));
            let update = |id: &str, name: &str| {
                proxy.method_call::<(), _, _, _>(SERVICE, "Update", (id, name))
            };
            assert!(update("fake", "Fake").is_err());
            conn.request_name("org.gnome.Shell", false, false, true)
                .unwrap();
            update("org.test.Editor", "Editor").unwrap();
            update("", "").unwrap();
        });
        let mut saw_app = false;
        let started = std::time::Instant::now();
        loop {
            let current = poll(&mut bridge, true);
            if let Some(app) = current {
                assert_eq!(app.bundle_id, "org.test.Editor");
                saw_app = true;
            } else if saw_app {
                break;
            }
            assert!(started.elapsed() < Duration::from_secs(6));
        }
        client.join().unwrap();
    }
}
