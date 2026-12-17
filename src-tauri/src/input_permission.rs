#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum InputPermission {
    InputMonitoring,
    Accessibility,
}

#[cfg(any(target_os = "macos", test))]
impl InputPermission {
    pub fn settings_url(self, major: u32) -> &'static str {
        match (self, major >= 13) {
            (Self::InputMonitoring, true) => "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_ListenEvent",
            (Self::InputMonitoring, false) => "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent",
            (Self::Accessibility, true) => "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Accessibility",
            (Self::Accessibility, false) => "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
        }
    }
}

#[cfg(any(target_os = "macos", test))]
pub fn panel_origin(
    (right, bottom): (f64, f64),
    (left, low, width, height): (f64, f64, f64, f64),
    (panel_width, panel_height): (f64, f64),
) -> (f64, f64) {
    let aligned = right - panel_width - 24.;
    let below = bottom - panel_height - 6.;
    let (horizontal, vertical) = if below >= low {
        (aligned, below)
    } else if right + 6. + panel_width <= left + width {
        (right + 6., bottom)
    } else {
        (aligned, bottom + 56.)
    };
    (
        horizontal.clamp(left, left + (width - panel_width).max(0.)),
        vertical.clamp(low, low + (height - panel_height).max(0.)),
    )
}

#[cfg(target_os = "macos")]
static WAITER: std::sync::Mutex<Option<std::thread::Thread>> = std::sync::Mutex::new(None);

#[cfg(target_os = "macos")]
pub fn wait_for_input_access() {
    *WAITER.lock().unwrap() = Some(std::thread::current());
    while !InputPermission::InputMonitoring.granted() {
        std::thread::park_timeout(std::time::Duration::from_secs(30));
    }
    *WAITER.lock().unwrap() = None;
}

#[cfg(target_os = "macos")]
pub fn recheck_input_access() {
    if let Some(waiter) = WAITER.lock().unwrap().as_ref() {
        waiter.unpark();
    }
}

#[cfg(target_os = "macos")]
impl InputPermission {
    pub fn granted(self) -> bool {
        #[link(name = "CoreGraphics", kind = "framework")]
        extern "C" {
            fn CGPreflightListenEventAccess() -> bool;
        }
        match self {
            Self::InputMonitoring => unsafe { CGPreflightListenEventAccess() },
            Self::Accessibility => crate::platform::is_accessibility_trusted(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{panel_origin, InputPermission};

    #[test]
    fn panel_follows_settings_on_secondary_and_small_displays() {
        let size = (420., 130.);
        let secondary = (-1440., -100., 1440., 860.);
        assert_eq!(panel_origin((-100., 200.), secondary, size), (-544., 64.));
        assert_eq!(panel_origin((-500., 0.), secondary, size), (-494., 0.));
        assert_eq!(panel_origin((-100., 0.), secondary, size), (-544., 56.));
        assert_eq!(
            panel_origin((400., 20.), (0., 0., 400., 120.), size),
            (0., 0.)
        );
    }

    #[test]
    fn only_known_permission_panes_can_be_opened() {
        for (name, pane) in [
            ("input_monitoring", "Privacy_ListenEvent"),
            ("accessibility", "Privacy_Accessibility"),
        ] {
            let permission: InputPermission = serde_json::from_value(name.into()).unwrap();
            for major in [10, 12, 13, 26, 27] {
                let url = permission.settings_url(major);
                assert!(url.ends_with(&format!("?{pane}")));
                assert_eq!(url.contains("PrivacySecurity.extension"), major >= 13);
            }
        }
        assert!(serde_json::from_str::<InputPermission>(r#""file:///tmp""#).is_err());
    }
}
