use super::*;
use std::fs::File;

pub struct Listener;

impl Listener {
    pub fn bind(
        _environment: Environment,
        _app_dir: &Path,
        _expected_host: PathBuf,
    ) -> io::Result<Self> {
        Err(io::ErrorKind::Unsupported.into())
    }

    pub fn accept(&mut self) -> io::Result<Option<File>> {
        Err(io::ErrorKind::Unsupported.into())
    }
}

pub fn connect(
    _environment: Environment,
    _app_dir: PathBuf,
    _expected_desktop: &Path,
) -> io::Result<File> {
    Err(io::ErrorKind::Unsupported.into())
}

pub fn detect_parent_browser() -> Option<BrowserHint> {
    None
}
