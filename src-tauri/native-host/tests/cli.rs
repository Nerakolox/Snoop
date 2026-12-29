#![cfg(any(target_os = "windows", target_os = "macos"))]

use snoop_browser_native_bridge::{
    Environment, CHROME_STORE_ORIGIN, DEVELOPMENT_ORIGIN, EDGE_STORE_ORIGIN, MAX_FRAME,
    OFFLINE_ORIGIN,
};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{SystemTime, UNIX_EPOCH},
};

struct HostCopies {
    directory: PathBuf,
    development: PathBuf,
    production: PathBuf,
}

impl HostCopies {
    fn new() -> Self {
        let directory = std::env::temp_dir().join(format!(
            "snoop host review 测试 {} {}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
        ));
        fs::create_dir(&directory).unwrap();
        let executable = |env: Environment| {
            directory.join(format!(
                "{}{}",
                env.host_binary_stem(),
                std::env::consts::EXE_SUFFIX
            ))
        };
        let development = executable(Environment::Development);
        let production = executable(Environment::Production);
        let copies = Self {
            directory,
            development,
            production,
        };
        let original = env!("CARGO_BIN_EXE_snoop-browser-native-host");
        fs::copy(original, &copies.development).unwrap();
        fs::copy(original, &copies.production).unwrap();
        copies
    }
}

impl Drop for HostCopies {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.development);
        let _ = fs::remove_file(&self.production);
        let _ = fs::remove_dir(&self.directory);
    }
}

fn invoke(executable: &Path, origin: &str, input: &[u8], expected_status: i32) {
    let mut child = Command::new(executable)
        .arg(origin)
        .arg("--parent-window=0")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    stdin.write_all(input).unwrap();
    drop(stdin);
    let output = child.wait_with_output().unwrap();
    assert_eq!(output.status.code(), Some(expected_status));
    assert!(output.stdout.is_empty());
    assert!(output.stderr.is_empty());
}

#[test]
fn native_cli_validates_environment_origin_and_first_frame_before_connecting() {
    // Every launch ends before attempting an IPC connection. No production or
    // development listener is involved, even if Snoop is running separately.
    let host = HostCopies::new();
    invoke(&host.development, DEVELOPMENT_ORIGIN, &[], 0);
    invoke(
        &host.development,
        DEVELOPMENT_ORIGIN,
        &((MAX_FRAME as u32) + 1).to_ne_bytes(),
        1,
    );
    invoke(
        &host.development,
        &format!("{DEVELOPMENT_ORIGIN}invalid"),
        &[],
        1,
    );
    invoke(&host.production, DEVELOPMENT_ORIGIN, &[], 1);
    invoke(&host.development, CHROME_STORE_ORIGIN, &[], 1);
    invoke(&host.development, EDGE_STORE_ORIGIN, &[], 1);
    invoke(&host.development, OFFLINE_ORIGIN, &[], 1);
    invoke(&host.production, CHROME_STORE_ORIGIN, &[], 0);
    invoke(&host.production, EDGE_STORE_ORIGIN, &[], 0);
    invoke(&host.production, OFFLINE_ORIGIN, &[], 0);
    invoke(
        &host.production,
        CHROME_STORE_ORIGIN,
        &((MAX_FRAME as u32) + 1).to_ne_bytes(),
        1,
    );
    invoke(
        &host.production,
        OFFLINE_ORIGIN,
        &((MAX_FRAME as u32) + 1).to_ne_bytes(),
        1,
    );
}
