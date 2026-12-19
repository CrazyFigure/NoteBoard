// @vitest-environment node
import JSZip from 'jszip';
import { beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error 官方插件由独立的 esbuild 构建，此处直接覆盖插件与宿主的真实协作。
import { prepareNoteImport as prepare } from '../../plugins/note-import/index.mjs';
import * as ipc from '../../src/core/ipc/commands';
import { scanMarkdownDestinations, rewriteMarkdownDestinations } from '../../src/features/noteTransfer/markdownDestinations';
import { saveImportedNotes } from '../../src/features/noteTransfer/noteImportStorage';
import { buildNoteArchive } from '../../src/features/noteTransfer/noteArchiveExport';
import type { NoteImportPlan, NoteImportPlugin } from '../../src/features/noteTransfer/noteImportTypes';

vi.mock('../../src/core/ipc/commands', () => ({
  createDir: vi.fn(), moveToTrash: vi.fn(), pathExists: vi.fn(), renamePath: vi.fn(), writeNoteArchiveFile: vi.fn(),
  readNoteArchiveFile: vi.fn(),
}));

const prepareNoteImport: NoteImportPlugin['prepareNoteImport'] = prepare;
const markdown = { scan: scanMarkdownDestinations, rewrite: rewriteMarkdownDestinations };
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** 生成与真实选择器相同的 ZIP 输入，测试压缩目录和原始附件字节。 */
async function zipFile(name: string, entries: Record<string, string | number[]>) {
  const zip = new JSZip();
  for (const [path, content] of Object.entries(entries)) zip.file(path, typeof content === 'string' ? content : Uint8Array.from(content));
  const data = await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
  return { name, size: data.byteLength, arrayBuffer: async () => data };
}

describe('笔记迁移插件', () => {
  it('迁移 Obsidian 同名笔记、标题、附件、别名和相对引用，保留代码示例', async () => {
    const source = [
      '[[计划#内容|我的计划]]',
      '![[图片.png|240]]',
      '[附件][pdf]',
      '',
      '[pdf]: <资料/中文 附件.pdf> "副标题"',
      '',
      '> ```md',
      '> ![[不存在.png]]',
      '> ```',
    ].join('\n');
    const archive = await zipFile('仓库.zip', {
      '仓库/项目/首页.md': source,
      '仓库/项目/计划.md': '## 内容',
      '仓库/计划.md': '# 另一篇',
      '仓库/资料/图片.png': [0, 255, 15],
      '仓库/资料/中文 附件.pdf': [24, 12],
      '仓库/.obsidian/app.json': '{}',
    });
    const plan = await prepareNoteImport({ format: 'obsidian', archive }, markdown);
    expect(plan).toMatchObject({ name: '仓库', notes: 3, attachments: 2, warnings: [] });
    const text = decoder.decode(await plan.files.find((file) => file.path === '项目/首页.md')!.read());
    expect(text).toContain('[[./计划.md#内容|我的计划]]');
    expect(text).toContain('![[../资料/图片.png|240]]');
    expect(text).toContain('[pdf]: ../%E8%B5%84%E6%96%99/%E4%B8%AD%E6%96%87%20%E9%99%84%E4%BB%B6.pdf "副标题"');
    expect(text).toContain('> ![[不存在.png]]');
    expect([...await plan.files.find((file) => file.path === '资料/图片.png')!.read()]).toEqual([0, 255, 15]);
  });

  it('迁移思源 Markdown ZIP 的包内附件和笔记链接，并提示思源专属块链接', async () => {
    const archive = await zipFile('思源.zip', {
      '一级/二级.md': '![图](assets/a.png)\n\n[链接](/其他.md#文字)\n\n[块](siyuan://blocks/20260101123120-test123)',
      'assets/a.png': [1, 2, 3],
      '其他.md': '## 文字',
    });
    const plan = await prepareNoteImport({ format: 'siyuan', archive }, markdown);
    const text = decoder.decode(await plan.files.find((file) => file.path === '一级/二级.md')!.read());
    expect(text).toContain('![图](../assets/a.png)');
    expect(text).toContain('[链接](../%E5%85%B6%E4%BB%96.md#文字)');
    expect(text).toContain('siyuan://blocks/');
    expect(plan.warnings[0]).toContain('1 个思源块链接');
  });

  it('在预览前拒绝越界和大小写冲突路径', async () => {
    const traversal = await zipFile('越界.zip', { '../a.md': '# 标题' });
    await expect(prepareNoteImport({ format: 'siyuan', archive: traversal }, markdown)).rejects.toThrow('不安全的路径');
    const collision = await zipFile('冲突.zip', { 'A.md': '# 一', 'a.md': '# 二' });
    await expect(prepareNoteImport({ format: 'siyuan', archive: collision }, markdown)).rejects.toThrow('同名路径');
  });

  it('只提取正文中的图片、普通和引用式地址', () => {
    const refs = scanMarkdownDestinations([
      '---', '例子: "[链接](example.md)"', '---', '',
      '![图](<图 1.png>)', '', '<video src="电影.mp4" poster="封面.jpg"></video>', '',
      '> ```', '> ![例子](example.png)', '> ```', '',
      '[指引](目录/下一篇.md#结尾)', '', '[pdf]: ./附件.pdf',
    ].join('\n'));
    expect(refs.map((ref) => ref.value)).toEqual(['./附件.pdf', '目录/下一篇.md#结尾', '封面.jpg', '电影.mp4', '图 1.png']);
  });
});

describe('导入落盘', () => {
  const parent = 'C:\\笔记';
  const plan: NoteImportPlan = {
    name: '仓库', notes: 1, attachments: 0, warnings: [], directories: ['项目'],
    files: [{ path: '项目/a.md', size: 3, read: async () => encoder.encode('abc') }],
  };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(ipc.pathExists).mockResolvedValue({ exists: false, isDir: false });
    vi.mocked(ipc.writeNoteArchiveFile).mockResolvedValue({ ok: true, size: 3, mtime: 0, error: null });
  });

  it('落盘失败只回收本次的临时目录，保留现有笔记', async () => {
    const onFileWritten = vi.fn();
    vi.mocked(ipc.writeNoteArchiveFile).mockRejectedValueOnce(new Error('磁盘写入失败'));
    await expect(saveImportedNotes(parent, '仓库', plan, onFileWritten)).rejects.toThrow('磁盘写入失败');
    expect(onFileWritten).not.toHaveBeenCalled();
    const temporary = vi.mocked(ipc.createDir).mock.calls[0][1];
    expect(temporary).toMatch(/^\.nb-import-/);
    expect(ipc.renamePath).not.toHaveBeenCalled();
    expect(ipc.moveToTrash).toHaveBeenCalledExactlyOnceWith(`${parent}\\${temporary}`);
  });

  it('最终目录存在时提示冲突，写入成功后才发布新目录', async () => {
    vi.mocked(ipc.pathExists).mockResolvedValueOnce({ exists: true, isDir: true });
    await expect(saveImportedNotes(parent, '仓库', plan)).rejects.toThrow('已存在');
    expect(ipc.createDir).not.toHaveBeenCalled();
    const onFileWritten = vi.fn();
    await saveImportedNotes(parent, '仓库 (2)', {
      ...plan,
      files: [...plan.files, { ...plan.files[0], path: '项目/b.md' }],
    }, onFileWritten);
    expect(onFileWritten.mock.calls).toEqual([[1], [2]]);
    expect(onFileWritten).toHaveBeenCalledBefore(vi.mocked(ipc.renamePath));
    expect(ipc.renamePath).toHaveBeenCalledWith(expect.stringContaining('.nb-import-'), `${parent}\\仓库 (2)`);
    expect(ipc.moveToTrash).not.toHaveBeenCalled();
  });
});

it('跨盘打包统一图片目录与其他本地文件，链接循环只收录一次', async () => {
  const root = 'C:\\笔记';
  const files = new Map([
    [root + '\\首页.md', encoder.encode('![同级](img/a.png)\n\n![统一](D:/素材/img/a.png)\n\n[附件](D:/其他/合同.pdf)\n\n[关联](D:/其他/说明.md)')],
    [root + '\\img\\a.png', Uint8Array.of(1)],
    ['D:\\素材\\img\\a.png', Uint8Array.of(2)],
    ['D:\\其他\\合同.pdf', Uint8Array.of(3)],
    ['D:\\其他\\说明.md', encoder.encode('[返回](C:/笔记/首页.md)')],
  ]);
  vi.mocked(ipc.pathExists).mockImplementation(async (path) => ({ exists: files.has(path), isDir: false }));
  vi.mocked(ipc.readNoteArchiveFile).mockImplementation(async (path) => files.get(path)!);
  const { archive, warnings } = await buildNoteArchive({
    kind: 'note', key: root + '\\首页.md', path: root + '\\首页.md', displayName: '首页.md', workspace: root,
  });
  expect(warnings.size).toBe(0);
  expect(await archive.file('img/a.png')!.async('uint8array')).toEqual(Uint8Array.of(1));
  expect(await archive.file('_attachments/a.png')!.async('uint8array')).toEqual(Uint8Array.of(2));
  expect(await archive.file('_attachments/合同.pdf')!.async('uint8array')).toEqual(Uint8Array.of(3));
  expect(await archive.file('_attachments/说明.md')!.async('string')).toContain('../%E9%A6%96%E9%A1%B5.md');
  expect(await archive.file('首页.md')!.async('string')).toContain('![统一](_attachments/a.png)');
  expect(vi.mocked(ipc.readNoteArchiveFile).mock.calls.filter(([path]) => path === root + '\\首页.md')).toHaveLength(1);
});

it('数千次重复引用同一附件只读取并压缩一次', async () => {
  const root = 'C:/笔记';
  const path = root + '/首页.md';
  const source = '![重复](photo.png)\n'.repeat(3000);
  const photo = new Uint8Array(1024 * 1024);
  // 使用不可高度压缩的图片替身，检查实际 ZIP 字节数。
  for (let i = 0; i < photo.length; i += 65536) crypto.getRandomValues(photo.subarray(i, i + 65536));
  vi.mocked(ipc.pathExists).mockResolvedValue({ exists: true, isDir: false });
  vi.mocked(ipc.readNoteArchiveFile).mockClear().mockImplementation(async (file) =>
    file === path ? encoder.encode(source) : photo);
  const { archive } = await buildNoteArchive({ kind: 'note', key: path, path, displayName: '首页.md', workspace: root });
  expect(ipc.readNoteArchiveFile).toHaveBeenCalledTimes(2);
  const bytes = await archive.generateAsync({ type: 'uint8array', streamFiles: true, compression: 'DEFLATE', compressionOptions: { level: 3 } });
  expect(bytes.length).toBeLessThan(photo.length + 4096);
  const restored = await JSZip.loadAsync(bytes);
  expect(await restored.file('首页.md')!.async('string')).toBe(source);
  expect(Buffer.from(await restored.file('photo.png')!.async('uint8array')).equals(photo)).toBe(true);
});
