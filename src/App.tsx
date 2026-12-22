import { useEffect, useState } from 'react';
import { lazy, Suspense } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { AppShell } from './components/AppShell';
import { IS_MOBILE_UI, IS_NATIVE_MOBILE, IS_WEB } from './core/platform';
import { useShareStore } from './features/account/shareStore';
import { isMultiUser } from './features/account/accountState';
import { ErrorBoundary } from './components/ErrorBoundary';
import { TooltipProvider } from './components/Tooltip';
import { useSettingsStore } from './stores/settingsStore';
import { useLayoutStore } from './stores/layoutStore';
import { useWindowStore } from './stores/windowStore';
import { useUpdateStore } from './stores/updateStore';
import { useFontPackStore } from './stores/fontPackStore';
import { useFavoritesStore } from './features/favorites/favoritesStore';
import { useRecentFilesStore } from './features/recent/recentFilesStore';
import * as ipc from './core/ipc/commands';
import { startCursorNavigation } from './features/session/cursorNavigation';
import { initShortcuts, registerShortcut } from './core/shortcuts';
import { perfMark, perfNow } from './core/perf/perfMarks';
import { reportWebSpans } from './core/perf/reportWebSpans';
import {
  initWindow,
  requestShellReadyAndDrain,
  disposeWindowManager,
  newEmptyWindow,
} from './features/window/windowManager';
import { requestDrain } from './app/bootCoordinator';
import {
  openFileDialog,
  openFolderDialog,
} from './features/welcome/welcomeActions';
import { saveAs } from './features/editor-code/orchestration/saveDocument';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { startStagingManager } from './features/staging/stagingManager';
import { checkActiveDocumentStillExists } from './features/external/missingFileGuard';
import {
  restoreLastClosedWindow,
  restoreRestartWindowSnapshot,
  startClosedWindowSessionTracker,
  shouldRestoreOnStartup,
  markStartupRestoreSettled,
} from './features/session/closedWindowSession';
import { startSyncEffects } from './features/sync/syncEffects';
import { useSyncStore } from './stores/syncStore';
import { installAnchorNavigationGuard } from './core/anchorNavigation';
import { SUPPORTS_LOCAL_SEARCH, useLocalSearchStore } from './features/localSearch/localSearchStore';

// 🔴 S05：全局弹窗首次触发才装载（E 节 6）——未打开时不渲染即不加载，
//    装载后保持挂载以保留关闭动画；安全关闭保护（UnsavedGuardDialog）仍轻量常驻
const SettingsModal = lazy(() =>
  import('./components/settings/SettingsModal').then((m) => ({ default: m.SettingsModal })),
);
const UpdateModal = lazy(() =>
  import('./components/UpdateModal').then((m) => ({ default: m.UpdateModal })),
);
const FavoritesManagerModal = lazy(() =>
  import('./features/favorites/FavoritesManagerModal').then((m) => ({ default: m.FavoritesManagerModal })),
);
const AddFavoriteModal = lazy(() =>
  import('./features/favorites/AddFavoriteModal').then((m) => ({ default: m.AddFavoriteModal })),
);
// 最近打开居中弹窗（首开按需装载，不进入首屏闭包）
const RecentFilesModal = lazy(() =>
  import('./features/recent/RecentFilesModal').then((m) => ({ default: m.RecentFilesModal })),
);
// 同步回收站弹窗（文件树「回收站」节点或设置页打开时装载）
const SyncTrashDialog = lazy(() =>
  import('./features/sync/SyncTrashDialog').then((m) => ({ default: m.SyncTrashDialog })),
);

// 自动同步也可能需要更新确认，弹窗挂在全局，不依赖用户是否打开设置页。
const SyncUpdateDialog = lazy(() => import('./features/sync/SyncUpdateDialog').then((m) => ({ default: m.SyncUpdateDialog })));
// 网页多用户的共享对话框：首次从右键菜单或账号页打开时装载
const ShareDialogHost = lazy(() => import('./features/account/ShareDialog').then((m) => ({ default: m.ShareDialogHost })));
// 本地文件搜索面板（Ctrl + Shift + F 首次打开时装载）
const LocalSearchPanel = lazy(() => import('./features/localSearch/LocalSearchPanel').then((m) => ({ default: m.LocalSearchPanel })));
// 移动端界面独立分包：桌面构建入口不加载移动端外壳
const MobileShell = lazy(() =>
  import('./mobile/MobileShell').then((m) => ({ default: m.MobileShell })),
);

/** 一旦 open 变 true 则永久返回 true（弹窗装载后保持挂载，保留关闭动画） */
function useEverOpened(open: boolean): boolean {
  const [ever, setEver] = useState(open);
  useEffect(() => {
    if (open) setEver(true);
  }, [open]);
  return ever;
}

export default function App() {
  // 根组件只订阅启动与弹窗所需字段，设置中的其他变化由实际使用它的界面处理。
  const { init, initialized } = useSettingsStore(useShallow((s) => ({ init: s.init, initialized: s.initialized })));
  const fontPackInitialized = useFontPackStore((s) => s.initialized);
  // 🔴 S04：启动失败状态（监听/握手异常时呈现可重试错误界面）
  const [bootError, setBootError] = useState<string | null>(null);
  // 🔴 R08：错误壳重试计数（驱动启动 effect 重跑；不整页 reload）
  const [bootRetryAttempt, setBootRetryAttempt] = useState(0);
  const { settingsModalVisible, setSettingsModalVisible } = useLayoutStore(useShallow((s) => ({
    settingsModalVisible: s.settingsModalVisible, setSettingsModalVisible: s.setSettingsModalVisible,
  })));
  const activeKey = useWindowStore((s) => s.activeKey);
  const {
    modalOpen: updateModalOpen,
    closeModal: closeUpdateModal,
    initAutoUpdateTimer,
  } = useUpdateStore(useShallow((s) => ({
    modalOpen: s.modalOpen, closeModal: s.closeModal, initAutoUpdateTimer: s.initAutoUpdateTimer,
  })));

  useEffect(() => {
    let disposed = false;
    // 启动自动检测更新定时任务（启动 3 秒后首次检测，随后每 5 分钟轮询一次）
    const stopAutoUpdate = initAutoUpdateTimer();
    const cleanup = initShortcuts();
    const stopNavigation = startCursorNavigation();
    // 增量暂存覆盖任务管理器直接终止进程、来不及执行关闭回调的系统边界。
    const stopStagingManager = startStagingManager();
    const stopClosedWindowSessionTracker = startClosedWindowSessionTracker();
    // 多端同步：监听同步结果（提示）与同步对本机文件的改动（刷新文件树、重新加载已打开文档）
    const stopSyncEffects = startSyncEffects();
    void useSyncStore.getState().init();
    // 先建立监听与握手（含关闭保护），再加载设置；显式打开文件不抢占用户操作。
    // 🔴 S04 顺序（C 节）：监听与数据保护 → listeners-ready 握手 → 设置 → 壳显示 → drain 队列
    const initializeWindow = async () => {
      // 🔴 R08：先建立监听/握手（数据保护先于一切），再加载设置——
      //    握手不依赖设置；期间到达的打开请求已在队列等待 drain
      const intentStart = perfNow();
      const boot = await initWindow();
      perfMark('window_boot_done', { intentType: boot.startupMode, bootMs: Math.round(performance.now() - intentStart) });
      if (disposed) return;
      // 桌面端新窗口启动后同步一次进程级更新锁，避免错过建窗前的状态广播。
      if (!IS_WEB && !IS_NATIVE_MOBILE) {
        void useUpdateStore.getState().syncDesktopUpdateLock();
      }
      // 设置初始化（字体服务独立，不阻塞渲染）
      await init();
      perfMark('settings_init_done');
      // 初始化加载收藏夹数据
      useFavoritesStore.getState().loadFavorites().catch((err) => {
        console.error('加载收藏夹失败:', err);
      });
      if (disposed) return;
      // 显示主题正确的壳并开始消费打开队列（设置已加载；字体不阻塞窗口显示）
      await requestShellReadyAndDrain();
      // 更新自动重启快照优先于普通最近关闭窗口恢复（不受 restoreSession 开关限制）
      if (boot.hasRestartSnapshot) {
        try {
          await restoreRestartWindowSnapshot();
          perfMark('session_restore_done');
        } catch (error) {
          console.error('恢复更新重启窗口现场失败:', error);
        }
      } else if (shouldRestoreOnStartup(boot)) {
        // 空启动与双击文件冷启动都恢复最近关闭窗口（仅进程内唯一存活窗口）
        try {
          await restoreLastClosedWindow();
          perfMark('session_restore_done');
        } catch (error) {
          console.error('自动恢复最近文件失败:', error);
        }
      }
      // 恢复阶段结束后才开始增量记录标签，避免先打开的文件覆盖待恢复的旧快照
      markStartupRestoreSettled();
      perfMark('listeners_subscribed');
      // 🔴 性能诊断：启动链路完成的里程碑，批量上报一次 web spans
      void reportWebSpans('boot');
    };
    // 🔴 启动失败兜底：可见、可关闭、可重试的错误界面（C 节要求）
    initializeWindow().catch((error) => {
      console.error('窗口启动失败:', error);
      if (!disposed) {
        setBootError(error instanceof Error ? error.message : String(error));
        // 🔴 R08：窗口初始隐藏时错误壳必须可见——尽力通知后端显示窗口
        void ipc.windowShellReady(getCurrentWindow().label).catch(() => {});
      }
    });

    // 对象内部源码框和表单没有自绘选区菜单，保留系统的选择、复制与粘贴入口。
    const handleContextMenu = (e: MouseEvent) => {
      if (e.target instanceof Element && e.target.closest('textarea,input,select')) return;
      e.preventDefault();
    };
    window.addEventListener('contextmenu', handleContextMenu);

    // 普通链接继续禁止原生导航；导出下载按浏览器或原生文件系统分别处理。
    const stopAnchorNavigationGuard = installAnchorNavigationGuard();

    // 从其他软件或任务切回 NoteBoard 时检查活动文件是否在运行期间被删除，
    // 并重新消费打开队列（窗口重新获得焦点时的恢复机制）。
    const handleWindowFocus = () => {
      // 🔴 N07：事件唤醒受业务就绪门槛——设置加载完成前仅记录待处理
      requestDrain(true);
      checkActiveDocumentStillExists(true).catch(() => {});
    };
    window.addEventListener('focus', handleWindowFocus);

    // Ctrl+Shift+N 新建空窗口
    const unregNewWindow = registerShortcut({
      key: 'Ctrl+Shift+N',
      action: () => {
        newEmptyWindow();
      },
      scope: 'global',
      description: '新建窗口',
    });

    // 欢迎页与全局文件动作
    const unregOpenFile = registerShortcut({
      key: 'Ctrl+O',
      action: () => {
        openFileDialog();
      },
      scope: 'global',
      description: '打开文件',
    });

    // Ctrl+Shift+O 打开文件夹
    const unregOpenFolder = registerShortcut({
      key: 'Ctrl+Shift+O',
      action: () => {
        openFolderDialog();
      },
      scope: 'global',
      description: '打开文件夹',
    });

    // Ctrl+Shift+F 本地文件搜索（仅桌面端；面板打开期间由面板自行处理按键）
    const unregLocalSearch = SUPPORTS_LOCAL_SEARCH && !IS_MOBILE_UI
      ? registerShortcut({
        key: 'Ctrl+Shift+F',
        action: () => {
          // 设置弹窗层级更高，先收起以免遮住搜索面板
          useLayoutStore.getState().setSettingsModalVisible(false);
          useLocalSearchStore.getState().setOpen(true);
        },
        scope: 'global',
        description: '本地文件搜索',
      })
      : () => {};

    return () => {
      disposed = true;
      stopAutoUpdate();
      stopNavigation();
      cleanup();
      stopStagingManager();
      stopClosedWindowSessionTracker();
      stopSyncEffects();
      window.removeEventListener('contextmenu', handleContextMenu);
      stopAnchorNavigationGuard();
      window.removeEventListener('focus', handleWindowFocus);
      disposeWindowManager();
      unregNewWindow();
      unregOpenFile();
      unregOpenFolder();
      unregLocalSearch();
    };
  }, [init, initAutoUpdateTimer, bootRetryAttempt]);

  // 字体由设置中的插件区域按需下载，启动不再弹出推荐窗口。
  // 🔴 S05：弹窗"曾经打开"状态（首开触发 lazy 装载；装载后保持挂载保留关闭动画）
  const favoritesManagerOpen = useFavoritesStore((s) => s.managerModalOpen);
  const addFavoriteOpen = useFavoritesStore((s) => s.addModalState.open);
  const recentModalOpen = useRecentFilesStore((s) => s.modalOpen);
  const settingsEverOpened = useEverOpened(settingsModalVisible);
  const updateModalEverOpened = useEverOpened(updateModalOpen);
  const favoritesManagerEverOpened = useEverOpened(favoritesManagerOpen);
  const addFavoriteEverOpened = useEverOpened(addFavoriteOpen);
  const recentEverOpened = useEverOpened(recentModalOpen);
  const syncTrashOpen = useSyncStore((s) => s.trashOpen);
  const syncUpdatePending = useSyncStore((s) => !!s.status?.updateConfirmation);
  const shareDialogOpen = useShareStore((s) => !!s.dialogPath);
  const localSearchEverOpened = useEverOpened(useLocalSearchStore((s) => s.open));
  // 网页多用户：启动后读取自己已共享的路径，资源管理器据此显示共享标记
  useEffect(() => {
    if (IS_WEB && isMultiUser()) void useShareStore.getState().refresh().catch(() => undefined);
  }, []);
  const syncTrashEverOpened = useEverOpened(syncTrashOpen);

  // Ctrl+Shift+S 另存为
  useEffect(() => {
    const unregSaveAs = registerShortcut({
      key: 'Ctrl+Shift+S',
      action: () => {
        if (activeKey) {
          const doc = useWindowStore.getState().getTab(activeKey);
          if (doc) {
            saveAs(activeKey, '');
          }
        }
      },
      scope: 'global',
      description: '另存为当前文档',
    });
    return () => unregSaveAs();
  }, [activeKey]);

  // 🔴 性能诊断：壳首帧可见的 rAF 代理标记（主题正确且 AppShell 已提交后的第一帧）
  useEffect(() => {
    if (!initialized || !fontPackInitialized) return;
    const raf = requestAnimationFrame(() => {
      perfMark('shell_visible_proxy');
    });
    return () => cancelAnimationFrame(raf);
  }, [initialized, fontPackInitialized]);

  if (bootError) {
    // 🔴 启动失败错误壳：可见、可关闭（显示技术详情）、可重试（不整页 reload——
    //    reload 会绕过未保存保护；重试经 bootCoordinator 重新握手/订阅）
    return (
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          height: '100vh',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--editor-bg)',
          color: 'var(--editor-text)',
          fontFamily: 'var(--ui-font-family, sans-serif)',
        }}
      >
        <span style={{ fontSize: 15 }}>窗口启动失败：{bootError}</span>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            onClick={() => {
              // 重试：重新走监听→握手（协调器 disposed 后可重建，见 bootCoordinator R08）
              setBootError(null);
              setBootRetryAttempt((n) => n + 1);
            }}
            style={{ padding: '6px 16px', fontSize: 13, cursor: 'pointer', borderRadius: 6 }}
          >
            重试
          </button>
          <button
            type="button"
            onClick={() => {
              // 安全退出：关闭本窗口（已有未保存内容已受暂存保护）
              void ipc.closeWindow(getCurrentWindow().label).catch(() => {});
            }}
            style={{ padding: '6px 16px', fontSize: 13, cursor: 'pointer', borderRadius: 6 }}
          >
            关闭窗口
          </button>
        </div>
      </div>
    );
  }

  // 🔴 R11：渲染只等设置（initialized）——字体服务不阻塞业务界面
  //    （未验证完成前排版先用字体栈 fallback，验证完成后自动应用并重测）
  if (!initialized) {
    return (
      <div
        style={{
          display: 'flex',
          height: '100vh',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--editor-bg)',
          color: 'var(--editor-text)',
          fontFamily: 'var(--content-font-family)',
        }}
      >
        <span style={{ color: 'var(--editor-text-muted)', fontSize: 13 }}>NoteBoard 加载中</span>
      </div>
    );
  }

  return (
    <ErrorBoundary>
      <TooltipProvider delayDuration={100} skipDelayDuration={300}>
        <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', position: 'relative' }}>
          {/* 移动端（Android 或桌面强制移动布局调试）使用栈式导航外壳，其余复用同一启动流程与文档模型 */}
          {IS_MOBILE_UI ? (
            <Suspense fallback={null}>
              <MobileShell />
            </Suspense>
          ) : (
            <AppShell />
          )}
          {/* 🔴 S05：全局弹窗按需装载；首开前不进入首屏闭包 */}
          {settingsEverOpened && (
            <Suspense fallback={null}>
              <SettingsModal
                isOpen={settingsModalVisible}
                onClose={() => setSettingsModalVisible(false)}
              />
            </Suspense>
          )}
          {/* 全局更新中心弹窗（供标题栏与关于页面共享；数据由更新 Store 统一提供） */}
          {updateModalEverOpened && (
            <Suspense fallback={null}>
              <UpdateModal
                isOpen={updateModalOpen}
                onClose={closeUpdateModal}
              />
            </Suspense>
          )}
          {/* 全局收藏夹管理弹窗（内部以 managerModalOpen 控制开关） */}
          {favoritesManagerEverOpened && (
            <Suspense fallback={null}>
              <FavoritesManagerModal />
            </Suspense>
          )}
          {/* 全局添加/编辑收藏弹窗 */}
          {addFavoriteEverOpened && (
            <Suspense fallback={null}>
              <AddFavoriteModal />
            </Suspense>
          )}
          {/* 全局最近打开弹窗（内部以 modalOpen 控制开关） */}
          {recentEverOpened && (
            <Suspense fallback={null}>
              <RecentFilesModal />
            </Suspense>
          )}
          {/* 同步回收站（内部以 trashOpen 控制开关） */}
          {syncUpdatePending && <Suspense fallback={null}><SyncUpdateDialog /></Suspense>}
          {syncTrashEverOpened && (
            <Suspense fallback={null}>
              <SyncTrashDialog />
            </Suspense>
          )}
          {shareDialogOpen && <Suspense fallback={null}><ShareDialogHost /></Suspense>}
          {localSearchEverOpened && <Suspense fallback={null}><LocalSearchPanel /></Suspense>}
        </div>
      </TooltipProvider>
    </ErrorBoundary>
  );
}
