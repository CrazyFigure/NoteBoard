// 不展开大字符串，只依据长度模拟连续浏览大版本，校验淘汰不影响已显示的内容和重新读取。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { historyRead } from '../../src/core/ipc/commands';
import { dropVersionContent, loadVersionContent } from '../../src/features/versionHistory/versionContent';

vi.mock('../../src/core/ipc/commands', () => ({ historyRead: vi.fn() }));

const file = 'notes/history.md';
const read = vi.mocked(historyRead);

afterEach(() => {
  dropVersionContent(file);
  read.mockReset();
});

describe('历史正文缓存', () => {
  it('保留近期查看的版本，淘汰项可重新读取，原预览仍有效', async () => {
    const length = 6 * 1024 * 1024;
    read.mockImplementation(async (_, id) => ({ content: id.repeat(length), encoding: 'utf8', size: length }));
    const load = (id: string) => loadVersionContent(file, id);
    await load('a');
    const original = await load('b');
    await load('a');
    await load('c');
    await load('a');
    expect(read).toHaveBeenCalledTimes(3);
    expect(original.length).toBe(length);
    expect((await load('b')).length).toBe(length);
    expect(read).toHaveBeenCalledTimes(4);
  });

  it('并发读取共用请求，失效后重读且可变版本不驻留', async () => {
    read.mockResolvedValue({ content: '', encoding: 'utf8', size: 0 });
    await Promise.all([loadVersionContent(file, 'a'), loadVersionContent(file, 'a')]);
    expect(await loadVersionContent(file, 'a')).toBe('');
    expect(read).toHaveBeenCalledTimes(1);
    dropVersionContent(file, 'a');
    await loadVersionContent(file, 'a');
    await loadVersionContent(file, 'active', false);
    await loadVersionContent(file, 'active', false);
    expect(read).toHaveBeenCalledTimes(4);
  });
});
