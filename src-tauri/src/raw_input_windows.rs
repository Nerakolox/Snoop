use crate::activity_tracker::InputEvent;
use rdev::{Button, EventType, Key};
use std::cell::RefCell;
use std::collections::HashMap;
use std::mem::{offset_of, size_of};

use windows::core::{Result as WinResult, PCWSTR};
use windows::Win32::Foundation::{HANDLE, HWND, LPARAM, LRESULT, POINT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Input::{
    GetRawInputData, GetRawInputDeviceInfoW, RegisterRawInputDevices, HRAWINPUT, RAWINPUT,
    RAWINPUTDEVICE, RAWINPUTHEADER, RAWKEYBOARD, RAWMOUSE, RIDEV_DEVNOTIFY, RIDEV_INPUTSINK,
    RIDI_DEVICEINFO, RID_DEVICE_INFO, RID_INPUT, RIM_TYPEKEYBOARD, RIM_TYPEMOUSE,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, RegisterClassW, GIDC_REMOVAL,
    HWND_MESSAGE, MSG, WINDOW_EX_STYLE, WINDOW_STYLE, WM_INPUT, WM_INPUT_DEVICE_CHANGE, WNDCLASSW,
};

thread_local! {
    static MICE: RefCell<HashMap<usize, MouseState>> = RefCell::new(HashMap::new());
    static CALLBACK: RefCell<Option<Box<dyn FnMut(InputEvent)>>> = RefCell::new(None);
}

pub fn listen<F>(callback: F) -> WinResult<()>
where
    F: FnMut(InputEvent) + 'static,
{
    CALLBACK.with(|c| *c.borrow_mut() = Some(Box::new(callback)));

    unsafe {
        let hinstance = GetModuleHandleW(PCWSTR::null())?;

        let class_name_str: Vec<u16> = "SnoopRawInputWindow\0".encode_utf16().collect();
        let class_name = PCWSTR(class_name_str.as_ptr());

        let wc = WNDCLASSW {
            lpfnWndProc: Some(wnd_proc),
            hInstance: hinstance.into(),
            lpszClassName: class_name,
            ..Default::default()
        };
        // 注册失败通常是重复注册,忽略即可
        let _ = RegisterClassW(&wc);

        let window_name_str: Vec<u16> = "snoop-raw-input\0".encode_utf16().collect();
        let hwnd = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            class_name,
            PCWSTR(window_name_str.as_ptr()),
            WINDOW_STYLE(0),
            0,
            0,
            0,
            0,
            HWND_MESSAGE, // message-only 窗口,不显示
            None,
            hinstance,
            None,
        )?;

        // usUsagePage 0x01 = Generic Desktop, 0x06 = Keyboard, 0x02 = Mouse
        // RIDEV_INPUTSINK 让我们的窗口即使无焦点也能收到 WM_INPUT
        let devices = [
            RAWINPUTDEVICE {
                usUsagePage: 0x01,
                usUsage: 0x06,
                dwFlags: RIDEV_INPUTSINK | RIDEV_DEVNOTIFY,
                hwndTarget: hwnd,
            },
            RAWINPUTDEVICE {
                usUsagePage: 0x01,
                usUsage: 0x02,
                dwFlags: RIDEV_INPUTSINK | RIDEV_DEVNOTIFY,
                hwndTarget: hwnd,
            },
        ];
        RegisterRawInputDevices(&devices, size_of::<RAWINPUTDEVICE>() as u32)?;

        let mut msg = MSG::default();
        loop {
            match GetMessageW(&mut msg, None, 0, 0).0 {
                -1 => return Err(windows::core::Error::from_win32()),
                0 => break,
                _ => {}
            }
            if msg.hwnd == hwnd && msg.message == WM_INPUT {
                handle_wm_input(msg.lParam, msg.pt);
            }
            DispatchMessageW(&msg);
        }
    }
    Ok(())
}

unsafe extern "system" fn wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if msg == WM_INPUT_DEVICE_CHANGE && wparam.0 == GIDC_REMOVAL as usize {
        let device = lparam.0 as usize;
        MICE.with(|mice| mice.borrow_mut().remove(&device));
        emit(InputEvent::DeviceRemoved(device));
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

unsafe fn handle_wm_input(lparam: LPARAM, cursor: POINT) {
    const STACK_BYTES: usize = 128;
    #[repr(C, align(8))]
    #[derive(Clone, Copy)]
    struct InputBuffer([u8; STACK_BYTES]);

    let hraw = HRAWINPUT(lparam.0 as *mut _);
    let header_size = size_of::<RAWINPUTHEADER>() as u32;
    let mut stack = InputBuffer([0; STACK_BYTES]);
    let mut size = STACK_BYTES as u32;
    let got = GetRawInputData(
        hraw,
        RID_INPUT,
        Some(stack.0.as_mut_ptr().cast()),
        &mut size,
        header_size,
    );
    if got != u32::MAX {
        dispatch_raw_input(stack.0.as_ptr(), got as usize, cursor);
        return;
    }

    // 常见键鼠包一次读取。读取失败时仅在确认包超出栈容量后分配。
    size = 0;
    if GetRawInputData(hraw, RID_INPUT, None, &mut size, header_size) != 0
        || size <= STACK_BYTES as u32
    {
        return;
    }
    let mut heap = vec![InputBuffer([0; STACK_BYTES]); (size as usize).div_ceil(STACK_BYTES)];
    let ptr = heap.as_mut_ptr().cast::<u8>();
    let got = GetRawInputData(hraw, RID_INPUT, Some(ptr.cast()), &mut size, header_size);
    if got != u32::MAX {
        dispatch_raw_input(ptr, got as usize, cursor);
    }
}

// 调用方提供已初始化、对齐且至少能容纳一个 RAWINPUT 的缓冲区。
unsafe fn dispatch_raw_input(ptr: *const u8, bytes_read: usize, cursor: POINT) {
    if bytes_read < size_of::<RAWINPUTHEADER>() {
        return;
    }
    let raw = &*ptr.cast::<RAWINPUT>();
    let data_offset = offset_of!(RAWINPUT, data);

    match raw.header.dwType {
        t if t == RIM_TYPEKEYBOARD.0 && bytes_read >= data_offset + size_of::<RAWKEYBOARD>() => {
            dispatch_keyboard(raw);
        }
        t if t == RIM_TYPEMOUSE.0 && bytes_read >= data_offset + size_of::<RAWMOUSE>() => {
            dispatch_mouse(raw, cursor);
        }
        _ => {}
    }
}

unsafe fn dispatch_keyboard(raw: &RAWINPUT) {
    let kb = &raw.data.keyboard;
    if kb.VKey >= 0xff || kb.MakeCode == 0xff {
        return;
    }
    let is_break = kb.Flags & 0x01 != 0;
    let key = physical_key(kb.VKey.into(), kb.MakeCode.into(), kb.Flags);
    let event_type = if is_break {
        EventType::KeyRelease(key)
    } else {
        EventType::KeyPress(key)
    };
    emit(InputEvent::Input(raw.header.hDevice.0 as usize, event_type));
}

#[derive(Default)]
struct MouseState {
    extra_mask: Option<u32>,
    held_extra: u32,
    wheel_remainder: [u16; 2],
}

fn extra_mask(count: u32) -> u32 {
    u32::MAX.checked_shr(32 - count.min(32)).unwrap_or_default() & !0x1f
}

unsafe fn reported_buttons(handle: HANDLE) -> u32 {
    let mut size = size_of::<RID_DEVICE_INFO>() as u32;
    let mut info = RID_DEVICE_INFO {
        cbSize: size,
        ..Default::default()
    };
    let bytes = GetRawInputDeviceInfoW(
        handle,
        RIDI_DEVICEINFO,
        Some(std::ptr::addr_of_mut!(info).cast()),
        &mut size,
    );
    if bytes == size_of::<RID_DEVICE_INFO>() as u32 && info.dwType == RIM_TYPEMOUSE {
        info.Anonymous.mouse.dwNumberOfButtons
    } else {
        0
    }
}

fn standard_buttons(flags: u16, mut send: impl FnMut(EventType)) {
    let mut changes = flags & 0x03ff;
    while changes != 0 {
        let bit = changes.trailing_zeros();
        changes &= changes - 1;
        let button = match bit / 2 {
            0 => Button::Left,
            1 => Button::Right,
            2 => Button::Middle,
            index => Button::Unknown(index as u8 + 1),
        };
        send(if bit & 1 == 0 {
            EventType::ButtonPress(button)
        } else {
            EventType::ButtonRelease(button)
        });
    }
}

impl MouseState {
    fn update_extra(
        &mut self,
        raw: u32,
        count: impl FnOnce() -> u32,
        mut send: impl FnMut(EventType),
    ) {
        if raw & !0x1f == 0 && self.held_extra == 0 {
            return;
        }
        let mask = *self.extra_mask.get_or_insert_with(|| extra_mask(count()));
        let held = raw & mask;
        let mut changes = self.held_extra ^ held;
        self.held_extra = held;
        while changes != 0 {
            let bit = changes.trailing_zeros();
            changes &= changes - 1;
            let button = Button::Unknown(bit as u8 + 1);
            send(if held & (1 << bit) != 0 {
                EventType::ButtonPress(button)
            } else {
                EventType::ButtonRelease(button)
            });
        }
    }

    fn wheel_steps(&mut self, delta: i16, horizontal: bool) -> i64 {
        let remainder = &mut self.wheel_remainder[horizontal as usize];
        let total = *remainder + delta.unsigned_abs();
        *remainder = total % 120;
        i64::from(total / 120)
    }
}

unsafe fn dispatch_mouse(raw: &RAWINPUT, cursor: POINT) {
    let device = raw.header.hDevice.0 as usize;
    let mouse = &raw.data.mouse;
    let buttons = mouse.Anonymous.Anonymous;
    let flags = buttons.usButtonFlags;
    let send = |event| emit(InputEvent::Input(device, event));
    if flags & 0x03ff != 0 {
        standard_buttons(flags, send);
    }
    MICE.with(|mice| {
        let mut mice = mice.borrow_mut();
        let state = if flags & 0x0c00 != 0 || mouse.ulRawButtons & !0x1f != 0 {
            mice.entry(device).or_default()
        } else if let Some(state) = mice.get_mut(&device) {
            state
        } else {
            return;
        };
        state.update_extra(
            mouse.ulRawButtons,
            || reported_buttons(raw.header.hDevice),
            send,
        );
        if flags & 0x0c00 != 0 {
            let horizontal = flags & 0x0800 != 0;
            let steps = state.wheel_steps(buttons.usButtonData as i16, horizontal);
            if steps > 0 {
                let (delta_x, delta_y) = if horizontal { (steps, 0) } else { (0, steps) };
                send(EventType::Wheel { delta_x, delta_y });
            }
        }
    });
    if mouse.lLastX != 0 || mouse.lLastY != 0 || mouse.usFlags.0 & 1 != 0 {
        send(EventType::MouseMove {
            x: cursor.x as f64,
            y: cursor.y as f64,
        });
    }
}

fn emit(event: InputEvent) {
    CALLBACK.with(|callback| {
        if let Some(handler) = callback.borrow_mut().as_mut() {
            handler(event);
        }
    });
}

fn physical_key(vk: u32, scan: u32, flags: u16) -> Key {
    let extended = flags & 0x02 != 0;
    match vk {
        0x13 => return Key::Pause,
        0x2c => return Key::PrintScreen,
        0x90 => return Key::NumLock,
        _ => {}
    }
    if scan != 0 && flags & 0x04 == 0 {
        let full_scan = if extended { 0xe000 | scan } else { scan };
        let key = rdev::win_key_from_scancode(full_scan);
        if !matches!(key, Key::Unknown(_)) {
            return key;
        }
    }
    match vk {
        0 if scan != 0 => Key::RawKey(rdev::RawKey::ScanCode(
            scan | if extended { 0xe000 } else { 0 },
        )),
        0 => Key::Unknown(0),
        0x0d if extended => Key::KpReturn,
        0x10 => Key::ShiftLeft,
        0x11 if extended => Key::ControlRight,
        0x11 => Key::ControlLeft,
        0x12 if extended => Key::AltGr,
        0x12 => Key::Alt,
        _ => rdev::win_key_from_keycode(vk),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mouse_packets_deduplicate_standard_and_extended_buttons() {
        let mut events = Vec::new();
        let mut state = MouseState::default();
        let mut send = |event| events.push(event);
        standard_buttons(0x0540, &mut send);
        state.update_extra(0x43f, || 11, &mut send);
        state.update_extra(0x43f, || unreachable!(), &mut send);
        state.update_extra(0, || unreachable!(), &mut send);
        standard_buttons(0x0280, &mut send);
        let press = |number| EventType::ButtonPress(Button::Unknown(number));
        let release = |number| EventType::ButtonRelease(Button::Unknown(number));
        assert_eq!(
            events,
            [
                press(4),
                press(5),
                press(6),
                press(11),
                release(6),
                release(11),
                release(4),
                release(5),
            ]
        );
        assert_eq!(extra_mask(0), 0);
        assert_eq!(extra_mask(5), 0);
        assert_eq!(extra_mask(32), 0xffffffe0);
        assert_eq!(extra_mask(11), 0x7e0);
    }

    #[test]
    fn high_resolution_scrolling_preserves_absolute_travel_per_axis() {
        let mut mouse = MouseState::default();
        assert_eq!(mouse.wheel_steps(60, false), 0);
        assert_eq!(mouse.wheel_steps(-60, true), 0);
        assert_eq!(mouse.wheel_steps(-60, false), 1);
        assert_eq!(mouse.wheel_steps(-300, true), 3);
        assert_eq!(mouse.wheel_steps(i16::MIN, false), 273);
    }

    #[test]
    fn physical_key_is_stable_across_layouts_and_num_lock() {
        for (vk, scan, flags, expected) in [
            (0x41, 0x10, 0, "KeyQ"),
            (0x51, 0x10, 1, "KeyQ"),
            (0x5a, 0x15, 0, "KeyY"),
            (0xde, 0x2b, 0, "Backslash"),
            (0xe2, 0x56, 0, "IntlBackslash"),
            (0xe2, 0x73, 0, "IntlRo"),
            (0xdc, 0x7d, 0, "IntlYen"),
            (0x15, 0x70, 0, "KanaMode"),
            (0x1c, 0x79, 0, "Convert"),
            (0x1d, 0x7b, 0, "NonConvert"),
            (0x23, 0x4f, 0, "Numpad1"),
            (0x23, 0x4f, 2, "End"),
            (0x0d, 0x1c, 2, "NumpadEnter"),
            (0x11, 0x1d, 2, "ControlRight"),
            (0x12, 0x38, 2, "AltRight"),
            (0x13, 0x45, 4, "Pause"),
            (0x90, 0x45, 2, "NumLock"),
            (0x2c, 0x37, 2, "PrintScreen"),
            (0x7c, 0, 0, "F13"),
            (0x87, 0, 0, "F24"),
            (0x5d, 0, 0, "ContextMenu"),
        ] {
            assert_eq!(
                crate::key_code::translate(&physical_key(vk, scan, flags)),
                Some(expected),
                "vk {vk:x} scan {scan:x} flags {flags:x}",
            );
        }
    }
}
