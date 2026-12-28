use std::collections::HashMap;
use std::time::Duration;

const TIMEOUT: u8 = 1;
const USER_INPUT: u8 = 2;
#[cfg(target_os = "macos")]
const PANICKED: u8 = 4;

trait Tap {
    fn valid(&self) -> bool;
    fn enabled(&self) -> bool;
    fn enable(&self);
}

#[derive(Default)]
struct Watchdog {
    defer_until: Option<Duration>,
    last_attempt: Option<Duration>,
}

impl Watchdog {
    // Elapsed monotonic time is passed in so the policy is testable without Cocoa.
    fn check(
        &mut self,
        tap: &impl Tap,
        now: Duration,
        flags: u8,
        permitted: bool,
        mut gap: impl FnMut(),
    ) -> Result<bool, &'static str> {
        if !permitted {
            return Err("Input Monitoring revoked");
        }
        if !tap.valid() {
            return Err("CGEventTap port invalid");
        }
        if flags & USER_INPUT != 0 {
            self.defer_until = Some(now + Duration::from_secs(2));
        }
        let needs_enable = flags & TIMEOUT != 0 || !tap.enabled();
        if flags != 0 || (self.defer_until.is_none() && needs_enable) {
            gap();
        }
        if self.defer_until.is_some_and(|deadline| now < deadline) {
            return Ok(false);
        }
        self.defer_until = None;
        if needs_enable {
            if self
                .last_attempt
                .is_some_and(|last| now.saturating_sub(last) < Duration::from_secs(1))
            {
                return Err("CGEventTap repeatedly disabled");
            }
            self.last_attempt = Some(now);
            tap.enable();
            if !tap.valid() || !tap.enabled() {
                return Err("CGEventTap re-enable failed");
            }
        }
        Ok(true)
    }
}

#[cfg(target_os = "macos")]
impl Tap for core_graphics::event::CGEventTap<'_> {
    fn valid(&self) -> bool {
        use core_foundation::{base::TCFType, mach_port::CFMachPortIsValid};
        unsafe { CFMachPortIsValid(self.mach_port().as_concrete_TypeRef()) != 0 }
    }

    fn enabled(&self) -> bool {
        use core_foundation::{base::TCFType, mach_port::CFMachPortRef};
        #[link(name = "CoreGraphics", kind = "framework")]
        extern "C" {
            fn CGEventTapIsEnabled(tap: CFMachPortRef) -> bool;
        }
        unsafe { CGEventTapIsEnabled(self.mach_port().as_concrete_TypeRef()) }
    }

    fn enable(&self) {
        core_graphics::event::CGEventTap::enable(self);
    }
}

#[derive(Default)]
struct PressSlots {
    depths: HashMap<(u32, u16), u16>,
}

impl PressSlots {
    fn reset(&mut self) {
        self.depths.clear();
    }

    fn slot(&mut self, group: u32, code: u16, down: bool, repeat: bool) -> usize {
        let depth = self.depths.entry((group, code)).or_default();
        if down && !repeat {
            *depth = depth.saturating_add(1);
        }
        let slot = (group as usize) << 16 | usize::from(*depth);
        if !down {
            *depth = depth.saturating_sub(1);
        }
        slot
    }
}

fn modifier_down(code: u16, flags: u64) -> Option<bool> {
    let (side, pair, combined) = match code {
        54 => (0x10, 0x18, 0x100000),
        55 => (0x08, 0x18, 0x100000),
        56 => (0x02, 0x06, 0x020000),
        60 => (0x04, 0x06, 0x020000),
        58 => (0x20, 0x60, 0x080000),
        61 => (0x40, 0x60, 0x080000),
        59 => (0x01, 0x2001, 0x040000),
        62 => (0x2000, 0x2001, 0x040000),
        63 => return Some(flags & 0x800000 != 0),
        _ => return None,
    };
    Some(flags & if flags & pair != 0 { side } else { combined } != 0)
}

#[cfg(target_os = "macos")]
pub fn listen(
    control: &crate::input_supervisor::Control,
    notify: &mut dyn FnMut(crate::input_status::Phase),
    callback: impl FnMut(crate::activity_tracker::InputEvent) + Send + 'static,
) -> Result<(), String> {
    use crate::activity_tracker::InputEvent;
    use crate::input_permission::InputPermission::InputMonitoring;
    use crate::input_status::Phase;
    use core_foundation::runloop::{
        kCFRunLoopCommonModes, kCFRunLoopDefaultMode, CFRunLoop, CFRunLoopRunResult,
        CFRunLoopSource,
    };
    use core_graphics::event::{
        CGEventTap, CGEventTapLocation, CGEventTapOptions, CGEventTapPlacement, CGEventType::*,
        CallbackResult, EventField,
    };
    use rdev::{Button, EventType};
    use std::panic::{catch_unwind, AssertUnwindSafe};
    use std::sync::{
        atomic::{AtomicU8, Ordering},
        Arc, Mutex,
    };
    use std::time::Instant;

    struct Attached(CFRunLoop, CFRunLoopSource);
    impl Drop for Attached {
        fn drop(&mut self) {
            self.0
                .remove_source(&self.1, unsafe { kCFRunLoopCommonModes });
        }
    }

    struct Capture<F> {
        slots: PressSlots,
        send: F,
        running: bool,
    }
    let state = Arc::new(Mutex::new(Capture {
        slots: PressSlots::default(),
        send: callback,
        running: true,
    }));
    let events = state.clone();
    let flags = Arc::new(AtomicU8::new(0));
    let pending = flags.clone();
    let tap = CGEventTap::new(
        CGEventTapLocation::HID,
        CGEventTapPlacement::TailAppendEventTap,
        CGEventTapOptions::ListenOnly,
        vec![
            KeyDown,
            KeyUp,
            FlagsChanged,
            LeftMouseDown,
            LeftMouseUp,
            RightMouseDown,
            RightMouseUp,
            OtherMouseDown,
            OtherMouseUp,
            MouseMoved,
            LeftMouseDragged,
            RightMouseDragged,
            OtherMouseDragged,
            ScrollWheel,
        ],
        move |_, kind, event| {
            let flag = match kind {
                TapDisabledByTimeout => TIMEOUT,
                TapDisabledByUserInput => USER_INPUT,
                _ => 0,
            };
            if flag != 0 {
                crate::input_status::TRACKING.interrupt();
                pending.fetch_or(flag, Ordering::Release);
                return CallbackResult::Keep;
            }
            // Never unwind through Core Graphics' extern "C" trampoline.
            catch_unwind(AssertUnwindSafe(|| {
                let Ok(mut state) = events.try_lock() else {
                    return CallbackResult::Keep;
                };
                // Ignore queued input across a disable, including the user-input grace period.
                if !state.running || pending.load(Ordering::Acquire) != 0 {
                    return CallbackResult::Keep;
                }
                let Capture { slots, send, .. } = &mut *state;
                let field = |field| event.get_integer_value_field(field);
                let input = match kind {
                    MouseMoved | LeftMouseDragged | RightMouseDragged | OtherMouseDragged => {
                        let point = event.location();
                        InputEvent::Input(
                            0,
                            EventType::MouseMove {
                                x: point.x,
                                y: point.y,
                            },
                        )
                    }
                    ScrollWheel => InputEvent::Input(
                        0,
                        EventType::Wheel {
                            delta_x: field(EventField::SCROLL_WHEEL_EVENT_POINT_DELTA_AXIS_2),
                            delta_y: field(EventField::SCROLL_WHEEL_EVENT_POINT_DELTA_AXIS_1),
                        },
                    ),
                    KeyDown | KeyUp | FlagsChanged => {
                        let Ok(code) = u16::try_from(field(EventField::KEYBOARD_EVENT_KEYCODE))
                        else {
                            return CallbackResult::Keep;
                        };
                        let key = rdev::macos_key_from_code(code);
                        let group = field(EventField::KEYBOARD_EVENT_KEYBOARD_TYPE) as u32;
                        if matches!(kind, FlagsChanged) && code == 57 {
                            send(InputEvent::Input(0, EventType::KeyPress(key)));
                            send(InputEvent::Input(0, EventType::KeyRelease(key)));
                            return CallbackResult::Keep;
                        }
                        let down = if matches!(kind, FlagsChanged) {
                            let Some(down) = modifier_down(code, event.get_flags().bits()) else {
                                return CallbackResult::Keep;
                            };
                            down
                        } else {
                            matches!(kind, KeyDown)
                        };
                        let repeat = matches!(kind, KeyDown)
                            && field(EventField::KEYBOARD_EVENT_AUTOREPEAT) != 0;
                        let slot = slots.slot(group, code, down, repeat);
                        if repeat {
                            InputEvent::Repeat(slot, key)
                        } else if down {
                            InputEvent::Input(slot, EventType::KeyPress(key))
                        } else {
                            InputEvent::Input(slot, EventType::KeyRelease(key))
                        }
                    }
                    LeftMouseDown | LeftMouseUp | RightMouseDown | RightMouseUp
                    | OtherMouseDown | OtherMouseUp => {
                        let Ok(number) = u8::try_from(field(EventField::MOUSE_EVENT_BUTTON_NUMBER))
                        else {
                            return CallbackResult::Keep;
                        };
                        let button = match number {
                            0 => Button::Left,
                            1 => Button::Right,
                            2 => Button::Middle,
                            _ => Button::Unknown(number),
                        };
                        let down = matches!(kind, LeftMouseDown | RightMouseDown | OtherMouseDown);
                        let slot = slots.slot(0, 0x100 + u16::from(number), down, false);
                        let event = if down {
                            EventType::ButtonPress(button)
                        } else {
                            EventType::ButtonRelease(button)
                        };
                        InputEvent::Input(slot, event)
                    }
                    _ => return CallbackResult::Keep,
                };
                send(input);
                CallbackResult::Keep
            }))
            .unwrap_or_else(|_| {
                crate::input_status::TRACKING.interrupt();
                pending.fetch_or(PANICKED, Ordering::Release);
                CallbackResult::Keep
            })
        },
    )
    .map_err(|_| "CGEventTapCreate failed")?;
    let source = tap
        .mach_port()
        .create_runloop_source(0)
        .map_err(|_| "CFRunLoopSource creation failed")?;
    let current = CFRunLoop::get_current();
    current.add_source(&source, unsafe { kCFRunLoopCommonModes });
    let _attached = Attached(current.clone(), source);
    let _wake = control.register(move || current.stop());
    if control.stopped() {
        return Ok(());
    }
    if !InputMonitoring.granted() || !tap.valid() {
        return Err("CGEventTap unavailable".into());
    }
    tap.enable();
    if !tap.valid() || !tap.enabled() {
        return Err("CGEventTap enable failed".into());
    }
    notify(Phase::Running);
    let start = Instant::now();
    let mut watchdog = Watchdog::default();
    let mut next_check = Duration::from_secs(1);
    let mut recovering = false;
    while !control.stopped() {
        let result = CFRunLoop::run_in_mode(
            unsafe { kCFRunLoopDefaultMode },
            Duration::from_millis(250),
            true,
        );
        if control.stopped() {
            break;
        }
        let forced = control.take_recheck();
        match result {
            CFRunLoopRunResult::Finished => return Err("CGEventTap source removed".into()),
            CFRunLoopRunResult::Stopped => return Ok(()),
            _ => {}
        }
        let now = start.elapsed();
        let flags = flags.swap(0, Ordering::AcqRel);
        if flags & PANICKED != 0 {
            return Err("CGEventTap callback panicked".into());
        }
        if flags == 0 && !forced && now < next_check {
            continue;
        }
        let ready = watchdog.check(&tap, now, flags, InputMonitoring.granted(), || {
            recovering = true;
            notify(Phase::Recovering("listener_disabled"));
            let mut state = state.lock().unwrap_or_else(|e| e.into_inner());
            state.running = false;
            state.slots.reset();
            (state.send)(InputEvent::Gap);
        })?;
        if ready && recovering {
            state.lock().unwrap_or_else(|e| e.into_inner()).running = true;
            notify(Phase::Running);
            recovering = false;
        }
        next_check = watchdog
            .defer_until
            .unwrap_or(Duration::MAX)
            .min(now + Duration::from_secs(1));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct FakeTap {
        invalid: bool,
        fail: bool,
        enabled: std::cell::Cell<bool>,
        attempts: std::cell::Cell<u32>,
    }
    impl Tap for FakeTap {
        fn valid(&self) -> bool {
            !self.invalid
        }
        fn enabled(&self) -> bool {
            self.enabled.get()
        }
        fn enable(&self) {
            self.attempts.set(self.attempts.get() + 1);
            self.enabled.set(!self.fail);
        }
    }

    #[test]
    fn timeout_is_immediate_but_user_disable_is_deferred() {
        let tap = FakeTap::default();
        let mut watch = Watchdog::default();
        let mut gaps = 0;
        let mut check =
            |ms, flags| watch.check(&tap, Duration::from_millis(ms), flags, true, || gaps += 1);
        assert_eq!(check(0, TIMEOUT), Ok(true));
        assert_eq!(tap.attempts.get(), 1);
        tap.enabled.set(false);
        assert_eq!(check(100, USER_INPUT), Ok(false));
        assert_eq!(check(2099, 0), Ok(false));
        assert_eq!(tap.attempts.get(), 1);
        assert_eq!(check(2100, 0), Ok(true));
        assert_eq!(tap.attempts.get(), 2);
        assert_eq!(gaps, 2);
    }

    #[test]
    fn failed_reenable_invalid_port_or_revocation_leave_the_loop() {
        for (invalid, fail, permitted, attempts) in [
            (false, true, true, 1),
            (true, false, true, 0),
            (false, false, false, 0),
        ] {
            let tap = FakeTap {
                invalid,
                fail,
                ..Default::default()
            };
            assert!(Watchdog::default()
                .check(&tap, Duration::ZERO, TIMEOUT, permitted, || {})
                .is_err());
            assert_eq!(tap.attempts.get(), attempts);
        }
        let tap = FakeTap::default();
        let mut watch = Watchdog::default();
        assert_eq!(watch.check(&tap, Duration::ZERO, 0, true, || {}), Ok(true));
        assert!(watch
            .check(&tap, Duration::from_millis(20), TIMEOUT, true, || {})
            .is_err());
        assert_eq!(tap.attempts.get(), 1);
    }

    #[test]
    fn simultaneous_same_type_keyboards_keep_separate_presses() {
        let mut slots = PressSlots::default();
        let first = slots.slot(40, 12, true, false);
        let second = slots.slot(40, 12, true, false);
        assert_ne!(first, second);
        assert_ne!(first, slots.slot(41, 12, true, false));
        assert_eq!(second, slots.slot(40, 12, true, true));
        assert_eq!(second, slots.slot(40, 12, false, false));
        assert_eq!(first, slots.slot(40, 12, false, false));
        assert_eq!(first, slots.slot(40, 12, true, false));
        slots.reset();
        assert_eq!(first, slots.slot(40, 12, true, false));
    }

    #[test]
    fn releasing_left_shift_while_right_is_held_does_not_press_it_again() {
        assert_eq!(modifier_down(56, 0x20006), Some(true));
        assert_eq!(modifier_down(56, 0x20004), Some(false));
        assert_eq!(modifier_down(60, 0x20004), Some(true));
        assert_eq!(modifier_down(63, 0x800000), Some(true));
        assert_eq!(modifier_down(55, 0), Some(false));
    }
}
