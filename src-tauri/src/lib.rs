// NoteBoard — Rust 核心层
// 模块装配入口
// 分层见 docs/04-技术架构设计.md §1.1

pub mod app_dirs;
pub mod dto;
pub mod state;
pub mod path;
pub mod fsio;
pub mod registry;
pub mod window;
pub mod settings;
pub mod session;
pub mod sysfont;
pub mod font_pack;
// 画板手写字体包（小赖），按需下载以控制安装包体积。
pub mod board_font_pack;
// 可独立更新的官方查看器与工作台插件。
pub mod plugins;
pub mod bootstrap;
pub mod updater;
// 发布渠道（GitHub / 腾讯云 CNB 镜像）
pub mod release_channel;
pub mod staging;
pub mod favorites;
pub mod perf;
pub mod mobile_bridge;
// 多端同步与备份（WebDAV / S3 / GitHub / Gitee / GitCode / GitLab）
pub mod sync;
// 文档历史记录（版本历史）
pub mod history;
// 系统剪贴板：图片位图与文件列表
pub mod clipboard;
// IPC 二进制正文解析（原始字节与 postMessage 回退的 JSON 数组）
pub mod ipc_body;
// 本地文件搜索（文件名与内容索引）
pub mod local_search;

use state::AppState;
use std::sync::Mutex;
// 仅桌面端在下方事件回调中通过 Manager 读取 app_handle
#[cfg(desktop)]
use tauri::Manager;

/// 应用入口（桌面端由 main.rs 调用；移动端由 mobile_entry_point 宏生成的原生入口调用）
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 移动端没有 main()：性能诊断原点在此初始化（桌面端已在 main 第一行初始化，避免覆盖进程起点）
    #[cfg(mobile)]
    perf::init();

    let context = tauri::generate_context!();
    // 安装器调用同一套原生恢复，不创建窗口，也不被运行中的单实例截走；未勾选安装后启动也能修复。
    #[cfg(windows)]
    if bootstrap::file_associations::is_installer_repair(std::env::args_os().skip(1)) {
        std::process::exit(bootstrap::file_associations::run_from_installer(context.config()));
    }
    #[cfg(windows)]
    let context = {
        let mut context = context;
        // 开发版与免安装版数据必须先于单实例插件与主 WebView 初始化，统一隔离原生和浏览器存储。
        if let Err(error) = app_dirs::init_windows_profile() {
            use windows::core::HSTRING;
            use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
            let message = HSTRING::from(format!(
                "无法使用 NoteBoard 数据目录。请确认该目录可写且没有其他程序的同名数据。\n\n{error}"
            ));
            // 发布版没有控制台，原生提示明确说明原因；此时不启动任何读写安装版数据的后台任务。
            unsafe { MessageBoxW(None, &message, &HSTRING::from("NoteBoard"), MB_OK | MB_ICONERROR); }
            return;
        }
        if let Some(root) = app_dirs::portable_data_root() {
            let identifier = app_dirs::portable_identifier(&context.config().identifier, root);
            context.config_mut().identifier = identifier;
        }
        // 主窗口由 Tauri 根据配置自动创建，必须提前设置呈现参数，on_webview_ready 时已无法改变浏览器环境。
        // 后续新建窗口复用同一组参数，避免同一应用的窗口使用不同的呈现策略。
        for window_config in &mut context.config_mut().app.windows {
            window_config.additional_browser_args =
                Some(window::render_recovery::WINDOWS_BROWSER_ARGS.to_string());
            // localStorage / IndexedDB / 浏览器缓存随开发版或免安装版数据隔离，所有窗口共用同一资料目录。
            if let Some(root) = app_dirs::isolated_data_root() {
                window_config.data_directory = Some(root.join("webview"));
            }
        }
        context
    };

    let builder = tauri::Builder::default();
    // Finder 冷启动的 Opened 先于 Ready 时只缓存文件，避免误判无窗口而额外建窗。
    #[cfg(target_os = "macos")]
    let mut startup_file_opens = bootstrap::startup_file_opens::StartupFileOpens::default();

    // 🔴 single-instance 必须第一个注册（仅桌面端；Android 由系统保证单 Activity）
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
        bootstrap::single_instance::handle_second_instance(app, argv);
    }));

    let builder = builder
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_os::init());

    // 窗口尺寸/位置记忆仅桌面端有意义
    // 不记忆窗口装饰：装饰由各平台配置决定，避免旧版本保存的系统标题栏状态被恢复
    // 不记忆可见性：窗口统一在前端壳就绪后由 window_shell_ready 显示，避免插件提前显示出白屏
    #[cfg(desktop)]
    let builder = {
        let window_state = tauri_plugin_window_state::Builder::new()
            .with_state_flags(
                tauri_plugin_window_state::StateFlags::all()
                    & !tauri_plugin_window_state::StateFlags::DECORATIONS
                    & !tauri_plugin_window_state::StateFlags::VISIBLE,
            );
        // 开发版与免安装版将窗口状态写入各自的数据目录，与设置和草稿归属一致。
        let window_state = if let Some(root) = app_dirs::isolated_data_root() {
            window_state.with_filename(root.join("window-state.json").to_string_lossy().into_owned())
        } else {
            window_state
        };
        builder.plugin(window_state.build())
    };

    // WebView2 GPU/渲染进程异常后的画面自愈（逻辑仅 Windows 生效，其他平台为空插件）
    let builder = builder.plugin(window::render_recovery::plugin());

    // 系统拖放落点在 Rust 同步登记，前端异步补充标签顺序。
    // 极窄模式自动贴边：各窗口独立的贴边状态
    #[cfg(desktop)]
    let builder = builder.manage(window::edge_dock::EdgeDockRegistry::default());

    #[cfg(desktop)]
    let builder = builder.manage(window::tab_drag::TabDragState::default())
        .plugin(window::tab_drag::plugin());

    // 全局唤起窗口快捷键（仅桌面端；具体按键由设置决定，启动时在 bootstrap 中注册）
    #[cfg(desktop)]
    let builder = builder.plugin(window::global_shortcut::plugin());

    #[cfg(desktop)]
    let builder = builder.manage(updater::desktop::DesktopUpdateState::default());

    // Android 原生桥接（所有文件访问权限、外部文件收件、系统分享）
    #[cfg(target_os = "android")]
    let builder = builder.plugin(mobile_bridge::plugin());

    // macOS 页面进程被系统回收后默认停在白屏，交给渲染自愈模块重载
    #[cfg(target_os = "macos")]
    let builder = builder
        .on_web_content_process_terminate(window::render_recovery::on_web_content_process_terminate);

    builder
        .manage(Mutex::new(AppState::default()))
        .setup(|app| {
            // 🔴 诊断 span：setup 钩子的真实执行区间（不含 WebView 创建提前量）
            perf::mark("setup_start");
            let result = bootstrap::setup(app);
            perf::mark("setup_end");
            result?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            #[cfg(target_os = "linux")]
            window::path_dialog::open_linux_path_dialog,
            // window（S04 打开队列 + 迁移协议）
            window::commands::window_listeners_ready,
            window::commands::window_shell_ready,
            window::commands::get_restart_window_snapshot,
            window::commands::ack_restart_window_snapshot,
            window::commands::list_open_requests,
            window::commands::ack_open_request,
            window::commands::enqueue_open_requests,
            window::commands::create_window,
            window::commands::begin_document_transfer,
            window::commands::list_incoming_transfers,
            window::commands::take_transfer_payload,
            window::commands::prepare_transfer_complete,
            window::commands::abort_transfer,
            window::commands::query_transfer,
            window::commands::focus_window,
            window::commands::close_window,
            window::commands::set_show_window_shortcut,
            window::commands::set_traffic_lights_hidden,
            #[cfg(desktop)]
            window::tab_drag::start_tab_drag,
            #[cfg(desktop)]
            window::edge_dock::set_edge_dock,
            #[cfg(desktop)]
            window::edge_dock::begin_dock_drag,
            #[cfg(desktop)]
            window::edge_dock::end_dock_drag,
            #[cfg(desktop)]
            window::tab_drag::claim_tab_drop,
            window::print_pdf::print_window_to_pdf,
            // registry
            registry::commands::register_document,
            registry::commands::unregister_document,
            registry::commands::reconcile_documents,
            registry::commands::set_document_dirty,
            registry::commands::find_document_owner,
            registry::commands::list_open_documents,
            // fsio
            fsio::commands::read_document,
            // XMind 直接打开保留二进制正文，不能走普通文本解码。
            fsio::commands::read_xmind_file,
            fsio::commands::read_preview_file,
            fsio::commands::read_note_archive_file,
            fsio::commands::read_pdf_file_range,
            fsio::commands::probe_document,
            // 🔴 S07：统一文件准备（读盘前归属查询 + 在途去重 + blocking 读取）
            fsio::prepare::prepare_document,
            fsio::commands::write_document,
            fsio::commands::save_binary_file,
            fsio::commands::save_binary_file_raw,
            fsio::commands::read_dir,
            fsio::commands::create_file,
            fsio::commands::create_dir,
            fsio::commands::rename_path,
            fsio::commands::move_to_trash,
            fsio::commands::path_exists,
            fsio::commands::reveal_in_explorer,
            fsio::commands::open_with_default_app,
            // 系统剪贴板（图片位图 / 文件列表）
            clipboard::clipboard_write_image,
            clipboard::clipboard_write_image_file,
            clipboard::clipboard_write_files,
            // settings
            settings::commands::load_settings,
            settings::appearance::system_accent,
            settings::appearance::download_wallpaper,
            settings::appearance::save_wallpaper,
            settings::appearance::read_wallpaper,
            settings::appearance::remove_wallpaper,
            settings::commands::save_settings,
            // staging
            staging::commands::get_default_staging_directory,
            staging::commands::ensure_staging_directory,
            staging::commands::open_staging_directory,
            staging::commands::stash_documents,
            staging::commands::delete_staged_file,
            // session
            session::commands::load_session,
            session::commands::save_session,
            session::commands::clear_session,
            session::commands::list_recent,
            session::commands::push_recent,
            session::commands::write_draft,
            session::commands::delete_draft,
            session::commands::list_drafts,
            // favorites
            favorites::commands::load_favorites,
            favorites::commands::save_favorites,
            // sysfont
            sysfont::commands::list_system_fonts,
            // 应用内字体资源包
            font_pack::get_font_pack_status,
            font_pack::refresh_font_pack_status,
            font_pack::download_font_pack,
            font_pack::import_font_pack,
            font_pack::remove_font_pack,
            board_font_pack::get_board_font_pack_status,
            board_font_pack::download_board_font_pack,
            board_font_pack::remove_board_font_pack,
            plugins::plugin_command,
            // updater
            updater::commands::check_for_updates,
            #[cfg(mobile)]
            updater::commands::download_and_install_update,
            #[cfg(desktop)]
            updater::desktop::get_desktop_update_status,
            #[cfg(desktop)]
            updater::desktop::begin_desktop_update,
            #[cfg(desktop)]
            updater::desktop::release_desktop_update,
            #[cfg(desktop)]
            updater::desktop::report_desktop_update_prepare,
            #[cfg(desktop)]
            updater::desktop::stage_desktop_update,
            #[cfg(desktop)]
            updater::desktop::apply_desktop_update,
            updater::commands::open_external_url,
            // 性能诊断（未启用时为 no-op）
            perf::commands::record_web_spans,
            perf::commands::dump_perf_spans,
            perf::commands::is_perf_spans_enabled,
            // 平台信息与移动端原生桥接
            mobile_bridge::commands::get_platform_info,
            mobile_bridge::commands::ensure_default_workspace,
            mobile_bridge::commands::prepare_mobile_directory,
            mobile_bridge::commands::request_all_files_access,
            mobile_bridge::commands::take_incoming_files,
            mobile_bridge::commands::share_file,
            mobile_bridge::commands::move_app_to_background,
            mobile_bridge::commands::show_editor_keyboard,
            mobile_bridge::commands::set_system_bar_style,
            // 多端同步与备份
            sync::commands::sync_get_config,
            sync::commands::sync_save_config,
            sync::commands::sync_test_connection,
            sync::commands::sync_now,
            sync::commands::sync_resolve_updates,
            sync::commands::sync_get_status,
            sync::commands::sync_trash_list,
            sync::commands::sync_trash_restore,
            sync::commands::sync_trash_delete,
            sync::commands::sync_trash_empty,
            sync::commands::backup_now,
            sync::commands::backup_list,
            sync::commands::backup_delete,
            sync::commands::backup_restore,
            // 文档历史记录
            history::commands::history_get_config,
            history::commands::history_set_mode,
            history::commands::history_set_options,
            history::commands::history_list,
            history::commands::history_read,
            history::commands::history_checkpoint,
            history::commands::history_pin,
            history::commands::history_delete_entry,
            history::commands::history_usage,
            history::commands::history_clear_all,
            // 本地文件搜索（仅桌面端）
            #[cfg(desktop)]
            local_search::commands::local_search_names,
            #[cfg(desktop)]
            local_search::commands::local_search_content,
            #[cfg(desktop)]
            local_search::commands::local_search_drives,
        ])
        .on_window_event(|window, event| {
            #[cfg(desktop)]
            if let tauri::WindowEvent::DragDrop(event) = event {
                window::tab_drag::record_drop(window.app_handle(), window.label(), event);
            }
            window::manager::on_window_event(window, event)
        })
        .on_webview_event(|webview, event| {
            #[cfg(desktop)]
            if let tauri::WebviewEvent::DragDrop(event) = event {
                window::tab_drag::record_drop(webview.app_handle(), webview.window().label(), event);
            }
            #[cfg(not(desktop))]
            let _ = (webview, event);
        })
        .build(context)
        .expect("error while building NoteBoard application")
        .run(move |_app, _event| {
            // Finder 的“打开方式”通过 Opened 事件传入文件，不能仅依赖命令行 argv。
            // 借用 URL 列表，保留事件供下方 Dock 恢复逻辑继续匹配，避免 macOS 编译时部分移动。
            #[cfg(target_os = "macos")]
            {
                let paths = match &_event {
                    tauri::RunEvent::Opened { urls } => startup_file_opens.opened(
                        urls.iter().filter_map(|url| url.to_file_path().ok())
                            .map(|path| path.to_string_lossy().to_string()).collect(),
                    ),
                    // Tauri 在 Ready 回调前完成配置窗口创建与 setup，此时才能复用 nb-main。
                    tauri::RunEvent::Ready => startup_file_opens.ready(),
                    _ => Vec::new(),
                };
                if !paths.is_empty() {
                    let mut argv = vec!["NoteBoard".to_string()];
                    argv.extend(paths);
                    bootstrap::single_instance::handle_second_instance(_app, argv);
                }
            }
            // 窗口全部隐藏到托盘后点击 Dock 图标，恢复窗口
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { has_visible_windows: false, .. } = _event {
                let handle = _app.clone();
                std::thread::spawn(move || window::tray::restore_hidden_windows(&handle));
            }
            // 退出前释放剪贴板实例：Linux 借此把已复制的图片 / 文件移交给剪贴板管理器
            if let tauri::RunEvent::Exit = _event {
                clipboard::release();
            }
        });
}
