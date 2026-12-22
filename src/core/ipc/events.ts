// NoteBoard 事件封装
// 组件只用这些，不直接 listen
// 详见 docs/08-数据契约与持久化.md §3

import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWebview, type DragDropEvent } from '@tauri-apps/api/webview';
import type {
  DownloadProgress,
  ExternalChangePayload,
  FontPackStatus,
  BoardFontPackStatus,
  Settings,
  SyncConfigFile,
  SyncLocalChange,
  SyncReportEvent,
  SyncStatus,
  NativeTabDragInfo,
  DesktopUpdateLockStatus,
  UpdatePrepareRequest,
} from './types';

// ── 事件名常量 ──

export const EVENTS = {
  OPEN_REQUESTS_AVAILABLE: 'nb://open-requests-available',
  TRANSFER_COMMITTED: 'nb://transfer-committed',
  TRANSFER_ABORTED: 'nb://transfer-aborted',
  FOCUS_TAB: 'nb://focus-tab',
  EXTERNAL_CHANGE: 'nb://external-change',
  EXPLORER_REFRESH: 'nb://explorer-refresh',
  EXPLORER_RESCAN: 'nb://explorer-rescan',
  SETTINGS_CHANGED: 'nb://settings-changed',
  BEFORE_QUIT: 'nb://before-quit',
  CLOSE_REQUESTED: 'nb://close-requested',
  FONT_PACK_DOWNLOAD_PROGRESS: 'noteboard-font-pack-download-progress',
  FONT_PACK_CHANGED: 'noteboard-font-pack-changed',
  BOARD_FONT_PACK_DOWNLOAD_PROGRESS: 'noteboard-board-font-pack-download-progress',
  BOARD_FONT_PACK_CHANGED: 'noteboard-board-font-pack-changed',
  SYNC_STATUS: 'nb://sync-status',
  SYNC_REPORT: 'nb://sync-report',
  SYNC_APPLIED: 'nb://sync-applied',
  SYNC_CONFIG_CHANGED: 'nb://sync-config-changed',
  HISTORY_CHANGED: 'nb://history-changed',
  LOCAL_SEARCH_UPDATED: 'nb://local-search-updated',
  DESKTOP_UPDATE_STATE: 'nb://desktop-update-state',
  UPDATE_PREPARE_REQUEST: 'nb://update-prepare-request',
  UPDATE_PREPARE_ABORTED: 'nb://update-prepare-aborted',
} as const;

// ── 监听封装 ──

/** 队列唤醒事件：只携带队列版本，不含路径；消费方拉取队列 */
export function onOpenRequestsAvailable(cb: (p: { queueVersion: number }) => void): Promise<UnlistenFn> {
  return listen<{ queueVersion: number }>(EVENTS.OPEN_REQUESTS_AVAILABLE, (e) => cb(e.payload));
}

/** 迁移提交：目标解锁可编辑；源清理本地实例和标签 */
export function onTransferCommitted(
  cb: (p: { transferId: string; key: string }) => void,
): Promise<UnlistenFn> {
  return listen<{ transferId: string; key: string }>(EVENTS.TRANSFER_COMMITTED, (e) => cb(e.payload));
}

/** 已有窗口接收迁移：只唤醒拉取，正文不通过广播传递。 */
/** 自动贴边状态：吸附的边（未吸附为 null，底部不吸附）与是否已收起；所有窗口都会收到，按 label 过滤 */
export interface EdgeDockEvent {
  label: string;
  edge: 'left' | 'right' | 'top' | null;
  hidden: boolean;
}

export function onEdgeDock(cb: (event: EdgeDockEvent) => void): Promise<UnlistenFn> {
  return listen<EdgeDockEvent>('nb://edge-dock', (e) => cb(e.payload));
}

export function onTransferAvailable(cb: (transferId: string) => void): Promise<UnlistenFn> {
  return listen<string>('nb://transfer-available', (e) => cb(e.payload));
}

/** 跨窗口同步拖动摘要，悬停坐标只由各窗口自己的原生事件提供。 */
export function onTabDragState(cb: (info: NativeTabDragInfo | null) => void): Promise<UnlistenFn> {
  return listen<NativeTabDragInfo | null>('nb://tab-drag-state', (e) => cb(e.payload));
}

/** 迁移中止：源解锁本地编辑，目标删除临时 session */
export function onTransferAborted(
  cb: (p: { transferId: string; reason: string }) => void,
): Promise<UnlistenFn> {
  return listen<{ transferId: string; reason: string }>(EVENTS.TRANSFER_ABORTED, (e) => cb(e.payload));
}

export function onFocusTab(cb: (p: { key: string }) => void): Promise<UnlistenFn> {
  return listen<{ key: string }>(EVENTS.FOCUS_TAB, (e) => cb(e.payload));
}

export function onExternalChange(cb: (p: ExternalChangePayload) => void): Promise<UnlistenFn> {
  return listen<ExternalChangePayload>(EVENTS.EXTERNAL_CHANGE, (e) => cb(e.payload));
}

export function onExplorerRefresh(cb: (p: { dir: string }) => void): Promise<UnlistenFn> {
  return listen<{ dir: string }>(EVENTS.EXPLORER_REFRESH, (e) => cb(e.payload));
}

export function onExplorerRescan(cb: (p: { root: string }) => void): Promise<UnlistenFn> {
  return listen<{ root: string }>(EVENTS.EXPLORER_RESCAN, (e) => cb(e.payload));
}

export function onSettingsChanged(cb: (s: Settings) => void): Promise<UnlistenFn> {
  return listen<Settings>(EVENTS.SETTINGS_CHANGED, (e) => cb(e.payload));
}

/** 本地搜索索引有更新（建索引进展或文件变化），打开中的搜索面板据此静默刷新结果 */
export function onLocalSearchUpdated(cb: () => void): Promise<UnlistenFn> {
  return listen<null>(EVENTS.LOCAL_SEARCH_UPDATED, () => cb());
}

export function onBeforeQuit(cb: () => void): Promise<UnlistenFn> {
  return listen<Record<string, never>>(EVENTS.BEFORE_QUIT, () => cb());
}

export function onCloseRequested(cb: (label: string) => void): Promise<UnlistenFn> {
  return listen<string>(EVENTS.CLOSE_REQUESTED, (e) => cb(e.payload));
}

/** 监听字体包流式下载进度。 */
export function onFontPackDownloadProgress(cb: (progress: DownloadProgress) => void): Promise<UnlistenFn> {
  return listen<DownloadProgress>(EVENTS.FONT_PACK_DOWNLOAD_PROGRESS, (e) => cb(e.payload));
}

/** 多窗口同步字体包安装、修复和删除结果。 */
export function onFontPackChanged(cb: (status: FontPackStatus) => void): Promise<UnlistenFn> {
  return listen<FontPackStatus>(EVENTS.FONT_PACK_CHANGED, (e) => cb(e.payload));
}

/** 监听画板手写字体包下载进度。 */
export function onBoardFontPackDownloadProgress(cb: (progress: DownloadProgress) => void): Promise<UnlistenFn> {
  return listen<DownloadProgress>(EVENTS.BOARD_FONT_PACK_DOWNLOAD_PROGRESS, (e) => cb(e.payload));
}

/** 多窗口同步画板手写字体包安装与删除结果。 */
export function onBoardFontPackChanged(cb: (status: BoardFontPackStatus) => void): Promise<UnlistenFn> {
  return listen<BoardFontPackStatus>(EVENTS.BOARD_FONT_PACK_CHANGED, (e) => cb(e.payload));
}

/** 进程级桌面更新锁状态广播（所有窗口同步更新互斥 UI）。 */
export function onDesktopUpdateState(cb: (status: DesktopUpdateLockStatus) => void): Promise<UnlistenFn> {
  return listen<DesktopUpdateLockStatus>(EVENTS.DESKTOP_UPDATE_STATE, (e) => cb(e.payload));
}

/** 接收 Rust 定向发送的更新前准备请求（冻结输入、刷盘并上报快照）。 */
export function onUpdatePrepareRequest(cb: (request: UpdatePrepareRequest) => void): Promise<UnlistenFn> {
  return listen<UpdatePrepareRequest>(EVENTS.UPDATE_PREPARE_REQUEST, (e) => cb(e.payload));
}

/** 接收更新准备中止广播（解冻输入并恢复增量快照追踪）。 */
export function onUpdatePrepareAborted(cb: (payload: { prepareId: string }) => void): Promise<UnlistenFn> {
  return listen<{ prepareId: string }>(EVENTS.UPDATE_PREPARE_ABORTED, (e) => cb(e.payload));
}

// ── 多端同步 ──

/** 同步/备份运行状态变化（所有窗口） */
export function onSyncStatus(cb: (status: SyncStatus) => void): Promise<UnlistenFn> {
  return listen<SyncStatus>(EVENTS.SYNC_STATUS, (e) => cb(e.payload));
}

/** 一次同步或备份完成 */
export function onSyncReport(cb: (event: SyncReportEvent) => void): Promise<UnlistenFn> {
  return listen<SyncReportEvent>(EVENTS.SYNC_REPORT, (e) => cb(e.payload));
}

/** 同步改动了本机文件（刷新文件树、重新加载已打开文档） */
export function onSyncApplied(cb: (changes: SyncLocalChange[]) => void): Promise<UnlistenFn> {
  return listen<{ changes: SyncLocalChange[] }>(EVENTS.SYNC_APPLIED, (e) => cb(e.payload.changes));
}

/** 同步配置在任一窗口被修改 */
export function onSyncConfigChanged(cb: (config: SyncConfigFile) => void): Promise<UnlistenFn> {
  return listen<SyncConfigFile>(EVENTS.SYNC_CONFIG_CHANGED, (e) => cb(e.payload));
}

// ── 文档历史记录 ──

/** 某个文档记录了新版本或版本列表被修改 */
export function onHistoryChanged(cb: (p: { path: string }) => void): Promise<UnlistenFn> {
  return listen<{ path: string }>(EVENTS.HISTORY_CHANGED, (e) => cb(e.payload));
}

// ── 系统文件拖拽监听 ──

/** 监听系统文件拖拽事件（enter / over / drop / leave） */
export function onDragDrop(cb: (e: DragDropEvent) => void): Promise<UnlistenFn> {
  return getCurrentWebview().onDragDropEvent((event) => cb(event.payload));
}

export type { DragDropEvent };
