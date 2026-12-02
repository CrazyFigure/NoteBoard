import JSZip from 'jszip';
import * as ipc from '../../core/ipc/commands';
import { IS_WEB } from '../../core/platform';
import { useDocumentStore } from '../../stores/documentStore';
import { showExportError, showExportSuccess } from '../../stores/exportResultStore';
import { showConfirm } from '../../stores/promptDialogStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useSyncStore } from '../../stores/syncStore';
import { resolveGlobalDir, syncSnapshotOf } from '../editor-md/imageStorage';
import { escapeHtmlAttribute } from '../editor-md/imageCore';
import { resolveRelativeDocPath } from '../editor-md/linkHandler';
import { basenameOf, dirnameOf, isSubPath, pathKey, relativePathBetween } from '../explorer/pathUtils';
import { exportBlobWithDialog } from '../export/chartExport';
import { flushDocument } from '../session/documentSession';
import { resolveWikiLinkFresh } from '../wikilink/wikiLinkNavigation';
import { EMBED_IMAGE_EXTENSIONS, formatWikiLinkInner, formatWikiLinkMarkdown, parseWikiLinkInner, wikiLinkLabel } from '../wikilink/wikiLinkSyntax';
import {
  ARCHIVE_ENTRY_LIMIT, ARCHIVE_FILE_LIMIT, ARCHIVE_TOTAL_LIMIT, decodeArchiveUrl, isTransferInternal, localDestination,
  MARKDOWN_FILE, relativeArchivePath, resolveArchivePath, suggestedArchiveName, validateArchivePath,
} from './archivePaths';
import { rewriteMarkdownDestinations, scanMarkdownDestinations } from './markdownDestinations';

type ExportRequest =
  | { kind: 'note'; key: string; path: string | null; displayName: string; workspace: string | null }
  | { kind: 'markdown' | 'backup'; path: string; workspace: string | null };

interface ArchiveEntry {
  path: string;
  name: string;
  size: number | null;
  directory?: boolean;
  mtime?: number | null;
}

/** 按源文件路径归档普通文件，名称统一用 / 分隔且不记录用户本机绝对路径。 */
async function listArchiveEntries(root: string): Promise<ArchiveEntry[]> {
  const entries: ArchiveEntry[] = [];
  const folders = [{ path: root, name: '' }];
  while (folders.length) {
    const folder = folders.pop()!;
    for (const node of await ipc.readDir(folder.path, true)) {
      if (node.isSymlink || isTransferInternal(node.name)) continue;
      if (entries.length >= ARCHIVE_ENTRY_LIMIT) throw new Error('文件夹包含超过 10000 项，请选择范围更小的文件夹');
      const entry = { path: node.path, name: folder.name + node.name, size: node.size, directory: node.isDir, mtime: node.mtime };
      entries.push(entry);
      if (node.isDir) folders.push({ path: entry.path, name: entry.name + '/' });
    }
  }
  return entries;
}

/** 统一目录里的图片可能与笔记分开存放，保留已配置和同步重定向的位置。 */
function attachmentRoots(root: string | null, workspace: string | null): string[] {
  const file = useSettingsStore.getState().settings.file;
  const global = resolveGlobalDir({
    globalRoot: file.imageGlobalRoot, imageDirName: file.imageDirName,
    sync: syncSnapshotOf(useSyncStore.getState().config),
  });
  return [root, workspace && root && isSubPath(workspace, root) ? workspace : null, global.effectiveDir, global.configuredDir]
    .filter((path): path is string => Boolean(path));
}

/** Markdown 模式输出 UTF-8，备份模式使用原始文件字节保留既有编码和格式。 */
function decodeMarkdown(bytes: Uint8Array): string {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return new TextDecoder('gbk').decode(bytes); }
}

/** 移动 ZIP 后需显式使用新相对地址，双链的尺寸、标题和嵌入方式一并保留。 */
function formatWikiArchiveLink(source: string, ref: { from: number; to: number; type: string }, from: string, target: string, parts: ReturnType<typeof parseWikiLinkInner>): string {
  const embed = ref.type === 'wiki-embed';
  const label = wikiLinkLabel(parts).replace(/[\\[\]]/g, '\\$&');
  const url = relativeArchivePath(from, target);
  if (MARKDOWN_FILE.test(target)) {
    const relative = relativeArchivePath(from, target, false);
    if (!/[#[\]|]/.test(relative)) {
      const inner = formatWikiLinkInner({ ...parts, target: relative.startsWith('../') ? relative : './' + relative });
      return formatWikiLinkMarkdown(inner, embed, source.slice(ref.from, ref.to).includes('\\|'));
    }
  }
  if (embed && EMBED_IMAGE_EXTENSIONS.has(target.split('.').pop()?.toLowerCase() ?? '')) {
    const alt = target.split('/').pop() ?? '';
    if (/^\d+(?:\.\d+)?%?$/.test(parts.alias)) return `<img src="${url}" alt="${escapeHtmlAttribute(alt)}" width="${parts.alias}">`;
    return `![${label}](${url})`;
  }
  return `[${label}](${url}${parts.heading ? '#' + encodeURIComponent(parts.heading) : ''})`;
}

/** 构建 ZIP 并追踪引用图，重复附件和互相链接的笔记均只读取一次。 */
export async function buildNoteArchive(request: ExportRequest) {
  const root = request.kind === 'note' ? request.path ? dirnameOf(request.path) : request.workspace : request.path;
  const roots = attachmentRoots(root, request.workspace);
  const archive = new JSZip();
  const warnings = new Set<string>();
  const range = request.kind === 'note' ? [] : await listArchiveEntries(request.path);
  const filePaths = new Map<string, ArchiveEntry | null>();
  const names = new Set<string>();
  const nameKey = (name: string) => name.normalize('NFC').toLowerCase();
  const notes: Array<ArchiveEntry & { readRoot: string | null; liveKey?: string }> = [];
  let byteCount = 0;

  const reserveName = (name: string) => {
    validateArchivePath(name);
    if (names.size >= ARCHIVE_ENTRY_LIMIT) throw new Error('导出包最多包含 10000 项');
    const key = nameKey(name);
    if (names.has(key)) throw new Error(`归档包含不可跨端使用的同名项：${name}`);
    names.add(key);
  };
  const addFile = (entry: ArchiveEntry, bytes: Uint8Array) => {
    byteCount += bytes.byteLength;
    if (bytes.byteLength > ARCHIVE_FILE_LIMIT) throw new Error(`单个文件最多 50 MB：${entry.name}`);
    if (byteCount > ARCHIVE_TOTAL_LIMIT) throw new Error('导出包内容最多 200 MB，请缩小导出范围');
    archive.file(entry.name, bytes, { date: entry.mtime ? new Date(entry.mtime) : undefined });
  };
  const readFile = (entry: ArchiveEntry, allowedRoot: string) => {
    if ((entry.size ?? 0) > ARCHIVE_FILE_LIMIT) throw new Error(`单个文件最多 50 MB：${entry.name}`);
    return ipc.readNoteArchiveFile(entry.path, allowedRoot);
  };
  const register = async (entry: ArchiveEntry, readRoot: string | null, liveKey?: string) => {
    reserveName(entry.name);
    if (entry.path) filePaths.set(pathKey(entry.path), entry);
    if (entry.directory) archive.folder(entry.name);
    else if (MARKDOWN_FILE.test(entry.name)) notes.push({ ...entry, readRoot, liveKey });
    else if (readRoot) addFile(entry, await readFile(entry, readRoot));
  };

  if (request.kind === 'note') {
    const displayName = suggestedArchiveName(request.displayName, '未命名.md');
    const name = MARKDOWN_FILE.test(displayName) ? displayName : displayName + '.md';
    await register({ path: request.path ?? '', name, size: null }, root, request.key);
  } else {
    for (const entry of range) {
      if (request.kind === 'backup' || !entry.directory && MARKDOWN_FILE.test(entry.name)) await register(entry, request.path);
    }
    if (request.kind === 'markdown' && !notes.length) throw new Error('选定的文件夹里没有 Markdown 笔记');
  }
  // 附件目录不覆盖导出范围内已有的同名目录。
  const topNames = new Set([...range, ...notes].map((entry) => nameKey(entry.name.split('/')[0])));
  let externalFolder = '_attachments';
  for (let index = 2; topNames.has(externalFolder); index++) externalFolder = `_attachments-${index}`;

  /** 同级及统一目录都按引用的真实路径读取，范围外普通文件复制到 ZIP 内的附件目录。 */
  const includeReference = async (path: string): Promise<ArchiveEntry | null> => {
    const key = pathKey(path);
    if (filePaths.has(key)) return filePaths.get(key) ?? null;
    if (path.split(/[/\\]/).some(isTransferInternal)) return null;
    const status = await ipc.pathExists(path).catch(() => null);
    if (!status?.exists) {
      filePaths.set(key, null);
      return null;
    }
    const readRoot = roots.find((dir) => isSubPath(dir, path)) ?? dirnameOf(path);
    if (!readRoot) return null;
    if (status.isDir) return { path, directory: true, name: '', size: null };
    const relative = root && isSubPath(root, path) ? relativePathBetween(root, path) : null;
    const basename = basenameOf(path);
    let name = relative || `${externalFolder}/${basename}`;
    for (let index = 2; names.has(nameKey(name)); index++) name = `${externalFolder}/${index}-${basename}`;
    const entry = { path, name, size: null };
    await register(entry, readRoot);
    return entry;
  };

  for (const entry of notes) {
    // 单篇打包捕获当前编辑，文件夹范围及被引用的其他笔记使用磁盘版本。
    const live = entry.liveKey
      ? (await flushDocument(entry.liveKey, 'save'))?.content ?? useDocumentStore.getState().getDocument(entry.liveKey)?.content
      : null;
    const diskBytes = live == null && entry.readRoot && entry.path ? await readFile(entry, entry.readRoot) : null;
    const source = live ?? (diskBytes ? decodeMarkdown(diskBytes) : null);
    if (source === null) throw new Error('找不到笔记正文');
    const edits: Array<{ from: number; to: number; text: string }> = [];
    const baseDir = entry.path ? dirnameOf(entry.path) : root;
    for (const ref of scanMarkdownDestinations(source)) {
      const wiki = ref.type === 'wiki' || ref.type === 'wiki-embed';
      const parts = wiki ? parseWikiLinkInner(ref.value) : null;
      const local = parts ? { path: parts.target, suffix: '' } : localDestination(ref.value);
      if (!local?.path) continue;
      let absolute = resolveRelativeDocPath(baseDir ?? '', local.path);
      // 无基准目录时只处理绝对地址；网页版文件实际读取仍由工作区权限校验。
      if (!baseDir && !(IS_WEB ? local.path.startsWith('/') : /^(?:[a-z]:[\\/]|\/|file:\/\/)/i.test(local.path))) absolute = '';
      if (wiki && entry.path) absolute = (await resolveWikiLinkFresh(local.path, entry.path))?.path ?? absolute;
      let target = absolute ? await includeReference(absolute) : null;
      if (!target && absolute && !/\.[^/\\.]+$/.test(absolute) && ref.type !== 'media') {
        target = await includeReference(absolute + '.md') ?? await includeReference(absolute + '.markdown');
      }
      if (!target) {
        warnings.add(local.path);
        continue;
      }
      if (target.directory) continue;
      // 原链接在归档里依旧成立时保留拼写，备份原文可逐字节还原。
      const decoded = decodeArchiveUrl(local.path).replaceAll('\\', '/');
      if (!parts && !/^(?:\/|[a-z]+:)/i.test(decoded) && resolveArchivePath(entry.name, decoded) === target.name) continue;
      const text = parts
        ? formatWikiArchiveLink(source, ref, entry.name, target.name, parts)
        : relativeArchivePath(entry.name, target.name) + local.suffix;
      if (text !== source.slice(ref.from, ref.to)) edits.push({ ...ref, text });
    }
    const bytes = request.kind === 'backup' && diskBytes && !edits.length
      ? diskBytes : new TextEncoder().encode(rewriteMarkdownDestinations(source, edits));
    addFile(entry, bytes);
  }
  return { archive, warnings };
}

/** 按全局结果提示交付 ZIP，失败和取消均不会修改原文档。 */
export async function exportNoteArchive(request: ExportRequest): Promise<void> {
  try {
    const { archive, warnings } = await buildNoteArchive(request);
    if (warnings.size && !await showConfirm({
      title: '部分附件无法打包',
      description: `有 ${warnings.size} 个引用指向不可访问或不在导出范围内的文件：${[...warnings].slice(0, 3).join('、')}。继续导出将保留原链接。`,
      confirmLabel: '继续导出',
    })) return;

    const base = request.kind === 'note' ? request.displayName.replace(MARKDOWN_FILE, '') : basenameOf(request.path);
    const name = suggestedArchiveName(base, request.kind === 'note' ? '未命名' : '文件夹');
    const blob = await archive.generateAsync({ type: 'blob', streamFiles: true, compression: 'DEFLATE', compressionOptions: { level: 3 } });
    const file = await exportBlobWithDialog(blob, `${name}${request.kind === 'backup' ? '-备份' : ''}.zip`, [{ name: 'ZIP 压缩包', extensions: ['zip'] }]);
    if (file) showExportSuccess({ ...file, openExternal: true }, request.kind === 'backup' ? '已导出文件夹备份' : '已导出 Markdown');
  } catch (error) {
    showExportError(error, '导出笔记失败');
  }
}
