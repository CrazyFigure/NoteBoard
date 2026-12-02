// 官方笔记迁移插件只读取用户选取的数据，返回宿主可预览和写入的相对路径计划。
import JSZip from 'jszip';
import {
  ARCHIVE_ENTRY_LIMIT, ARCHIVE_FILE_LIMIT, ARCHIVE_TOTAL_LIMIT, MARKDOWN_FILE, decodeArchiveUrl,
  isTransferInternal, localDestination, relativeArchivePath, resolveArchivePath, suggestedArchiveName, validateArchivePath,
} from '../../src/features/noteTransfer/archivePaths.ts';
import { formatWikiLinkInner, formatWikiLinkMarkdown, parseWikiLinkInner } from '../../src/features/wikilink/wikiLinkSyntax.ts';

const keyOf = (path) => path.normalize('NFC').toLowerCase();
const basename = (path) => path.split('/').at(-1);

/** 压缩包流式解包时立即验证尺寸，避免伪造条目尺寸后消耗无界内存。 */
function readZipEntry(entry, size) {
  return new Promise((resolve, reject) => {
    const stream = entry.internalStream('uint8array');
    const data = new Uint8Array(size);
    let length = 0;
    stream.on('data', (bytes) => {
      if (length + bytes.length > size) {
        stream.pause();
        reject(new Error(`压缩包条目尺寸无效：${entry.name}`));
        return;
      }
      data.set(bytes, length);
      length += bytes.length;
    }).on('error', reject).on('end', () => {
      if (length !== size) reject(new Error(`压缩包条目不完整：${entry.name}`));
      else resolve(data);
    }).resume();
  });
}

/** 从显式选择的 ZIP 获取目录，拒绝被 ZIP 库修正过的越界路径及符号链接。 */
async function zipEntries(file) {
  if (file.size > ARCHIVE_TOTAL_LIMIT) throw new Error('ZIP 文件最多 200 MB');
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const entries = Object.values(zip.files);
  if (entries.length > ARCHIVE_ENTRY_LIMIT) throw new Error('导入包最多包含 10000 项');
  return entries.map((entry) => {
    const original = entry.unsafeOriginalName ?? entry.name;
    if (original !== entry.name || (Number(entry.unixPermissions) & 0o170000) === 0o120000) {
      throw new Error(`压缩包包含不安全的路径：${original}`);
    }
    // JSZip 的目录项没有公开解压尺寸，从压缩对象中读取目录记录的声明值。
    const size = entry.dir ? 0 : entry._data.uncompressedSize;
    return { path: entry.name.replace(/\/$/, ''), directory: entry.dir, size, read: () => readZipEntry(entry, size) };
  });
}

/** Obsidian 支持最短路径和仓库相对路径，按文件名建索引，重名优先取当前目录。 */
function makeResolver(files) {
  const byPath = new Map();
  const byName = new Map();
  for (const { path } of files) {
    const key = keyOf(path);
    byPath.set(key, path);
    const name = keyOf(basename(path)).replace(MARKDOWN_FILE, '');
    const matches = byName.get(name) ?? [];
    matches.push(path);
    byName.set(name, matches);
  }
  const exact = (candidate) => {
    if (!candidate) return null;
    const key = keyOf(candidate);
    return byPath.get(key) ?? byPath.get(key + '.md') ?? byPath.get(key + '.markdown') ?? null;
  };
  return (path, value, wiki, obsidian) => {
    const decoded = (wiki ? value : decodeArchiveUrl(value)).replaceAll('\\', '/');
    const relative = decoded.startsWith('./') || decoded.startsWith('../');
    const fromNote = exact(resolveArchivePath(path, decoded));
    if (relative || !wiki && fromNote) return fromNote;
    const rootPath = decoded.replace(/^\/+/, '');
    const fromRoot = exact(rootPath);
    if (!obsidian || decoded.startsWith('/') || rootPath.includes('/') && fromRoot) return fromRoot ?? fromNote;

    const shortPath = keyOf(rootPath).replace(MARKDOWN_FILE, '');
    const candidates = (byName.get(basename(shortPath)) ?? []).filter((candidate) => {
      const key = keyOf(candidate).replace(MARKDOWN_FILE, '');
      return key === shortPath || key.endsWith('/' + shortPath);
    });
    return fromNote ?? (candidates.length === 1 ? candidates[0] : fromRoot);
  };
}

/** 导入后保留双链、别名和图片尺寸，标准 Markdown 链接改为相对当前文件的地址。 */
function convertNote(text, path, resolve, markdown, format, issues) {
  const edits = [];
  for (const ref of markdown.scan(text)) {
    const wiki = ref.type === 'wiki' || ref.type === 'wiki-embed';
    const parts = wiki ? parseWikiLinkInner(ref.value) : null;
    const local = parts ? { path: parts.target, suffix: '' } : localDestination(ref.value);
    if (/^siyuan:\/\/blocks\//i.test(ref.value)) issues.siyuan++;
    if (parts?.heading.startsWith('^')) issues.blocks++;
    if (!local?.path) continue;
    const target = resolve(path, local.path, wiki, format === 'obsidian');
    if (!target) {
      issues.unresolved++;
      continue;
    }
    let value;
    if (parts) {
      const relative = relativeArchivePath(path, target, false);
      if (/[#[\]|]/.test(relative)) { issues.unresolved++; continue; }
      parts.target = relative.startsWith('../') ? relative : './' + relative;
      value = formatWikiLinkMarkdown(formatWikiLinkInner(parts), ref.type === 'wiki-embed', text.slice(ref.from, ref.to).includes('\\|'));
    } else {
      value = relativeArchivePath(path, target) + local.suffix;
    }
    edits.push({ ...ref, text: value });
  }
  return markdown.rewrite(text, edits);
}

/** 先校验路径和规模，再读取笔记生成预览，附件直到用户确认才解压。 */
export async function prepareNoteImport(source, markdown) {
  const fromFolder = 'folder' in source;
  const rawName = fromFolder ? source.name : source.archive.name.replace(/\.zip$/i, '');
  const entries = fromFolder ? source.folder : await zipEntries(source.archive);
  if (entries.length > ARCHIVE_ENTRY_LIMIT) throw new Error('导入最多包含 10000 项');
  const hasWrapper = !fromFolder && entries.length > 0 && entries.every((entry) => entry.path === rawName || entry.path.startsWith(rawName + '/'));
  const directoryNames = new Map();
  const fileNames = new Set();
  const files = [];
  let total = 0;
  let notes = 0;

  for (const entry of entries) {
    const path = hasWrapper ? entry.path.slice(rawName.length + 1) : entry.path;
    if (!path && entry.directory) continue;
    const segments = validateArchivePath(path);
    if (segments.some((name) => isTransferInternal(name) || ['.obsidian', '.trash', '.siyuan', '__MACOSX', '.DS_Store', 'Thumbs.db'].includes(name))) continue;
    for (let depth = 1; depth <= segments.length; depth++) {
      const partial = segments.slice(0, depth).join('/');
      const key = keyOf(partial);
      const priorDir = directoryNames.get(key);
      if (fileNames.has(key) || priorDir && priorDir !== partial) throw new Error(`导入存在同名路径：${partial}`);
      if (depth < segments.length || entry.directory) directoryNames.set(key, partial);
      else if (priorDir) throw new Error(`导入存在同名路径：${partial}`);
      else fileNames.add(key);
    }
    if (entry.directory) continue;
    if (!Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > ARCHIVE_FILE_LIMIT) throw new Error(`单个文件最多 50 MB：${path}`);
    total += entry.size;
    if (total > ARCHIVE_TOTAL_LIMIT) throw new Error('导入内容超过 200 MB，请拆分后重试');
    if (MARKDOWN_FILE.test(path)) notes++;
    files.push({ path, size: entry.size, read: entry.read });
  }
  if (!notes) throw new Error(source.format === 'siyuan' ? 'ZIP 中没有 Markdown 笔记，请在思源中选择导出 Markdown' : '所选内容没有 Markdown 笔记');
  if (files.length + directoryNames.size > ARCHIVE_ENTRY_LIMIT) throw new Error('导入最多包含 10000 项');

  const resolve = makeResolver(files);
  const issues = { unresolved: 0, siyuan: 0, blocks: 0 };
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  const gbk = new TextDecoder('gbk');
  const encoder = new TextEncoder();
  for (const file of files) {
    if (!MARKDOWN_FILE.test(file.path)) continue;
    const data = await file.read();
    let original;
    try { original = utf8.decode(data); } catch { original = gbk.decode(data); }
    const converted = encoder.encode(convertNote(original, file.path, resolve, markdown, source.format, issues));
    total += converted.byteLength - file.size;
    if (converted.byteLength > ARCHIVE_FILE_LIMIT || total > ARCHIVE_TOTAL_LIMIT) throw new Error('转换后的笔记超过导入大小上限');
    file.size = converted.byteLength;
    file.read = async () => converted;
  }
  const warnings = [];
  if (issues.unresolved) warnings.push(`${issues.unresolved} 个链接在所选内容中找不到唯一目标，已保留原地址。`);
  if (issues.siyuan) warnings.push(`${issues.siyuan} 个思源块链接仍指向思源。可在思源中改用脚注或锚点方式导出。`);
  if (issues.blocks) warnings.push(`${issues.blocks} 个 Obsidian 块锚点已保留原写法，NoteBoard 支持笔记和标题跳转。`);
  return {
    name: suggestedArchiveName(rawName, source.format === 'siyuan' ? '思源笔记' : 'Obsidian 笔记'),
    notes, attachments: files.length - notes, files, warnings,
    directories: [...directoryNames.values()].sort((a, b) => a.split('/').length - b.split('/').length),
  };
}
