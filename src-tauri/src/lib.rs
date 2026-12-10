use tauri::{
    menu::{MenuBuilder, MenuItemBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Listener, Manager, RunEvent, WindowEvent,
};
#[cfg(target_os = "macos")]
use tauri::Emitter;
use std::time::Duration;

#[cfg(target_os = "macos")]
const REPO_URL: &str = "https://github.com/Nerakolox/Snoop";

mod activity_tracker;
mod ai;
mod app_classify;
mod commands;
mod db;
mod http_client;
mod key_code;
mod platform;
mod report;
mod settings;
mod time;
mod icon_cache;
mod updater;
mod world_time;
#[cfg(target_os = "windows")]
mod raw_input_windows;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 启动前先看有没有 pending 更新需要静默装。装上后 installer 会替换本进程,
    // try_install_pending_on_startup 内部已 spawn 好新进程；这里直接 return
    // 让当前旧版进程尽快退出,把可执行文件释放给 installer 覆盖。
    #[cfg(target_os = "windows")]
    if updater::try_install_pending_on_startup() {
        std::process::exit(0);
    }

    // 判断本次是否走开机自启：autostart 插件注册项里带的 --autostart 参数
    // 会跟随可执行文件命令行传进来。用它决定是否静默启动到托盘。
    let launched_via_autostart = std::env::args().any(|a| a == "--autostart");

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // 当第二个实例尝试启动时，聚焦已有窗口
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
                let _ = window.unminimize();
            }
        }));

    #[cfg(not(debug_assertions))]
    let builder = builder.plugin(tauri_plugin_autostart::init(
        tauri_plugin_autostart::MacosLauncher::LaunchAgent,
        Some(vec!["--autostart"]),
    ));

    builder
        .invoke_handler(tauri::generate_handler![
            commands::get_buckets,
            commands::get_key_details,
            commands::get_today_key_total,
            commands::get_app_ranking,
            commands::get_buckets_in_range,
            commands::get_key_details_in_range,
            commands::get_key_hourly_distribution,
            commands::get_key_app_distribution,
            commands::get_app_ranking_in_range,
            commands::get_hourly_activity,
            commands::get_hourly_heartbeats,
            commands::has_heartbeat_in_range,
            commands::get_settings,
            commands::save_settings,
            commands::get_db_info,
            commands::get_accessibility_status,
            commands::open_accessibility_settings,
            commands::clear_data,
            commands::set_input_event_stream,
            commands::get_unmapped_keys,
            commands::clear_unmapped_keys,
            commands::export_data,
            commands::get_recent_apps,
            commands::get_app_icon,
            commands::clear_icon_cache,
            commands::list_all_bundle_ids,
            commands::check_update,
            commands::get_update_state,
            commands::install_pending_update,
            commands::get_app_version,
            ai::commands::query_ai_audit,
            ai::commands::export_ai_audit,
            ai::commands::clear_ai_audit,
            ai::commands::get_ai_config,
            ai::commands::save_ai_config,
            ai::commands::set_ai_api_key,
            ai::commands::get_ai_features,
            ai::commands::test_ai_connection,
            ai::commands::call_ai,
            app_classify::commands::classify_apps,
            app_classify::commands::get_classify_status,
            app_classify::commands::undo_classify_batch,
            app_classify::commands::list_classified_apps,
            app_classify::commands::set_app_category,
            app_classify::commands::reset_app_category,
            app_classify::commands::get_category_breakdown,
            app_classify::commands::list_categories,
            app_classify::commands::create_category,
            app_classify::commands::update_category,
            app_classify::commands::set_category_archived,
            app_classify::commands::get_category_delete_impact,
            app_classify::commands::delete_category,
            app_classify::commands::reorder_categories,
            report::commands::get_report_list,
            report::commands::get_report,
            report::commands::regenerate_report,
            report::annual_commands::annual_unlock_status,
            report::annual_commands::get_annual_report,
            report::annual_commands::seal_annual_report,
            #[cfg(debug_assertions)]
            report::annual_commands::dev_reset_annual_report,
            report::export::save_report_png,
        ])
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Regular);

            // Windows：关闭原生装饰，改用前端自绘 title bar；
            // 圆角交给 DWM（Win11 原生圆角，Win10 直角），阴影保持关闭
            #[cfg(target_os = "windows")]
            {
                use window_vibrancy::{apply_acrylic, apply_blur};
                use windows::Win32::Foundation::HWND;
                use windows::Win32::Graphics::Dwm::{
                    DwmSetWindowAttribute, DWMWA_BORDER_COLOR,
                    DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND,
                    DWMWCP_ROUND, DWM_WINDOW_CORNER_PREFERENCE,
                };

                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.set_decorations(false);

                    // 背景模糊：与窗口 focus 状态解耦，切走切回不会掉色。
                    //
                    // Win11 (build >= 22523) 上 apply_acrylic 走 DWMWA_SYSTEMBACKDROP_TYPE，
                    // DWM 在 GPU 上合成，拖动窗口无额外开销。
                    // Win10 上同一函数退化成 SetWindowCompositionAttribute 的
                    // ACCENT_ENABLE_ACRYLICBLURBEHIND —— 每帧对整个窗口重新采样桌面，
                    // 拖动窗口时缓存全失效，整窗变成慢动作。
                    // 所以老系统改用 ACCENT_ENABLE_BLURBEHIND（没有噪声层的磨砂），
                    // 视觉差异被 sidebar 的 0.8 染色盖住，拖拽恢复流畅。
                    if platform::windows_build_number() >= 22523 {
                        let _ = apply_acrylic(&window, None);
                    } else {
                        let _ = apply_blur(&window, None);
                    }

                    // vibrancy 之后再关阴影
                    let _ = window.set_shadow(false);

                    if let Ok(hwnd) = window.hwnd() {
                        let hwnd = HWND(hwnd.0 as *mut _);
                        unsafe {
                            // 消掉 1~2px 的深色 hint 边
                            let border_color: u32 = 0xFFFFFFFE; // DWMWA_COLOR_NONE
                            let _ = DwmSetWindowAttribute(
                                hwnd,
                                DWMWA_BORDER_COLOR,
                                &border_color as *const _ as *const _,
                                std::mem::size_of::<u32>() as u32,
                            );

                            // 圆角跟随系统：Win11（build >= 22000）用 DWM 原生圆角；
                            // Win10 不支持该属性（最低 build 22000），显式保持直角。
                            // 旧代码为消 halo 一刀切 DONOTROUND，导致 Win11 也是直角（issue #3）。
                            let corner: DWM_WINDOW_CORNER_PREFERENCE =
                                if platform::windows_build_number() >= 22000 {
                                    DWMWCP_ROUND
                                } else {
                                    DWMWCP_DONOTROUND
                                };
                            let _ = DwmSetWindowAttribute(
                                hwnd,
                                DWMWA_WINDOW_CORNER_PREFERENCE,
                                &corner as *const _ as *const _,
                                std::mem::size_of::<DWM_WINDOW_CORNER_PREFERENCE>() as u32,
                            );
                        }
                    }
                }
            }

            // titlebar 保持系统默认高度（~28pt）并透明化，红绿灯回到系统标准位置，
            // 跨 Mac / 跨 macOS 版本一致，不再手动 setFrameOrigin。
            #[cfg(target_os = "macos")]
            {
                if let Some(window) = app.get_webview_window("main") {
                    use cocoa::base::{id, YES};
                    use objc::{msg_send, sel, sel_impl};
                    use window_vibrancy::{apply_vibrancy, NSVisualEffectMaterial};

                    // Sidebar 材质：系统 App 侧栏专用，比 HudWindow 淡、比 Menu 厚
                    let _ = apply_vibrancy(
                        &window,
                        NSVisualEffectMaterial::Sidebar,
                        None,
                        None,
                    );

                    unsafe {
                        let ns_window = window.ns_window().unwrap() as id;

                        // 标题栏透明，让内容延伸到标题栏区域
                        let _: () = msg_send![ns_window, setTitlebarAppearsTransparent: YES];

                        // 去掉 titlebar 分隔线，红绿灯位置由系统决定
                        platform::configure_titlebar(ns_window);
                    }
                }
            }

            #[cfg(debug_assertions)]
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.set_title("Snoop (Dev)");
            }

            let app_data_dir = app.path().app_data_dir().expect("无法获取应用数据目录");
            std::fs::create_dir_all(&app_data_dir).expect("无法创建应用数据目录");

            let db_path = app_data_dir.join("snoop.db");
            let config_path = app_data_dir.join("settings.json");
            let icon_cache_dir = app_data_dir.join("icon_cache");
            println!("运行身份 identifier: {}", app.config().identifier);
            println!("数据库路径: {:?}", db_path);

            let settings = settings::SettingsState::load(config_path);

            let database = db::Database::new(db_path.clone()).expect("无法创建数据库连接");
            database.init_schema().expect("无法初始化数据库表结构");
            println!("✓ 数据库初始化成功");

            // 活动追踪（5秒桶 + 实时键鼠 + 前台应用）不在 setup 里同步启动，
            // 而是推迟到应用 ready（RunEvent::Ready）后再起线程，见 start_deferred_tracking：
            // rdev 监听 / NSWorkspace 观察者 / SQLite 连接三组线程若在 setup 期间与
            // 主线程并发启动，会在 macOS 上争抢 objc 运行时的首次类实现导致崩溃。

            let icon_cache = icon_cache::IconCache::new(icon_cache_dir);

            let classify_db_path = db_path.clone();
            app.manage(commands::DbPath(db_path));
            app.manage(settings);
            app.manage(icon_cache);
            app.manage(updater::UpdaterState::new());

            // AI 子系统状态：配置 / Key / 代号映射。以 Arc 托管，供异步命令跨 await 持有。
            let ai_state = ai::AiState::load(
                app_data_dir.join("ai_config.json"),
                app_data_dir.join("ai_key.dat"),
                app_data_dir.join("ai_code_map.json"),
            );
            let ai_state = std::sync::Arc::new(ai_state);
            app.manage(ai_state.clone());

            // 后台轮询触发 AI 应用分类（攒批 / 24h 过期；手动「立即分类」走前端命令）。
            {
                // 启动即算一次待分类计数，此后后台轮询只读内存计数，
                // 达标（队列≥8 / >24h）才真正查库分类。
                app_classify::engine::refresh_pending(&classify_db_path);
                // 报告叙事把分类 id 翻成中文名时手边没有连接，靠这份全局快照。
                if let Ok(conn) = crate::db::open_connection(&classify_db_path) {
                    app_classify::catalog::prime(&conn);
                }

                let bg_ai = ai_state.clone();
                let bg_db = classify_db_path.clone();
                tauri::async_runtime::spawn(async move {
                    loop {
                        tokio::time::sleep(Duration::from_secs(10 * 60)).await;
                        let _ = app_classify::engine::poll_once(
                            &bg_ai.config,
                            &bg_ai.code_map,
                            &bg_db,
                        )
                        .await;
                    }
                });
            }

            // 启动时补齐最近一个完整周期的三种报：昨天的日报、上一周的周报、上一个月的月报。
            // 三者在同一个任务里**顺序**执行（记录太少 / 无记录会跳过，见
            // report::maybe_generate_on_startup）—— 首次升级启动时三份都缺，
            // 并发会同时打三个 AI 请求。
            {
                let report_ai = ai_state.clone();
                let report_db = classify_db_path.clone();
                tauri::async_runtime::spawn(async move {
                    report::maybe_generate_on_startup(&report_ai.config, &report_ai.code_map, &report_db).await;
                });
            }

            // Windows release 自启自愈:若注册表里已有自启项,用当前 exe 路径覆盖一次。
            // 用途是修 dev 期开过自启、后来装了正式版的老用户 —— 注册表里那条 Run 项
            // 可能还指向 target\debug\snoop.exe,开机时会拉起一个带控制台的旧 debug 进程
            // (加载 devUrl 显示「未连接」),黑窗一闪就没了。debug 不做,免得开发时反向覆盖。
            #[cfg(all(target_os = "windows", not(debug_assertions)))]
            {
                use tauri_plugin_autostart::ManagerExt;
                let autostart = app.autolaunch();
                if let Ok(true) = autostart.is_enabled() {
                    if let Err(e) = autostart.enable() {
                        eprintln!("[autostart] 自愈失败: {e}");
                    }
                }
            }

            // macOS 应用菜单：仅 App / 窗口 / 帮助 三块，去掉 File/Edit/View
            #[cfg(target_os = "macos")]
            {
                use tauri::menu::{AboutMetadataBuilder, SubmenuBuilder};

                // 关于面板用打包进 app 的 Snoop 猫图标；dev 环境系统里没有
                // .app bundle，从系统提取会退化成 macOS 空白文件图标。
                let about_icon = tauri::image::Image::from_bytes(include_bytes!(
                    "../icons/128x128@2x.png"
                ))
                .ok();

                let about_meta = AboutMetadataBuilder::new()
                    .name(Some("Snoop"))
                    .version(Some(env!("CARGO_PKG_VERSION")))
                    .website(Some(REPO_URL))
                    .website_label(Some("GitHub"))
                    .icon(about_icon)
                    .build();

                let settings_item = MenuItemBuilder::with_id("menu:open-settings", "设置…")
                    .accelerator("Cmd+,")
                    .build(app)?;
                let check_update_item =
                    MenuItemBuilder::with_id("menu:check-update", "检查更新…").build(app)?;

                let app_submenu = SubmenuBuilder::new(app, "Snoop")
                    .about(Some(about_meta))
                    .separator()
                    .item(&settings_item)
                    .item(&check_update_item)
                    .separator()
                    .services()
                    .separator()
                    .hide()
                    .hide_others()
                    .show_all()
                    .separator()
                    .quit()
                    .build()?;

                // 编辑菜单：撤销/重做/剪切/复制/粘贴/全选。macOS 的 ⌘X/⌘C/⌘V/⌘A/⌘Z
                // 是绑定到菜单栏 Edit 菜单里的标准 responder 动作（cut:/copy:/paste:/…）生效的；
                // 没有这个菜单，WKWebView 输入框里这些快捷键就没有接收者，按了没反应
                // （Windows 不依赖菜单，所以只有 macOS 有这个问题）。
                let edit_submenu = SubmenuBuilder::new(app, "编辑")
                    .undo()
                    .redo()
                    .separator()
                    .cut()
                    .copy()
                    .paste()
                    .select_all()
                    .build()?;

                let window_submenu = SubmenuBuilder::new(app, "窗口")
                    .minimize()
                    .maximize()
                    .separator()
                    .close_window()
                    .build()?;

                let github_item = MenuItemBuilder::with_id("menu:open-repo", "Snoop 开源仓库")
                    .build(app)?;
                let help_submenu = SubmenuBuilder::new(app, "帮助").item(&github_item).build()?;

                let app_menu = MenuBuilder::new(app)
                    .item(&app_submenu)
                    .item(&edit_submenu)
                    .item(&window_submenu)
                    .item(&help_submenu)
                    .build()?;

                app.set_menu(app_menu)?;

                let menu_app_handle = app.handle().clone();
                app.on_menu_event(move |_app, event| match event.id().as_ref() {
                    "menu:open-settings" => {
                        if let Some(window) = menu_app_handle.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                        let _ = menu_app_handle.emit("menu-navigate", "settings");
                    }
                    "menu:check-update" => {
                        if let Some(window) = menu_app_handle.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                        let _ = menu_app_handle.emit("menu-navigate", "settings");
                    }
                    "menu:open-repo" => {
                        use tauri_plugin_opener::OpenerExt;
                        let _ = menu_app_handle.opener().open_url(REPO_URL, None::<&str>);
                    }
                    _ => {}
                });
            }

            // 创建托盘菜单（初始无更新项，收到 updater://ready 事件后动态重建）
            let show = MenuItemBuilder::with_id("show", "打开 Snoop").build(app)?;
            let quit = MenuItemBuilder::with_id("quit", "退出").build(app)?;
            let menu = MenuBuilder::new(app).item(&show).item(&quit).build()?;

            let handle = app.handle().clone();
            let menu_handle = app.handle().clone();

            #[cfg(debug_assertions)]
            let tray_icon = tauri::image::Image::from_bytes(include_bytes!(
                "../icons/tray-dev.png"
            ))?;
            #[cfg(all(not(debug_assertions), target_os = "windows"))]
            let tray_icon = tauri::image::Image::from_bytes(include_bytes!(
                "../icons/tray-icon-windows.png"
            ))?;
            #[cfg(all(not(debug_assertions), not(target_os = "windows")))]
            let tray_icon = tauri::image::Image::from_bytes(include_bytes!(
                "../icons/tray-icon.png"
            ))?;

            #[cfg(debug_assertions)]
            let tray_tooltip = "Snoop (Dev)";
            #[cfg(not(debug_assertions))]
            let tray_tooltip = "Snoop";

            let tray_builder = TrayIconBuilder::with_id("main-tray").icon(tray_icon);
            #[cfg(not(target_os = "windows"))]
            let tray_builder = tray_builder.icon_as_template(true);
            tray_builder
                .tooltip(tray_tooltip)
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(move |app, event| {
                    match event.id().as_ref() {
                        "show" => {
                            if let Some(window) = app.get_webview_window("main") {
                                let _ = window.show();
                                let _ = window.set_focus();
                            }
                        }
                        "quit" => {
                            menu_handle.exit(0);
                        }
                        "install-update" => {
                            // Windows: 静默重启装 pending;macOS: 走 openUrl 打开雨云 dmg 页面
                            #[cfg(target_os = "windows")]
                            if let Err(e) = updater::run_pending_installer(app) {
                                eprintln!("[updater] 手动触发安装失败: {e}");
                            }
                            #[cfg(target_os = "macos")]
                            if let Err(e) = updater::open_manual_download(app) {
                                eprintln!("[updater] 打开下载页失败: {e}");
                            }
                        }
                        _ => {}
                    }
                })
                .on_tray_icon_event(move |_tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        toggle_main_window(&handle);
                    }
                })
                .build(app)?;

            // 监听「已就绪」事件：重建托盘菜单,插入更新入口置顶项
            // Windows 文案「点击重启安装」;macOS 文案「点击打开下载页」
            let ready_handle = app.handle().clone();
            app.listen("updater://ready", move |_ev| {
                let Some(tray) = ready_handle.tray_by_id("main-tray") else { return };
                #[cfg(target_os = "windows")]
                let update_label = "有新版本待安装 · 点击重启安装";
                #[cfg(target_os = "macos")]
                let update_label = "有新版本可下载 · 点击打开下载页";
                #[cfg(not(any(target_os = "windows", target_os = "macos")))]
                let update_label = "有新版本可下载";
                let install = match MenuItemBuilder::with_id("install-update", update_label).build(&ready_handle) {
                    Ok(m) => m,
                    Err(_) => return,
                };
                let show = match MenuItemBuilder::with_id("show", "打开 Snoop").build(&ready_handle) {
                    Ok(m) => m,
                    Err(_) => return,
                };
                let quit = match MenuItemBuilder::with_id("quit", "退出").build(&ready_handle) {
                    Ok(m) => m,
                    Err(_) => return,
                };
                let Ok(menu) = MenuBuilder::new(&ready_handle)
                    .item(&install)
                    .separator()
                    .item(&show)
                    .item(&quit)
                    .build()
                else { return };
                let _ = tray.set_menu(Some(menu));
            });

            // 应用启动 3 秒后触发后台静默检查更新,失败静默吞掉。
            // 3 秒延迟让主界面先渲染完,再走网络请求不抢资源。
            let update_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(3)).await;
                updater::check_and_download(update_handle).await;
            });

            // 主窗口显示策略：
            // - 正常启动 → 显式 show（配置里 visible:false 是为了避免白屏，这里补一次真正的 show）
            // - 开机自启（命令行带 --autostart）→ 保持隐藏，只在托盘常驻，静默采集
            if let Some(window) = app.get_webview_window("main") {
                if launched_via_autostart {
                    #[cfg(target_os = "windows")]
                    let _ = window.set_skip_taskbar(true);
                    let _ = window.hide();
                } else {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }

            Ok(())
        })
        .on_page_load(|webview, payload| {
            if webview.label() == "main" && payload.event() == tauri::webview::PageLoadEvent::Started {
                // 重载 WebView 时，旧页面的清理 IPC 可能没有发出。
                activity_tracker::set_input_event_stream(false);
            }
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    let close_to_tray = window
                        .app_handle()
                        .try_state::<settings::SettingsState>()
                        .map(|s| s.close_to_tray.load(std::sync::atomic::Ordering::Relaxed))
                        .unwrap_or(true);
                    if close_to_tray {
                        #[cfg(target_os = "windows")]
                        let _ = window.set_skip_taskbar(true);
                        let _ = window.hide();
                        api.prevent_close();
                    }
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| match event {
            RunEvent::Ready => {
                start_deferred_tracking(app_handle);
            }
            RunEvent::ExitRequested { api, code, .. } => {
                if code.is_none() {
                    api.prevent_exit();
                }
            }
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { has_visible_windows, .. } => {
                if !has_visible_windows {
                    if let Some(window) = app_handle.get_webview_window("main") {
                        let _ = window.show();
                        let _ = window.set_focus();
                    }
                }
            }
            _ => {}
        });
}

/// 应用 ready 后启动活动追踪线程。
///
/// 不在 setup 里同步 spawn 的原因（macOS 启动崩溃修复）：setup 阶段主线程正在跑
/// `applicationDidFinishLaunching`，此时 rdev 监听（触发 TCC 辅助功能授权）、
/// NSWorkspace 观察者、SQLite 建连接三组线程若并发启动，会与主线程争抢 objc
/// 运行时的首次类实现，把只读的 `__AUTH_CONST` 段页保护踩坏 → EXC_BAD_ACCESS。
/// 推迟到 RunEvent::Ready 之后，此时应用已启动完成，竞态窗口消失。
fn start_deferred_tracking(app: &tauri::AppHandle) {
    let db_path = match app.try_state::<commands::DbPath>() {
        Some(p) => p.0.clone(),
        None => {
            eprintln!("⚠️ 未找到 DbPath，跳过活动追踪启动");
            return;
        }
    };
    let (paused, ignore_list) = match app.try_state::<settings::SettingsState>() {
        Some(s) => (s.paused.clone(), s.ignore_list.clone()),
        None => {
            eprintln!("⚠️ 未找到 SettingsState，跳过活动追踪启动");
            return;
        }
    };
    activity_tracker::start_activity_tracking(db_path, app.clone(), paused, ignore_list);
}

fn toggle_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        match window.is_visible() {
            Ok(true) => {
                #[cfg(target_os = "windows")]
                {
                    let _ = window.set_skip_taskbar(true);
                }
                let _ = window.hide();
            }
            _ => {
                #[cfg(target_os = "windows")]
                {
                    let _ = window.set_skip_taskbar(false);
                }
                let _ = window.show();
                let _ = window.set_focus();
            }
        }
    }
}
