// 网页构建专属平台适配：替换 Tauri 的 IPC / 文件选择器 / 窗口接口。
// 原生构建不会引用本文件，服务器文件使用虚拟 POSIX 路径，浏览器本地文件需显式上传。
import { DEFAULT_SETTINGS, migrateSettings } from '../stores/settingsStore';
import type { FileTreeNode, Settings, OpenRequestItemDto, WindowIntent } from '../core/ipc/types';
import { useDocumentStore } from '../stores/documentStore';
import { installWebClipboardFallback } from './clipboard';
import './web.css';
import { browserSystemFonts } from './fonts';
import { SHARED_ROOT, isMultiUser, setWebAccount, type WebAccount } from '../features/account/accountState';
import { useLocalSearchStore } from '../features/localSearch/localSearchStore';

const ROOT = '/workspace';
/** 普通 HTTP 部署也可生成随机标识；randomUUID 只在安全上下文中可用。 */
function randomId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
const label = `web-${randomId()}`;
// Worker 只复用 Markdown 扩展，不持有页面存储或发送 HTTP 请求，使用独立临时身份即可。
const clientId = (typeof localStorage !== 'undefined' && localStorage.getItem('nb-web-client')) || randomId();
if (typeof localStorage !== 'undefined') localStorage.setItem('nb-web-client', clientId);
const revisions = new Map<string, string>();
const readVersions = new Map<string, Array<{ content: string; revision: string }>>();
const registrations = new Set<string>();
const queue: OpenRequestItemDto[] = [];
const events = new EventTarget();
let sequence = 0;
let syncAvailable = false;

/** 启动时读取服务能力；未设账号、非管理员或工作进程未构建时不给出可操作的同步入口。 */
export function canUseWebSync(): boolean { return syncAvailable; }

const WEB_OPEN_HANDOFF_PREFIX = 'nb-web-open-handoff:';
const WEB_OPEN_HANDOFF_TTL_MS = 2 * 60_000;

/** 清理过期的跨标签页打开手递载荷 */
function pruneExpiredWebHandoffs(): void {
  if (typeof localStorage === 'undefined') return;
  const now = Date.now();
  const keysToRemove: string[] = [];
  for (let i = 0; i < localStorage.length; i += 1) {
    const k = localStorage.key(i);
    if (!k || !k.startsWith(WEB_OPEN_HANDOFF_PREFIX)) continue;
    try {
      const parsed = JSON.parse(localStorage.getItem(k) || 'null') as { createdAt?: number } | null;
      if (!parsed || typeof parsed.createdAt !== 'number' || now - parsed.createdAt > WEB_OPEN_HANDOFF_TTL_MS) {
        keysToRemove.push(k);
      }
    } catch {
      keysToRemove.push(k);
    }
  }
  keysToRemove.forEach((k) => localStorage.removeItem(k));
}

/** 消费新标签页 URL 上的 openToken，将待打开文件路径写入本地队列 */
function consumeWebOpenToken(): void {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
  pruneExpiredWebHandoffs();
  const url = new URL(location.href);
  const token = url.searchParams.get('openToken');
  if (!token) return;
  const storageKey = `${WEB_OPEN_HANDOFF_PREFIX}${token}`;
  const raw = localStorage.getItem(storageKey);
  localStorage.removeItem(storageKey);
  url.searchParams.delete('openToken');
  const nextUrl = `${url.pathname}${url.search}${url.hash}`;
  window.history.replaceState(null, '', nextUrl);
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw) as { paths?: unknown };
    const paths = Array.isArray(parsed.paths)
      ? parsed.paths.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : [];
    if (paths.length === 0) return;
    const batchId = randomId();
    for (const filePath of paths) {
      queue.push({
        request: { path: filePath, source: 'dialog', requestId: randomId(), batchId, sequence: ++sequence, cwd: null },
        queueVersion: sequence,
      });
    }
  } catch {
    // 手递载荷损坏时静默忽略，新标签页正常启动
  }
}

/** 在 React 启动前连接同步事件，身份验证沿用页面 HTTP Basic 登录状态。 */
export async function initializeWebRuntime(): Promise<void> {
  // 服务器 IP + HTTP 也能复制文本；图片复制和主动粘贴仍遵循浏览器 HTTPS 权限限制。
  installWebClipboardFallback();
  // 在 window_listeners_ready 之前消费新窗口打开意图，保证启动模式判定为 explicit-open
  consumeWebOpenToken();
  const capabilities = await request<{ syncAvailable: boolean; authEnabled: boolean; historyAvailable?: boolean; account?: WebAccount | null; searchAvailable?: boolean; searchEnabled?: boolean }>('web_capabilities');
  syncAvailable = capabilities.syncAvailable;
  // 旧部署没有返回能力字段时仍保留入口。
  document.documentElement.dataset.historyAvailable = String(capabilities.historyAvailable !== false);
  setWebAccount(capabilities.authEnabled ? capabilities.account ?? null : null);
  // 全局搜索由管理员在服务器上开启，资源管理器按钮与搜索面板据此显示
  useLocalSearchStore.getState().setWebState({ available: !!capabilities.searchAvailable, enabled: !!capabilities.searchEnabled });
  // 未启用多端同步的部署仍可能提供历史记录：同样需要事件流刷新版本列表
  if (syncAvailable || capabilities.historyAvailable) {
    const stream = new EventSource('/api/events');
    stream.onmessage = (message) => {
      const event = JSON.parse(message.data) as { event: string; payload: unknown };
      emit(event.event, event.payload);
    };
    window.addEventListener('pagehide', () => stream.close(), { once: true });
  }
}

let redirecting = false;
/**
 * 会话失效（被管理员停用、改密或过期）时回到登录页，登录后返回当前地址。
 * 只跳转一次：有未保存内容时用户可在离开确认中取消，后台轮询不会反复弹出确认。
 */
function redirectToLogin(): never {
  if (!redirecting) {
    redirecting = true;
    location.assign(`/login?next=${encodeURIComponent(location.pathname + location.search)}`);
  }
  throw new Error('登录已失效，请刷新页面重新登录');
}

/** HTTP 调用保留服务器错误，认证由同源会话 Cookie 处理，不把密码写入前端存储。 */
async function request<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  const response = await fetch('/api/command', {
    method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-NoteBoard-Request': '1', 'X-NoteBoard-Client': clientId },
    body: JSON.stringify({ command, args }),
  });
  if (response.status === 401) redirectToLogin();
  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: `请求失败（${response.status}）` }));
    throw new Error(error.error);
  }
  return (await response.json()).result as T;
}

/** 浏览器关闭/刷新无法等待异步弹窗，使用原生离开确认并依靠已有增量暂存恢复。 */
// 后台 Markdown 准备也会加载共享扩展依赖；只有页面上下文注册离开确认。
if (typeof window !== 'undefined') window.addEventListener('beforeunload', (event) => {
  if ([...useDocumentStore.getState().documents.values()].some((document) => document.isDirty || document.key.startsWith('untitled:') && !!document.content)) {
    event.preventDefault();
    event.returnValue = '';
  }
});

/** 本页事件沿用原生契约，监听返回的注销函数可安全重复调用。 */
export async function listen<T>(name: string, callback: (event: { payload: T }) => void): Promise<() => void> {
  const handler = (event: Event) => callback({ payload: (event as CustomEvent<T>).detail });
  events.addEventListener(name, handler);
  return () => events.removeEventListener(name, handler);
}

/** 派发本页业务事件，供平台无关的插件状态广播复用。 */
export function emit(name: string, payload?: unknown): void {
  events.dispatchEvent(new CustomEvent(name, { detail: payload }));
}

/** 统一生成经过认证、无磁盘路径泄露的附件 URL。 */
export function convertFileSrc(filePath: string): string {
  return `/api/file?path=${encodeURIComponent(filePath)}`;
}

/** 图表导出继续使用项目已有的浏览器下载分支。 */
export function isTauri(): boolean { return false; }

/** 编辑器不拥有桌面窗口；必要的全屏能力映射到浏览器 Fullscreen API。 */
const browserWindow = {
  label,
  isMaximized: async () => !!document.fullscreenElement,
  isFullscreen: async () => !!document.fullscreenElement,
  toggleMaximize: async () => { if (document.fullscreenElement) await document.exitFullscreen(); else await document.documentElement.requestFullscreen(); },
  setFullscreen: async (enabled: boolean) => { if (enabled && !document.fullscreenElement) await document.documentElement.requestFullscreen(); else if (!enabled && document.fullscreenElement) await document.exitFullscreen(); },
  onResized: async (callback: () => void) => { window.addEventListener('resize', callback); return () => window.removeEventListener('resize', callback); },
  setTitle: async (title: string) => { document.title = title; },
};
export function getCurrentWindow(): typeof browserWindow { return browserWindow; }

// 极窄模式等桌面窗口能力在网页端不启用，仅补齐导出以通过打包时的具名导入检查。
export async function availableMonitors(): Promise<never[]> { return []; }
export class LogicalSize { constructor(public width: number, public height: number) {} }
export class PhysicalPosition { constructor(public x: number, public y: number) {} }

/** 浏览器不提供原生文件路径拖拽事件；图片粘贴/拖拽仍由编辑器现有逻辑处理。 */
export function getCurrentWebview() { return { onDragDropEvent: async () => () => {} }; }
export async function onBackButtonPress() { return () => {}; }

/** 将文件显式下载到访问者设备，隔离服务器文件和浏览器本地文件。 */
export function downloadWebFile(filePath: string): void {
  const anchor = document.createElement('a');
  anchor.href = `${convertFileSrc(filePath)}&download=1`;
  anchor.download = filePath.split('/').pop() || 'NoteBoard';
  // 应用会捕获 a.click，直接给独立窗口导航可绕开应用内链接路由。
  window.open(anchor.href, '_blank', 'noopener,noreferrer');
}

/** 网页 IPC：窗口状态保留在本页，文件与共享配置通过同源服务持久化。 */
export async function invoke<T>(command: string, rawArgs: Record<string, unknown> = {}): Promise<T> {
  const args = { ...rawArgs };
  let result: unknown;
  switch (command) {
    case 'window_listeners_ready':
      result = { protocolVersion: 1, consumerId: label, startupMode: queue.length ? 'explicit-open' : 'empty', transferId: null, queueVersion: sequence, isSoleWindow: true, hasRestartSnapshot: false };
      break;
    case 'window_shell_ready': {
      const { useExplorerStore } = await import('../features/explorer/explorerStore');
      if (!useExplorerStore.getState().root) useExplorerStore.getState().setRoot(ROOT, await request('read_dir', { path: ROOT, showHidden: false }));
      break;
    }
    case 'enqueue_open_requests': {
      const batchId = randomId();
      for (const path of args.paths as string[]) queue.push({ request: { path, source: 'dialog', requestId: randomId(), batchId, sequence: ++sequence, cwd: null }, queueVersion: sequence });
      emit('nb://open-requests-available', { queueVersion: sequence });
      result = [batchId, sequence];
      break;
    }
    case 'list_open_requests': result = queue.slice(0, 32); break;
    case 'ack_open_request': {
      const index = queue.findIndex((item) => item.request.requestId === args.requestId);
      if (index >= 0) queue.splice(index, 1);
      result = true;
      break;
    }
    case 'register_document': registrations.add(String(args.key)); result = { type: 'ok' }; break;
    case 'unregister_document': registrations.delete(String(args.key)); revisions.delete(String(args.key)); readVersions.delete(String(args.key)); break;
    case 'find_document_owner': result = registrations.has(String(args.key)) ? label : null; break;
    case 'list_open_documents': result = [...registrations]; break;
    case 'reconcile_documents': {
      const removed = [...registrations].filter((key) => !(args.keys as string[]).includes(key));
      removed.forEach((key) => registrations.delete(key));
      result = { removed };
      break;
    }
    case 'set_document_dirty': case 'record_web_spans': case 'focus_window':
    case 'ack_restart_window_snapshot': case 'release_desktop_update': case 'report_desktop_update_prepare': break;
    case 'get_restart_window_snapshot': result = null; break;
    case 'get_desktop_update_status': result = { state: 'idle' }; break;
    case 'begin_desktop_update': result = { state: 'updating', ownerLabel: label, phase: String(args.phase ?? 'downloading'), version: args.version ?? null }; break;
    case 'is_perf_spans_enabled': result = false; break;
    case 'dump_perf_spans': result = ''; break;
    case 'list_system_fonts': result = await browserSystemFonts(args.allowBrowserPrompt === true); break;
    case 'download_font_pack': case 'remove_font_pack':
      result = await request(command, args);
      emit('noteboard-font-pack-changed', result);
      break;
    case 'get_platform_info': result = { platform: 'web', isMobile: false, defaultWorkspace: ROOT, externalRoot: ROOT, allFilesAccess: false }; break;
    case 'ensure_default_workspace': result = ROOT; break;
    case 'take_incoming_files': result = []; break;
    case 'set_system_bar_style': break;
    case 'open_external_url': {
      const url = new URL(String(args.url));
      if (!['https:', 'http:', 'mailto:'].includes(url.protocol)) throw new Error('不支持的链接协议');
      window.open(url.href, '_blank', 'noopener,noreferrer');
      break;
    }
    case 'open_with_default_app': case 'share_file': downloadWebFile(String(args.path)); break;
    case 'reveal_in_explorer': case 'open_staging_directory': {
      const dir = command === 'open_staging_directory' ? await request<string>('ensure_staging_directory') : String(args.path).split('/').slice(0, -1).join('/') || ROOT;
      const { useExplorerStore } = await import('../features/explorer/explorerStore');
      const { useLayoutStore } = await import('../stores/layoutStore');
      useExplorerStore.getState().setRoot(dir, await request('read_dir', { path: dir, showHidden: true }));
      // 显式在文件管理器中定位或打开暂存目录时，展开左侧栏以便查看目标目录
      useLayoutStore.getState().setExplorerVisible(true);
      result = dir;
      break;
    }
    case 'create_window': {
      const intent = args.intent as WindowIntent | undefined;
      if (intent && intent.type === 'open-files' && Array.isArray(intent.paths) && intent.paths.length > 0) {
        pruneExpiredWebHandoffs();
        const token = randomId();
        const storageKey = `${WEB_OPEN_HANDOFF_PREFIX}${token}`;
        localStorage.setItem(storageKey, JSON.stringify({ paths: intent.paths, createdAt: Date.now() }));
        const sep = location.pathname.includes('?') ? '&' : '?';
        const opened = window.open(`${location.pathname}${sep}openToken=${encodeURIComponent(token)}`, '_blank', 'noopener,noreferrer');
        if (!opened) {
          localStorage.removeItem(storageKey);
          throw new Error('浏览器拦截了新窗口，请允许弹出窗口后重试');
        }
      } else {
        window.open(location.pathname, '_blank', 'noopener,noreferrer');
      }
      result = { label };
      break;
    }
    case 'close_window': window.close(); break;
    case 'read_xmind_file': {
      // 网页端继续使用受服务器工作区约束的二进制端点，与桌面返回相同的原始 ArrayBuffer。
      const path = String(args.path);
      if (!/\.xmind$/i.test(path)) throw new Error('此读取入口仅支持 .xmind 文件');
      const bytes = await readFile(path);
      result = bytes.buffer;
      break;
    }
    case 'read_preview_file': {
      // 专用查看端点按格式限额且流式发送，普通附件与上传的限制保持不变。
      const bytes = await readFile(String(args.path), { preview:true }); result = bytes.buffer; break;
    }
    case 'read_note_archive_file': {
      // 服务端仍按当前用户与共享路径校验每个文件，并执行工作区文件大小上限。
      const bytes = await readFile(String(args.path));
      result = bytes.buffer;
      break;
    }
    case 'write_note_archive_file': {
      // 复用现有独占上传，写入已存在的文件时服务端拒绝。
      const response = await fetch(`/api/upload?path=${encodeURIComponent(String(args.path))}`, {
        method: 'POST', credentials: 'same-origin', headers: { 'X-NoteBoard-Request': '1' },
        body: args.bytes as BodyInit,
      });
      if (response.status === 401) redirectToLogin();
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? '写入导入文件失败');
      result = payload;
      break;
    }
    case 'read_pdf_file_range': {
      // 只接受精确的 206 响应，防止代理忽略 Range 后意外下载整份大文件。
      const { path, begin, end, size } = args as { path: string; begin: number; end: number; size: number };
      const response = await fetch(`/api/file?path=${encodeURIComponent(path)}&pdfRange=1&size=${size}`, {
        credentials: 'same-origin', headers: { Range: `bytes=${begin}-${end - 1}` },
      });
      if (response.status === 401) redirectToLogin();
      if (response.status !== 206 || response.headers.get('Content-Range') !== `bytes ${begin}-${end - 1}/${size}`) {
        await response.body?.cancel();
        throw new Error('PDF 分块读取失败，请重新打开文件');
      }
      const buffer = await response.arrayBuffer();
      if (buffer.byteLength !== end - begin) throw new Error('PDF 分块长度不完整，请重新打开文件');
      result = buffer;
      break;
    }
    case 'load_settings': {
      const saved = await request<Partial<Settings> | null>(command);
      // 已保存的旧设置若缺失 schemaVersion，视为 v1 以便触发一次性迁移；全新用户直接采用当前默认版本
      const merged: Settings = {
        ...DEFAULT_SETTINGS,
        ...saved,
        schemaVersion: saved ? (saved.schemaVersion ?? 1) : DEFAULT_SETTINGS.schemaVersion,
        appearance: { ...DEFAULT_SETTINGS.appearance, ...saved?.appearance },
        typography: { ...DEFAULT_SETTINGS.typography, ...saved?.typography },
        editor: { ...DEFAULT_SETTINGS.editor, ...saved?.editor },
        file: { ...DEFAULT_SETTINGS.file, stagingDirectory: `${ROOT}/.staging`, ...saved?.file },
        layout: {
          ...DEFAULT_SETTINGS.layout,
          ...saved?.layout,
          createFormats: { ...DEFAULT_SETTINGS.layout.createFormats, ...saved?.layout?.createFormats },
          titleBarButtons: { ...DEFAULT_SETTINGS.layout.titleBarButtons, ...saved?.layout?.titleBarButtons },
        },
        system: { ...DEFAULT_SETTINGS.system, ...saved?.system },
      };
      const { settings: migratedSettings, migrated } = migrateSettings(merged);
      if (migrated) {
        // 将迁移后的设置异步落盘，避免老用户后续手动关闭后再次被迁移覆盖
        void request('save_settings', { settings: migratedSettings }).catch(() => {});
      }
      result = migratedSettings;
      break;
    }
    case 'save_settings': result = await request(command, args); emit('nb://settings-changed', { ...args.settings as Settings, revision: result }); break;
    case 'write_document': case 'save_binary_file': {
      const key = String(args.path);
      const document = useDocumentStore.getState().getDocument(key);
      // 依据编辑文档的真实基线选择版本，外部核对不能把新远端版本误当成本地保存授权。
      const baseline = document?.baselineContent;
      args.expectedRevision = [...readVersions.get(key) ?? []].reverse().find((item) => item.content === baseline)?.revision ?? revisions.get(key) ?? null;
      if (command === 'save_binary_file') {
        const bytes = Uint8Array.from(args.data as number[]);
        let binary = '';
        for (let start = 0; start < bytes.length; start += 8192) binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
        args.base64 = btoa(binary);
        delete args.data;
      }
      result = await request(command, args);
      const version = (result as { webRevision: string }).webRevision;
      revisions.set(key, version);
      if (command === 'write_document') readVersions.set(key, [...readVersions.get(key) ?? [], { content: String(args.content), revision: version }].slice(-4));
      break;
    }
    default: {
      if (command === 'prepare_document' && registrations.has(String(args.path))) return { type: 'already-open', key: args.path, ownerLabel: label, ownerIsSelf: true } as T;
      result = await request(command, args);
      const payload = command === 'prepare_document' ? (result as { payload?: { key: string; webRevision: string; content: string } }).payload : result as { key?: string; webRevision?: string; content?: string };
      // 外部核对读取不改变正在编辑文档的写入版本；显式重新加载后才更新基线。
      if (payload?.key && payload.webRevision) {
        if (typeof payload.content === 'string') readVersions.set(payload.key, [...readVersions.get(payload.key) ?? [], { content: payload.content, revision: payload.webRevision }].slice(-4));
        if (!revisions.has(payload.key)) revisions.set(payload.key, payload.webRevision);
      }
    }
  }
  return result as T;
}

/** 浏览器中读取服务器二进制文件，继续支持 XMind 和图片等现有导入流程。 */
export async function readFile(filePath: string, options?: { preview?: boolean }): Promise<Uint8Array> {
  const response = await fetch(convertFileSrc(filePath) + (options?.preview ? '&preview=1' : ''), { credentials: 'same-origin' });
  if (response.status === 401) redirectToLogin();
  if (!response.ok) throw new Error('读取文件失败');
  return new Uint8Array(await response.arrayBuffer());
}

/** 每个活动目录以有界轮询检查变化，复用现有正文冲突检测；页面隐藏时减少服务器负担。 */
export async function watchImmediate(dir: string, callback: (event: { paths: string[]; type: string }) => void): Promise<() => void> {
  let stopped = false;
  let prior = new Map<string, string>();
  let timer: ReturnType<typeof setTimeout>;
  async function poll(): Promise<void> {
    try {
      if (!document.hidden) {
        const nodes = await request<FileTreeNode[]>('read_dir', { path: dir, showHidden: true });
        const next = new Map(nodes.map((node) => [node.path, `${node.mtime}:${node.size}`]));
        const changed = new Set([...prior.keys(), ...next.keys()].filter((key) => prior.get(key) !== next.get(key)));
        if (prior.size && changed.size && !stopped) callback({ paths: [...changed], type: 'any' });
        prior = next;
      }
    } catch { /* 网络恢复后继续核对；写入错误由实际保存流程展示。 */ }
    if (!stopped) timer = setTimeout(() => void poll(), 2000);
  }
  void poll();
  return () => { stopped = true; clearTimeout(timer); };
}

interface DialogOptions { directory?: boolean; multiple?: boolean; defaultPath?: string; title?: string; filters?: { name: string; extensions: string[] }[] }

/** 安全创建文字按钮，文件名只作为 textContent，不能解释为 HTML。 */
function button(text: string, action: () => void): HTMLButtonElement {
  const element = document.createElement('button');
  element.type = 'button'; element.textContent = text; element.onclick = action;
  return element;
}

/** 服务器文件选择器：打开/保存/选择目录统一以工作区为边界，并提供显式本地上传入口。 */
async function choose(options: DialogOptions, saving: boolean): Promise<string | string[] | null> {
  const dialog = document.createElement('dialog');
  dialog.className = 'nb-web-dialog';
  const title = document.createElement('h2'); title.textContent = options.title || (saving ? '保存到服务器' : options.directory ? '选择服务器文件夹' : '打开服务器文件');
  const locationInput = document.createElement('input'); locationInput.ariaLabel = '服务器目录';
  const list = document.createElement('div'); list.className = 'nb-web-files';
  const error = document.createElement('div'); error.className = 'nb-web-error'; error.setAttribute('role', 'alert');
  const filename = document.createElement('input'); filename.ariaLabel = '文件名'; filename.placeholder = '文件名';
  const actions = document.createElement('div'); actions.className = 'nb-web-actions';
  const inShared = (target?: string) => isMultiUser() && !!target && target.startsWith(SHARED_ROOT + '/');
  let dir = options.defaultPath?.startsWith(ROOT + '/') || inShared(options.defaultPath) ? options.defaultPath!.split('/').slice(0, -1).join('/') : ROOT;
  // 多用户时提供“我的笔记 / 共享给我”两个起点，共享内容仍受服务端权限约束。
  const places = document.createElement('div'); places.className = 'nb-web-places';
  let navigate: (target: string) => void = () => undefined;
  const placeButtons = isMultiUser() ? [
    { root: ROOT, element: button('我的笔记', () => navigate(ROOT)) },
    { root: SHARED_ROOT, element: button('共享给我', () => navigate(SHARED_ROOT)) },
  ] : [];
  placeButtons.forEach(({ element }) => places.append(element));
  if (saving) filename.value = options.defaultPath?.split(/[/\\]/).pop() || '未命名.md';
  const selected = new Set<string>();
  return new Promise((resolve) => {
    const finish = (value: string | string[] | null) => { dialog.close(); dialog.remove(); resolve(value); };
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); finish(null); });
    async function show(target: string): Promise<void> {
      try {
        const nodes = await request<FileTreeNode[]>('read_dir', { path: target, showHidden: true });
        if (!dialog.isConnected) return;
        dir = target; locationInput.value = dir; selected.clear(); list.replaceChildren(); error.textContent = '';
        placeButtons.forEach(({ root, element }) => element.setAttribute('aria-pressed', String(dir === root || dir.startsWith(root + '/'))));
        if (dir !== ROOT && dir !== SHARED_ROOT) list.append(button('↰ 上一级', () => void show(dir.split('/').slice(0, -1).join('/') || ROOT)));
        if (dir === SHARED_ROOT && !nodes.length) { const empty = document.createElement('p'); empty.className = 'nb-web-empty'; empty.textContent = '暂无共享给你的文件'; list.append(empty); }
        for (const node of nodes) {
          const item = button(`${node.isDir ? '📁' : '📄'} ${node.name}`, () => {
            if (node.isDir) { void show(node.path); return; }
            if (options.directory) return;
            if (!options.multiple || saving) { selected.clear(); list.querySelectorAll('[aria-pressed]').forEach((row) => row.setAttribute('aria-pressed', 'false')); }
            if (selected.has(node.path)) selected.delete(node.path); else selected.add(node.path);
            item.setAttribute('aria-pressed', String(selected.has(node.path)));
            if (saving) filename.value = node.name;
          });
          if (options.directory && !node.isDir) continue;
          if (!node.isDir && !saving && options.filters?.length && !options.filters.some((filter) => filter.extensions.includes('*') || filter.extensions.some((ext) => node.name.toLowerCase().endsWith('.' + ext)))) continue;
          item.ondblclick = () => { if (!node.isDir && !saving && !options.directory) finish(options.multiple ? [node.path] : node.path); };
          list.append(item);
        }
      } catch (cause) { error.textContent = String(cause); }
    }
    navigate = (target) => void show(target);
    locationInput.onkeydown = (event) => { if (event.key === 'Enter') void show(locationInput.value.replace(/\/+$/, '') || ROOT); };
    const confirm = button(saving ? '保存' : '选择', () => void (async () => {
      try {
        if (saving) {
          if (!filename.value.trim() || /[/\\]/.test(filename.value)) throw new Error('请输入单个文件名');
          const target = `${dir}/${filename.value}`;
          const exists = await request<{ exists: boolean }>('path_exists', { path: target });
          if (exists.exists) {
            if (!window.confirm('同名文件已存在，是否覆盖？')) return;
            revisions.set(target, await request<string>('file_revision', { path: target }));
          } else revisions.delete(target);
          finish(target);
        } else if (options.directory) finish(dir);
        else if (selected.size) finish(options.multiple ? [...selected] : [...selected][0]);
      } catch (cause) { error.textContent = String(cause); }
    })());
    if (!saving && !options.directory) {
      const upload = document.createElement('input'); upload.type = 'file'; upload.hidden = true; upload.multiple = !!options.multiple;
      if (options.filters?.length && !options.filters.some((filter) => filter.extensions.includes('*'))) upload.accept = options.filters.flatMap((filter) => filter.extensions.map((ext) => `.${ext}`)).join(',');
      upload.onchange = () => void (async () => {
        confirm.disabled = true;
        try {
          const paths: string[] = [];
          for (const file of Array.from(upload.files || [])) {
            const target = `${dir}/${file.name}`;
            const response = await fetch(`/api/upload?path=${encodeURIComponent(target)}`, { method: 'POST', headers: { 'X-NoteBoard-Request': '1' }, body: file });
            if (response.status === 401) redirectToLogin();
            if (!response.ok) throw new Error((await response.json()).error);
            paths.push(target);
          }
          if (paths.length) finish(options.multiple ? paths : paths[0]);
        } catch (cause) { error.textContent = String(cause); } finally { confirm.disabled = false; }
      })();
      actions.append(button('从本机上传', () => upload.click()), upload);
    }
    actions.append(button('取消', () => finish(null)), confirm);
    dialog.append(title);
    if (placeButtons.length) dialog.append(places);
    dialog.append(locationInput, list);
    if (saving) dialog.append(filename);
    dialog.append(error, actions); document.body.append(dialog); dialog.showModal(); void show(dir);
  });
}

export function open(options: DialogOptions = {}): Promise<string | string[] | null> { return choose(options, false); }
export async function save(options: DialogOptions = {}): Promise<string | null> { return await choose(options, true) as string | null; }
