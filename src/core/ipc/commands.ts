// NoteBoard IPC 命令封装
// 组件禁止直接调 invoke，只能用这些封装
// 详见 docs/08-数据契约与持久化.md §2

import { invoke } from '@tauri-apps/api/core';
import type { DialogFilter } from '@tauri-apps/plugin-dialog';
import { IS_WEB, TARGET_PLATFORM } from '../platform';
import type {
  DocumentPayload,
  FileTreeNode,
  FontFamily,
  ProbeResult,
  PathExistsResult,
  RegisterResult,
  ReconcileResult,
  Settings,
  WriteResult,
  WindowIntent,
  CreateWindowResponse,
  OpenRequestItemDto,
  OpenRequestSource,
  OpenOutcome,
  WindowBootDto,
  TransferredDocument,
  BeginTransferResponse,
  TransferStatusDto,
  PreparedDocument,
  Eol,
  Encoding,
  UpdateCheckResult,
  UpdateChannel,
  StagingDocument,
  StagingResult,
  SessionSnapshot,
  RestartWindowSnapshot,
  DesktopUpdateLockStatus,
  DesktopUpdatePhase,
  WindowUpdatePrepareReport,
  ListRecentResponse,
  FontPackStatus,
  BoardFontPackStatus,
  FavoritesData,
  PlatformInfo,
  SyncConfigFile,
  SyncProviderConfig,
  SyncStatus,
  SyncTrashItem,
  BackupInfo,
  HistoryConfigView,
  HistoryMode,
  HistoryOptionsInput,
  HistoryListResult,
  HistoryReadResult,
  HistoryUsage,
  HistoryCheckpointReason,
  TabDragResult,
  TabTransferTarget,
  LocalSearchNameResult,
  LocalSearchContentResult,
  LocalSearchDrive,
} from './types';

// ── 窗口（S04 打开队列 + 迁移协议） ──

/** Linux 打开文件/文件夹时显式显示 GTK 路径输入框；取消返回 null。 */
export function openLinuxPathDialog(directory: boolean, filters: DialogFilter[] = []): Promise<string[] | null> {
  return invoke<string[] | null>('open_linux_path_dialog', { directory, filters });
}

/** 监听就绪握手：返回 consumer 代际与启动模式；不显示窗口、不消费请求 */
export function windowListenersReady(label: string): Promise<WindowBootDto> {
  return invoke<WindowBootDto>('window_listeners_ready', { label });
}

/** 壳就绪：只负责基础 DOM/主题已应用后的 show/focus */
export function windowShellReady(label: string): Promise<void> {
  return invoke<void>('window_shell_ready', { label });
}

/** 非破坏读取本窗口未确认请求（批量上限默认 32；旧 consumer 返回 null） */
export function listOpenRequests(
  label: string,
  consumerId: string,
  limit?: number,
): Promise<OpenRequestItemDto[] | null> {
  return invoke<OpenRequestItemDto[] | null>('list_open_requests', {
    label,
    consumerId,
    limit: limit ?? null,
  });
}

/** 幂等确认打开请求：业务处理有明确结果才调用 */
export function ackOpenRequest(
  label: string,
  consumerId: string,
  requestId: string,
  outcome: OpenOutcome,
): Promise<boolean> {
  return invoke<boolean>('ack_open_request', { label, consumerId, requestId, outcome });
}

/** 前端入队打开请求（拖拽 / 文件对话框来源） */
export function enqueueOpenRequests(
  label: string,
  paths: string[],
  source: OpenRequestSource,
  cwd?: string | null,
): Promise<[string, number]> {
  return invoke<[string, number]>('enqueue_open_requests', {
    label,
    paths,
    cwd: cwd ?? null,
    source,
  });
}

export function createWindow(intent: WindowIntent): Promise<CreateWindowResponse> {
  return invoke<CreateWindowResponse>('create_window', { intent });
}

// ── 文档迁移（transferId 协议） ──

/** 发起迁移：源 flush 权威内容后携带完整载荷调用 */
export function beginDocumentTransfer(
  sourceLabel: string,
  doc: TransferredDocument,
  expectedRevision: number,
  target?: TabTransferTarget,
): Promise<BeginTransferResponse> {
  return invoke<BeginTransferResponse>('begin_document_transfer', {
    sourceLabel,
    doc,
    expectedRevision,
    targetLabel: target?.targetLabel ?? null,
    position: target?.position ?? null,
  });
}

/** 原生系统拖放只传票据；正文继续通过迁移协议发送。 */
export function startTabDrag(key: string, image: string, displayName: string): Promise<TabDragResult> {
  return invoke<TabDragResult>('start_tab_drag', { key, image, displayName });
}

/** 判断并消费内部票据，避免把临时票据当作普通文件打开。 */
export function claimTabDrop(paths: string[], beforeKey: string | null): Promise<boolean> {
  return invoke<boolean>('claim_tab_drop', { paths, beforeKey });
}

/** 目标初始化或重载后补拉，避免丢失迁移唤醒事件。 */
export function listIncomingTransfers(): Promise<string[]> {
  return invoke<string[]>('list_incoming_transfers');
}

/** 目标窗口一次性拉取迁移载荷 */
export function takeTransferPayload(
  label: string,
  transferId: string,
): Promise<TransferredDocument | null> {
  return invoke<TransferredDocument | null>('take_transfer_payload', { label, transferId });
}

/** 目标回报 prepared：后端原子切换所有权并标 committed，通知双方 */
/**
 * 目标回报 prepared：后端原子校验并切换所有权，committed 后本窗口解锁。
 * @param actualRevision 目标从载荷读取的修订版本——与源捕获的 expected_revision
 *        对账（🔴 N01：不一致说明载荷在接纳途中被替换，后端按中止处理）
 */
export function prepareTransferComplete(
  label: string,
  transferId: string,
  actualRevision?: number,
): Promise<TransferStatusDto> {
  return invoke<TransferStatusDto>('prepare_transfer_complete', {
    label,
    transferId,
    actualRevision: actualRevision ?? null,
  });
}

/** 中止迁移（committed 后拒绝） */
export function abortTransfer(
  label: string,
  transferId: string,
  reason: string,
): Promise<TransferStatusDto> {
  return invoke<TransferStatusDto>('abort_transfer', { label, transferId, reason });
}

/** 查询迁移状态（源窗口等待确认用） */
export function queryTransfer(transferId: string): Promise<TransferStatusDto | null> {
  return invoke<TransferStatusDto | null>('query_transfer', { transferId });
}

export function focusWindow(label: string): Promise<void> {
  return invoke<void>('focus_window', { label });
}

export function closeWindow(label: string): Promise<void> {
  return invoke<void>('close_window', { label });
}

/** 注册全局唤起窗口快捷键（空字符串取消）；被占用或无法识别时抛出原因 */
export function setShowWindowShortcut(shortcut: string): Promise<void> {
  return invoke<void>('set_show_window_shortcut', { shortcut });
}

/** 开启 / 关闭当前窗口的自动贴边（极窄模式）；桌面环境不支持时抛出原因 */
export function setEdgeDock(enabled: boolean): Promise<void> {
  return invoke<void>('set_edge_dock', { enabled });
}

/** 极窄模式由 Rust 驱动标题栏拖动（避开系统贴靠 / 平铺），按下时开始；constrain 为真时不允许拖出桌面 */
export function beginDockDrag(constrain: boolean): Promise<void> {
  return invoke<void>('begin_dock_drag', { constrain });
}

/** 结束自动贴边的拖动（松开鼠标或失去指针捕获） */
export function endDockDrag(): Promise<void> {
  return invoke<void>('end_dock_drag');
}

/** 显示 / 隐藏当前窗口的 macOS 红绿灯（沉浸阅读隐藏外壳时使用，其它平台为空操作） */
export function setTrafficLightsHidden(hidden: boolean): Promise<void> {
  return invoke<void>('set_traffic_lights_hidden', { hidden });
}

// ── 文档注册表 ──

export function registerDocument(
  label: string,
  key: string,
  kind: string,
): Promise<RegisterResult> {
  return invoke<RegisterResult>('register_document', { label, key, kind });
}

export function unregisterDocument(label: string, key: string): Promise<void> {
  return invoke<void>('unregister_document', { label, key });
}

export function reconcileDocuments(label: string, keys: string[]): Promise<ReconcileResult> {
  return invoke<ReconcileResult>('reconcile_documents', { label, keys });
}

export function setDocumentDirty(key: string, isDirty: boolean): Promise<void> {
  return invoke<void>('set_document_dirty', { key, isDirty });
}

// 🔴 wire 类型修正：Rust find_document_owner 返回 Option<String>，
//    JSON 序列化结果就是 string | null 本身，不是 { ownerLabel } 包装对象。
export function findDocumentOwner(key: string): Promise<string | null> {
  return invoke<string | null>('find_document_owner', { key });
}

/** 查询当前进程内所有窗口已打开的文档路径 */
export function listOpenDocuments(): Promise<string[]> {
  return invoke<string[]>('list_open_documents');
}

// ── 文件 I/O ──

export function readDocument(path: string): Promise<DocumentPayload> {
  return invoke<DocumentPayload>('read_document', { path });
}

/** XMind 直接打开复用应用文件层，不依赖文件选择器临时授予的插件路径权限。 */
export async function readXmindFile(path: string): Promise<Uint8Array> {
  return new Uint8Array(await invoke<ArrayBuffer>('read_xmind_file', { path }));
}

/** 插件查看器按需读取二进制，不进入文本编码和保存路径。 */
export async function readPreviewFile(path: string): Promise<Uint8Array> {
  return new Uint8Array(await invoke<ArrayBuffer>('read_preview_file', { path }));
}

/** 导出附件与备份文件使用原始字节，原生端约束文件必须位于选定的目录。 */
export async function readNoteArchiveFile(path: string, root: string): Promise<Uint8Array> {
  return new Uint8Array(await invoke<ArrayBuffer>('read_note_archive_file', { path, root }));
}

/** 网页端直接流式上传压缩包条目，移动与桌面复用原始字节写入。 */
export function writeNoteArchiveFile(path: string, bytes: Uint8Array): Promise<WriteResult> {
  return IS_WEB ? invoke<WriteResult>('write_note_archive_file', { path, bytes }) : saveBinaryFile(path, bytes);
}

/** PDF 每次最多读取 1 MiB，避免大文件在宿主与插件间完整复制。 */
export async function readPdfFileRange(path: string, begin: number, end: number, size: number): Promise<Uint8Array> {
  return new Uint8Array(await invoke<ArrayBuffer>('read_pdf_file_range', { path, begin, end, size }));
}

export function probeDocument(path: string): Promise<ProbeResult> {
  return invoke<ProbeResult>('probe_document', { path });
}

/**
 * S07 统一文件准备：读盘前归属查询（本窗口在途/已开、其他窗口已开直接返回）、
 * 在途去重、blocking worker 读取与判别。
 */
export function prepareDocument(label: string, path: string): Promise<PreparedDocument> {
  return invoke<PreparedDocument>('prepare_document', { label, path });
}

export function writeDocument(
  path: string,
  content: string,
  encoding: Encoding,
  eol: Eol,
): Promise<WriteResult> {
  return invoke<WriteResult>('write_document', { path, content, encoding, eol });
}

// 保存二进制文件（如粘贴或插入的图片数据）
// 桌面与移动端以原始字节正文传输、路径放在请求头：原先转成 JSON 数字数组并在主线程反序列化，
// 3 MB 截图要约 0.7 秒且期间界面卡住，二进制正文约 50 毫秒。网页端适配层仍按原接口转为 Base64 上传。
export function saveBinaryFile(
  path: string,
  data: Uint8Array | number[],
): Promise<WriteResult> {
  if (IS_WEB) {
    return invoke<WriteResult>('save_binary_file', {
      path,
      data: Array.from(data),
    });
  }
  const bytes = data instanceof Uint8Array ? data : Uint8Array.from(data);
  return invoke<WriteResult>('save_binary_file_raw', bytes, {
    headers: { 'x-nb-path': encodeURIComponent(path) },
  });
}

// 把当前窗口的打印版式（@media print）直接写成 PDF（Windows / macOS / Linux 桌面端支持）
export function printWindowToPdf(path: string, imagePixels = 0): Promise<void> {
  return invoke<void>('print_window_to_pdf', { path, imagePixels });
}

export function readDir(path: string, showHidden: boolean): Promise<FileTreeNode[]> {
  return invoke<FileTreeNode[]>('read_dir', { path, showHidden });
}

export function createFile(
  dir: string,
  name: string,
  template: string,
): Promise<DocumentPayload> {
  return invoke<DocumentPayload>('create_file', { dir, name, template });
}

export function createDir(dir: string, name: string): Promise<void> {
  return invoke<void>('create_dir', { dir, name });
}

export function renamePath(from: string, to: string): Promise<void> {
  return invoke<void>('rename_path', { from, to });
}

export function moveToTrash(path: string, requireSyncTrash = false): Promise<void> {
  return invoke<void>('move_to_trash', { path, requireSyncTrash });
}

export function pathExists(path: string): Promise<PathExistsResult> {
  return invoke<PathExistsResult>('path_exists', { path });
}

export function revealInExplorer(path: string): Promise<void> {
  return invoke<void>('reveal_in_explorer', { path });
}

export function openWithDefaultApp(path: string): Promise<void> {
  return invoke<void>('open_with_default_app', { path });
}

// ── 系统剪贴板（桌面端原生格式） ──

/** 复制本地图片文件的位图：只传路径，由原生端读盘解码（不经 IPC 传输像素） */
export function clipboardWriteImageFile(path: string): Promise<void> {
  return invoke<void>('clipboard_write_image_file', { path });
}

/** 复制图片位图：正文为原始文件字节（PNG / JPEG / GIF / WebP / BMP / ICO），由原生端解码 */
export function clipboardWriteImageEncoded(bytes: Uint8Array): Promise<void> {
  return invoke<void>('clipboard_write_image', bytes, { headers: { 'x-nb-encoding': 'encoded' } });
}

/** 复制图片位图：正文为自上而下的 RGBA 像素（每像素 4 字节、非预乘），宽高放在请求头 */
export function clipboardWriteImagePixels(rgba: Uint8Array, width: number, height: number): Promise<void> {
  return invoke<void>('clipboard_write_image', rgba, {
    headers: { 'x-nb-encoding': 'rgba', 'x-nb-width': String(width), 'x-nb-height': String(height) },
  });
}

/** 把文件以「文件」形式放入系统剪贴板，可在文件管理器或聊天软件中直接粘贴 */
export function clipboardWriteFiles(paths: string[]): Promise<void> {
  return invoke<void>('clipboard_write_files', { paths });
}

// ── 设置与系统 ──

export function loadSettings(): Promise<Settings> {
  return invoke<Settings>('load_settings');
}

export function saveSettings(settings: Settings): Promise<number> {
  return invoke<number>('save_settings', { settings });
}

// ── 暂存 ──

/** 获取内置默认暂存目录，供设置页恢复默认。 */
export function getDefaultStagingDirectory(): Promise<string> {
  return invoke<string>('get_default_staging_directory');
}

/** 创建并返回当前设置对应的暂存目录。 */
export function ensureStagingDirectory(): Promise<string> {
  return invoke<string>('ensure_staging_directory');
}

/** 使用系统文件管理器打开当前暂存目录。 */
export function openStagingDirectory(): Promise<string> {
  return invoke<string>('open_staging_directory');
}

/** 批量写入未保存文档，并返回可复用的暂存路径。 */
export function stashDocuments(documents: StagingDocument[]): Promise<StagingResult[]> {
  return invoke<StagingResult[]>('stash_documents', { documents });
}

/** 正常保存或明确丢弃后清理本次编辑会话的暂存副本。 */
export function deleteStagedFile(path: string): Promise<void> {
  return invoke<void>('delete_staged_file', { path });
}

export function listSystemFonts(forceRefresh?: boolean, allowBrowserPrompt = false): Promise<FontFamily[]> {
  // 浏览器权限仅由字体下拉的明确操作请求，插件页后台检测不得弹出权限对话框。
  return invoke<FontFamily[]>('list_system_fonts', { forceRefresh: forceRefresh ?? null, allowBrowserPrompt });
}

/** 查询字体包状态；验证未完成时返回 verifying（SHA 在后台 worker 执行） */
export function getFontPackStatus(): Promise<FontPackStatus> {
  return invoke<FontPackStatus>('get_font_pack_status');
}

/** 显式修复/刷新：使后端缓存失效并强制重验 */
export function refreshFontPackStatus(): Promise<FontPackStatus> {
  return invoke<FontPackStatus>('refresh_font_pack_status');
}

/** 从固定 GitHub Release 下载、校验并原子安装应用字体包。 */
export function downloadFontPack(): Promise<FontPackStatus> {
  return invoke<FontPackStatus>('download_font_pack');
}

/** 导入离线 ZIP；Rust 端仍执行与在线包相同的固定哈希校验。 */
export function importFontPack(sourcePath: string): Promise<FontPackStatus> {
  return invoke<FontPackStatus>('import_font_pack', { sourcePath });
}

/** 删除当前应用字体包，不会触碰 Windows 系统字体。 */
export function removeFontPack(): Promise<FontPackStatus> {
  return invoke<FontPackStatus>('remove_font_pack');
}

/** 查询画板手写字体包（小赖）状态；后端逐文件校验大小与 SHA-256。 */
export function getBoardFontPackStatus(): Promise<BoardFontPackStatus> {
  return invoke<BoardFontPackStatus>('get_board_font_pack_status');
}

/** 下载、校验并原子安装画板手写字体包。 */
export function downloadBoardFontPack(): Promise<BoardFontPackStatus> {
  return invoke<BoardFontPackStatus>('download_board_font_pack');
}

/** 删除画板手写字体包。 */
export function removeBoardFontPack(): Promise<BoardFontPackStatus> {
  return invoke<BoardFontPackStatus>('remove_board_font_pack');
}

// ── 会话 ──

export function loadSession(): Promise<SessionSnapshot | null> {
  return invoke<SessionSnapshot | null>('load_session');
}

export function saveSession(session: SessionSnapshot): Promise<void> {
  return invoke<void>('save_session', { session });
}

/** 完成恢复或关闭功能开关时清理最近关闭窗口快照。 */
export function clearSession(): Promise<void> {
  return invoke<void>('clear_session');
}

/** 非破坏读取本窗口的更新重启恢复快照（消费完成后需调用 ackRestartWindowSnapshot）。 */
export function getRestartWindowSnapshot(): Promise<RestartWindowSnapshot | null> {
  return invoke<RestartWindowSnapshot | null>('get_restart_window_snapshot');
}

/** 确认本窗口已完成更新重启恢复快照消费。 */
export function ackRestartWindowSnapshot(): Promise<void> {
  return invoke<void>('ack_restart_window_snapshot');
}

export function listRecent(): Promise<ListRecentResponse> {
  return invoke<ListRecentResponse>('list_recent');
}

export function pushRecent(path: string, isDir: boolean): Promise<void> {
  return invoke<void>('push_recent', { path, isDir });
}

export function writeDraft(key: string, content: string, kind: string): Promise<void> {
  return invoke<void>('write_draft', { key, content, kind });
}

export function deleteDraft(key: string): Promise<void> {
  return invoke<void>('delete_draft', { key });
}

export function listDrafts(): Promise<unknown[]> {
  return invoke<unknown[]>('list_drafts');
}

// ── 收藏夹 ──

export function loadFavorites(): Promise<FavoritesData> {
  return invoke<FavoritesData>('load_favorites');
}

export function saveFavorites(favorites: FavoritesData): Promise<void> {
  return invoke<void>('save_favorites', { favorites });
}

// ── 应用更新与外部链接 ──

// 指定渠道检查最新版本，不提前改写设置；未传渠道时兼容原有调用。
export function checkForUpdates(channel?: UpdateChannel): Promise<UpdateCheckResult> {
  return invoke<UpdateCheckResult>('check_for_updates', { channel });
}

// Android 下载 APK 并调起系统安装器。
export function downloadAndInstallUpdate(params: {
  downloadUrl: string;
  assetName: string;
  installerSize?: number | null;
}): Promise<string> {
  return invoke<string>('download_and_install_update', {
    downloadUrl: params.downloadUrl,
    assetName: params.assetName,
    installerSize: params.installerSize ?? null,
  });
}

// 桌面先下载并验证官方更新包，再从同一个窗口应用已准备的更新。
export function stageDesktopUpdate(version: string, channel: UpdateChannel): Promise<string> {
  return invoke<string>('stage_desktop_update', { version, channel });
}

export function applyDesktopUpdate(id: string): Promise<void> {
  return invoke<void>('apply_desktop_update', { id });
}

/** 查询进程级桌面更新锁权威状态。 */
export function getDesktopUpdateStatus(): Promise<DesktopUpdateLockStatus> {
  return invoke<DesktopUpdateLockStatus>('get_desktop_update_status');
}

/** 申请或推进当前窗口持有的桌面更新锁。 */
export function beginDesktopUpdate(phase: DesktopUpdatePhase, version?: string | null): Promise<DesktopUpdateLockStatus> {
  return invoke<DesktopUpdateLockStatus>('begin_desktop_update', { phase, version: version ?? null });
}

/** 释放当前窗口持有的桌面更新锁。 */
export function releaseDesktopUpdate(): Promise<void> {
  return invoke<void>('release_desktop_update');
}

/** 向后端上报本窗口的更新前准备结果与快照。 */
export function reportDesktopUpdatePrepare(report: WindowUpdatePrepareReport): Promise<void> {
  return invoke<void>('report_desktop_update_prepare', { report });
}

// 使用系统默认浏览器打开外部超链接
export function openExternalUrl(url: string): Promise<boolean> {
  return invoke<boolean>('open_external_url', { url });
}

// ── 性能诊断（未启用时 Rust 侧为 no-op） ──

/** 批量上报 web 端 spans（时间原点为 performance.now，与 Rust 时钟分轴保存） */
export function recordWebSpans(label: string, spans: unknown[]): Promise<void> {
  return invoke<void>('record_web_spans', { label, spans });
}

/** 把当前进程已收集的全部 spans 批量写入临时目录，返回文件路径 */
export function dumpPerfSpans(reason: string): Promise<string | null> {
  return invoke<string | null>('dump_perf_spans', { reason });
}


// ── 平台信息与移动端原生桥接 ──

/** 获取平台信息（只读） */
export function getPlatformInfo(): Promise<PlatformInfo> {
  return invoke<PlatformInfo>('get_platform_info');
}

/** 确保默认工作区存在（首次创建写入欢迎笔记），返回路径 */
export function ensureDefaultWorkspace(): Promise<string> {
  return invoke<string>('ensure_default_workspace');
}

/** 移动端创建目录并验证读写，本地备份还需排除同步目录。 */
export function prepareMobileDirectory(path: string, backupSource?: string): Promise<void> {
  return invoke<void>('prepare_mobile_directory', { path, backupSource: backupSource ?? null });
}

/** 申请外部存储完整访问权限（Android 跳转系统设置页） */
export function requestAllFilesAccess(): Promise<void> {
  return invoke<void>('request_all_files_access');
}

/** 取出外部传入（打开方式 / 分享到本应用）的文件路径 */
export function takeIncomingFiles(): Promise<string[]> {
  return invoke<string[]>('take_incoming_files');
}

/** 调用系统分享面板分享文件（移动端） */
export function shareFile(path: string): Promise<void> {
  return invoke<void>('share_file', { path });
}

/** 将应用退到后台（Android 首页返回键） */
export function moveAppToBackground(): Promise<void> {
  return invoke<void>('move_app_to_background');
}

/** 兼容不支持手动键盘策略的 Android WebView。 */
export function showEditorKeyboard(): Promise<void> {
  return invoke<void>('show_editor_keyboard');
}

/** 设置系统栏背景色与图标深浅（Android，跟随应用主题） */
export function setSystemBarStyle(color: string, dark: boolean): Promise<void> {
  return invoke<void>('set_system_bar_style', { color, dark });
}

// ── 多端同步与备份 ──

export function syncGetConfig(): Promise<SyncConfigFile> {
  return invoke<SyncConfigFile>('sync_get_config');
}

/** 保存同步与备份配置（返回 Rust 校正后的配置） */
export function syncSaveConfig(config: SyncConfigFile): Promise<SyncConfigFile> {
  return invoke<SyncConfigFile>('sync_save_config', { config });
}

/** 测试远端连接（不保存配置），成功返回提示文本 */
export function syncTestConnection(provider: SyncProviderConfig): Promise<string> {
  return invoke<string>('sync_test_connection', { provider });
}

/** 立即同步（结果通过 nb://sync-report 事件返回） */
export function syncNow(): Promise<void> {
  return invoke<void>('sync_now');
}

/** 消费一次性更新确认；后台重新校验两端内容变化后才执行同步。 */
export function syncResolveUpdates(id: string, accept: boolean): Promise<void> {
  return invoke<void>('sync_resolve_updates', { id, accept });
}

export function syncGetStatus(): Promise<SyncStatus> {
  return invoke<SyncStatus>('sync_get_status');
}

export function syncTrashList(): Promise<SyncTrashItem[]> {
  return invoke<SyncTrashItem[]>('sync_trash_list');
}

/** 从同步回收站恢复（重名时自动追加序号），返回恢复后的绝对路径 */
export function syncTrashRestore(id: string): Promise<string> {
  return invoke<string>('sync_trash_restore', { id });
}

export function syncTrashDelete(id: string): Promise<void> {
  return invoke<void>('sync_trash_delete', { id });
}

export function syncTrashEmpty(): Promise<number> {
  return invoke<number>('sync_trash_empty');
}

/** 立即备份（结果通过 nb://sync-report 事件返回） */
export function backupNow(): Promise<void> {
  return invoke<void>('backup_now');
}

export function backupList(): Promise<BackupInfo[]> {
  return invoke<BackupInfo[]>('backup_list');
}

export function backupDelete(name: string): Promise<void> {
  return invoke<void>('backup_delete', { name });
}

/** 恢复备份：targetDir 为空表示恢复到同步目录 */
export function backupRestore(name: string, targetDir: string | null): Promise<string> {
  return invoke<string>('backup_restore', { name, targetDir });
}

// ── 文档历史记录 ──

export function historyGetConfig(): Promise<HistoryConfigView> {
  return invoke<HistoryConfigView>('history_get_config');
}

/** 切换模式（关闭时删除全部历史） */
export function historySetMode(mode: HistoryMode): Promise<HistoryConfigView> {
  return invoke<HistoryConfigView>('history_set_mode', { mode });
}

export function historySetOptions(options: HistoryOptionsInput): Promise<HistoryConfigView> {
  return invoke<HistoryConfigView>('history_set_options', { options });
}

export function historyList(path: string): Promise<HistoryListResult> {
  return invoke<HistoryListResult>('history_list', { path });
}

export function historyRead(path: string, entryId: string): Promise<HistoryReadResult> {
  return invoke<HistoryReadResult>('history_read', { path, entryId });
}

/** 检查点：close 封口当前版本；before-restore 记录未保存内容；restore 标记下一次写盘为还原 */
export function historyCheckpoint(
  path: string,
  reason: HistoryCheckpointReason,
  content?: string | null,
  restoredFrom?: string | null,
): Promise<void> {
  return invoke<void>('history_checkpoint', { path, reason, content: content ?? null, restoredFrom: restoredFrom ?? null });
}

export function historyPin(path: string, entryId: string, pinned: boolean): Promise<void> {
  return invoke<void>('history_pin', { path, entryId, pinned });
}

export function historyDeleteEntry(path: string, entryId: string): Promise<void> {
  return invoke<void>('history_delete_entry', { path, entryId });
}

export function historyUsage(): Promise<HistoryUsage> {
  return invoke<HistoryUsage>('history_usage');
}

export function historyClearAll(): Promise<void> {
  return invoke<void>('history_clear_all');
}

// ── 本地文件搜索（桌面端搜索本机磁盘；网页端由服务器按用户权限搜索） ──

/** 文件名搜索；seq 为本窗口递增序号，被更新的查询取代时返回 null */
export function localSearchNames(query: string, seq: number, limit?: number): Promise<LocalSearchNameResult | null> {
  return invoke<LocalSearchNameResult | null>('local_search_names', { query, seq, limit: limit ?? null });
}

/** 内容搜索；被更新的查询取代时返回 null */
export function localSearchContent(query: string, seq: number, limit?: number): Promise<LocalSearchContentResult | null> {
  return invoke<LocalSearchContentResult | null>('local_search_content', { query, seq, limit: limit ?? null });
}

/** 列出可添加为索引位置的磁盘 */
export function localSearchDrives(): Promise<LocalSearchDrive[]> {
  return invoke<LocalSearchDrive[]>('local_search_drives');
}

/** 网页端：管理员开启或关闭整个实例的全局搜索，返回生效后的状态 */
export function setWebSearchEnabled(enabled: boolean): Promise<boolean> {
  return invoke<boolean>('local_search_web_set_enabled', { enabled });
}

// 主题资源独立于笔记和设置；使用二进制 IPC，避免大数组 JSON 化。
export function systemAccent(): Promise<string | null> {
  return IS_WEB ? Promise.resolve(null) : invoke('system_accent');
}

export async function saveWallpaper(id: string, blob: Blob) {
  const body = new Blob([id, blob]);
  // Android 只能用 postMessage，临时编码避免展开成庞大的 JSON 数组。
  if (TARGET_PLATFORM === 'android') {
    const encoded = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(body);
    });
    await invoke('save_wallpaper', { encoded });
    return;
  }
  await invoke('save_wallpaper', new Uint8Array(await body.arrayBuffer()));
}

export async function readWallpaper(id: string) {
  const data = await invoke<ArrayBuffer | number[]>('read_wallpaper', { id });
  return new Blob([Array.isArray(data) ? new Uint8Array(data) : data]);
}

export function removeWallpaper(id: string) {
  return invoke<void>('remove_wallpaper', { id });
}

/** 原生端只在用户点击导入时请求，响应不经过 JSON 字符串。 */
export async function downloadWallpaper(url: string, headers: [string, string][]) {
  const data = await invoke<ArrayBuffer | number[]>('download_wallpaper', { url, headers });
  return new Blob([Array.isArray(data) ? new Uint8Array(data) : data]);
}
