use tauri::{
    menu::{MenuBuilder, MenuItemBuilder},
    tray::TrayIconBuilder,
    Listener, Manager, RunEvent, WindowEvent,
};
#[cfg(target_os = "macos")]
use tauri::Emitter;
use std::time::Duration;
use main_window::Action as WindowAction;

#[cfg(target_os = "macos")]
const REPO_URL: &str = "https://github.com/Nerakolox/Snoop";

fn ui_text(payload: &str, [zh, en, ja, ko]: [&'static str; 4]) -> &'static str {
    match payload {
        r#""en-US""# => en,
        r#""ja-JP""# => ja,
        r#""ko-KR""# => ko,
        _ => zh,
    }
}

// 日期由前端统一判断。Windows 正式版沿用彩色猫，开发版和其他平台用单色剪影。
fn tray_image(payload: &str) -> tauri::Result<tauri::image::Image<'static>> {
    #[cfg(all(windows, not(debug_assertions)))]
    let [default, snow, year, home]: [&[u8]; 4] = [
        include_bytes!("../icons/tray-icon-windows.png"),
        include_bytes!("../icons/tray-snow-windows.png"),
        include_bytes!("../icons/tray-year-windows.png"),
        include_bytes!("../icons/tray-home-windows.png"),
    ];
    #[cfg(any(not(windows), debug_assertions))]
    let [default, snow, year, home]: [&[u8]; 4] = [
        #[cfg(debug_assertions)]
        include_bytes!("../icons/tray-dev.png"),
        #[cfg(not(debug_assertions))]
        include_bytes!("../icons/tray-icon.png"),
        include_bytes!("../icons/tray-snow.png"),
        include_bytes!("../icons/tray-year.png"),
        include_bytes!("../icons/tray-home.png"),
    ];
    tauri::image::Image::from_bytes(match payload {
        r#""snow""# => snow,
        r#""year""# => year,
        r#""home""# => home,
        _ => default,
    })
}

mod activity_tracker;
#[cfg(windows)]
mod admin_autostart;
mod ai;
mod app_classify;
mod app_identity;
mod app_identity_sql;
mod browser_bridge;
mod browser_fusion;
mod browser_host_reg;
mod browser_sync;
mod commands;
mod db;
mod db_export;
mod db_import;
mod mcp;
mod http_client;
mod key_code;
mod main_window;
mod platform;
mod range_summary;
mod report;
mod settings;
mod startup;
mod time;
mod icon_cache;
mod updater;
#[cfg(target_os = "windows")]
mod raw_input_windows;
#[cfg(any(target_os = "macos", test))]
mod input_macos;
mod input_permission;
mod input_status;
#[cfg(any(windows, target_os = "macos", test))]
mod input_supervisor;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(windows)]
    if let Some(code) = admin_autostart::helper_exit_code() {
        std::process::exit(code);
    }

    #[cfg(windows)]
    if let Some(code) = browser_host_reg::helper_exit_code() {
        std::process::exit(code);
    }

    #[cfg(windows)]
    admin_autostart::wait_for_previous_instance();

    let launched_via_autostart = std::env::args_os().any(|a| a == "--autostart");
    let context = tauri::generate_context!();

    #[cfg(windows)]
    if admin_autostart::try_activate_running_instance(
        &context.config().identifier,
        launched_via_autostart,
    ) {
        return;
    }

    #[cfg(target_os = "windows")]
    if updater::try_install_pending_on_startup(&context.config().identifier, launched_via_autostart) {
        return;
    }

    #[cfg(all(windows, not(debug_assertions)))]
    if admin_autostart::auto_elevate_if_needed(launched_via_autostart) {
        return;
    }

    let builder = tauri::Builder::default()
        .manage(startup::Startup::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            main_window::update(app, WindowAction::Show);
        }));

    #[cfg(not(debug_assertions))]
    let builder = builder.plugin(tauri_plugin_autostart::init(
        tauri_plugin_autostart::MacosLauncher::LaunchAgent,
        Some(vec!["--autostart"]),
    ));

    builder
        .invoke_handler(tauri::generate_handler![
            startup::database_startup,
            browser_sync::browser_sync_status,
            browser_sync::browser_sync_decide,
            browser_sync::browser_sync_clear,
            browser_sync::browser_sync_revoke,
            browser_sync::browser_sync_update_source,
            browser_sync::browser_sync_set_ignored_domains,
            browser_sync::browser_sync_clear_range,
            browser_sync::browser_sync_export,
            browser_sync::browser_site_icons,
            browser_fusion::browser_fusion_availability,
            browser_fusion::browser_fusion_summary,
            browser_fusion::browser_fusion_visits,
            browser_fusion::browser_fusion_timeline,
            browser_fusion::get_report_websites,
            #[cfg(windows)]
            admin_autostart::windows_autostart,
            #[cfg(windows)]
            admin_autostart::windows_relaunch,
            commands::get_buckets,
            commands::get_key_details,
            commands::get_today_key_total,
            commands::get_app_ranking,
            commands::get_buckets_in_range,
            range_summary::get_range_summary,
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
            commands::open_input_permission_settings,
            mcp::mcp_status,
            mcp::mcp_change,
            mcp::mcp_clear_audit,
            commands::clear_data,
            commands::set_input_event_stream,
            commands::get_unmapped_keys,
            commands::clear_unmapped_keys,
            commands::export_data,
            db_export::export_database,
            db_import::inspect_database,
            db_import::tai::inspect_tai_database,
            db_import::tai::merge_tai_database,
            db_import::merge_database,
            db_import::stage_database_import,
            commands::get_recent_apps,
            commands::get_app_icon,
            commands::clear_icon_cache,
            commands::list_all_bundle_ids,
            commands::check_update,
            commands::get_update_state,
            #[cfg(any(windows, target_os = "macos"))]
            updater::notification::preview_update_notification,
            commands::install_pending_update,
            commands::get_app_version,
            ai::commands::query_ai_audit,
            ai::commands::get_ai_audit_request,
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
            report::commands::interpret_report,
            report::commands::regenerate_report,
            report::annual_commands::get_annual_report,
            report::annual_commands::seal_annual_report,
            #[cfg(dev)]
            report::annual_commands::dev_preview_annual_report,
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
                    main_window::watch_minimize(&window);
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

            let config_path = app_data_dir.join("settings.json");
            let icon_cache_dir = app_data_dir.join("icon_cache");
            println!("运行身份 identifier: {}", app.config().identifier);

            let settings = settings::SettingsState::load(config_path);

            let icon_cache = icon_cache::IconCache::new(icon_cache_dir);

            app.manage(mcp::Mcp::load(app_data_dir.clone(), settings.ignore_list.clone()));
            app.manage(settings);
            app.manage(icon_cache);
            app.manage(updater::UpdaterState::new());

            // AI 子系统状态：配置 / Key / 代号映射。以 Arc 托管，供异步命令跨 await 持有。
            let ai_state = ai::AiState::load(
                app_data_dir.join("ai_config.json"),
                app_data_dir.join("ai_key.dat"),
                app_data_dir.join("ai_code_map.json"),
            );
            app.manage(std::sync::Arc::new(ai_state));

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

                app.listen("ui-locale", move |event| {
                    let label = |items| ui_text(event.payload(), items);
                    let _ = settings_item.set_text(label(["设置…", "Settings…", "設定…", "설정…"]));
                    let _ = check_update_item.set_text(label([
                        "检查更新…", "Check for Updates…", "更新を確認…", "업데이트 확인…",
                    ]));
                    let _ = github_item.set_text(label([
                        "Snoop 开源仓库", "Snoop on GitHub", "Snoop の GitHub", "Snoop GitHub 저장소",
                    ]));
                    let _ = edit_submenu.set_text(label(["编辑", "Edit", "編集", "편집"]));
                    let _ = window_submenu.set_text(label(["窗口", "Window", "ウインドウ", "윈도우"]));
                    let _ = help_submenu.set_text(label(["帮助", "Help", "ヘルプ", "도움말"]));
                });

                app.on_menu_event(|app, event| match event.id().as_ref() {
                    "menu:open-settings" | "menu:check-update" => {
                        main_window::update(app, WindowAction::Show);
                        let _ = app.emit("menu-navigate", "settings");
                    }
                    "menu:open-repo" => {
                        use tauri_plugin_opener::OpenerExt;
                        let _ = app.opener().open_url(REPO_URL, None::<&str>);
                    }
                    _ => {}
                });
            }

            // 保留菜单项句柄，更新就绪和语言切换无论先后都用同一组菜单项。
            let show = MenuItemBuilder::with_id("show", "打开 Snoop").build(app)?;
            let quit = MenuItemBuilder::with_id("quit", "退出").build(app)?;
            let menu = MenuBuilder::new(app).item(&show).item(&quit).build()?;

            #[cfg(debug_assertions)]
            let tray_tooltip = "Snoop (Dev)";
            #[cfg(not(debug_assertions))]
            let tray_tooltip = "Snoop";

            let tray_builder = TrayIconBuilder::with_id("main-tray").icon(tray_image("null")?);
            #[cfg(not(target_os = "windows"))]
            let tray_builder = tray_builder.icon_as_template(true);
            let tray = tray_builder
                .tooltip(tray_tooltip)
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| {
                    match event.id().as_ref() {
                        "show" => main_window::update(app, WindowAction::Show),
                        "quit" => app.exit(0),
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
                .on_tray_icon_event(main_window::tray_handler())
                .build(app)?;

            app.listen("ui-holiday", move |event| {
                if let Err(err) = tray_image(event.payload())
                    .and_then(|icon| tray.set_icon_with_as_template(Some(icon), true))
                {
                    eprintln!("[tray] 切换节日图标失败: {err}");
                }
            });

            #[cfg(target_os = "windows")]
            let update = [
                "有新版本待安装 · 点击重启安装", "Restart to install update",
                "再起動して更新をインストール", "다시 시작하여 업데이트 설치",
            ];
            #[cfg(target_os = "macos")]
            let update = [
                "有新版本可下载 · 点击打开下载页", "Download update…",
                "更新をダウンロード…", "업데이트 다운로드…",
            ];
            #[cfg(not(any(target_os = "windows", target_os = "macos")))]
            let update = ["有新版本可下载", "Update available", "更新があります", "업데이트 가능"];
            let install = MenuItemBuilder::with_id("install-update", update[0]).build(app)?;
            let install_label = install.clone();
            #[cfg(any(windows, target_os = "macos"))]
            let handle = app.handle().clone();
            app.listen("ui-locale", move |event| {
                let label = |items| ui_text(event.payload(), items);
                #[cfg(any(windows, target_os = "macos"))]
                handle.state::<updater::UpdaterState>().set_locale(event.payload());
                let _ = show.set_text(label(["打开 Snoop", "Open Snoop", "Snoop を開く", "Snoop 열기"]));
                let _ = quit.set_text(label(["退出", "Quit", "終了", "종료"]));
                let _ = install_label.set_text(label(update));
            });
            let separator = tauri::menu::PredefinedMenuItem::separator(app)?;
            app.listen("updater://ready", move |_| {
                if menu.get("install-update").is_none() {
                    let _ = menu.prepend_items(&[&install, &separator]);
                }
            });

            // 应用启动 3 秒后触发后台静默检查更新,失败静默吞掉。
            // 3 秒延迟让主界面先渲染完,再走网络请求不抢资源。
            #[cfg(not(target_os = "linux"))]
            let update_handle = app.handle().clone();
            #[cfg(not(target_os = "linux"))]
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(3)).await;
                updater::check_and_download(update_handle).await;
            });

            #[cfg(windows)]
            admin_autostart::start_activation_listener(app.handle());

            // 开机自启只在托盘常驻，正常启动显示主窗口。
            let action = if launched_via_autostart {
                WindowAction::StartHidden
            } else {
                WindowAction::Show
            };
            main_window::update(app.handle(), action);

            Ok(())
        })
        .on_page_load(|webview, payload| {
            if webview.label() == "main" && payload.event() == tauri::webview::PageLoadEvent::Started {
                // 重载 WebView 时，旧页面的清理 IPC 可能没有发出。
                activity_tracker::set_input_event_stream(false);
            }
            // 自启时窗口先隐藏，随后加载页面可能唤醒 WebView2。
            #[cfg(windows)]
            if webview.label() == "main" && payload.event() == tauri::webview::PageLoadEvent::Finished {
                main_window::page_loaded(webview);
            }
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    if window.state::<startup::Startup>().migrating() {
                        api.prevent_close();
                        return;
                    }
                    let close_to_tray = window
                        .app_handle()
                        .try_state::<settings::SettingsState>()
                        .map(|s| s.close_to_tray.load(std::sync::atomic::Ordering::Relaxed))
                        .unwrap_or(true);
                    // 只有缩到托盘才拦截关闭。直接退出时，让最后一个窗口销毁后正常结束进程。
                    if close_to_tray {
                        api.prevent_close();
                        main_window::update(window.app_handle(), WindowAction::Hide);
                    }
                }
            }
        })
        .build(context)
        .expect("error while building tauri application")
        .run(|app_handle, event| match event {
            RunEvent::Ready => {
                startup::start(app_handle.clone());
            }
            RunEvent::Exit => {
                #[cfg(any(windows, target_os = "macos"))]
                input_supervisor::stop();
                app_handle.state::<std::sync::Arc<mcp::Mcp>>().shutdown();
            }
            RunEvent::ExitRequested { api, .. } if app_handle.state::<startup::Startup>().migrating() => {
                api.prevent_exit();
            }
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { has_visible_windows: false, .. } => {
                main_window::update(app_handle, WindowAction::Show);
            }
            _ => {}
        });
}

/// 应用 ready 后启动活动追踪线程。
///
/// 不在 setup 里同步 spawn 的原因（macOS 启动崩溃修复）：setup 阶段主线程正在跑
/// `applicationDidFinishLaunching`，此时键鼠监听、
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
