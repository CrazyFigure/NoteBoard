// NoteBoard 更新中心弹窗
// 顶部「更新中心」+ 待更新总数 + 更新全部；页签为 软件 / 组件 / 更新日志；底部为更新源与操作。
// 桌面端为居中弹窗，移动端为底部面板；应用安装期间禁止关闭，组件更新在后台继续。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { ExternalLink, RefreshCw, Sparkles, X } from 'lucide-react';
import { Tooltip } from './Tooltip';
import { AppUpdatePanel } from './update/AppUpdatePanel';
import { ComponentUpdatePanel } from './update/ComponentUpdatePanel';
import { ChangelogPanel } from './update/ChangelogPanel';
import { UpdateChannelSelector } from './settings/UpdateChannelSelector';
import { isDesktopUpdateLockedForCurrentWindow, useUpdateStore } from '../stores/updateStore';
import * as ipc from '../core/ipc/commands';
import { IS_MOBILE_UI, IS_NATIVE_MOBILE, IS_WEB, TARGET_PLATFORM } from '../core/platform';
import { useBackDismiss } from '../mobile/components';
import { RELEASE_CHANNELS, useUpdateChannel } from '../core/releaseChannel';
import { classifyBoardFont, classifyCoreFont, countPendingUpdates, isPendingFont } from '../features/updates/updateItems';
import { canAutoInstallApp, canInstallApk, runAppUpdate, type AppInstallPhase } from '../features/updates/appUpdateInstall';
import { createBatchInstallGuard } from '../features/updates/batchInstallGuard';
import type { UpdateDownloadProgress } from '../core/ipc/types';
import './update-modal.css';
import './update/update-center.css';

type UpdateTab = 'app' | 'components' | 'changelog';

interface UpdateModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function UpdateModal({ isOpen, onClose }: UpdateModalProps) {
  const {
    checking,
    checkError,
    updateResult,
    pluginUpdates,
    coreFont,
    boardFont,
    updatingKey,
    batch,
    desktopUpdateLock,
    setDesktopUpdateLock,
    syncDesktopUpdateLock,
    checkForUpdates,
    updateAllComponents,
  } = useUpdateStore(useShallow((state) => ({
    checking: state.checking,
    checkError: state.checkError,
    updateResult: state.updateResult,
    pluginUpdates: state.pluginUpdates,
    coreFont: state.coreFont,
    boardFont: state.boardFont,
    updatingKey: state.updatingKey,
    batch: state.batch,
    desktopUpdateLock: state.desktopUpdateLock,
    setDesktopUpdateLock: state.setDesktopUpdateLock,
    syncDesktopUpdateLock: state.syncDesktopUpdateLock,
    checkForUpdates: state.checkForUpdates,
    updateAllComponents: state.updateAllComponents,
  })));
  // 应用安装阶段、下载进度与失败提示：单项更新与「更新全部」共用，关闭弹窗前需保留。
  const [phase, setPhase] = useState<AppInstallPhase | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<UpdateDownloadProgress | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  // 批量更新后的提示：组件失败时暂缓会导致重启的应用安装。
  const [batchNotice, setBatchNotice] = useState<string | null>(null);
  const [tab, setTab] = useState<UpdateTab>('app');
  // 用户手动选过页签后不再自动切换
  const [userPickedTab, setUserPickedTab] = useState(false);
  const selectedChannel = useUpdateChannel();
  const channel = updateResult?.updateChannel ?? selectedChannel;
  const channelLabel = RELEASE_CHANNELS[channel].label;

  const coreItem = classifyCoreFont(coreFont);
  const boardItem = classifyBoardFont(boardFont);
  const appUpdateAvailable = Boolean(updateResult?.updateAvailable);
  const componentCount = pluginUpdates.length
    + (isPendingFont(coreItem) ? 1 : 0)
    + (isPendingFont(boardItem) ? 1 : 0);
  const totalCount = countPendingUpdates({
    appUpdateAvailable,
    pluginUpdates,
    coreFont: coreItem,
    boardFont: boardItem,
  });
  const oneClickUpdate = canAutoInstallApp(updateResult, IS_NATIVE_MOBILE);
  const apkUpdate = canInstallApk(updateResult, TARGET_PLATFORM);
  const appAutoInstallable = appUpdateAvailable && (oneClickUpdate || apkUpdate);
  // 缺少适用的签名包时使用 Release 页面，包括旧发行版和系统管理的安装。
  const manualUpdate = appUpdateAvailable && !oneClickUpdate && !apkUpdate;
  const downloading = phase !== null;
  const isRestarting = desktopUpdateLock.state === 'restarting';
  const lockedByOtherWindow = !isRestarting && isDesktopUpdateLockedForCurrentWindow(desktopUpdateLock);
  const updateLocked = isRestarting || lockedByOtherWindow;
  const lockNotice = isRestarting
    ? '应用正在重启以完成更新，所有窗口即将关闭并重新打开'
    : lockedByOtherWindow
      ? '另一窗口正在更新，当前窗口不可重复更新'
      : null;
  // 任一任务在途或被他窗锁定时禁止换渠道、重新检查与重复点击；检查在途时同样不启动更新动作。
  const busy = downloading || Boolean(updatingKey) || Boolean(batch) || updateLocked;
  // 批次后续软件安装的授权：任意关闭入口都会取消，重开弹窗也不会恢复被取消的批次
  const guardRef = useRef(createBatchInstallGuard());
  // 记录本窗口是否处于主动下载/安装中，避免监听回调误接收他窗的下载进度广播。
  const phaseRef = useRef<AppInstallPhase | null>(null);
  phaseRef.current = phase;

  /** 统一关闭入口：取消当前批次后续的软件安装，组件仍在后台完成。 */
  const handleClose = useCallback(() => {
    guardRef.current.cancel();
    onClose();
  }, [onClose]);

  // 弹窗被外部关闭时同样取消批次后续安装
  useEffect(() => {
    if (!isOpen) guardRef.current.cancel();
  }, [isOpen]);

  // 应用有更新时默认停留在软件页；否则落到真正有待更新内容的组件页。
  useEffect(() => {
    if (userPickedTab) return;
    setTab(appUpdateAvailable || componentCount === 0 ? 'app' : 'components');
  }, [appUpdateAvailable, componentCount, userPickedTab]);

  // 移动端返回键关闭弹窗（应用安装中不响应，避免中断进度展示）
  useBackDismiss(IS_MOBILE_UI && isOpen && !downloading, handleClose);

  // 桌面端 Esc 关闭弹窗（应用安装中不响应）
  useEffect(() => {
    if (!isOpen || downloading) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        handleClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, downloading, handleClose]);

  // 确认并写入退出前快照时，拦住会穿透遮罩层的编辑器键盘操作。
  useEffect(() => {
    if (phase !== 'installing') return;
    const preventEditorShortcut = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener('keydown', preventEditorShortcut, true);
    return () => window.removeEventListener('keydown', preventEditorShortcut, true);
  }, [phase]);

  // 监听 Tauri 后端推送的下载进度事件，并在打开时主动对齐一次进程级更新锁状态。
  useEffect(() => {
    if (!isOpen) {
      setPhase(null);
      setDownloadProgress(null);
      setInstallError(null);
      setBatchNotice(null);
      return;
    }
    void syncDesktopUpdateLock();

    let unlisten: UnlistenFn | undefined;
    let disposed = false;
    listen<UpdateDownloadProgress>('noteboard-update-download-progress', (event) => {
      if (phaseRef.current !== null) {
        setDownloadProgress(event.payload);
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    }).catch((error: unknown) => console.error('无法监听更新进度:', error));

    return () => {
      disposed = true;
      if (unlisten) {
        unlisten();
      }
    };
  }, [isOpen, syncDesktopUpdateLock]);

  // 在系统默认浏览器中打开外部链接
  const handleOpenUrl = (url: string) => {
    ipc.openExternalUrl(url).catch((err) => {
      console.error('无法打开外部链接:', err);
    });
  };

  /** 执行应用更新；桌面端下载安装并协调重启，Android 调起系统安装器。返回值表示是否真正启动了安装流程。 */
  const handleAppInstall = async (): Promise<boolean> => {
    // 检查在途或被他窗锁定时不安装：避免使用尚未确认的结果或并发触发更新
    if (!updateResult || downloading || checking || updateLocked) return false;
    setInstallError(null);
    setDownloadProgress(null);
    setBatchNotice(null);
    const outcome = await runAppUpdate({
      result: updateResult,
      channel,
      mode: oneClickUpdate ? 'in-place' : 'apk',
      onPhase: (next) => {
        phaseRef.current = next;
        setPhase(next);
      },
    });
    if (outcome.status === 'failed') {
      setInstallError(outcome.message);
      return true;
    }
    if (outcome.status === 'done') {
      // 桌面端由安装流程统一关闭并重启所有窗口；Android 安装器成功打开后关闭弹窗，退出时机由系统决定。
      phaseRef.current = null;
      setPhase(null);
      if (!oneClickUpdate) onClose();
    }
    return true;
  };

  /**
   * 顶部唯一入口：软件单项、组件单项或多项共用。
   * 先更新组件（组件在后台完成），最后由应用执行原有下载安装与重启保护。
   */
  const handleUpdateAll = async () => {
    if (busy || checking) return;
    setInstallError(null);
    setBatchNotice(null);
    const token = guardRef.current.arm();
    const hasComponents = componentCount > 0;
    const canLock = !IS_WEB && !IS_NATIVE_MOBILE;
    let lockedForBatch = false;
    let handedOffToAppInstall = false;
    try {
      // 先在桌面进程级锁下完成组件批次，再无缝交接给应用安装阶段。
      if (canLock && hasComponents) {
        const nextLock = await ipc.beginDesktopUpdate('components');
        setDesktopUpdateLock(nextLock);
        lockedForBatch = true;
      }
      const { failed } = hasComponents
        ? await updateAllComponents({ manageLock: !lockedForBatch })
        : { failed: 0 };
      // 批次期间弹窗被关闭过（或已被新批次取代）：组件继续在后台完成，但取消后续软件安装
      if (!guardRef.current.isActive(token)) return;
      if (failed > 0) {
        // 组件失败时不执行会导致重启的应用安装，让用户先看到失败并重试。
        setBatchNotice(`有 ${failed} 个组件更新失败，可在组件页重试；应用更新已暂缓`);
        return;
      }
      if (!appAutoInstallable) return;
      // 转入软件安装时切到软件页，让用户看到下载进度与失败提示
      setUserPickedTab(true);
      setTab('app');
      handedOffToAppInstall = await handleAppInstall();
    } catch (error) {
      setInstallError(error instanceof Error ? error.message : String(error));
    } finally {
      if (lockedForBatch && !handedOffToAppInstall) {
        await ipc.releaseDesktopUpdate().catch(() => {});
      }
    }
  };

  const tabs = useMemo(() => ([
    { id: 'app' as const, label: '软件', count: appUpdateAvailable ? 1 : 0 },
    { id: 'components' as const, label: '组件', count: componentCount },
    { id: 'changelog' as const, label: '更新日志', count: 0 },
  ]), [appUpdateAvailable, componentCount]);

  if (!isOpen) return null;

  return (
    <div
      className="nb-update-overlay"
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'rgba(0, 0, 0, 0.45)',
        // 下载进度和鼠标反馈只绘制弹窗本身，不重复虚化整窗背景。
      }}
      onClick={downloading ? undefined : handleClose}
    >
      <div
        className="nb-update-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="更新中心"
        style={{
          width: 640,
          maxWidth: '92vw',
          maxHeight: '85vh',
          background: 'var(--editor-bg)',
          border: '1px solid var(--editor-border)',
          borderRadius: 'var(--radius-lg)',
          boxShadow: 'var(--shadow-lg)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          color: 'var(--editor-text)',
          fontFamily: 'var(--ui-font-family)',
          fontSize: 'var(--ui-font-size)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶部：标题、待更新总数、更新全部与关闭 */}
        <div className="nb-uc-header">
          <div className="nb-uc-title">
            <Sparkles size={18} color="var(--accent-strong)" />
            <span>更新中心</span>
            {totalCount > 0 && <span className="nb-uc-badge">{totalCount} 项待更新</span>}
          </div>
          <div className="nb-uc-header-actions">
            {/* 唯一的更新入口：软件单项、组件单项或多项都走这里，先组件后软件 */}
            {(componentCount > 0 || appAutoInstallable) && (
              <Tooltip
                content={lockNotice ?? (componentCount > 0 && appAutoInstallable
                  ? '先更新组件，最后更新应用'
                  : componentCount > 0 ? '更新全部组件' : '下载并安装应用更新')}
                side="bottom"
                sideOffset={4}
              >
                <button
                  type="button"
                  className="nb-btn-primary"
                  disabled={busy || checking}
                  onClick={() => void handleUpdateAll()}
                >
                  {/* 组件批次与软件下载/安装阶段都在同一个按钮上给出进行中反馈 */}
                  <RefreshCw
                    size={14}
                    className={busy ? 'spin' : ''}
                    style={busy ? { animation: 'spin 1s linear infinite' } : undefined}
                  />
                  <span>
                    {phase === 'installing'
                      ? '正在安装'
                      : downloading
                        ? '正在下载'
                        : batch
                          ? '正在更新'
                          : '更新全部'}
                  </span>
                </button>
              </Tooltip>
            )}
            <Tooltip content="关闭" shortcut="Esc" side="bottom" sideOffset={4}>
              <button
                type="button"
                className="nb-uc-close"
                disabled={downloading}
                onClick={handleClose}
                aria-label="关闭更新中心"
              >
                <X size={16} />
              </button>
            </Tooltip>
          </div>
        </div>

        {/* 批量更新进度：说明当前条目与整体位置 */}
        {batch && (
          <div className="nb-uc-batch">
            <div className="nb-uc-batch-head">
              <span>正在更新 {batch.current}</span>
              <span>{batch.done} / {batch.total}</span>
            </div>
            <div className="nb-update-progress-track">
              <div className="nb-update-progress-bar" style={{ width: `${Math.round((batch.done / Math.max(1, batch.total)) * 100)}%` }} />
            </div>
          </div>
        )}
        {lockNotice && (
          <div className="nb-uc-notice is-info" role="status">{lockNotice}</div>
        )}
        {batchNotice && (
          <div className="nb-uc-notice" role="alert">{batchNotice}</div>
        )}

        {/* 页签 */}
        <div className="nb-uc-tabs" role="tablist" aria-label="更新中心">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              className={`nb-uc-tab${tab === item.id ? ' is-active' : ''}`}
              onClick={() => { setUserPickedTab(true); setTab(item.id); }}
            >
              <span>{item.label}</span>
              {item.count > 0 && <span className="nb-uc-tab-count">{item.count}</span>}
            </button>
          ))}
        </div>

        {/* 主体内容 */}
        <div className="nb-uc-body">
          {tab === 'app' && (
            <AppUpdatePanel
              phase={phase}
              progress={downloadProgress}
              installError={installError}
              onOpenUrl={handleOpenUrl}
            />
          )}
          {tab === 'components' && <ComponentUpdatePanel locked={checking || downloading || updateLocked} />}
          {tab === 'changelog' && <ChangelogPanel onOpenUrl={handleOpenUrl} />}
        </div>

        {/* 底部：更新源与操作 */}
        <div className="nb-update-footer nb-uc-footer">
          <div className="nb-uc-source">
            <UpdateChannelSelector
              label="更新源"
              disabled={busy || checking}
              onChanged={() => void checkForUpdates(false)}
            />
          </div>
          <div className="nb-uc-footer-actions">
            <button
              type="button"
              className="nb-btn-secondary"
              disabled={downloading}
              onClick={handleClose}
            >
              {appUpdateAvailable ? '稍后' : '关闭'}
            </button>

            {/* 重新检查：复用同一轮检查语义，任务在途时禁用 */}
            <Tooltip content="按当前更新源重新检查应用与组件" side="top" sideOffset={4}>
              <button
                type="button"
                className="nb-btn-secondary"
                disabled={busy || checking}
                onClick={() => void checkForUpdates(false)}
              >
                <RefreshCw size={14} className={checking ? 'spin' : ''} style={checking ? { animation: 'spin 1s linear infinite' } : undefined} />
                <span>重新检查</span>
              </button>
            </Tooltip>

            {/* 应用检查失败时保留重试入口 */}
            {checkError && (
              <button
                type="button"
                className="nb-btn-primary"
                disabled={busy || checking}
                onClick={() => void checkForUpdates(false)}
              >
                <RefreshCw size={14} />
                <span>重试</span>
              </button>
            )}

            {/* 手动更新由主按钮打开 Release 页面 */}
            {updateResult?.releaseUrl && !manualUpdate && (
              <button
                type="button"
                className="nb-btn-secondary"
                disabled={downloading}
                onClick={() => handleOpenUrl(updateResult.releaseUrl)}
              >
                <ExternalLink size={14} />
                <span>Release 页面</span>
              </button>
            )}

            {manualUpdate && updateResult?.releaseUrl && (
              <button
                type="button"
                className="nb-btn-primary"
                onClick={() => handleOpenUrl(updateResult.releaseUrl)}
              >
                <ExternalLink size={14} />
                <span>前往 {channelLabel} 下载</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
