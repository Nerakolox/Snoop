use snoop_browser_native_bridge::{
    connect, desktop_executable, detect_parent_browser, relay_with_browser, Environment,
};
use std::{io, path::PathBuf};

fn run() -> io::Result<()> {
    let exe = std::env::current_exe()?.canonicalize()?;
    let environment =
        Environment::from_host_executable(&exe).ok_or(io::ErrorKind::PermissionDenied)?;
    let origin = std::env::args_os()
        .nth(1)
        .and_then(|origin| origin.into_string().ok())
        .filter(|origin| environment.allows(origin))
        .ok_or(io::ErrorKind::PermissionDenied)?;
    let expected_desktop = desktop_executable(&exe)?;
    let browser = detect_parent_browser();
    let stdin = io::stdin();
    let stdout = io::stdout();
    relay_with_browser(
        environment,
        &origin,
        browser,
        &mut stdin.lock(),
        &mut stdout.lock(),
        || connect(environment, app_dir(environment)?, &expected_desktop),
    )
}

#[cfg(target_os = "macos")]
fn app_dir(environment: Environment) -> io::Result<PathBuf> {
    let home = std::env::var_os("HOME").ok_or(io::ErrorKind::NotFound)?;
    Ok(PathBuf::from(home)
        .join("Library/Application Support")
        .join(environment.identifier()))
}

#[cfg(not(target_os = "macos"))]
fn app_dir(_environment: Environment) -> io::Result<PathBuf> {
    Ok(PathBuf::new())
}

fn main() {
    // Never write a log line to stdout or report an untrusted browser payload.
    if run().is_err() {
        std::process::exit(1);
    }
}
