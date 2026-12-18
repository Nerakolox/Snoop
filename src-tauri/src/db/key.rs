use std::path::Path;
use std::sync::OnceLock;
use zeroize::Zeroizing;

pub(super) struct Key(Zeroizing<String>);

static ACTIVE: OnceLock<Key> = OnceLock::new();

impl Key {
    fn generate() -> Result<Self, String> {
        let mut bytes = Zeroizing::new([0u8; 32]);
        getrandom::fill(bytes.as_mut()).map_err(|_| "无法生成数据库密钥")?;
        let mut raw = Zeroizing::new(String::with_capacity(67));
        raw.push_str("x'");
        raw.push_str(&Zeroizing::new(hex::encode(bytes.as_slice())));
        raw.push('\'');
        Ok(Self(raw))
    }

    fn parse(raw: String) -> Result<Self, String> {
        let raw = Zeroizing::new(raw);
        if raw.len() != 67
            || !raw.starts_with("x'")
            || !raw.ends_with('\'')
            || !raw.as_bytes()[2..66].iter().all(u8::is_ascii_hexdigit)
        {
            return Err("数据库密钥格式异常，请恢复原密钥".into());
        }
        Ok(Self(raw))
    }

    pub(super) fn raw(&self) -> &str {
        &self.0
    }
}

pub(super) fn active() -> rusqlite::Result<&'static Key> {
    #[cfg(test)]
    ACTIVE.get_or_init(|| Key::generate().unwrap());
    ACTIVE.get().ok_or(rusqlite::Error::InvalidQuery)
}

pub(super) fn initialize(
    path: &Path,
    identifier: &str,
    allow_create: bool,
    retry_access: &dyn Fn() -> bool,
) -> Result<(), String> {
    let key = load_or_create(
        allow_create,
        || store::get(path, identifier, retry_access),
        |raw| store::save(path, identifier, raw, retry_access),
    )?;
    ACTIVE.set(key).map_err(|_| "数据库已初始化".to_owned())
}

pub(super) fn verify_saved(
    path: &Path,
    identifier: &str,
    retry_access: &dyn Fn() -> bool,
) -> Result<(), String> {
    let saved = Key::parse(
        store::get(path, identifier, retry_access)?.ok_or("数据库密钥已不可用，已停止升级")?,
    )?;
    if ACTIVE.get().is_none_or(|key| key.raw() != saved.raw()) {
        return Err("数据库密钥已变化，已停止升级".into());
    }
    Ok(())
}

fn load_or_create(
    allow_create: bool,
    read: impl Fn() -> Result<Option<String>, String>,
    save: impl FnOnce(&str) -> Result<(), String>,
) -> Result<Key, String> {
    if let Some(raw) = read()? {
        return Key::parse(raw);
    }
    if !allow_create {
        return Err("找不到原数据库密钥，请使用原系统账户并恢复原密钥".into());
    }
    let key = Key::generate()?;
    save(key.raw())?;
    let saved = Key::parse(read()?.ok_or("无法读回数据库密钥")?)?;
    if saved.raw() != key.raw() {
        return Err("保存的数据库密钥校验失败".into());
    }
    Ok(saved)
}

#[cfg(target_os = "windows")]
mod store {
    use super::Path;
    use crate::ai::secure;

    pub fn get(path: &Path, _: &str, _: &dyn Fn() -> bool) -> Result<Option<String>, String> {
        secure::get_secret(&path.with_file_name("db_key.dat"))
    }

    pub fn save(path: &Path, _: &str, raw: &str, _: &dyn Fn() -> bool) -> Result<(), String> {
        let file = tempfile::NamedTempFile::new_in(path.parent().ok_or("数据库路径无效")?)
            .map_err(|_| "无法创建密钥文件")?;
        secure::set_secret(file.path(), raw)?;
        file.as_file().sync_all().map_err(|_| "无法写入密钥文件")?;
        file.persist_noclobber(path.with_file_name("db_key.dat"))
            .map_err(|_| "无法保存数据库密钥")?;
        Ok(())
    }
}

#[cfg(target_os = "macos")]
mod store {
    use super::Path;
    use security_framework::passwords::{get_generic_password, set_generic_password};

    const USER_CANCELED: i32 = -128;
    const AUTH_FAILED: i32 = -25293;
    const INTERACTION_NOT_ALLOWED: i32 = -25308;
    const INTERACTION_REQUIRED: i32 = -25315;

    fn with_authorization<T>(
        mut operation: impl FnMut() -> security_framework::base::Result<T>,
        retry_access: &dyn Fn() -> bool,
    ) -> security_framework::base::Result<T> {
        loop {
            match operation() {
                Err(error)
                    if matches!(
                        error.code(),
                        USER_CANCELED
                            | AUTH_FAILED
                            | INTERACTION_NOT_ALLOWED
                            | INTERACTION_REQUIRED
                    ) && retry_access() =>
                {
                    continue
                }
                result => return result,
            }
        }
    }

    pub fn get(
        _: &Path,
        identifier: &str,
        retry_access: &dyn Fn() -> bool,
    ) -> Result<Option<String>, String> {
        match with_authorization(
            || get_generic_password(identifier, "snoop.db"),
            retry_access,
        ) {
            Ok(bytes) => String::from_utf8(bytes)
                .map(Some)
                .map_err(|_| "钥匙串中的数据库密钥无效".into()),
            Err(error) if error.code() == -25300 => Ok(None),
            Err(_) => Err("无法读取数据库密钥，请解锁钥匙串并允许 Snoop 访问".into()),
        }
    }

    pub fn save(
        _: &Path,
        identifier: &str,
        raw: &str,
        retry_access: &dyn Fn() -> bool,
    ) -> Result<(), String> {
        with_authorization(
            || set_generic_password(identifier, "snoop.db", raw.as_bytes()),
            retry_access,
        )
        .map_err(|_| "无法将数据库密钥保存到钥匙串".into())
    }

    #[cfg(test)]
    mod tests {
        use super::with_authorization;
        use security_framework::base::Error;
        use std::cell::Cell;

        #[test]
        fn retries_only_with_consent_and_returns_original_value() {
            let mut responses = [
                Err(Error::from_code(-128)),
                Err(Error::from_code(-25293)),
                Ok("original"),
            ]
            .into_iter();
            let prompts = Cell::new(0);
            let value = with_authorization(|| responses.next().unwrap(), &|| {
                prompts.set(prompts.get() + 1);
                true
            })
            .unwrap();
            assert_eq!(prompts.get(), 2);
            assert_eq!(value, "original");
        }

        #[test]
        fn exit_stops_retries_and_missing_keys_never_prompt() {
            let mut attempts = 0;
            let result = with_authorization::<()>(
                || {
                    attempts += 1;
                    assert_eq!(attempts, 1);
                    Err(Error::from_code(-25308))
                },
                &|| false,
            );
            assert_eq!(result.unwrap_err().code(), -25308);
            let missing = with_authorization::<()>(|| Err(Error::from_code(-25300)), &|| {
                panic!("unexpected retry")
            });
            assert_eq!(missing.unwrap_err().code(), -25300);
        }
    }
}

#[cfg(target_os = "linux")]
mod store {
    use super::Path;
    use keyring::{Entry, Error};

    fn entry(identifier: &str) -> Result<Entry, String> {
        Entry::new(identifier, "snoop.db").map_err(|_| "无法连接系统密钥环".into())
    }

    pub fn get(_: &Path, identifier: &str, _: &dyn Fn() -> bool) -> Result<Option<String>, String> {
        match entry(identifier)?.get_password() {
            Ok(raw) => Ok(Some(raw)),
            Err(Error::NoEntry) => Ok(None),
            Err(_) => Err("请启用 Secret Service 并解锁系统密钥环".into()),
        }
    }

    pub fn save(_: &Path, identifier: &str, raw: &str, _: &dyn Fn() -> bool) -> Result<(), String> {
        entry(identifier)?
            .set_password(raw)
            .map_err(|_| "无法保存数据库密钥，请检查系统密钥环".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    #[cfg(target_os = "windows")]
    fn windows_dpapi_round_trip_and_no_overwrite() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("snoop.db");
        let key = Key::generate().unwrap();
        let no_retry = || -> bool { panic!("unexpected retry") };
        store::save(&path, "test", key.raw(), &no_retry).unwrap();
        assert!(store::save(&path, "test", Key::generate().unwrap().raw(), &no_retry).is_err());
        assert!(store::get(&path, "test", &no_retry).unwrap().as_deref() == Some(key.raw()));
    }

    #[test]
    fn creates_once_and_verifies_storage() {
        let store = RefCell::new(None);
        let read = || Ok(store.borrow().clone());
        let first = load_or_create(true, read, |raw| {
            store.replace(Some(raw.to_owned()));
            Ok(())
        })
        .unwrap();
        let next = load_or_create(false, read, |_| panic!()).unwrap();
        assert!(first.raw() == next.raw());
        assert!(load_or_create(true, || Ok(None), |_| Ok(())).is_err());
    }

    #[test]
    fn never_replaces_missing_locked_or_damaged_keys() {
        assert!(load_or_create(false, || Ok(None), |_| panic!()).is_err());
        assert!(load_or_create(true, || Err("locked".into()), |_| panic!()).is_err());
        assert!(load_or_create(true, || Ok(Some("invalid".into())), |_| panic!()).is_err());
    }
}
