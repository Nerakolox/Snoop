use crate::activity_tracker::InputEvent;
use crate::input_status::Phase;
use crate::input_supervisor::Control;
use rdev::{Button, EventType, Key};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::mem::{offset_of, size_of};

use windows::core::{Result as WinResult, PCWSTR};
use windows::Win32::Foundation::{
    GetLastError, ERROR_CLASS_ALREADY_EXISTS, ERROR_INVALID_WINDOW_HANDLE, HANDLE, HWND, LPARAM,
    LRESULT, POINT, WPARAM,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Input::{
    GetRawInputData, GetRawInputDeviceInfoW, GetRegisteredRawInputDevices, RegisterRawInputDevices,
    HRAWINPUT, RAWINPUT, RAWINPUTDEVICE, RAWINPUTHEADER, RAWKEYBOARD, RAWMOUSE, RIDEV_DEVNOTIFY,
    RIDEV_INPUTSINK, RIDEV_REMOVE, RIDI_DEVICEINFO, RID_DEVICE_INFO, RID_INPUT, RIM_TYPEKEYBOARD,
    RIM_TYPEMOUSE,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW,
    PostThreadMessageW, RegisterClassW, GIDC_REMOVAL, HWND_MESSAGE, MSG, WINDOW_EX_STYLE,
    WINDOW_STYLE, WM_INPUT, WM_INPUT_DEVICE_CHANGE, WM_NCDESTROY, WM_NULL, WNDCLASSW,
};

thread_local! {
    // One pump per supervisor thread. Only this HWND can invalidate its pump.
    static ACTIVE_WINDOW: Cell<Option<HWND>> = const { Cell::new(None) };
    static KEYS: RefCell<KeyboardState> = RefCell::default();
    static MICE: RefCell<HashMap<usize, MouseState>> = RefCell::new(HashMap::new());
    static CALLBACK: RefCell<Option<Box<dyn FnMut(InputEvent)>>> = RefCell::new(None);
}

const DEVICE_SIZE: u32 = size_of::<RAWINPUTDEVICE>() as u32;

fn subscriptions() -> WinResult<Vec<RAWINPUTDEVICE>> {
    unsafe {
        let mut count = 0;
        if GetRegisteredRawInputDevices(None, &mut count, DEVICE_SIZE) == u32::MAX {
            return Err(windows::core::Error::from_win32());
        }
        let mut devices = vec![RAWINPUTDEVICE::default(); count as usize];
        if count > 0 {
            let n =
                GetRegisteredRawInputDevices(Some(devices.as_mut_ptr()), &mut count, DEVICE_SIZE);
            if n == u32::MAX {
                return Err(windows::core::Error::from_win32());
            }
            devices.truncate(n as usize);
        }
        Ok(devices)
    }
}

struct RawWindow {
    hwnd: HWND,
    subscribed: bool,
    pumping: bool,
}

impl RawWindow {
    fn create() -> WinResult<Self> {
        unsafe {
            let hinstance = GetModuleHandleW(PCWSTR::null())?;
            let class = WNDCLASSW {
                lpfnWndProc: Some(wnd_proc),
                hInstance: hinstance.into(),
                lpszClassName: windows::core::w!("SnoopRawInputWindow"),
                ..Default::default()
            };
            if RegisterClassW(&class) == 0 {
                let error = GetLastError();
                if error != ERROR_CLASS_ALREADY_EXISTS {
                    return Err(error.into());
                }
            }
            CreateWindowExW(
                WINDOW_EX_STYLE(0),
                class.lpszClassName,
                windows::core::w!("snoop-raw-input"),
                WINDOW_STYLE(0),
                0,
                0,
                0,
                0,
                HWND_MESSAGE,
                None,
                hinstance,
                None,
            )
            .map(|hwnd| Self {
                hwnd,
                subscribed: false,
                pumping: false,
            })
        }
    }

    fn devices(&self, remove: bool) -> [RAWINPUTDEVICE; 2] {
        [0x06, 0x02].map(|usage| RAWINPUTDEVICE {
            usUsagePage: 1,
            usUsage: usage,
            dwFlags: if remove {
                RIDEV_REMOVE
            } else {
                RIDEV_INPUTSINK | RIDEV_DEVNOTIFY
            },
            hwndTarget: if remove { HWND::default() } else { self.hwnd },
        })
    }

    fn register(mut self, size: u32) -> WinResult<Self> {
        unsafe { RegisterRawInputDevices(&self.devices(false), size)? };
        self.subscribed = true;
        Ok(self)
    }

    fn unsubscribe(&self) -> WinResult<()> {
        // RIDEV_REMOVE is process-wide per usage, even with a null target.
        // A different component may have replaced just one of our registrations.
        let current = subscriptions()?;
        let owned: Vec<_> = self
            .devices(true)
            .into_iter()
            .filter(|item| {
                current.iter().any(|d| {
                    d.usUsagePage == item.usUsagePage
                        && d.usUsage == item.usUsage
                        && d.hwndTarget == self.hwnd
                })
            })
            .collect();
        if !owned.is_empty() {
            unsafe { RegisterRawInputDevices(&owned, DEVICE_SIZE)? };
        }
        Ok(())
    }
}

impl Drop for RawWindow {
    fn drop(&mut self) {
        // Disarm first. Normal destruction must not post into the next loop.
        let destroyed =
            self.pumping && ACTIVE_WINDOW.with(|active| active.take() != Some(self.hwnd));
        if self.subscribed {
            if let Err(e) = self.unsubscribe() {
                eprintln!("Removing raw input subscriptions failed: {e}");
            }
        }
        if !destroyed {
            if let Err(e) = unsafe { DestroyWindow(self.hwnd) } {
                eprintln!("Destroying raw input window failed: {e}");
            }
        }
        if self.pumping {
            CALLBACK.with(|callback| callback.borrow_mut().take());
            MICE.with(|mice| mice.borrow_mut().clear());
        }
    }
}

pub fn listen(
    control: &Control,
    notify: &mut dyn FnMut(Phase),
    callback: impl FnMut(InputEvent) + 'static,
) -> WinResult<()> {
    if control.stopped() {
        return Ok(());
    }
    let mut window = RawWindow::create()?.register(DEVICE_SIZE)?;
    let hwnd = window.hwnd;
    window.pumping = true;
    ACTIVE_WINDOW.with(|active| active.set(Some(hwnd)));
    CALLBACK.with(|c| *c.borrow_mut() = Some(Box::new(callback)));
    KEYS.with(|keys| {
        keys.borrow_mut().resume(|vk| unsafe {
            windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState(i32::from(vk)) < 0
        })
    });
    // Creating the window establishes a message queue. The wake registration
    // expires before the owner thread can exit and its thread ID can be reused.
    let thread = unsafe { GetCurrentThreadId() };
    let _wake = control.register(move || unsafe {
        if let Err(error) = PostThreadMessageW(thread, WM_NULL, WPARAM(0), LPARAM(0)) {
            eprintln!("Waking raw input listener failed: {error}");
        }
    });
    if control.stopped() {
        return Ok(());
    }
    notify(Phase::Running);
    unsafe {
        let mut msg = MSG::default();
        let check_window = || {
            if ACTIVE_WINDOW.with(Cell::get) != Some(hwnd) {
                Err(windows::core::Error::from(ERROR_INVALID_WINDOW_HANDLE))
            } else {
                Ok(())
            }
        };
        while !control.stopped() {
            check_window()?; // posted WM_CLOSE dispatched in the previous iteration
            let result = GetMessageW(&mut msg, None, 0, 0).0;
            check_window()?; // synchronous WM_CLOSE dispatched inside GetMessageW
            match result {
                -1 => return Err(windows::core::Error::from_win32()),
                0 => break,
                _ if control.stopped() => break,
                _ => {}
            }
            // Keep user callbacks outside the non-unwinding window procedure.
            if msg.hwnd == hwnd {
                match msg.message {
                    WM_INPUT => handle_wm_input(msg.lParam, msg.pt),
                    WM_INPUT_DEVICE_CHANGE if msg.wParam.0 == GIDC_REMOVAL as usize => {
                        let device = msg.lParam.0 as usize;
                        MICE.with(|mice| mice.borrow_mut().remove(&device));
                        KEYS.with(|keys| keys.borrow_mut().down.retain(|(id, _), _| *id != device));
                        emit(InputEvent::DeviceRemoved(device));
                    }
                    _ => {}
                }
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
    if msg == WM_NCDESTROY {
        let _ = ACTIVE_WINDOW.try_with(|active| {
            if active.get() == Some(hwnd) {
                active.set(None);
                // Sent messages are handled inside GetMessageW, which still
                // needs a queued message to return. WM_NULL is inert on retry.
                let _ = PostThreadMessageW(GetCurrentThreadId(), WM_NULL, WPARAM(0), LPARAM(0));
            }
        });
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

#[derive(Default)]
struct KeyboardState {
    down: HashMap<(usize, Key), HeldKey>,
}

struct HeldKey {
    vk: u16,
    suppress: bool,
}

impl KeyboardState {
    fn resume(&mut self, is_down: impl Fn(u16) -> bool) {
        // GetAsyncKeyState is a snapshot shared by keyboards. A release and
        // re-press entirely inside the gap cannot be distinguished from a hold.
        self.down.retain(|_, held| {
            held.suppress = true;
            held.vk == 0 || is_down(held.vk)
        });
    }

    fn packet(&mut self, device: usize, key: Key, vk: u16, released: bool) -> Option<EventType> {
        let id = (device, key);
        if released {
            let suppressed = self.down.remove(&id).is_some_and(|held| held.suppress);
            (!suppressed).then_some(EventType::KeyRelease(key))
        } else {
            let held = self.down.entry(id).or_insert(HeldKey {
                vk,
                suppress: false,
            });
            (!held.suppress).then_some(EventType::KeyPress(key))
        }
    }
}

unsafe fn dispatch_keyboard(raw: &RAWINPUT) {
    let kb = &raw.data.keyboard;
    if kb.VKey >= 0xff || kb.MakeCode == 0xff {
        return;
    }
    let is_break = kb.Flags & 0x01 != 0;
    let key = physical_key(kb.VKey.into(), kb.MakeCode.into(), kb.Flags);
    let device = raw.header.hDevice.0 as usize;
    let event = KEYS.with(|keys| keys.borrow_mut().packet(device, key, kb.VKey, is_break));
    if let Some(event) = event {
        emit(InputEvent::Input(device, event));
    }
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

    use std::sync::{mpsc, Arc, Mutex};
    use std::time::Duration;
    use windows::Win32::UI::WindowsAndMessaging::{IsWindow, PostMessageW, SendMessageW, WM_CLOSE};

    // Win32 registers each usage for the entire process, including test threads.
    static RAW_INPUT: Mutex<()> = Mutex::new(());

    #[test]
    fn failed_registration_and_panic_before_registration_preserve_previous_owner() {
        let _serial = RAW_INPUT.lock().unwrap();
        let original = RawWindow::create().unwrap().register(DEVICE_SIZE).unwrap();
        let invalid = RawWindow::create().unwrap();
        let hwnd = invalid.hwnd;
        assert!(invalid.register(0).is_err());
        assert!(!unsafe { IsWindow(hwnd) }.as_bool());

        let mut unregistered = HWND::default();
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let window = RawWindow::create().unwrap();
            unregistered = window.hwnd;
            panic!("before RegisterRawInputDevices");
        }));
        assert!(result.is_err());
        assert!(!unregistered.0.is_null());
        assert!(!unsafe { IsWindow(unregistered) }.as_bool());
        for usage in [2, 6] {
            assert!(subscriptions().unwrap().iter().any(|d| d.usUsagePage == 1
                && d.usUsage == usage
                && d.hwndTarget == original.hwnd));
        }
    }

    #[test]
    fn cleanup_removes_only_usages_still_owned_by_this_window() {
        let _serial = RAW_INPUT.lock().unwrap();
        for transferred in [1, 2] {
            let original = RawWindow::create().unwrap().register(DEVICE_SIZE).unwrap();
            let mut successor = RawWindow::create().unwrap();
            unsafe {
                RegisterRawInputDevices(&successor.devices(false)[..transferred], DEVICE_SIZE)
                    .unwrap();
            }
            successor.subscribed = true;
            let old = original.hwnd;
            drop(original);
            let current = subscriptions().unwrap();
            assert!(!current.iter().any(|d| d.hwndTarget == old));
            assert_eq!(
                current
                    .iter()
                    .filter(|d| d.hwndTarget == successor.hwnd)
                    .count(),
                transferred
            );
        }
    }

    #[test]
    fn cancellation_and_panic_release_wake_window_and_callback_before_reuse() {
        let _serial = RAW_INPUT.lock().unwrap();
        // Exercise the actual registration, TLS callback and message pump on
        // the same thread across cancellation, unwind and the next instance.
        let cancelled = Control::default();
        cancelled.cancel();
        listen(&cancelled, &mut |_| unreachable!(), |_| unreachable!()).unwrap();
        for stage in ["registered", "callback"] {
            for panic in [false, true] {
                let control = Arc::new(Control::default());
                let callback_control = control.clone();
                let mut active = HWND::default();
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    listen(
                        &control,
                        &mut |_| {
                            assert!(control.has_wake());
                            active = ACTIVE_WINDOW.with(Cell::get).unwrap();
                            if stage == "registered" {
                                if panic {
                                    panic!("before first GetMessageW");
                                }
                                control.cancel();
                            } else {
                                unsafe {
                                    PostMessageW(
                                        active,
                                        WM_INPUT_DEVICE_CHANGE,
                                        WPARAM(GIDC_REMOVAL as usize),
                                        LPARAM(123),
                                    )
                                    .unwrap();
                                    // Bound the pump even if the callback regresses.
                                    PostMessageW(active, WM_CLOSE, WPARAM(0), LPARAM(0)).unwrap();
                                }
                            }
                        },
                        move |input| {
                            if matches!(input, InputEvent::DeviceRemoved(123)) {
                                if panic {
                                    panic!("in native listener callback");
                                }
                                callback_control.cancel();
                            }
                        },
                    )
                }));
                assert_eq!(result.is_err(), panic);
                if let Ok(returned) = result {
                    returned.unwrap();
                    assert!(control.stopped());
                }
                assert!(!active.0.is_null());
                assert!(!unsafe { IsWindow(active) }.as_bool());
                assert!(!subscriptions()
                    .unwrap()
                    .iter()
                    .any(|d| d.hwndTarget == active));
                assert!(ACTIVE_WINDOW.with(Cell::get).is_none());
                CALLBACK.with(|c| assert!(c.borrow().is_none()));
                assert!(!control.has_wake());
                assert_eq!(Arc::strong_count(&control), 1);
            }
        }
    }

    #[test]
    fn synchronous_and_posted_close_fail_the_pump_but_cancel_exits_normally() {
        let _serial = RAW_INPUT.lock().unwrap();
        for action in ["cancel", "send", "post"] {
            let control = Arc::new(Control::default());
            let worker = control.clone();
            let (tx, rx) = mpsc::channel();
            let join = std::thread::spawn(move || {
                let result = listen(&worker, &mut |_| tx.send(true).unwrap(), |_| {});
                assert_eq!(result.is_err(), action != "cancel");
                CALLBACK.with(|c| assert!(c.borrow().is_none()));
                tx.send(false).unwrap();
            });
            let timeout = Duration::from_secs(5);
            assert!(rx.recv_timeout(timeout).unwrap());
            let devices = subscriptions().unwrap();
            let keyboard = devices.iter().find(|d| d.usUsage == 6).unwrap();
            let hwnd = keyboard.hwndTarget;
            assert!(unsafe { IsWindow(hwnd) }.as_bool());
            assert!(devices
                .iter()
                .any(|d| d.usUsage == 2 && d.hwndTarget == hwnd));
            match action {
                "send" => unsafe {
                    SendMessageW(hwnd, WM_CLOSE, WPARAM(0), LPARAM(0));
                },
                "post" => unsafe {
                    PostMessageW(hwnd, WM_CLOSE, WPARAM(0), LPARAM(0)).unwrap();
                },
                _ => control.cancel(),
            }
            let finished = rx.recv_timeout(timeout);
            control.cancel();
            assert!(!finished.unwrap());
            join.join().unwrap();
            assert!(!unsafe { IsWindow(hwnd) }.as_bool());
            assert!(!subscriptions()
                .unwrap()
                .iter()
                .any(|d| d.hwndTarget == hwnd));
        }
    }

    #[test]
    fn rebuild_suppresses_only_continuously_held_keys_until_break() {
        let mut keys = KeyboardState::default();
        let key = Key::KeyA;
        let press = Some(EventType::KeyPress(key));
        for down in [true, false] {
            assert_eq!(keys.packet(1, key, 65, false), press);
            keys.resume(|vk| down && vk == 65);
            if down {
                for _ in 0..32 {
                    assert_eq!(keys.packet(1, key, 65, false), None);
                }
                // A second device still counts independently.
                assert_eq!(keys.packet(2, key, 65, false), press);
                keys.packet(2, key, 65, true);
                assert_eq!(keys.packet(1, key, 65, true), None);
            }
            assert_eq!(keys.packet(1, key, 65, false), press);
            assert_eq!(
                keys.packet(1, key, 65, true),
                Some(EventType::KeyRelease(key))
            );
        }
    }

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
