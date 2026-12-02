// 导入和导出统一使用 ZIP 内的 POSIX 相对路径，保证笔记与附件可以在不同平台解包。
export const ARCHIVE_FILE_LIMIT = 50 * 1024 * 1024;
export const ARCHIVE_TOTAL_LIMIT = 200 * 1024 * 1024;
export const ARCHIVE_ENTRY_LIMIT = 10_000;
export const MARKDOWN_FILE = /\.(?:md|markdown)$/i;

/** 检查跨端可用的单级名称，禁止盘符、路径分隔符和 Windows 设备名。 */
export function validArchiveName(name: string): boolean {
  return Boolean(name) && !/[<>:"/\\|?*]/.test(name)
    && !Array.from(name).some((character) => character.charCodeAt(0) < 32)
    && !/[. ]$/.test(name) && !/^(?:con|prn|aux|nul|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i.test(name)
    && new TextEncoder().encode(name).length <= 255;
}

/** 导入文件名与目录结构原样保存，遇到不可移植的路径时在写盘前报错。 */
export function validateArchivePath(path: string): string[] {
  const parts = path.split('/');
  if (parts.length > 64 || parts.some((name) => !validArchiveName(name))) {
    throw new Error(`文件名无法跨设备使用：${path}`);
  }
  return parts;
}

/** NoteBoard 私有状态和迁移临时目录不作为笔记内容转移。 */
export function isTransferInternal(name: string): boolean {
  const lower = name.toLowerCase();
  return ['.git', '.nb-trash', '.nb-history', '.nb-sync-tmp', '.noteboard-sync', '.staging'].includes(lower)
    || lower.startsWith('.nb-import-') || lower.startsWith('.nb-write-');
}

/** 归档名称仅用于生成 ZIP 或新目录的建议名。 */
export function suggestedArchiveName(name: string, fallback: string): string {
  const safe = name.replace(/[<>:"/\\|?*]/g, '_').trim().replace(/[. ]+$/, '');
  return validArchiveName(safe) && !safe.startsWith('.') ? safe : fallback;
}

/** 解析包内已有文件的相对地址，越过归档根时保留原链接由用户处理。 */
export function resolveArchivePath(fromFile: string, destination: string): string | null {
  const parts = destination.startsWith('/') ? [] : fromFile.split('/').slice(0, -1);
  for (const part of destination.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.join('/');
}

/** 构造包内相对链接，文件名中的 #、%、空格和括号按 URL 规则保护。 */
export function relativeArchivePath(fromFile: string, toFile: string, encode = true): string {
  const from = fromFile.split('/').slice(0, -1);
  const to = toFile.split('/');
  let shared = 0;
  while (shared < from.length && shared < to.length - 1 && from[shared] === to[shared]) shared++;
  const tail = encode ? to.slice(shared).map((name) => encodeURIComponent(name)
    .replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16)}`)) : to.slice(shared);
  return [...from.slice(shared).map(() => '..'), ...tail].join('/');
}

/** 分离文件路径与查询、锚点；网络地址和纯锚点无需读取文件。 */
export function localDestination(value: string): { path: string; suffix: string } | null {
  if (!value || /^(?:#|\?|\/\/|\\\\)/.test(value)
    || /^[a-z][a-z\d+.-]*:/i.test(value) && !/^(?:[a-z]:[\\/]|file:\/\/)/i.test(value)) return null;
  const index = value.search(/[?#]/);
  return index < 0 ? { path: value, suffix: '' } : { path: value.slice(0, index), suffix: value.slice(index) };
}

/** 只解码文件地址一次，兼容旧文档中的字面百分号。 */
export function decodeArchiveUrl(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}
