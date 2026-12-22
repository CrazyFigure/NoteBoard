// NoteBoard 窗口管理 — 生命周期、label 分配、关闭拦截
//
// 🔴 实现红线：
// WebviewWindowBuilder::build() 在同步 command 或事件回调中调用
// 会在 Windows 上死锁（wry#583）。必须 async fn 或 std::thread::spawn。
// single-instance 回调尤其危险 —— 它运行在 WM_COPYDATA 同步窗口过程里。

use crate::state::AppState;
use std::sync::Mutex;
use tauri::{Emitter, Manager, State, Window, WindowEvent};
use std::time::{SystemTime, UNIX_EPOCH};

/// 恢复、显示并激活已有窗口。
/// Windows 会限制后台进程直接抢占焦点，因此在常规 Tauri 聚焦失败时，短暂调整窗口层级，
/// 确保用户从资源管理器打开文件后能立即看到 NoteBoard，同时不会让窗口永久保持置顶。
pub fn bring_to_front(window: &tauri::WebviewWindow) {
    // 最小化/还原仅桌面端存在（移动端单窗口常驻前台）
    #[cfg(desktop)]
    let _ = window.unminimize();
    let _ = window.show();

    #[cfg(target_os = "windows")]
    if bring_to_front_on_windows(window).is_ok() {
        return;
    }

    // 非 Windows 平台或原生句柄暂不可用时，回退到 Tauri 的标准聚焦流程。
    let _ = window.set_focus();
}

/// 使用 Windows 原生窗口 API 激活后台窗口，并在前台权限受限时修正 Z 序。
/// 窗口显示与最小化恢复由上层统一处理；此处只调整焦点与 Z 序，保留最大化状态。
#[cfg(target_os = "windows")]
fn bring_to_front_on_windows(window: &tauri::WebviewWindow) -> Result<(), String> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
    use windows::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, GetForegroundWindow, GetWindowThreadProcessId, SetForegroundWindow,
        SetWindowPos, HWND_NOTOPMOST, HWND_TOPMOST, SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOSIZE,
        SWP_SHOWWINDOW,
    };

    // Tauri 与当前项目依赖的 windows crate 版本不同，原生句柄指针需要显式转换。
    let tauri_hwnd = window.hwnd().map_err(|error| error.to_string())?;
    let hwnd = HWND(tauri_hwnd.0);

    unsafe {
        // 临时关联当前工作线程与前台线程的输入队列，提高 SetForegroundWindow 的成功率。
        let current_thread_id = GetCurrentThreadId();
        let foreground_window = GetForegroundWindow();
        let foreground_thread_id = if foreground_window.0.is_null() {
            0
        } else {
            GetWindowThreadProcessId(foreground_window, None)
        };
        let should_attach = foreground_thread_id != 0 && foreground_thread_id != current_thread_id;
        let is_attached = should_attach
            && AttachThreadInput(current_thread_id, foreground_thread_id, true).as_bool();

        let _ = BringWindowToTop(hwnd);
        let is_foreground = SetForegroundWindow(hwnd).as_bool();

        if !is_foreground {
            // Windows 拒绝后台抢焦点时，短暂进入 topmost 层再立刻退出，窗口仍回归普通层级。
            let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOOWNERZORDER | SWP_SHOWWINDOW;
            let _ = SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, flags);
            let _ = SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, flags);
            let _ = BringWindowToTop(hwnd);
            let _ = SetForegroundWindow(hwnd);
        }

        // 无论激活是否被系统接受，都必须解除输入队列关联，避免影响后续键盘和鼠标消息。
        if is_attached {
            let _ = AttachThreadInput(current_thread_id, foreground_thread_id, false);
        }
    }

    // 让 Tauri/Wry 同步内部焦点状态，并将键盘输入交给 WebView。
    let _ = window.set_focus();
    Ok(())
}

/// 窗口记录
#[derive(Clone, Debug)]
pub struct WindowRecord {
    pub label: String,
    pub seq: u32,
    pub is_ready: bool,
    pub last_active_at: i64,
}

impl WindowRecord {
    pub fn new(label: String, seq: u32) -> Self {
        Self {
            label,
            seq,
            is_ready: false,
            last_active_at: now_ms(),
        }
    }
}

/// 当前 Unix 毫秒时间戳（窗口活跃度记录用）
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

/// 创建新窗口
/// 🔴 必须切线程：在同步上下文中调 build() 会死锁
#[cfg(desktop)]
pub fn create_window(app: &tauri::AppHandle, label: String) -> Result<(), String> {
    create_window_at(app, label, None)
}

/// 返回桌面窗口默认标题；开发构建附带 Dev 后缀以区分正式安装版
#[cfg(desktop)]
pub fn default_window_title() -> &'static str {
    if cfg!(debug_assertions) {
        "NoteBoard Dev"
    } else {
        "NoteBoard"
    }
}

/// 应用重启恢复的窗口几何尺寸与位置（仅当目标坐标落在当前可用显示器范围内时生效）。
/// 不在此处调用 maximize：隐藏窗口最大化会在 Windows 上提前显示造成白屏，改为 window_shell_ready show 后执行。
#[cfg(desktop)]
pub fn apply_window_bounds(
    window: &tauri::WebviewWindow,
    bounds: &crate::session::RestartWindowBounds,
) {
    if bounds.width < 360 || bounds.height < 240 {
        return;
    }
    let probe_x = bounds.x.saturating_add(40);
    let probe_y = bounds.y.saturating_add(12);
    let on_screen = window
        .available_monitors()
        .map(|monitors| {
            monitors.iter().any(|monitor| {
                let pos = monitor.position();
                let size = monitor.size();
                probe_x >= pos.x
                    && probe_x < pos.x.saturating_add(size.width as i32)
                    && probe_y >= pos.y
                    && probe_y < pos.y.saturating_add(size.height as i32)
            })
        })
        .unwrap_or(false);
    if !on_screen {
        return;
    }
    let _ = window.set_size(tauri::PhysicalSize::new(bounds.width, bounds.height));
    let _ = window.set_position(tauri::PhysicalPosition::new(bounds.x, bounds.y));
}

/// 统一构建桌面 WebView 窗口参数，确保新建、拖出与更新重启窗口呈现策略一致。
#[cfg(desktop)]
fn build_desktop_window(
    handle: &tauri::AppHandle,
    label: &str,
) -> tauri::Result<tauri::WebviewWindow> {
    let builder = tauri::WebviewWindowBuilder::new(
        handle,
        label,
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title(default_window_title())
    .inner_size(1200.0, 800.0)
    .min_inner_size(680.0, 480.0)
    // 仅 macOS 保留原生装饰以使用红绿灯按钮；Windows / Linux 使用自绘标题栏。
    .decorations(cfg!(target_os = "macos"))
    .visible(false)
    .shadow(true);
    // Windows 新建窗口沿用主窗口的 BufferQueue 呈现策略；不改变窗口尺寸、状态或其他平台的创建参数。
    #[cfg(target_os = "windows")]
    let builder = builder
        .additional_browser_args(crate::window::render_recovery::WINDOWS_BROWSER_ARGS);
    // macOS 标题栏透明叠加到 WebView 上，红绿灯与标签栏同处一行（纵向让出顶部 8px 拖动条，与 tauri.macos.conf.json 保持一致）。
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(14.0, 24.0));
    // 窗口层拖拽开关是 Windows 专有 API；其他系统保留默认启用的 WebView 文件拖拽处理。
    #[cfg(target_os = "windows")]
    let builder = builder.drag_and_drop(true);
    // 动态新建窗口与主窗口复用开发版或免安装版的 WebView 资料目录。
    #[cfg(target_os = "windows")]
    let builder = if let Some(root) = crate::app_dirs::isolated_data_root() {
        builder.data_directory(root.join("webview"))
    } else {
        builder
    };
    builder.build()
}

/// 拖出标签时在松手附近建立窗口；Wayland 由合成器决定位置，不依赖全局坐标。
#[cfg(desktop)]
pub fn create_window_at(app: &tauri::AppHandle, label: String, position: Option<(i32, i32)>) -> Result<(), String> {
    let handle = app.clone();
    let l = label.clone();

    std::thread::spawn(move || {
        if let Ok(window) = build_desktop_window(&handle, &l) {
            if let Some((x, y)) = position {
                // Windows 原生拖放返回物理像素，macOS 返回逻辑点；对齐标签栏（顶部拖动条 8px + 半行 18px）而不是窗口中心。
                #[cfg(target_os = "windows")]
                let _ = window.set_position(tauri::PhysicalPosition::new(x.saturating_sub(60), y.saturating_sub(26)));
                #[cfg(target_os = "macos")]
                let _ = window.set_position(tauri::LogicalPosition::new(x as f64 - 100.0, y as f64 - 26.0));
            }
        }
    });

    Ok(())
}

/// 更新重启建窗：异步切线程创建窗口并在隐藏态应用保存的物理像素尺寸与位置。
#[cfg(desktop)]
pub fn create_window_with_bounds(
    app: &tauri::AppHandle,
    label: String,
    bounds: Option<crate::session::RestartWindowBounds>,
) -> Result<(), String> {
    let handle = app.clone();
    std::thread::spawn(move || {
        if let Ok(window) = build_desktop_window(&handle, &label) {
            if let Some(ref b) = bounds {
                apply_window_bounds(&window, b);
            }
        }
    });
    Ok(())
}

/// 移动端只有一个常驻窗口（Activity），不支持多窗口；前端在移动端隐藏新窗口/拆分标签入口
#[cfg(mobile)]
pub fn create_window(_app: &tauri::AppHandle, _label: String) -> Result<(), String> {
    Err("移动端不支持多窗口".to_string())
}

/// 移动端保留同一命令契约，但不创建额外原生窗口。
#[cfg(mobile)]
pub fn create_window_at(app: &tauri::AppHandle, label: String, _position: Option<(i32, i32)>) -> Result<(), String> {
    create_window(app, label)
}

/// 移动端保留同一命令契约，但不创建额外原生窗口。
#[cfg(mobile)]
pub fn create_window_with_bounds(
    app: &tauri::AppHandle,
    label: String,
    _bounds: Option<crate::session::RestartWindowBounds>,
) -> Result<(), String> {
    create_window(app, label)
}

/// 注册窗口到 AppState
pub fn register_window(state: &State<'_, Mutex<AppState>>, label: String, seq: u32) {
    let mut s = state.lock().unwrap();
    let record = WindowRecord::new(label.clone(), seq);
    s.register_window(label, record);
}

/// 窗口 ready（前端已挂载）
pub fn set_window_ready(state: &State<'_, Mutex<AppState>>, label: &str) {
    let mut s = state.lock().unwrap();
    if let Some(w) = s.windows.get_mut(label) {
        w.is_ready = true;
        w.last_active_at = now_ms();
    }
}

/// 更新最后活跃时间
pub fn touch_window(state: &State<'_, Mutex<AppState>>, label: &str) {
    let mut s = state.lock().unwrap();
    if let Some(w) = s.windows.get_mut(label) {
        w.last_active_at = now_ms();
    }
}

/// 获取最后活跃窗口
pub fn last_active_window(state: &State<'_, Mutex<AppState>>) -> Option<String> {
    let s = state.lock().unwrap();
    s.last_active_window().cloned()
}

/// 注销窗口并把其未处理打开请求转交其它存活窗口（无窗口时转入待分配队列）。
/// 返回需要唤醒的（目标窗口, 队列版本），由持有 AppHandle 的调用方发送事件。
pub fn unregister_window(state: &State<'_, Mutex<AppState>>, label: &str) -> Option<(String, u64)> {
    let mut s = state.lock().unwrap();
    let pending = s.unregister_window(label);
    crate::window::intent::reassign_pending_requests_inner(&mut s, label, pending)
}

/// 窗口事件处理
pub fn on_window_event(window: &Window, event: &WindowEvent) {
    match event {
        WindowEvent::CloseRequested { api, .. } => {
            let label = window.label().to_string();
            let app = window.app_handle();
            let state = app.state::<Mutex<AppState>>();

            // 检查窗口是否已被标记为主动关闭状态
            let is_closing = {
                let s = state.lock().unwrap();
                s.is_closing(&label)
            };

            // 若已由前端确认或系统流程触发关闭，放行系统默认关闭流程
            if is_closing {
                return;
            }

            // 阻止默认关闭，让前端处理未保存拦截
            api.prevent_close();

            // 开启关闭到托盘时仅隐藏窗口：内容仍在内存中，无需未保存确认
            #[cfg(desktop)]
            if crate::window::tray::close_to_tray_enabled() {
                let _ = window.hide();
                return;
            }

            // 🔴 Tauri v2 陷阱：window.emit() 也是广播！
            // close-requested 只发给本窗口，必须用 emit_to
            let _ = window.app_handle().emit_to(&label, "nb://close-requested", &label);
        }
        // 窗口获得焦点时更新活跃时间戳
        WindowEvent::Focused(focused) if *focused => {
            let label = window.label().to_string();
            let app = window.app_handle();
            let state = app.state::<Mutex<AppState>>();
            touch_window(&state, &label);
            // 后台期间 GPU 进程退出过的窗口，切回时补一次强制重绘，避免黑屏
            crate::window::render_recovery::on_window_focused(window);
        }
        // 窗口被销毁时统一注销窗口记录与状态；未处理打开请求转交其它存活窗口
        WindowEvent::Destroyed => {
            let label = window.label().to_string();
            let app = window.app_handle().clone();
            let state = app.state::<Mutex<AppState>>();
            let reassign = unregister_window(&state, &label);
            crate::window::render_recovery::forget(&label);
            // 更新协调器需感知窗口销毁：唤醒准备等待或清理孤儿组件更新锁。
            #[cfg(desktop)]
            crate::updater::desktop::on_window_destroyed(&app, &label);
            // 🔴 锁外唤醒转交目标：该窗口需要重新消费队列
            if let Some((target_label, queue_version)) = reassign {
                crate::window::intent::notify_open_requests(&app, &target_label, queue_version);
            }
        }
        _ => {}
    }
}
