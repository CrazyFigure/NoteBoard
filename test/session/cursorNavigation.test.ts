import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emit } from '@/core/emitter';
import { initShortcuts } from '@/core/shortcuts';
import { NAVIGATION_SHORTCUTS } from '@/core/navigationShortcuts';
import { pathExists } from '@/core/ipc/commands';
import { getEditorCapabilities } from '@/core/editor/editorRegistry';
import { startCursorNavigation } from '@/features/session/cursorNavigation';
import { openDocument } from '@/features/editor-code/orchestration/openDocument';
import { takeViewState } from '@/features/session/editorSuspension';
import { useWindowStore, type Tab } from '@/stores/windowStore';
import { DEFAULT_SETTINGS, useSettingsStore } from '@/stores/settingsStore';

vi.mock('@/features/editor-code/orchestration/openDocument', () => ({ openDocument: vi.fn() }));
vi.mock('@/core/ipc/commands', () => ({ pathExists: vi.fn() }));
vi.mock('@/core/editor/editorRegistry', () => ({ getEditorCapabilities: vi.fn() }));

const tab = (key: string) => ({ key, path: key, kind: 'code', viewMode: null } as Tab);
const active = () => useWindowStore.getState().activeKey;
const activate = (key: string) => useWindowStore.getState().activateTab(key);
const positions = new Map<string, number>();
let stop: () => void;
let cleanup: () => void;

/** 从捕获阶段分发真实键盘事件，检查是否阻止默认的光标移动。 */
function press(left: boolean, altKey = false) {
  const event = new KeyboardEvent('keydown', {
    key: left ? 'ArrowLeft' : 'ArrowRight', ctrlKey: true, altKey, bubbles: true, cancelable: true,
  });
  document.body.dispatchEvent(event);
  return event.defaultPrevented;
}

beforeEach(() => {
  useWindowStore.setState({ tabs: ['a', 'b', 'c'].map(tab), activeKey: 'a' });
  useSettingsStore.setState({ settings: structuredClone(DEFAULT_SETTINGS) });
  vi.mocked(pathExists).mockResolvedValue({ exists: true, isDir: false });
  vi.mocked(openDocument).mockImplementation(async (key) => {
    useWindowStore.setState((s) => ({ tabs: [...s.tabs, tab(key)], activeKey: key }));
    return 'opened';
  });
  vi.mocked(getEditorCapabilities).mockImplementation((key) => ({
    captureViewState: () => ({ kind: 'code', selection: { anchor: positions.get(key), head: positions.get(key) } }),
    restoreSelection: (_anchor: number, head: number) => { positions.set(key, head); return true; },
  } as ReturnType<typeof getEditorCapabilities>));
  positions.set('a', 12);
  positions.set('b', 23);
  positions.set('c', 34);
  cleanup = initShortcuts();
  stop = startCursorNavigation();
});
afterEach(() => { stop(); cleanup(); vi.clearAllMocks(); });

describe('标签与光标导航', () => {
  it('按当前排列循环，主页也能进入标签', () => {
    press(true); expect(active()).toBe('c');
    press(false); expect(active()).toBe('a');
    useWindowStore.setState({ activeKey: null });
    press(false); expect(active()).toBe('a');
    useWindowStore.getState().reorderTabs(1, 2);
    press(false); expect(active()).toBe('c');
  });

  it.each(NAVIGATION_SHORTCUTS)('$id 只关闭一个方向，其他键仍由应用接管', ({ id }) => {
    useSettingsStore.getState().settings.layout.disabledNavigationShortcuts = [id];
    for (const item of NAVIGATION_SHORTCUTS) {
      expect(press(item.key.endsWith('Left'), item.key.includes('Alt'))).toBe(item.id !== id);
    }
  });

  it('同一文件回退、前进，手动跳转后清除前进分支', async () => {
    emit('cursor-moved', { key: 'a', anchor: 3, head: 3 });
    press(true, true);
    await vi.waitFor(() => expect(positions.get('a')).toBe(3));
    press(false, true);
    await vi.waitFor(() => expect(positions.get('a')).toBe(12));
    press(true, true);
    await vi.waitFor(() => expect(positions.get('a')).toBe(3));
    activate('b');
    press(false, true);
    await Promise.resolve();
    expect(active()).toBe('b');
  });

  it('关闭后跳过缺失文件，重开上一文件并恢复原坐标，再前进', async () => {
    activate('b'); activate('c');
    useWindowStore.setState({ tabs: [tab('c')] });
    vi.mocked(pathExists).mockImplementation(async (key) => ({ exists: key !== 'b', isDir: false }));
    positions.set('a', 0);
    press(true, true);
    await vi.waitFor(() => expect(positions.get('a')).toBe(12));
    expect(openDocument).toHaveBeenCalledExactlyOnceWith('a');
    expect(active()).toBe('a');
    press(false, true);
    await vi.waitFor(() => expect(active()).toBe('c'));
  });

  it('临时文件仍打开时可返回，关闭后跳过且不查询磁盘', async () => {
    const temp = { ...tab('untitled:1'), path: null };
    positions.set(temp.key, 7);
    useWindowStore.setState({ tabs: [tab('a'), temp], activeKey: temp.key });
    activate('a');
    positions.set(temp.key, 0);
    press(true, true);
    await vi.waitFor(() => expect(positions.get(temp.key)).toBe(7));
    expect(active()).toBe(temp.key);
    expect(pathExists).not.toHaveBeenCalled();
    useWindowStore.setState({ tabs: [tab('a')], activeKey: 'a' });
    press(true, true);
    await Promise.resolve();
    expect(openDocument).not.toHaveBeenCalled();
  });

  it('关闭最后一张图片后回退，重挂载时消费视图快照', async () => {
    const view = { kind: 'image', scale: 2, translate: { x: 5, y: 10 } };
    vi.mocked(getEditorCapabilities).mockReturnValueOnce({ captureViewState: () => view } as ReturnType<typeof getEditorCapabilities>).mockReturnValue(null);
    useWindowStore.setState({ tabs: [], activeKey: null });
    press(true, true);
    await vi.waitFor(() => expect(active()).toBe('a'));
    expect(takeViewState('a')).toEqual(view);
  });
});
