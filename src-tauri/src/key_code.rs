//! 按键身份翻译：平台上报的 `rdev::Key` → W3C UI Events `code`。

use rdev::Key;

/// 实时翻译与 DB 迁移共用同一份物理键映射。
macro_rules! key_codes {
    ($($key:ident => $code:literal,)*) => {
        /// 把一个 rdev 物理键翻译成 W3C code。未映射时返回 None。
        fn legacy_code(key: &Key) -> Option<&'static str> {
            match key {
                $(Key::$key => Some($code),)*
                _ => None,
            }
        }

        /// 供 DB 迁移把旧版 rdev Debug 名翻成 W3C code。
        pub fn translate_debug_name(name: &str) -> Option<&'static str> {
            match name {
                $(stringify!($key) => Some($code),)*
                _ => None,
            }
        }

        #[cfg(test)]
        mod tests {
            use super::*;
            use sha2::{Digest, Sha256};

            #[test]
            fn physical_keys_preserve_all_legacy_debug_mappings() {
                let mapped_keys = [$(Key::$key,)*];
                assert_eq!(mapped_keys.len(), 116);
                let mut mappings = Vec::new();
                for key in mapped_keys {
                    let debug = format!("{key:?}");
                    let legacy_code = translate_debug_name(&debug).expect("legacy mapping");
                    assert_eq!(translate(&key), Some(legacy_code), "{debug}");
                    mappings.push(format!("{debug}\t{legacy_code}\n"));
                }
                // O2 原始表按 Debug 名排序，每行以制表符分隔旧名和 W3C code。
                mappings.sort_unstable();
                let fingerprint = Sha256::digest(mappings.concat().as_bytes());
                assert_eq!(hex::encode(fingerprint),
                    "b3d4036f43100d5c16a54f41087eb3a10af757bdeeb0555f767d310d0e06e860");
                assert_eq!(translate(&Key::Unknown(42)), None);
                assert_eq!(translate_debug_name("Unknown(42)"), None);
            }
        }
    };
}

pub fn translate(key: &Key) -> Option<&'static str> {
    legacy_code(key).or_else(|| extended_code(key, cfg!(target_os = "macos")))
}

fn extended_code(key: &Key, apple: bool) -> Option<&'static str> {
    Some(match key {
        Key::IntlBackslash => "IntlBackslash",
        Key::IntlRo => "IntlRo",
        Key::IntlYen => "IntlYen",
        Key::KanaMode => "KanaMode",
        Key::Lang1 if apple => "Lang1",
        Key::Lang2 if apple => "Lang2",
        Key::Lang1 => "NonConvert",
        Key::Lang2 => "Convert",
        Key::Lang3 => "Lang3",
        Key::Lang4 => "Lang4",
        Key::Lang5 => "Lang5",
        Key::Function => "Fn",
        Key::KpEqual => "NumpadEqual",
        Key::KpComma => "NumpadComma",
        Key::VolumeUp => "AudioVolumeUp",
        Key::VolumeDown => "AudioVolumeDown",
        Key::VolumeMute => "AudioVolumeMute",
        Key::Unknown(vk) if cfg!(target_os = "windows") => match vk {
            0xa6 => "BrowserBack",
            0xa7 => "BrowserForward",
            0xa8 => "BrowserRefresh",
            0xa9 => "BrowserStop",
            0xaa => "BrowserSearch",
            0xab => "BrowserFavorites",
            0xac => "BrowserHome",
            0xb0 => "MediaTrackNext",
            0xb1 => "MediaTrackPrevious",
            0xb2 => "MediaStop",
            0xb3 => "MediaPlayPause",
            0xb4 => "LaunchMail",
            0xb5 => "MediaSelect",
            0xb6 => "LaunchApp1",
            0xb7 => "LaunchApp2",
            _ => return None,
        },
        _ => return None,
    })
}

#[cfg(test)]
#[test]
fn international_keys_keep_platform_meaning() {
    for (code, expected) in [
        (10, "IntlBackslash"),
        (63, "Fn"),
        (81, "NumpadEqual"),
        (93, "IntlYen"),
        (94, "IntlRo"),
        (95, "NumpadComma"),
        (102, "Lang2"),
        (104, "Lang1"),
    ] {
        let key = rdev::macos_key_from_code(code);
        assert_eq!(extended_code(&key, true), Some(expected));
    }
    assert_eq!(extended_code(&Key::Lang1, false), Some("NonConvert"));
    assert_eq!(extended_code(&Key::Lang2, false), Some("Convert"));
    assert_eq!(translate_debug_name("IntlYen"), None);
}

key_codes! {
    // 字母区（W3C 与 rdev 同名，恒等）
    KeyA => "KeyA",
    KeyB => "KeyB",
    KeyC => "KeyC",
    KeyD => "KeyD",
    KeyE => "KeyE",
    KeyF => "KeyF",
    KeyG => "KeyG",
    KeyH => "KeyH",
    KeyI => "KeyI",
    KeyJ => "KeyJ",
    KeyK => "KeyK",
    KeyL => "KeyL",
    KeyM => "KeyM",
    KeyN => "KeyN",
    KeyO => "KeyO",
    KeyP => "KeyP",
    KeyQ => "KeyQ",
    KeyR => "KeyR",
    KeyS => "KeyS",
    KeyT => "KeyT",
    KeyU => "KeyU",
    KeyV => "KeyV",
    KeyW => "KeyW",
    KeyX => "KeyX",
    KeyY => "KeyY",
    KeyZ => "KeyZ",
    // 主区数字
    Num0 => "Digit0",
    Num1 => "Digit1",
    Num2 => "Digit2",
    Num3 => "Digit3",
    Num4 => "Digit4",
    Num5 => "Digit5",
    Num6 => "Digit6",
    Num7 => "Digit7",
    Num8 => "Digit8",
    Num9 => "Digit9",
    // 小键盘数字
    Kp0 => "Numpad0",
    Kp1 => "Numpad1",
    Kp2 => "Numpad2",
    Kp3 => "Numpad3",
    Kp4 => "Numpad4",
    Kp5 => "Numpad5",
    Kp6 => "Numpad6",
    Kp7 => "Numpad7",
    Kp8 => "Numpad8",
    Kp9 => "Numpad9",
    // 小键盘运算
    KpReturn => "NumpadEnter",
    KpMinus => "NumpadSubtract",
    KpPlus => "NumpadAdd",
    KpMultiply => "NumpadMultiply",
    KpDivide => "NumpadDivide",
    KpDecimal => "NumpadDecimal",
    // 标点 / 符号
    BackQuote => "Backquote",
    Minus => "Minus",
    Equal => "Equal",
    LeftBracket => "BracketLeft",
    RightBracket => "BracketRight",
    BackSlash => "Backslash",
    SemiColon => "Semicolon",
    Quote => "Quote",
    Comma => "Comma",
    Dot => "Period",
    Slash => "Slash",
    // 修饰键
    ShiftLeft => "ShiftLeft",
    ShiftRight => "ShiftRight",
    ControlLeft => "ControlLeft",
    ControlRight => "ControlRight",
    Alt => "AltLeft",
    AltGr => "AltRight",
    MetaLeft => "MetaLeft",
    MetaRight => "MetaRight",
    // 空格 / 回车 / 退格
    Space => "Space",
    Return => "Enter",
    Backspace => "Backspace",
    // 制表 / 大写锁定 / 转义
    Tab => "Tab",
    CapsLock => "CapsLock",
    Escape => "Escape",
    // 编辑区
    Insert => "Insert",
    Delete => "Delete",
    Home => "Home",
    End => "End",
    PageUp => "PageUp",
    PageDown => "PageDown",
    // 方向
    UpArrow => "ArrowUp",
    DownArrow => "ArrowDown",
    LeftArrow => "ArrowLeft",
    RightArrow => "ArrowRight",
    // 功能键
    F1 => "F1",
    F2 => "F2",
    F3 => "F3",
    F4 => "F4",
    F5 => "F5",
    F6 => "F6",
    F7 => "F7",
    F8 => "F8",
    F9 => "F9",
    F10 => "F10",
    F11 => "F11",
    F12 => "F12",
    F13 => "F13",
    F14 => "F14",
    F15 => "F15",
    F16 => "F16",
    F17 => "F17",
    F18 => "F18",
    F19 => "F19",
    F20 => "F20",
    F21 => "F21",
    F22 => "F22",
    F23 => "F23",
    F24 => "F24",
    // 系统键
    PrintScreen => "PrintScreen",
    ScrollLock => "ScrollLock",
    Pause => "Pause",
    NumLock => "NumLock",
    Apps => "ContextMenu",
}
