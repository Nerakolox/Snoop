use crate::app_identity::{canonical_id, is_stable_id};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[cfg(target_os = "windows")]
use windows::Win32::UI::Shell::{SHGetFileInfoW, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON};
#[cfg(target_os = "windows")]
use windows::Win32::Storage::FileSystem::FILE_FLAGS_AND_ATTRIBUTES;
#[cfg(target_os = "windows")]
use windows::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo};
#[cfg(target_os = "windows")]
use windows::Win32::Graphics::Gdi::{GetDIBits, DeleteObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS};
#[cfg(target_os = "windows")]
use windows::core::PCWSTR;

/// 提取失败标记文件后缀，用于跳过下次重复提取（系统进程类没有图标的情况）
const NEG_CACHE_EXT: &str = "none";

/// 图标缓存的目标边长（像素）。前端最大只显示 30px（@2x = 60px），
/// 128 有充足余量；再大只会让分类页这类图标密集页面堆几百 MB 解码位图。
const ICON_PX: u32 = 128;

pub struct IconCache {
    /// bundle_id → Some(base64 PNG) 命中；None 表示已知取不到图标，避免重试
    memory_cache: Mutex<HashMap<String, Option<String>>>,
    /// 磁盘缓存目录
    disk_cache_dir: PathBuf,
}

impl IconCache {
    pub fn new(cache_dir: PathBuf) -> Self {
        std::fs::create_dir_all(&cache_dir).ok();
        remove_legacy_cache(&cache_dir);
        IconCache {
            memory_cache: Mutex::new(HashMap::new()),
            disk_cache_dir: cache_dir,
        }
    }

    /// 统计用的稳定 ID 不是可执行路径。按最近记录的版本依次尝试，保留旧版
    /// 路径对应的磁盘缓存，已卸载版本的图标也能继续使用。
    pub fn get_icon(&self, bundle_id: &str, db_path: Option<&Path>) -> Option<String> {
        if !is_stable_id(bundle_id) {
            // 历史报告可能仍使用真实路径。优先保留报告的原图标，找不到再查其他版本。
            let icon = self.get_path_icon(bundle_id);
            if icon.is_some() {
                return icon;
            }
        }
        let stable = canonical_id(bundle_id);
        if !is_stable_id(&stable) {
            return None;
        }
        {
            let cache = self.memory_cache.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(icon) = cache.get(stable.as_ref()) {
                return icon.clone();
            }
        }
        // 查询数据库时不持有图标锁。启动阶段数据库尚未可用，不记录永久失败。
        let paths = recorded_icon_paths(db_path?, &stable).ok()?;
        let mut cache = self.memory_cache.lock().unwrap_or_else(|e| e.into_inner());
        let icon = paths.iter().find_map(|path| self.read_or_extract(path));
        if icon.is_some() {
            cache.insert(stable.into_owned(), icon.clone());
        }
        icon
    }

    fn get_path_icon(&self, bundle_id: &str) -> Option<String> {
        // IPC 可在多个工作线程上执行。磁盘读写和清缓存用同一把锁串行化。
        let mut cache = self.memory_cache.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = cache.get(bundle_id) {
            return entry.clone();
        }
        let icon = self.read_or_extract(bundle_id);
        cache.insert(bundle_id.to_string(), icon.clone());
        icon
    }

    fn read_or_extract(&self, bundle_id: &str) -> Option<String> {
        // Windows 的 bundle_id 是 exe 路径。用稳定哈希作文件名，尺寸变化时自动重提取。
        let hash = cache_key(bundle_id);
        let disk_path = self.disk_cache_dir.join(format!("{hash}_{ICON_PX}px.png"));

        // 2. 磁盘缓存 - PNG
        if disk_path.exists() {
            if let Ok(png_data) = std::fs::read(&disk_path) {
                return Some(base64_encode(&png_data));
            }
        }

        // 2b. 磁盘负缓存 sentinel（之前提取失败过，跳过）
        let neg_path = self.disk_cache_dir.join(format!("{hash}.{NEG_CACHE_EXT}"));
        if neg_path.exists() {
            return None;
        }

        // 3. 现场提取并缓存
        self.extract_and_cache(bundle_id, &disk_path, &neg_path)
    }

    /// 清空所有缓存（内存 HashMap + 磁盘目录里的 png / none sentinel）
    pub fn clear(&self) {
        let mut cache = self.memory_cache.lock().unwrap_or_else(|e| e.into_inner());
        cache.clear();
        if let Ok(entries) = std::fs::read_dir(&self.disk_cache_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                match path.extension().and_then(|s| s.to_str()) {
                    Some("png") | Some(NEG_CACHE_EXT) => {
                        let _ = std::fs::remove_file(&path);
                    }
                    _ => {}
                }
            }
        }
    }

    fn extract_and_cache(&self, bundle_id: &str, disk_path: &Path, neg_path: &Path) -> Option<String> {
        match extract_icon_png(bundle_id) {
            Some(png_data) => {
                // macOS 的 NSImage 路径产出的是 1024×1024 原始位图（见 shrink_icon_png
                // 注释）；落盘前统一缩到 ICON_PX 以内。缩小失败就保留原图，不让图标
                // 因为尺寸优化而整个丢失。
                #[cfg(target_os = "macos")]
                let png_data = shrink_icon_png(&png_data).unwrap_or(png_data);
                let b64 = base64_encode(&png_data);

                // 写入磁盘缓存
                std::fs::write(disk_path, &png_data).ok();

                Some(b64)
            }
            None => {
                // 空 sentinel 文件避免下次启动继续重试。
                std::fs::write(neg_path, b"").ok();
                None
            }
        }
    }
}

/// 在 idx_bucket_app 上跳到下一个不同的路径。只对同一应用的路径读取最近
/// 一条记录的行号，避免为了加载一个图标遍历全部活动桶。
fn recorded_icon_paths(db_path: &Path, stable: &str) -> rusqlite::Result<Vec<String>> {
    let conn = crate::db::open_read_only(db_path)?;
    let mut ids = conn.prepare(crate::app_identity_sql::RAW_IDS_SQL)?;
    let mut latest = conn.prepare(
        "SELECT MAX(id) FROM main.activity_buckets WHERE app_bundle_id = ?1",
    )?;
    let mut paths = Vec::new();
    for path in ids.query_map([], |row| row.get::<_, String>(0))? {
        let path = path?;
        if !is_stable_id(&path) && canonical_id(&path) == stable {
            let last: i64 = latest.query_row([&path], |row| row.get(0))?;
            paths.push((last, path));
        }
    }
    paths.sort_unstable_by_key(|(last, _)| std::cmp::Reverse(*last));
    Ok(paths.into_iter().map(|(_, path)| path).collect())
}

/// 把图标 PNG 缩到 `ICON_PX` 以内（**只缩不放**，保持宽高比）。
///
/// macOS 的提取路径先 `NSImage setSize:128×128` 再 `TIFFRepresentation`，但
/// setSize 只改逻辑尺寸、不重采样位图，最终 PNG 仍是 1024×1024。前端最大只显示
/// 30px，分类页一次铺出全部 App 图标时，这些 1024 位图（每张解码后 4 MB）会把
/// 浏览器图像缓存挤爆，导致每次重绘都重新光栅化——实测搜索输入从 3 ms 涨到
/// 60 ms 以上、堆内存涨到 300 MB+。
///
/// 返回 `None` 表示不需要缩（本来就 ≤ ICON_PX）或解码/编码失败，调用方应保留原图。
#[cfg(target_os = "macos")]
fn shrink_icon_png(png: &[u8]) -> Option<Vec<u8>> {
    use image::ImageFormat;

    let img = image::load_from_memory_with_format(png, ImageFormat::Png).ok()?;
    if img.width() <= ICON_PX && img.height() <= ICON_PX {
        return None;
    }

    let small = img.thumbnail(ICON_PX, ICON_PX);
    let mut out = Vec::new();
    small
        .write_to(&mut std::io::Cursor::new(&mut out), ImageFormat::Png)
        .ok()?;
    Some(out)
}

/// 删掉旧版文件名（`{hash}.png`，没有 `_128px` 后缀）留下的图标缓存。
///
/// 旧文件是 1024×1024 原图，新代码永远不会再读它们；留着只是占磁盘。
/// 只删「文件名全是数字 + 扩展名 png」的文件，负缓存 sentinel（`.none`）与
/// 新格式（`{hash}_128px.png`）都不匹配，不会误删。
fn remove_legacy_cache(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("png") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if !stem.is_empty() && stem.chars().all(|c| c.is_ascii_digit()) {
            let _ = std::fs::remove_file(&path);
        }
    }
}

#[cfg(target_os = "windows")]
fn extract_icon_png(exe_path: &str) -> Option<Vec<u8>> {
    use std::os::windows::ffi::OsStrExt;
    use std::ffi::OsStr;
    use windows::Win32::Foundation::RPC_E_CHANGED_MODE;
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};

    struct ComScope(bool);
    impl Drop for ComScope {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize(); }
            }
        }
    }

    unsafe {
        let path = Path::new(exe_path);
        if !path.exists() {
            return None;
        }

        // SHGetFileInfoW 需要 COM，阻塞任务的工作线程可能尚未初始化。
        let status = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        if status.is_err() && status != RPC_E_CHANGED_MODE {
            return None;
        }
        let _com = ComScope(status.is_ok());

        let wide: Vec<u16> = OsStr::new(exe_path)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();

        let mut shfi: SHFILEINFOW = std::mem::zeroed();
        let result = SHGetFileInfoW(
            PCWSTR(wide.as_ptr()),
            FILE_FLAGS_AND_ATTRIBUTES(0),
            Some(&mut shfi),
            std::mem::size_of::<SHFILEINFOW>() as u32,
            SHGFI_ICON | SHGFI_LARGEICON,
        );

        if result == 0 || shfi.hIcon.is_invalid() {
            return None;
        }

        let hicon = shfi.hIcon;

        // 获取图标信息
        let mut icon_info = std::mem::zeroed();
        if !GetIconInfo(hicon, &mut icon_info).is_ok() {
            let _ = DestroyIcon(hicon);
            return None;
        }

        let hbm_color = icon_info.hbmColor;
        let hbm_mask = icon_info.hbmMask;

        // 获取位图尺寸
        let mut bmp: windows::Win32::Graphics::Gdi::BITMAP = std::mem::zeroed();
        if windows::Win32::Graphics::Gdi::GetObjectW(
            hbm_color,
            std::mem::size_of::<windows::Win32::Graphics::Gdi::BITMAP>() as i32,
            Some(&mut bmp as *mut _ as *mut _)
        ) == 0 {
            if !hbm_color.is_invalid() { let _ = DeleteObject(hbm_color); }
            if !hbm_mask.is_invalid() { let _ = DeleteObject(hbm_mask); }
            let _ = DestroyIcon(hicon);
            return None;
        }

        let width = bmp.bmWidth;
        let height = bmp.bmHeight.abs();

        // 准备 BITMAPINFO
        let mut bmi: BITMAPINFO = std::mem::zeroed();
        bmi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
        bmi.bmiHeader.biWidth = width;
        bmi.bmiHeader.biHeight = -height; // 负高度表示 top-down DIB
        bmi.bmiHeader.biPlanes = 1;
        bmi.bmiHeader.biBitCount = 32;
        bmi.bmiHeader.biCompression = BI_RGB.0;

        let stride = ((width * 4 + 3) / 4) * 4; // 4-byte 对齐
        let buffer_size = (stride * height) as usize;
        let mut buffer: Vec<u8> = vec![0; buffer_size];

        let hdc = windows::Win32::Graphics::Gdi::GetDC(windows::Win32::Foundation::HWND(std::ptr::null_mut()));
        let scan_lines = GetDIBits(
            hdc,
            hbm_color,
            0,
            height as u32,
            Some(buffer.as_mut_ptr() as *mut _),
            &mut bmi,
            DIB_RGB_COLORS,
        );
        windows::Win32::Graphics::Gdi::ReleaseDC(windows::Win32::Foundation::HWND(std::ptr::null_mut()), hdc);

        if !hbm_color.is_invalid() { let _ = DeleteObject(hbm_color); }
        if !hbm_mask.is_invalid() { let _ = DeleteObject(hbm_mask); }
        let _ = DestroyIcon(hicon);

        if scan_lines == 0 || scan_lines != height as i32 {
            return None;
        }

        // 转换 BGRA → RGBA
        for i in (0..buffer.len()).step_by(4) {
            buffer.swap(i, i + 2); // B <-> R
        }

        use image::{DynamicImage, ImageFormat, RgbaImage};

        let rgba = RgbaImage::from_raw(width as u32, height as u32, buffer)?;
        let img = DynamicImage::ImageRgba8(rgba);
        let img = if img.width() > ICON_PX || img.height() > ICON_PX {
            img.thumbnail(ICON_PX, ICON_PX)
        } else {
            img
        };

        let mut png_data = Vec::new();
        img.write_to(&mut std::io::Cursor::new(&mut png_data), ImageFormat::Png)
            .ok()?;

        Some(png_data)
    }
}

#[cfg(target_os = "macos")]
fn extract_icon_png(bundle_id: &str) -> Option<Vec<u8>> {
    // macOS：NSWorkspace 定位 .app → iconForFile: 拿 NSImage → TIFF → PNG
    //
    // 只有 CFBundleIdentifier 形式的 bundle_id 才能被系统解析；unknown.bundle.id
    // 或空串会拿到 nil URL，直接返回 None 让上层写负缓存。
    use cocoa::base::{id, nil};
    use cocoa::foundation::{NSAutoreleasePool, NSString};
    use objc::runtime::YES;
    use objc::{class, msg_send, sel, sel_impl};

    if bundle_id.is_empty() || bundle_id == "unknown.bundle.id" {
        return None;
    }

    unsafe {
        let pool: id = NSAutoreleasePool::new(nil);
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let workspace: id = msg_send![class!(NSWorkspace), sharedWorkspace];
            let ns_bid: id = NSString::alloc(nil).init_str(bundle_id);
            // Big Sur+ 用 URLForApplicationWithBundleIdentifier: 返回 NSURL
            let app_url: id = msg_send![workspace, URLForApplicationWithBundleIdentifier: ns_bid];
            if app_url == nil {
                return None;
            }
            let app_path: id = msg_send![app_url, path];
            if app_path == nil {
                return None;
            }

            // NSImage *icon = [workspace iconForFile:appPath]
            let icon: id = msg_send![workspace, iconForFile: app_path];
            if icon == nil {
                return None;
            }

            // 设置目标像素尺寸（NSImage 是矢量+多分辨率，指定 size 后 TIFFRepresentation 才有一致输出）
            use cocoa::foundation::NSSize;
            let target: NSSize = NSSize::new(128.0, 128.0);
            let _: () = msg_send![icon, setSize: target];

            let tiff_data: id = msg_send![icon, TIFFRepresentation];
            if tiff_data == nil {
                return None;
            }

            // NSBitmapImageRep *rep = [NSBitmapImageRep imageRepWithData:tiff_data]
            let rep: id =
                msg_send![class!(NSBitmapImageRep), imageRepWithData: tiff_data];
            if rep == nil {
                return None;
            }

            // NSDictionary *props = @{}
            let props: id = msg_send![class!(NSDictionary), dictionary];

            // NSBitmapImageFileTypePNG = 4
            let ns_png_type: u64 = 4;
            let png_data: id = msg_send![
                rep,
                representationUsingType: ns_png_type
                properties: props
            ];
            if png_data == nil {
                return None;
            }

            let length: usize = msg_send![png_data, length];
            let bytes: *const u8 = msg_send![png_data, bytes];
            if bytes.is_null() || length == 0 {
                return None;
            }

            let slice = std::slice::from_raw_parts(bytes, length);
            Some(slice.to_vec())
        }));

        let _: () = msg_send![pool, drain];
        let _ = YES; // 抑制未使用 warning
        result.ok().flatten()
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn extract_icon_png(_bundle_id: &str) -> Option<Vec<u8>> {
    // Linux: 尚未实现
    None
}

fn base64_encode(data: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(data)
}

fn cache_key(bundle_id: &str) -> String {
    use sha2::{Digest, Sha256};

    let digest = Sha256::digest(bundle_id.as_bytes());
    hex::encode(&digest[..16])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stable_icons_use_recent_executable_and_fall_back_to_legacy_disk_cache() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("test.db");
        let icons = IconCache::new(dir.path().join("icons"));
        let old = r"C:\WindowsApps\OpenAI.Codex_1.0.0.0_x64__2p2nqsd0c76g0\app\ChatGPT.exe";
        let new = old.replace("1.0.0.0", "2.0.0.0");
        let other = old.replace("ChatGPT.exe", "Other.exe");
        let stable = canonical_id(old);
        assert!(is_stable_id(&stable));
        let conn = crate::db::open_connection(&db).unwrap();
        conn.execute_batch(
            "CREATE TABLE activity_buckets(id INTEGER PRIMARY KEY, app_bundle_id TEXT);
             CREATE INDEX idx_bucket_app ON activity_buckets(app_bundle_id);",
        )
        .unwrap();
        for id in [new.as_str(), old, &new, &other, &stable] {
            conn.execute("INSERT INTO activity_buckets(app_bundle_id) VALUES (?)", [id])
                .unwrap();
        }
        assert_eq!(recorded_icon_paths(&db, &stable).unwrap(), [new.as_str(), old]);
        let png = |id: &str| {
            dir.path().join("icons").join(format!("{}_{ICON_PX}px.png", cache_key(id)))
        };
        std::fs::write(png(old), b"old").unwrap();
        std::fs::write(png(&new), b"new").unwrap();
        assert_eq!(icons.get_icon(&stable, None), None);
        assert_eq!(icons.get_icon(old, None), Some(base64_encode(b"old")));
        assert_eq!(icons.get_icon(&stable, Some(&db)), Some(base64_encode(b"new")));
        assert_eq!(icons.get_icon(&stable, None), Some(base64_encode(b"new")));

        icons.clear();
        std::fs::write(png(old), b"old").unwrap();
        let missed = |id: &str| {
            dir.path().join("icons").join(format!("{}.{NEG_CACHE_EXT}", cache_key(id)))
        };
        std::fs::write(missed(&new), b"").unwrap();
        assert_eq!(icons.get_icon(&stable, Some(&db)), Some(base64_encode(b"old")));
        assert!(!missed(&stable).exists());
    }
}
