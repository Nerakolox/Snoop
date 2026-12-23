//! Windows 更新会改变 EXE 的安装目录。只识别明确的版本布局，不依赖文件
//! 是否仍在磁盘上，使历史记录、导入数据与新采集的数据遵循同一规则。

use std::borrow::Cow;
use std::collections::HashMap;

/// 大范围流式聚合只在第一次看到某个原始路径时解析它。
/// 同一个下标可对应多个版本的原路径，但仅为稳定 ID 创建一个统计项。
#[derive(Default)]
pub(crate) struct AppIndex(HashMap<String, usize>);

impl AppIndex {
    pub(crate) fn intern(&mut self, raw: &str, create: impl FnOnce(String) -> usize) -> usize {
        if let Some(&idx) = self.0.get(raw) {
            return idx;
        }
        let stable = canonical_id(raw);
        let alias = stable != raw;
        let idx = *self
            .0
            .entry(stable.to_string())
            .or_insert_with(|| create(stable.into_owned()));
        if alias {
            self.0.insert(raw.to_owned(), idx);
        }
        idx
    }
}

pub(crate) fn is_stable_id(id: &str) -> bool {
    id.starts_with("msix:") || id.starts_with("squirrel:")
}

/// 统计用的应用 ID。保留原始路径用于图标提取等需要访问实际文件的操作。
pub(crate) fn canonical_id(raw: &str) -> Cow<'_, str> {
    let path = raw.strip_prefix(r"\\?\").unwrap_or(raw);
    if !matches!(
        path.as_bytes(),
        [b'a'..=b'z' | b'A'..=b'Z', b':', b'\\' | b'/', ..]
    ) || !path
        .get(path.len().saturating_sub(4)..)
        .is_some_and(|s| s.eq_ignore_ascii_case(".exe"))
    {
        return Cow::Borrowed(raw);
    }

    let Some(mut id) = msix_id(&path[3..]).or_else(|| squirrel_id(path)) else {
        return Cow::Borrowed(raw);
    };
    id.make_ascii_lowercase();
    Cow::Owned(id)
}

const SEP: [char; 2] = ['\\', '/'];

fn valid_path(path: &str) -> bool {
    !path.contains([':', '\0']) && path.split(SEP).all(|s| !matches!(s, "" | "." | ".."))
}

fn numeric_version(version: &str, count: usize) -> bool {
    let mut parts = version.split('.');
    (0..count).all(|_| {
        parts
            .next()
            .is_some_and(|n| n.bytes().all(|b| b.is_ascii_digit()) && n.parse::<u16>().is_ok())
    }) && parts.next().is_none()
}

// 系统盘通常在 Program Files\WindowsApps，其他盘也可直接位于 WindowsApps。
// 包家族由名称和发布者 ID 唯一确定；同包内不同程序须保留完整相对路径。
fn msix_id(root_relative: &str) -> Option<String> {
    let (first, rest) = root_relative.split_once(SEP)?;
    let (folder, rest) = if first.eq_ignore_ascii_case("Program Files") {
        rest.split_once(SEP)?
    } else {
        (first, rest)
    };
    if !folder.eq_ignore_ascii_case("WindowsApps") {
        return None;
    }
    let (package, exe) = rest.split_once(SEP)?;
    let mut fields = package.split('_');
    let name = fields.next()?;
    let version = fields.next()?;
    let arch = fields.next()?;
    let resource = fields.next()?;
    let publisher = fields.next()?;
    if fields.next().is_some()
        || !(3..=50).contains(&name.len())
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
        || !numeric_version(version, 4)
        || !["x86", "x64", "arm", "arm64", "neutral", "x86a64"]
            .iter()
            .any(|s| arch.eq_ignore_ascii_case(s))
        || !resource.is_empty()
        || publisher.len() != 13
        || !publisher
            .bytes()
            .all(|b| b"0123456789abcdefghjkmnpqrstvwxyz".contains(&b.to_ascii_lowercase()))
        || !valid_path(exe)
    {
        return None;
    }
    Some(format!(
        r"msix:{name}_{publisher}\{}",
        exe.replace('/', r"\")
    ))
}

// 只处理 %LOCALAPPDATA%\<应用>\app-x.y.z\<程序>.exe。保留用户、安装根、
// 渠道和文件名，避免把任意目录中的不同软件或并行安装的测试版合并。
fn squirrel_id(path: &str) -> Option<String> {
    let (dir, exe) = path.rsplit_once(SEP)?;
    let (root, version_dir) = dir.rsplit_once(SEP)?;
    if !version_dir.get(..4)?.eq_ignore_ascii_case("app-") || !numeric_version(&version_dir[4..], 3)
    {
        return None;
    }
    let (local_dir, _) = root.rsplit_once(SEP)?;
    let (app_data_dir, local) = local_dir.rsplit_once(SEP)?;
    let (_, app_data) = app_data_dir.rsplit_once(SEP)?;
    if !local.eq_ignore_ascii_case("Local")
        || !app_data.eq_ignore_ascii_case("AppData")
        || !valid_path(&path[3..])
    {
        return None;
    }
    Some(format!(r"squirrel:{}\{exe}", root.replace('/', r"\")))
}

#[cfg(test)]
mod tests {
    use super::*;

    const CODEX: &str = r"C:\Program Files\WindowsApps\OpenAI.Codex_26.1215.8310.0_x64__2p2nqsd0c76g0\app\ChatGPT.exe";
    const DISCORD: &str = r"C:\Users\小明\AppData\Local\Discord\app-1.0.9125\Discord.exe";

    #[test]
    fn codex_updates_share_one_id_even_after_drive_or_architecture_changes() {
        let id = canonical_id(CODEX);
        assert!(is_stable_id(&id));
        assert!(!is_stable_id(CODEX));
        assert_eq!(id, r"msix:openai.codex_2p2nqsd0c76g0\app\chatgpt.exe");
        assert_eq!(
            id,
            canonical_id(
                r"d:/WINDOWSAPPS/openai.codex_26.1218.5643.0_arm64__2P2NQSD0C76G0/APP/chatgpt.EXE"
            )
        );
        assert_eq!(id, canonical_id(&format!(r"\\?\{CODEX}")));
        assert_eq!(id, canonical_id(&id));
    }

    #[test]
    fn distinct_packages_publishers_and_executables_stay_separate() {
        for other in [
            CODEX.replace("OpenAI.Codex", "OpenAI.ChatGPT"),
            CODEX.replace("2p2nqsd0c76g0", "8wekyb3d8bbwe"),
            CODEX.replace("ChatGPT.exe", "Other.exe"),
            CODEX.replace(r"\app\", r"\tools\"),
        ] {
            assert!(matches!(canonical_id(&other), Cow::Owned(_)));
            assert_ne!(canonical_id(CODEX), canonical_id(&other));
        }
    }

    #[test]
    fn squirrel_retains_install_root_and_executable() {
        let id = canonical_id(DISCORD);
        assert!(is_stable_id(&id));
        assert!(!is_stable_id(DISCORD));
        assert_eq!(
            id,
            r"squirrel:c:\users\小明\appdata\local\discord\discord.exe"
        );
        assert_eq!(
            id,
            canonical_id("c:/users/小明/appdata/local/discord/APP-1.0.9126/DISCORD.EXE")
        );
        assert_eq!(id, canonical_id(&id));
        assert_ne!(id, canonical_id(&DISCORD.replace("小明", "user2")));
        assert_ne!(
            id,
            canonical_id(&DISCORD.replace(r"\Discord\", r"\DiscordPTB\"))
        );
        assert_ne!(
            id,
            canonical_id(&DISCORD.replace("Discord.exe", "Helper.exe"))
        );
    }

    #[test]
    fn ambiguous_or_malformed_ids_are_preserved_verbatim() {
        for raw in [
            "unknown",
            "org.feedra.snoop",
            "org.mozilla.firefox",
            "/opt/app-1.2.3/Main.exe",
            r"C:\程序\编辑器.exe",
            r"D:\Tools\app-1.0.0\Tool.exe",
            r"C:\Users\a\AppData\Local\App\1.2.3\App.exe",
            r"C:\Users\a\AppData\Local\App\app-1.2.3-beta\App.exe",
            r"C:\Users\a\AppData\Local\App\app-1.2.3\sub\App.exe",
            &CODEX.replace("WindowsApps", "Backup"),
            &CODEX.replace("26.1215.8310.0", "26.1215.0"),
            &CODEX.replace("26.1215.8310.0", "26.1215.99999.0"),
            &CODEX.replace("x64__", "x64_resources_"),
            &CODEX.replace("2p2nqsd0c76g0", "invalid"),
            &CODEX.replace("ChatGPT.exe", r"..\ChatGPT.exe"),
            &CODEX.replace("ChatGPT.exe", "ChatGPT.dll"),
        ] {
            assert!(
                matches!(canonical_id(raw), Cow::Borrowed(id) if id == raw),
                "{raw}"
            );
        }
    }
}
