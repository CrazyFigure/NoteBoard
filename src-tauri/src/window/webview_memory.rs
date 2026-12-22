//! Windows 后台窗口只停止呈现，保留编辑器、暂存定时器与全局唤起能力。
//! 标题栏、托盘和系统可独立显隐窗口，统一根据顶层 HWND 的最终状态处理。

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;
use std::time::{Duration, Instant};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Controller, ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
};
use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    UI::{
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{
            IsIconic, IsWindowVisible, KillTimer, SetTimer, WM_NCDESTROY, WM_SETFOCUS, WM_SIZE,
            WM_TIMER, WM_WINDOWPOSCHANGED,
        },
    },
};
use windows_core::Interface;

// 短暂切窗只隐藏画面，连续后台一分钟后才提示运行时回收缓存。
const IDLE_DELAY: Duration = Duration::from_secs(60);

#[derive(Clone, Copy, PartialEq, Debug)]
enum Phase {
    // 首次显示前仍需绘制首屏并完成壳就绪握手。
    Starting,
    Visible,
    Hidden(Instant),
    Low,
}

impl Phase {
    /// Win32 定时器与 Instant 的精度不同，提前投递或遗留的消息只补等剩余时间。
    fn remaining(self, now: Instant) -> Option<Duration> {
        match self {
            Self::Hidden(start) => Some(IDLE_DELAY.saturating_sub(now.duration_since(start))),
            _ => None,
        }
    }

    /// 只有连续隐藏满一整段时间才降级，避免旧计时消息影响刚刚再次隐藏的窗口。
    fn next(self, visible: bool, now: Instant) -> Self {
        match (self, visible) {
            (_, true) => Self::Visible,
            (Self::Visible, false) => Self::Hidden(now),
            (Self::Hidden(_), false) if self.remaining(now) == Some(Duration::ZERO) => Self::Low,
            _ => self,
        }
    }
}

struct View {
    controller: ICoreWebView2Controller,
    phase: Cell<Phase>,
}

thread_local! {
    // COM 对象仅在所属 UI 线程使用；调用 COM 前释放表借用，允许窗口消息重入。
    static VIEWS: RefCell<HashMap<isize, Rc<View>>> = RefCell::new(HashMap::new());
}

/// 每个编辑窗口只装配一次。旧版运行时不支持内存目标时仍能正常显隐。
pub fn attach(key: isize, controller: ICoreWebView2Controller) {
    let hwnd = HWND(key as _);
    unsafe {
        if !SetWindowSubclass(hwnd, Some(window_proc), 0, 0).as_bool() {
            log::warn!("[webview-memory] 无法监听窗口显隐，保留默认渲染行为");
            return;
        }
        let phase = if IsWindowVisible(hwnd).as_bool() {
            Phase::Visible
        } else {
            Phase::Starting
        };
        VIEWS.with(|views| {
            views.borrow_mut().insert(
                key,
                Rc::new(View {
                    controller,
                    phase: Cell::new(phase),
                }),
            );
        });
    }
}

/// 计时器使用本模块函数地址作窗口内唯一标识，不覆盖宿主已有计时器。
fn timer_id() -> usize {
    window_proc as *const () as usize
}

/// 仅观察显隐和尺寸变化，保留 Wry、Tao 及其他插件的默认消息处理链。
unsafe extern "system" fn window_proc(
    hwnd: HWND,
    msg: u32,
    wp: WPARAM,
    lp: LPARAM,
    id: usize,
    _: usize,
) -> LRESULT {
    let key = hwnd.0 as isize;
    let timer = msg == WM_TIMER && wp.0 == timer_id();
    if msg == WM_NCDESTROY {
        let _ = RemoveWindowSubclass(hwnd, Some(window_proc), id);
        let _ = KillTimer(hwnd, timer_id());
        VIEWS.with(|views| views.borrow_mut().remove(&key));
    } else if timer || matches!(msg, WM_SIZE | WM_WINDOWPOSCHANGED | WM_SETFOCUS) {
        if let Some(view) = VIEWS.with(|views| views.borrow().get(&key).cloned()) {
            let visible = IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool();
            view.update(hwnd, visible, timer);
        }
        if timer {
            return LRESULT(0);
        }
    }
    DefSubclassProc(hwnd, msg, wp, lp)
}

impl View {
    /// 不挂起脚本。恢复时先解除低内存目标，再重新呈现，所有唤起入口共用同一顺序。
    unsafe fn update(&self, hwnd: HWND, visible: bool, timer: bool) {
        let old = self.phase.get();
        let now = Instant::now();
        let next = old.next(visible, now);
        if timer || old != next {
            if let Some(wait) = next.remaining(now) {
                // SetTimer 使用相同 ID 会重置原计时器；保留至少一毫秒，避免向下取整成零。
                if SetTimer(hwnd, timer_id(), wait.as_millis().max(1) as u32, None) == 0 {
                    log::warn!("[webview-memory] 无法安排后台回收，保留正常内存目标");
                }
            }
        }
        if old == next {
            return;
        }
        self.phase.set(next);
        if matches!(old, Phase::Hidden(_)) {
            let _ = KillTimer(hwnd, timer_id());
        }
        if next == Phase::Low || old == Phase::Low {
            if let Ok(core) = self
                .controller
                .CoreWebView2()
                .and_then(|core| core.cast::<ICoreWebView2_19>())
            {
                let level = if visible {
                    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
                } else {
                    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
                };
                if let Err(error) = core.SetMemoryUsageTargetLevel(level) {
                    log::warn!("[webview-memory] 调整内存目标失败：{error}");
                }
            }
        }
        if next != Phase::Low && old != Phase::Starting && self.phase.get() == next {
            if let Err(error) = self.controller.SetIsVisible(visible) {
                // 控制器短暂不可用时，下一次聚焦或尺寸消息仍能重试恢复呈现。
                if visible && self.phase.get() == next {
                    self.phase.set(old);
                }
                log::warn!("[webview-memory] 切换渲染可见性失败：{error}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_and_quick_restore_do_not_lower_memory_target() {
        let now = Instant::now();
        assert_eq!(Phase::Starting.next(false, now), Phase::Starting);
        let shown = Phase::Starting.next(true, now);
        let hidden = shown.next(false, now);
        assert_eq!(hidden.next(false, now + Duration::from_secs(59)), hidden);
        assert_eq!(hidden.next(true, now + IDLE_DELAY), Phase::Visible);
    }

    #[test]
    fn late_timer_and_independent_windows() {
        let now = Instant::now();
        let hidden = Phase::Visible.next(false, now);
        let again = hidden
            .next(true, now)
            .next(false, now + Duration::from_secs(1));
        assert_eq!(again.next(false, now + IDLE_DELAY), again);
        assert_eq!(
            again.remaining(now + IDLE_DELAY),
            Some(Duration::from_secs(1))
        );
        let early = now + IDLE_DELAY - Duration::from_millis(3);
        assert_eq!(
            hidden.next(false, early).remaining(early),
            Some(Duration::from_millis(3))
        );
        let low = hidden.next(false, now + IDLE_DELAY);
        assert_eq!(low, Phase::Low);
        assert_eq!(low.next(true, now + IDLE_DELAY), Phase::Visible);
    }
}
