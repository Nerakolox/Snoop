use std::collections::HashMap;

#[derive(Default)]
struct PressSlots {
    depths: HashMap<(u32, u16), u16>,
}

impl PressSlots {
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
pub fn listen(callback: impl FnMut(crate::activity_tracker::InputEvent)) -> Result<(), String> {
    use crate::activity_tracker::InputEvent;
    use core_foundation::runloop::CFRunLoop;
    use core_graphics::event::{
        CGEventTap, CGEventTapLocation, CGEventTapOptions, CGEventTapPlacement, CGEventType::*,
        CallbackResult, EventField,
    };
    use rdev::{Button, EventType};
    use std::cell::RefCell;

    let state = RefCell::new((PressSlots::default(), callback));
    CGEventTap::with_enabled(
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
        |_, kind, event| {
            let Ok(mut state) = state.try_borrow_mut() else {
                return CallbackResult::Keep;
            };
            let (slots, send) = &mut *state;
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
                    let Ok(code) = u16::try_from(field(EventField::KEYBOARD_EVENT_KEYCODE)) else {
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
                LeftMouseDown | LeftMouseUp | RightMouseDown | RightMouseUp | OtherMouseDown
                | OtherMouseUp => {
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
                TapDisabledByTimeout | TapDisabledByUserInput => {
                    CFRunLoop::get_current().stop();
                    return CallbackResult::Keep;
                }
                _ => return CallbackResult::Keep,
            };
            send(input);
            CallbackResult::Keep
        },
        CFRunLoop::run_current,
    )
    .map_err(|_| "CGEventTapCreate failed".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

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
