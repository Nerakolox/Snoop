use crate::app_identity::canonical_id;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};

#[derive(Serialize, Deserialize, Clone)]
pub struct Settings {
    pub collection_paused: bool,
    pub ignore_list: Vec<String>,
    pub close_to_tray: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            collection_paused: false,
            ignore_list: default_ignore_list(),
            close_to_tray: !cfg!(target_os = "linux"),
        }
    }
}

#[derive(Serialize, Deserialize)]
struct StoredSettings {
    collection_paused: bool,
    ignore_list: Vec<String>,
    close_to_tray: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    seeded_default_ignores: Vec<String>,
}

impl Default for StoredSettings {
    fn default() -> Self {
        let base = Settings::default();
        StoredSettings {
            collection_paused: base.collection_paused,
            seeded_default_ignores: base.ignore_list.clone(),
            ignore_list: base.ignore_list,
            close_to_tray: base.close_to_tray,
        }
    }
}

impl Settings {
    // 保留规则原有顺序。仅转换明确的版本路径，手输的应用名仍然按名称匹配。
    fn normalize_ignore_list(&mut self) {
        let mut seen = HashSet::new();
        self.ignore_list.retain_mut(|rule| {
            if let std::borrow::Cow::Owned(id) = canonical_id(rule) {
                *rule = id;
            }
            seen.insert(dedup_key(rule))
        });
    }
}

fn looks_like_windows_path(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'\\' | b'/')
}

fn normalize_windows_path_key(value: &str) -> String {
    value
        .bytes()
        .map(|b| if b == b'/' { '\\' } else { (b as char).to_ascii_lowercase() })
        .collect()
}

fn dedup_key(rule: &str) -> String {
    if looks_like_windows_path(rule) {
        normalize_windows_path_key(rule)
    } else {
        rule.to_string()
    }
}

fn rule_matches_target(rule: &str, target: &str) -> bool {
    rule == target
        || (looks_like_windows_path(rule)
            && looks_like_windows_path(target)
            && rule.len() == target.len()
            && rule.bytes().zip(target.bytes()).all(|(a, b)| {
                let na = if a == b'/' { b'\\' } else { a.to_ascii_lowercase() };
                let nb = if b == b'/' { b'\\' } else { b.to_ascii_lowercase() };
                na == nb
            }))
}

pub(crate) fn is_ignored(rules: &[String], bundle_id: &str, name: &str) -> bool {
    let stable = canonical_id(bundle_id);
    rules
        .iter()
        .any(|rule| rule_matches_target(rule, stable.as_ref()) || rule == name)
}

#[cfg(any(target_os = "windows", test))]
fn windows_system_root_from(env_val: Option<&str>) -> String {
    let trimmed = env_val
        .map(|s| s.trim().trim_end_matches(['\\', '/']))
        .filter(|s| !s.is_empty());
    trimmed.unwrap_or(r"C:\Windows").to_string()
}

#[cfg(any(target_os = "windows", test))]
fn windows_default_ignore_list_for(system_root: &str) -> Vec<String> {
    vec![
        format!(r"{system_root}\System32\LogonUI.exe"),
        format!(r"{system_root}\SystemApps\Microsoft.LockApp_cw5n1h2txyewy\LockApp.exe"),
    ]
}

#[cfg(any(target_os = "windows", test))]
fn windows_filename_lower(bundle_id: &str) -> Option<String> {
    let name = bundle_id.rsplit(['\\', '/']).next()?;
    (!name.is_empty()).then(|| name.to_ascii_lowercase())
}

#[cfg(any(target_os = "windows", test))]
fn is_windows_builtin_system_ignored(bundle_id: &str) -> bool {
    let Some(name) = windows_filename_lower(bundle_id) else {
        return false;
    };
    name.ends_with(".scr")
        || matches!(
            name.as_str(),
            "assignedaccesslockapp.exe"
                | "winlogon.exe"
                | "credentialuibroker.exe"
                | "consent.exe"
        )
}

#[cfg(any(target_os = "macos", test))]
fn is_macos_builtin_system_ignored(bundle_id: &str) -> bool {
    bundle_id.starts_with("com.apple.ScreenSaver.Engine.")
        || matches!(
            bundle_id,
            "com.apple.SecurityAgent"
                | "com.apple.CoreAuthUI"
                | "com.apple.LocalAuthentication.UIAgent"
        )
}

/// 系统级内置忽略（不写入用户可见的 ignore_list，避免大量屏保/鉴权内部进程污染设置页）。
/// 仅覆盖非用户应用的系统锁屏、屏保扩展和系统凭据弹窗；不碰 ApplicationFrameHost / explorer 等正常壳层。
pub(crate) fn is_builtin_system_ignored(bundle_id: &str) -> bool {
    #[cfg(target_os = "windows")]
    {
        is_windows_builtin_system_ignored(bundle_id)
    }
    #[cfg(target_os = "macos")]
    {
        is_macos_builtin_system_ignored(bundle_id)
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = bundle_id;
        false
    }
}

/// 平台锁屏 / 屏保核心 App 默认进忽略名单：锁屏期间前台会被系统切到这些进程，
/// 不忽略的话会把「锁屏挂机」记成在用 LogonUI / LockApp / loginwindow / ScreenSaver。
/// 匹配走 bundle_id（macOS = bundleIdentifier，Windows = exe 完整路径，大小写不敏感）。
fn default_ignore_list() -> Vec<String> {
    #[cfg(target_os = "macos")]
    {
        vec![
            "com.apple.loginwindow".to_string(),
            "com.apple.ScreenSaver.Engine".to_string(),
        ]
    }
    #[cfg(target_os = "windows")]
    {
        let env_root = std::env::var("SystemRoot").ok();
        let root = windows_system_root_from(env_root.as_deref());
        windows_default_ignore_list_for(&root)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        vec![]
    }
}

pub struct SettingsState {
    pub paused: Arc<AtomicBool>,
    pub ignore_list: Arc<Mutex<Vec<String>>>,
    pub close_to_tray: Arc<AtomicBool>,
    seeded_defaults: Mutex<Vec<String>>,
    #[cfg(any(not(debug_assertions), test))]
    pub(crate) new_config: bool,
    config_path: PathBuf,
}

impl SettingsState {
    pub fn load(config_path: PathBuf) -> Self {
        // 读不到文件状态时不能当作新用户，避免覆盖用户已有的选择。
        let file_exists = config_path.try_exists().unwrap_or(true);
        let mut stored: StoredSettings = std::fs::read_to_string(&config_path)
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default();

        let mut s = Settings {
            collection_paused: stored.collection_paused,
            ignore_list: stored.ignore_list,
            close_to_tray: stored.close_to_tray,
        };
        // 旧配置先在内存中兼容；下次保存时再写入稳定 ID。
        s.normalize_ignore_list();
        // 把尚未播种过的平台默认忽略条目合并进已有配置。
        // 已播种过的条目即使用户后续手动删除，重启后也不再加回。
        let mut changed = !file_exists; // 新文件本就要写
        for entry in default_ignore_list() {
            let already_seeded = stored
                .seeded_default_ignores
                .iter()
                .any(|seeded| rule_matches_target(seeded, &entry));
            if !already_seeded {
                stored.seeded_default_ignores.push(entry.clone());
                if !s
                    .ignore_list
                    .iter()
                    .any(|rule| rule_matches_target(rule, &entry))
                {
                    s.ignore_list.push(entry);
                }
                changed = true;
            }
        }
        if changed {
            let to_write = StoredSettings {
                collection_paused: s.collection_paused,
                ignore_list: s.ignore_list.clone(),
                close_to_tray: s.close_to_tray,
                seeded_default_ignores: stored.seeded_default_ignores.clone(),
            };
            if let Ok(json) = serde_json::to_string_pretty(&to_write) {
                let _ = std::fs::write(&config_path, json);
            }
        }

        SettingsState {
            paused: Arc::new(AtomicBool::new(s.collection_paused)),
            ignore_list: Arc::new(Mutex::new(s.ignore_list)),
            close_to_tray: Arc::new(AtomicBool::new(s.close_to_tray)),
            seeded_defaults: Mutex::new(stored.seeded_default_ignores),
            #[cfg(any(not(debug_assertions), test))]
            new_config: !file_exists,
            config_path,
        }
    }

    pub fn get(&self) -> Settings {
        Settings {
            collection_paused: self.paused.load(Ordering::Relaxed),
            ignore_list: self.ignore_list.lock().unwrap_or_else(|e| e.into_inner()).clone(),
            close_to_tray: self.close_to_tray.load(Ordering::Relaxed),
        }
    }

    pub fn apply(&self, mut s: Settings) -> Settings {
        s.normalize_ignore_list();
        self.paused.store(s.collection_paused, Ordering::Relaxed);
        self.close_to_tray.store(s.close_to_tray, Ordering::Relaxed);
        *self.ignore_list.lock().unwrap_or_else(|e| e.into_inner()) = s.ignore_list.clone();
        let seeded_default_ignores = self
            .seeded_defaults
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let to_write = StoredSettings {
            collection_paused: s.collection_paused,
            ignore_list: s.ignore_list.clone(),
            close_to_tray: s.close_to_tray,
            seeded_default_ignores,
        };
        if let Ok(json) = serde_json::to_string_pretty(&to_write) {
            let _ = std::fs::write(&self.config_path, json);
        }
        s
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_and_typed_ignore_paths_apply_to_updates_without_matching_other_apps() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("settings.json");
        let old = r"C:\WindowsApps\OpenAI.Codex_1.0.0.0_x64__2p2nqsd0c76g0\app\ChatGPT.exe";
        let new = old.replace("1.0.0.0", "2.0.0.0");
        let settings = Settings {
            ignore_list: vec![old.into(), "By name".into(), new.clone()],
            ..Settings::default()
        };
        std::fs::write(&config, serde_json::to_vec(&settings).unwrap()).unwrap();
        let state = SettingsState::load(config.clone());
        let mut current = state.get();
        let stable = canonical_id(old).into_owned();
        assert_eq!(&current.ignore_list[..2], [stable.as_str(), "By name"]);
        assert!(is_ignored(&current.ignore_list, &new, "Codex"));
        assert!(is_ignored(&current.ignore_list, "example", "By name"));
        assert!(!is_ignored(&current.ignore_list, r"D:\Other\ChatGPT.exe", "Codex"));
        current.ignore_list = vec![new, old.into()];
        let saved = state.apply(current);
        assert_eq!(saved.ignore_list, [stable]);
        assert_eq!(state.get().ignore_list, saved.ignore_list);
        let persisted: Settings = serde_json::from_slice(&std::fs::read(config).unwrap()).unwrap();
        assert_eq!(persisted.ignore_list, saved.ignore_list);
    }

    #[test]
    fn windows_ignore_rules_match_case_and_separator_insensitively() {
        let rules = windows_default_ignore_list_for(r"C:\Windows");
        assert!(is_ignored(
            &rules,
            r"c:\windows\system32\logonui.exe",
            "Windows Logon User Interface Host",
        ));
        assert!(is_ignored(
            &rules,
            "C:/Windows/SystemApps/Microsoft.LockApp_cw5n1h2txyewy/lockapp.exe",
            "LockApp.exe",
        ));
        assert!(!is_ignored(
            &rules,
            r"C:\Windows\System32\ApplicationFrameHost.exe",
            "Application Frame Host",
        ));
        assert_eq!(windows_system_root_from(Some(r"D:\Windows\")), r"D:\Windows");
        assert_eq!(windows_system_root_from(Some("")), r"C:\Windows");
        assert_eq!(windows_system_root_from(None), r"C:\Windows");
    }

    #[test]
    fn deleted_default_ignore_entries_stay_removed_across_reloads() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("settings.json");

        // 模拟老用户旧版配置（不含 seeded_default_ignores，且尚未包含全部新默认项）
        let legacy = serde_json::json!({
            "collection_paused": false,
            "ignore_list": ["CustomApp"],
            "close_to_tray": true
        });
        std::fs::write(&config, serde_json::to_vec(&legacy).unwrap()).unwrap();

        let state = SettingsState::load(config.clone());
        let loaded = state.get();
        for entry in default_ignore_list() {
            assert!(loaded.ignore_list.iter().any(|r| rule_matches_target(r, &entry)));
        }

        // 用户手动删掉全部默认项，只保留 CustomApp
        let mut edited = loaded;
        edited.ignore_list = vec!["CustomApp".to_string()];
        state.apply(edited);

        // 重启重新加载后，已删掉的默认项不再复活
        let reloaded = SettingsState::load(config).get();
        assert_eq!(reloaded.ignore_list, vec!["CustomApp".to_string()]);
    }

    #[test]
    fn builtin_system_ignores_cover_screensavers_and_auth_without_false_positives() {
        assert!(is_windows_builtin_system_ignored(r"C:\Windows\System32\Bubbles.scr"));
        assert!(is_windows_builtin_system_ignored(r"D:\Screensavers\Custom.SCR"));
        assert!(is_windows_builtin_system_ignored(
            r"C:\Windows\SystemApps\Microsoft.Windows.AssignedAccessLockApp_cw5n1h2txyewy\AssignedAccessLockApp.exe"
        ));
        assert!(is_windows_builtin_system_ignored(r"C:\Windows\System32\winlogon.exe"));
        assert!(is_windows_builtin_system_ignored(r"C:\Windows\System32\CredentialUIBroker.exe"));
        assert!(is_windows_builtin_system_ignored(r"C:\Windows\System32\consent.exe"));
        assert!(!is_windows_builtin_system_ignored(r"C:\Windows\System32\ApplicationFrameHost.exe"));
        assert!(!is_windows_builtin_system_ignored(r"C:\Windows\explorer.exe"));
        assert!(!is_windows_builtin_system_ignored(r"C:\Windows\SystemApps\ShellExperienceHost_cw5n1h2txyewy\ShellExperienceHost.exe"));

        assert!(is_macos_builtin_system_ignored("com.apple.ScreenSaver.Engine.legacyScreenSaver"));
        assert!(is_macos_builtin_system_ignored("com.apple.ScreenSaver.Engine.legacyScreenSaver.x86-64"));
        assert!(is_macos_builtin_system_ignored("com.apple.SecurityAgent"));
        assert!(is_macos_builtin_system_ignored("com.apple.CoreAuthUI"));
        assert!(is_macos_builtin_system_ignored("com.apple.LocalAuthentication.UIAgent"));
        assert!(!is_macos_builtin_system_ignored("com.apple.finder"));
        assert!(!is_macos_builtin_system_ignored("com.apple.UserNotificationCenter"));
    }
}
