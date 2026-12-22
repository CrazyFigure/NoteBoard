// 单实例插件仅桌面端存在（Android 由系统保证单 Activity）
#[cfg(desktop)]
pub mod single_instance;
pub mod cli_args;
// 生命周期状态机在 Windows 单测中同样编译，覆盖 Finder 冷启动先于 Ready 的事件顺序。
#[cfg(any(target_os = "macos", test))]
pub mod startup_file_opens;
// Windows 旧安装器的文件关联恢复也必须覆盖直接替换 EXE 和免安装版启动。
#[cfg(windows)]
pub(crate) mod file_associations;

use crate::dto::WindowIntent;
use crate::state::AppState;
use crate::window::{intent, manager};
use std::sync::Mutex;
use tauri::Manager;

/// setup 钩子
pub fn setup(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(windows)]
    file_associations::start(app);

    // 移动端与 Unix 桌面端使用系统标准数据/缓存目录；Windows 隔离配置已在创建 WebView 前初始化。
    // 必须先于任何设置、会话、同步配置读写，不能依赖 GUI 进程的当前工作目录。
    #[cfg(any(mobile, target_os = "macos", target_os = "linux"))]
    {
        if let Ok(data_dir) = app.path().app_data_dir() {
            crate::app_dirs::set_data_root(data_dir);
        }
        if let Ok(cache_dir) = app.path().app_cache_dir() {
            crate::app_dirs::set_cache_root(cache_dir);
        }
    }

    // 后台清理已安装或过期的更新安装包（必须在缓存目录初始化之后；不阻塞启动）
    std::thread::spawn(crate::updater::commands::cleanup_installed_update_packages);

    #[cfg(all(desktop, debug_assertions))]
    if let Some(window) = app.get_webview_window("nb-main") {
        // 开发版可与安装版并行运行，标题必须明确区分，避免调试时误操作正式实例。
        let _ = window.set_title(manager::default_window_title());
    }

    // 按设置启用关闭到托盘与全局唤起快捷键（数据目录已初始化，可读取设置）
    #[cfg(desktop)]
    {
        let settings = crate::settings::model::load();
        crate::window::apply_system_settings(app.handle(), &settings);
        // 本地文件搜索：开启时在后台延迟数秒加载索引快照并与磁盘对账
        crate::local_search::init(app.handle(), &settings.local_search);
    }

    // 多端同步后台调度线程（进程唯一；启动后延迟数秒在后台同步，不阻塞窗口显示）
    crate::sync::scheduler::init(app.handle().clone());

    // 文档历史记录后台线程（未开启时钩子全部立即返回）
    crate::history::init(app.handle().clone());

    // 注册主窗口
    let state = app.state::<Mutex<AppState>>();
    {
        let mut s = state.lock().unwrap();
        s.register_window(
            "nb-main".to_string(),
            manager::WindowRecord::new("nb-main".to_string(), 0),
        );
    }

    // 桌面端：优先检查并一次性消费更新自动重启的多窗口现场快照。
    #[cfg(desktop)]
    if let Some(restart_session) = crate::session::take_update_restart_session() {
        let mut iter = restart_session.windows.into_iter();
        let mut main_bounds = None;
        let mut extra_windows = Vec::new();
        {
            let mut s = state.lock().unwrap();
            if let Some(first) = iter.next() {
                main_bounds = first.bounds.clone();
                s.restart_window_hints.insert(
                    "nb-main".to_string(),
                    crate::state::RestartWindowShellHint {
                        should_focus: first.should_focus,
                        should_maximize: first.bounds.as_ref().is_some_and(|b| b.maximized),
                    },
                );
                s.pending_restart_windows.insert("nb-main".to_string(), first);
            }
            for snap in iter {
                let label = s.alloc_label();
                let seq = label.trim_start_matches("nb-").parse::<u32>().unwrap_or(0);
                let bounds = snap.bounds.clone();
                s.register_window(label.clone(), manager::WindowRecord::new(label.clone(), seq));
                s.intents.insert(label.clone(), WindowIntent::Empty);
                s.restart_window_hints.insert(
                    label.clone(),
                    crate::state::RestartWindowShellHint {
                        should_focus: snap.should_focus,
                        should_maximize: bounds.as_ref().is_some_and(|b| b.maximized),
                    },
                );
                s.pending_restart_windows.insert(label.clone(), snap);
                extra_windows.push((label, bounds));
            }
        }
        // 在锁外应用主窗口几何信息并异步创建其余重启窗口，避免在 setup 回调里阻塞或死锁。
        if let Some(bounds) = main_bounds {
            if let Some(win) = app.get_webview_window("nb-main") {
                manager::apply_window_bounds(&win, &bounds);
            }
        }
        for (label, bounds) in extra_windows {
            let _ = manager::create_window_with_bounds(app.handle(), label, bounds);
        }
    }

    // 解析命令行参数
    let paths = cli_args::parse_paths_from_args();

    if !paths.is_empty() {
        // 🔴 S04：冷启动带参数 → 打开请求入队（前端 listeners-ready 握手后拉取），
        //    不再用一次性 intent，未订阅窗口不会丢请求
        intent::enqueue_open_requests(
            &state,
            "nb-main",
            paths.iter().map(|p| p.to_string_lossy().to_string()).collect(),
            std::env::current_dir().ok().map(|d| d.to_string_lossy().to_string()),
            crate::dto::OpenRequestSource::Cli,
        );
    } else {
        intent::put_intent(
            &state,
            "nb-main".to_string(),
            WindowIntent::Empty,
        );
    }

    Ok(())
}
