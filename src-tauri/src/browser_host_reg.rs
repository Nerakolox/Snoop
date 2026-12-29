use serde_json::{json, Value};
use snoop_browser_native_bridge::Environment;
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};

#[cfg(windows)]
const REGISTER_FLAG: &str = "--register-browser-host";
#[cfg(windows)]
const UNREGISTER_FLAG: &str = "--unregister-browser-host";
#[cfg(windows)]
const INSTALL_MANIFEST_NAME: &str = "snoop-browser-native-host.json";
#[cfg(windows)]
const USER_MANIFEST_NAME: &str = "browser-native-host.json";

#[cfg(any(windows, test))]
fn strip_windows_verbatim_prefix(raw: &str) -> &str {
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        // Not expected for local installs, preserve verbatim UNC if ever encountered.
        let _ = rest;
        return raw;
    }
    raw.strip_prefix(r"\\?\").unwrap_or(raw)
}

fn normalized_host_path_string(host_path: &Path) -> String {
    let raw = host_path.to_string_lossy();
    #[cfg(windows)]
    {
        strip_windows_verbatim_prefix(&raw).to_owned()
    }
    #[cfg(not(windows))]
    {
        raw.into_owned()
    }
}

fn manifest_value(env: Environment, host_path: &Path) -> Value {
    json!({
        "name": env.host_name(),
        "description": "Snoop browser bridge",
        "path": normalized_host_path_string(host_path),
        "type": "stdio",
        "allowed_origins": env.origins(),
    })
}

fn manifest_bytes(env: Environment, host_path: &Path) -> io::Result<Vec<u8>> {
    let mut bytes = serde_json::to_vec_pretty(&manifest_value(env, host_path))
        .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;
    bytes.push(b'\n');
    Ok(bytes)
}

#[cfg(any(windows, test))]
fn same_host_path(a: &str, b: &str) -> bool {
    #[cfg(windows)]
    {
        strip_windows_verbatim_prefix(a).eq_ignore_ascii_case(strip_windows_verbatim_prefix(b))
    }
    #[cfg(not(windows))]
    {
        a == b
    }
}

#[cfg(any(windows, test))]
fn manifest_matches(manifest_path: &Path, env: Environment, expected_host: &Path) -> bool {
    let Ok(raw) = fs::read(manifest_path) else {
        return false;
    };
    let Ok(value) = serde_json::from_slice::<Value>(&raw) else {
        return false;
    };
    let Some(obj) = value.as_object() else {
        return false;
    };
    let expected_path = normalized_host_path_string(expected_host);
    let origins_match = obj
        .get("allowed_origins")
        .and_then(Value::as_array)
        .is_some_and(|list| {
            let expected = env.origins();
            list.len() == expected.len()
                && list
                    .iter()
                    .zip(expected.iter())
                    .all(|(actual, want)| actual.as_str() == Some(*want))
        });
    obj.get("name").and_then(Value::as_str) == Some(env.host_name())
        && obj.get("type").and_then(Value::as_str) == Some("stdio")
        && obj
            .get("path")
            .and_then(Value::as_str)
            .is_some_and(|actual| same_host_path(actual, &expected_path))
        && origins_match
}

#[cfg(any(windows, test))]
fn is_our_manifest(manifest_path: &Path, env: Environment) -> bool {
    let Ok(raw) = fs::read(manifest_path) else {
        return false;
    };
    let Ok(value) = serde_json::from_slice::<Value>(&raw) else {
        return false;
    };
    value.get("name").and_then(Value::as_str) == Some(env.host_name())
        && value.get("type").and_then(Value::as_str) == Some("stdio")
}

fn write_manifest_atomic(path: &Path, content: &[u8]) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "manifest path is not a regular file",
                ));
            }
            if fs::read(path).is_ok_and(|existing| existing == content) {
                return Ok(());
            }
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => {}
        Err(err) => return Err(err),
    }

    let parent = path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "missing parent dir"))?;
    fs::create_dir_all(parent)?;
    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    temp.write_all(content)?;
    temp.as_file().sync_all()?;
    temp.persist(path).map_err(|err| err.error)?;
    Ok(())
}

fn is_valid_host_binary(path: &Path) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    if meta.file_type().is_symlink() || !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

#[cfg(any(target_os = "macos", test))]
fn should_skip_macos_location(host_path: &Path) -> bool {
    let raw = host_path.to_string_lossy();
    raw.starts_with("/Volumes/") || raw.contains("/AppTranslocation/")
}

#[cfg(target_os = "macos")]
fn macos_manifest_paths(home: &Path, env: Environment) -> [PathBuf; 2] {
    let file = format!("{}.json", env.host_name());
    let support = home.join("Library/Application Support");
    [
        support
            .join("Google/Chrome/NativeMessagingHosts")
            .join(&file),
        support
            .join("Microsoft Edge/NativeMessagingHosts")
            .join(&file),
    ]
}

#[cfg(target_os = "macos")]
pub(crate) fn ensure_registered(env: Environment, expected_host: &Path, _app_dir: &Path) {
    if env != Environment::Production || env.origins().is_empty() {
        return;
    }
    if !is_valid_host_binary(expected_host) {
        eprintln!(
            "[browser] 未找到本机通信程序，跳过自动注册: {}",
            expected_host.display()
        );
        return;
    }
    if should_skip_macos_location(expected_host) {
        return;
    }
    let Some(home) = std::env::var_os("HOME").map(PathBuf::from) else {
        return;
    };
    let Ok(bytes) = manifest_bytes(env, expected_host) else {
        return;
    };
    for path in macos_manifest_paths(&home, env) {
        if let Err(err) = write_manifest_atomic(&path, &bytes) {
            eprintln!(
                "[browser] 写入浏览器通信配置失败 ({}): {err}",
                path.display()
            );
        }
    }
}

#[cfg(windows)]
mod win {
    use super::*;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    const HKEY_CURRENT_USER: isize = -2_147_483_647i32 as isize;
    const HKEY_LOCAL_MACHINE: isize = -2_147_483_646i32 as isize;
    const KEY_QUERY_VALUE: u32 = 0x0001;
    const KEY_SET_VALUE: u32 = 0x0002;
    const KEY_WOW64_64KEY: u32 = 0x0100;
    const KEY_WOW64_32KEY: u32 = 0x0200;
    const REG_SZ: u32 = 1;
    const ERROR_SUCCESS: u32 = 0;
    const ERROR_FILE_NOT_FOUND: u32 = 2;
    const ERROR_MORE_DATA: u32 = 234;

    const REG_VIEWS: [u32; 2] = [KEY_WOW64_32KEY, KEY_WOW64_64KEY];

    #[link(name = "advapi32")]
    extern "system" {
        fn RegCreateKeyExW(
            hkey: isize,
            sub_key: *const u16,
            reserved: u32,
            class: *const u16,
            options: u32,
            sam_desired: u32,
            security_attributes: *const std::ffi::c_void,
            result: *mut isize,
            disposition: *mut u32,
        ) -> u32;
        fn RegOpenKeyExW(
            hkey: isize,
            sub_key: *const u16,
            options: u32,
            sam_desired: u32,
            result: *mut isize,
        ) -> u32;
        fn RegSetValueExW(
            hkey: isize,
            value_name: *const u16,
            reserved: u32,
            value_type: u32,
            data: *const u8,
            data_len: u32,
        ) -> u32;
        fn RegQueryValueExW(
            hkey: isize,
            value_name: *const u16,
            reserved: *mut u32,
            value_type: *mut u32,
            data: *mut u8,
            data_len: *mut u32,
        ) -> u32;
        fn RegDeleteKeyExW(
            hkey: isize,
            sub_key: *const u16,
            sam_desired: u32,
            reserved: u32,
        ) -> u32;
        fn RegCloseKey(hkey: isize) -> u32;
    }

    struct RegKey(isize);

    impl Drop for RegKey {
        fn drop(&mut self) {
            if self.0 != 0 {
                unsafe {
                    let _ = RegCloseKey(self.0);
                }
            }
        }
    }

    fn wide(value: impl AsRef<OsStr>) -> Vec<u16> {
        value.as_ref().encode_wide().chain([0]).collect()
    }

    fn browser_subkeys(env: Environment) -> [String; 2] {
        let name = env.host_name();
        [
            format!(r"Software\Google\Chrome\NativeMessagingHosts\{name}"),
            format!(r"Software\Microsoft\Edge\NativeMessagingHosts\{name}"),
        ]
    }

    fn read_default_string(root: isize, subkey: &str, view: u32) -> Option<String> {
        let subkey_w = wide(subkey);
        let mut handle: isize = 0;
        let status = unsafe {
            RegOpenKeyExW(
                root,
                subkey_w.as_ptr(),
                0,
                KEY_QUERY_VALUE | view,
                &mut handle,
            )
        };
        if status != ERROR_SUCCESS {
            return None;
        }
        let key = RegKey(handle);
        let mut value_type: u32 = 0;
        let mut size: u32 = 0;
        let status = unsafe {
            RegQueryValueExW(
                key.0,
                std::ptr::null(),
                std::ptr::null_mut(),
                &mut value_type,
                std::ptr::null_mut(),
                &mut size,
            )
        };
        if (status != ERROR_SUCCESS && status != ERROR_MORE_DATA)
            || value_type != REG_SZ
            || size < 2
            || size > 64 * 1024
        {
            return None;
        }
        let mut buf = vec![0u8; size as usize];
        let mut actual = size;
        let status = unsafe {
            RegQueryValueExW(
                key.0,
                std::ptr::null(),
                std::ptr::null_mut(),
                &mut value_type,
                buf.as_mut_ptr(),
                &mut actual,
            )
        };
        if status != ERROR_SUCCESS || value_type != REG_SZ {
            return None;
        }
        let units: Vec<u16> = buf[..actual as usize]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        let trimmed = match units.iter().position(|&c| c == 0) {
            Some(end) => &units[..end],
            None => &units[..],
        };
        String::from_utf16(trimmed).ok()
    }

    fn write_default_string(root: isize, subkey: &str, view: u32, value: &str) -> io::Result<()> {
        let subkey_w = wide(subkey);
        let value_w = wide(value);
        let mut handle: isize = 0;
        let status = unsafe {
            RegCreateKeyExW(
                root,
                subkey_w.as_ptr(),
                0,
                std::ptr::null(),
                0,
                KEY_SET_VALUE | view,
                std::ptr::null(),
                &mut handle,
                std::ptr::null_mut(),
            )
        };
        if status != ERROR_SUCCESS {
            return Err(io::Error::from_raw_os_error(status as i32));
        }
        let key = RegKey(handle);
        let bytes: Vec<u8> = value_w.iter().flat_map(|u| u.to_le_bytes()).collect();
        let status = unsafe {
            RegSetValueExW(
                key.0,
                std::ptr::null(),
                0,
                REG_SZ,
                bytes.as_ptr(),
                bytes.len() as u32,
            )
        };
        if status != ERROR_SUCCESS {
            return Err(io::Error::from_raw_os_error(status as i32));
        }
        Ok(())
    }

    fn delete_subkey(root: isize, subkey: &str, view: u32) {
        let subkey_w = wide(subkey);
        let status = unsafe { RegDeleteKeyExW(root, subkey_w.as_ptr(), view, 0) };
        if status != ERROR_SUCCESS && status != ERROR_FILE_NOT_FOUND {
            eprintln!("[browser] 清理注册表项失败 ({subkey}): code={status}");
        }
    }

    fn root_matches(root: isize, env: Environment, expected_host: &Path) -> bool {
        let subkeys = browser_subkeys(env);
        for subkey in &subkeys {
            for view in REG_VIEWS {
                let Some(manifest_str) = read_default_string(root, subkey, view) else {
                    return false;
                };
                if !manifest_matches(Path::new(&manifest_str), env, expected_host) {
                    return false;
                }
            }
        }
        true
    }

    fn write_root(root: isize, env: Environment, manifest_path: &Path) -> io::Result<()> {
        let manifest_str = normalized_host_path_string(manifest_path);
        for subkey in browser_subkeys(env) {
            for view in REG_VIEWS {
                write_default_string(root, &subkey, view, &manifest_str)?;
            }
        }
        Ok(())
    }

    fn delete_root(root: isize, env: Environment) {
        for subkey in browser_subkeys(env) {
            for view in REG_VIEWS {
                delete_subkey(root, &subkey, view);
            }
        }
    }

    fn register_machine(env: Environment) -> io::Result<()> {
        let exe = std::env::current_exe()?.canonicalize()?;
        let expected_host = env.host_executable(&exe)?;
        if !is_valid_host_binary(&expected_host) {
            return Err(io::Error::new(
                io::ErrorKind::NotFound,
                "native host executable not found",
            ));
        }
        let manifest_path = exe
            .parent()
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "missing install dir"))?
            .join(INSTALL_MANIFEST_NAME);
        let bytes = manifest_bytes(env, &expected_host)?;
        write_manifest_atomic(&manifest_path, &bytes)?;
        write_root(HKEY_LOCAL_MACHINE, env, &manifest_path)?;
        Ok(())
    }

    fn unregister_all(env: Environment) -> io::Result<()> {
        delete_root(HKEY_LOCAL_MACHINE, env);
        delete_root(HKEY_CURRENT_USER, env);
        if let Ok(exe) = std::env::current_exe().and_then(|p| p.canonicalize()) {
            if let Some(dir) = exe.parent() {
                let install_manifest = dir.join(INSTALL_MANIFEST_NAME);
                if is_our_manifest(&install_manifest, env) {
                    let _ = fs::remove_file(&install_manifest);
                }
            }
        }
        if let Some(appdata) = std::env::var_os("APPDATA") {
            let user_manifest = PathBuf::from(appdata)
                .join(env.identifier())
                .join(USER_MANIFEST_NAME);
            if is_our_manifest(&user_manifest, env) {
                let _ = fs::remove_file(&user_manifest);
            }
        }
        Ok(())
    }

    pub(crate) fn helper_exit_code() -> Option<i32> {
        let mut args = std::env::args_os().skip(1);
        let flag = args.next()?.into_string().ok()?;
        if args.next().is_some() {
            return None;
        }
        let env = Environment::Production;
        if flag == REGISTER_FLAG {
            return Some(match register_machine(env) {
                Ok(()) => 0,
                Err(err) => {
                    eprintln!("[browser] 注册正式本机通信程序失败: {err}");
                    1
                }
            });
        }
        if flag == UNREGISTER_FLAG {
            return Some(match unregister_all(env) {
                Ok(()) => 0,
                Err(err) => {
                    eprintln!("[browser] 注销正式本机通信程序失败: {err}");
                    1
                }
            });
        }
        None
    }

    pub(crate) fn ensure_registered(env: Environment, expected_host: &Path, app_dir: &Path) {
        if env != Environment::Production || env.origins().is_empty() {
            return;
        }
        if !is_valid_host_binary(expected_host) {
            eprintln!(
                "[browser] 未找到本机通信程序，跳过自动注册: {}",
                expected_host.display()
            );
            return;
        }
        // 安装包已写入与当前程序一致的 HKLM 配置时，清除残留的 HKCU 覆盖项即可。
        if root_matches(HKEY_LOCAL_MACHINE, env, expected_host) {
            delete_root(HKEY_CURRENT_USER, env);
            return;
        }
        // 便携运行或未走安装器时，回退到当前用户 HKCU 注册。
        let user_manifest = app_dir.join(USER_MANIFEST_NAME);
        let Ok(bytes) = manifest_bytes(env, expected_host) else {
            return;
        };
        if let Err(err) = write_manifest_atomic(&user_manifest, &bytes) {
            eprintln!("[browser] 写入用户级浏览器通信配置失败: {err}");
            return;
        }
        if let Err(err) = write_root(HKEY_CURRENT_USER, env, &user_manifest) {
            eprintln!("[browser] 写入用户级浏览器注册表失败: {err}");
        }
    }
}

#[cfg(windows)]
pub(crate) use win::{ensure_registered, helper_exit_code};

#[cfg(not(any(target_os = "macos", windows)))]
pub(crate) fn ensure_registered(_env: Environment, _expected_host: &Path, _app_dir: &Path) {}

#[cfg(test)]
mod tests {
    use super::*;
    use snoop_browser_native_bridge::{CHROME_STORE_ORIGIN, EDGE_STORE_ORIGIN, OFFLINE_ORIGIN};

    #[test]
    fn manifest_round_trip_and_matching() {
        let dir = tempfile::tempdir().unwrap();
        let host = dir.path().join("snoop-browser-native-host");
        let manifest = dir.path().join("org.feedra.snoop.browser.json");
        let bytes = manifest_bytes(Environment::Production, &host).unwrap();
        let mut old_manifest = manifest_value(Environment::Production, &host);
        old_manifest["allowed_origins"] = json!([CHROME_STORE_ORIGIN, EDGE_STORE_ORIGIN]);
        write_manifest_atomic(&manifest, &serde_json::to_vec(&old_manifest).unwrap()).unwrap();
        assert!(!manifest_matches(&manifest, Environment::Production, &host));

        write_manifest_atomic(&manifest, &bytes).unwrap();

        assert!(manifest_matches(&manifest, Environment::Production, &host));
        assert!(is_our_manifest(&manifest, Environment::Production));
        assert!(!manifest_matches(
            &manifest,
            Environment::Development,
            &host
        ));
        assert!(!manifest_matches(
            &manifest,
            Environment::Production,
            &dir.path().join("other-host"),
        ));

        let parsed: Value = serde_json::from_slice(&fs::read(&manifest).unwrap()).unwrap();
        assert_eq!(
            parsed["allowed_origins"],
            json!([CHROME_STORE_ORIGIN, EDGE_STORE_ORIGIN, OFFLINE_ORIGIN])
        );
    }

    #[test]
    fn windows_verbatim_prefix_is_stripped_for_local_drive_paths() {
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\C:\Program Files\Snoop\snoop.exe"),
            r"C:\Program Files\Snoop\snoop.exe"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(r"C:\Program Files\Snoop\snoop.exe"),
            r"C:\Program Files\Snoop\snoop.exe"
        );
    }

    #[test]
    fn macos_skips_mounted_dmg_and_translocation_paths() {
        assert!(should_skip_macos_location(Path::new(
            "/Volumes/Snoop/Snoop.app/Contents/MacOS/snoop-browser-native-host"
        )));
        assert!(should_skip_macos_location(Path::new(
            "/private/var/folders/xx/AppTranslocation/1234/d/Snoop.app/Contents/MacOS/snoop-browser-native-host"
        )));
        assert!(!should_skip_macos_location(Path::new(
            "/Applications/Snoop.app/Contents/MacOS/snoop-browser-native-host"
        )));
    }
}
