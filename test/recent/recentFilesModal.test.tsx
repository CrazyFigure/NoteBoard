// 最近打开工具函数、弹窗交互与三端入口位置回归测试
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Tab } from '@/stores/windowStore';

const mocks = vi.hoisted(() => ({
  listRecent: vi.fn(),
  listOpenDocuments: vi.fn(),
  pathExists: vi.fn(),
  createWindow: vi.fn(),
  openDocument: vi.fn(),
  showToast: vi.fn(),
  isMobileUi: false,
  isNativeMobile: false,
}));

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ label: 'nb-main' }),
}));

vi.mock('@/core/platform', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/core/platform')>(),
  get IS_MOBILE_UI() { return mocks.isMobileUi; },
  get IS_NATIVE_MOBILE() { return mocks.isNativeMobile; },
}));

vi.mock('@/core/ipc/commands', () => ({
  listRecent: mocks.listRecent,
  listOpenDocuments: mocks.listOpenDocuments,
  pathExists: mocks.pathExists,
  createWindow: mocks.createWindow,
  revealInExplorer: vi.fn(),
}));

vi.mock('@/features/editor-code/orchestration/openDocument', () => ({
  openDocument: mocks.openDocument,
}));

vi.mock('@/stores/toastStore', () => ({
  showToast: mocks.showToast,
}));

vi.mock('@/components/Tooltip', () => ({
  Tooltip: ({ children, content }: { children: React.ReactNode; content?: React.ReactNode }) => (
    <span data-tooltip={typeof content === 'string' ? content : undefined}>{children}</span>
  ),
}));

import {
  collectLocalOpenPathKeys,
  filterOpenRecentFiles,
  hasMoreRecent,
  nextTierIndex,
  normalizeRecentFiles,
} from '@/features/recent/recentUtils';
import { RecentFilesModal } from '@/features/recent/RecentFilesModal';
import { useRecentFilesStore } from '@/features/recent/recentFilesStore';
import { useWindowStore } from '@/stores/windowStore';
import { useSyncStore } from '@/stores/syncStore';
import { WelcomeScreen } from '@/components/WelcomeScreen';
import { TabBar } from '@/components/titlebar/TabBar';
import { MobileHome } from '@/mobile/MobileHome';
import { pathKey } from '@/features/explorer/pathUtils';
import { useMobileStore } from '@/mobile/mobileStore';

function makeTab(overrides: Partial<Tab> & Pick<Tab, 'key' | 'displayName'>): Tab {
  return {
    path: overrides.key.startsWith('untitled:') ? null : overrides.key,
    kind: 'markdown',
    language: 'markdown',
    isDirty: false,
    isPreview: false,
    viewMode: null,
    externalStatus: null,
    isDetached: false,
    ...overrides,
  };
}

async function flushPromises(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
}

describe('recentUtils 纯函数逻辑', () => {
  it('兼容桌面对象与 Web 数组结构，过滤目录、空白与重复路径', () => {
    const now = 1_700_000_000_000;
    const fromObject = normalizeRecentFiles({
      schemaVersion: 1,
      files: [
        { path: 'C:/notes/a.md', isDir: false, openedAt: now },
        { path: 'c:\\notes\\A.MD', isDir: false, openedAt: now - 1000 },
        { path: 'C:/notes/dir', isDir: true, openedAt: now - 2000 },
        { path: '   ', isDir: false, openedAt: now - 3000 },
      ],
      dirs: [{ path: 'C:/notes', isDir: true, openedAt: now }],
    });
    expect(fromObject).toHaveLength(1);
    expect(fromObject[0].path).toBe('C:/notes/a.md');
    expect(fromObject[0].openedAt).toBe(now);

    const fromArray = normalizeRecentFiles([
      { path: '/workspace/one.md', isDir: false, lastOpened: now },
      { path: '/workspace/folder', isDir: true, lastOpened: now },
      { path: '/workspace/two.md', isDir: false, openedAt: now - 500 },
    ]);
    expect(fromArray.map((i) => i.path)).toEqual(['/workspace/one.md', '/workspace/two.md']);
    expect(fromArray[0].openedAt).toBe(now);
  });

  it('排除当前窗口普通标签、懒恢复标签及跨窗口已打开文件', () => {
    const tabs = [
      makeTab({ key: 'C:/notes/open.md', displayName: 'open.md' }),
      makeTab({ key: 'C:/notes/lazy.md', displayName: 'lazy.md', path: null, lazySource: 'C:/notes/lazy.md' }),
      makeTab({ key: 'untitled:markdown:1:1', displayName: '未命名.md', path: null }),
    ];
    const openKeys = collectLocalOpenPathKeys(tabs);
    openKeys.add(pathKey('C:/notes/other-window.md'));
    const items = normalizeRecentFiles({
      files: [
        { path: 'C:/notes/open.md', isDir: false, openedAt: 1 },
        { path: 'C:/notes/lazy.md', isDir: false, openedAt: 2 },
        { path: 'C:/notes/other-window.md', isDir: false, openedAt: 3 },
        { path: 'C:/notes/keep.md', isDir: false, openedAt: 4 },
      ],
      dirs: [],
    });
    expect(filterOpenRecentFiles(items, openKeys).map((i) => i.path)).toEqual(['C:/notes/keep.md']);
  });

  it('分页梯次严格遵循 10 → 20 → 50 → 100 且上限不再显示更多', () => {
    expect(hasMoreRecent(120, 0)).toBe(true);
    expect(hasMoreRecent(120, 1)).toBe(true);
    expect(hasMoreRecent(120, 2)).toBe(true);
    expect(hasMoreRecent(120, 3)).toBe(false);
    expect(nextTierIndex(3)).toBe(3);
    expect(hasMoreRecent(10, 0)).toBe(false);
    expect(hasMoreRecent(15, 0)).toBe(true);
    expect(hasMoreRecent(15, 1)).toBe(false);
  });
});

describe('RecentFilesModal 交互行为', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    mocks.isMobileUi = false;
    mocks.isNativeMobile = false;
    mocks.listOpenDocuments.mockResolvedValue([]);
    mocks.pathExists.mockResolvedValue({ exists: true, isDir: false });
    mocks.openDocument.mockResolvedValue('opened');
    mocks.createWindow.mockResolvedValue({ label: 'nb-2' });
    useWindowStore.setState({ tabs: [], activeKey: null });
    useRecentFilesStore.setState({ modalOpen: false });
    useSyncStore.setState({ config: null });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
  });

  it('默认展示 10 条，连续点击更多依次展开 20 → 50 → 100 并隐藏更多按钮', async () => {
    const files = Array.from({ length: 120 }, (_, i) => ({
      path: `C:/notes/doc-${i + 1}.md`,
      isDir: false,
      openedAt: 1_700_000_000_000 - i * 1000,
    }));
    mocks.listRecent.mockResolvedValue({ schemaVersion: 1, files, dirs: [] });
    useRecentFilesStore.setState({ modalOpen: true });

    await act(async () => {
      root.render(<RecentFilesModal />);
      await flushPromises();
    });

    const getRows = () => host.querySelectorAll('.nb-recent-row');
    const getMoreBtn = () => host.querySelector('.nb-recent-more-btn') as HTMLButtonElement | null;

    expect(getRows().length).toBe(10);
    expect(getMoreBtn()).not.toBeNull();

    await act(async () => {
      getMoreBtn()!.click();
      await flushPromises();
    });
    expect(getRows().length).toBe(20);
    expect(getMoreBtn()).not.toBeNull();

    await act(async () => {
      getMoreBtn()!.click();
      await flushPromises();
    });
    expect(getRows().length).toBe(50);
    expect(getMoreBtn()).not.toBeNull();

    await act(async () => {
      getMoreBtn()!.click();
      await flushPromises();
    });
    expect(getRows().length).toBe(100);
    expect(getMoreBtn()).toBeNull();
  });

  it('排除当前窗口和跨窗口已打开文件，总数不足下一档时不显示更多', async () => {
    useWindowStore.setState({
      tabs: [makeTab({ key: 'C:/notes/open-here.md', displayName: 'open-here.md' })],
      activeKey: 'C:/notes/open-here.md',
    });
    mocks.listOpenDocuments.mockResolvedValue(['C:/notes/open-other.md']);
    mocks.listRecent.mockResolvedValue({
      files: [
        { path: 'C:/notes/open-here.md', isDir: false, openedAt: 10 },
        { path: 'C:/notes/open-other.md', isDir: false, openedAt: 9 },
        ...Array.from({ length: 12 }, (_, i) => ({
          path: `C:/notes/item-${i + 1}.md`,
          isDir: false,
          openedAt: 8 - i,
        })),
      ],
      dirs: [],
    });
    useRecentFilesStore.setState({ modalOpen: true });

    await act(async () => {
      root.render(<RecentFilesModal />);
      await flushPromises();
    });

    expect(host.querySelectorAll('.nb-recent-row').length).toBe(10);
    expect(host.textContent).not.toContain('open-here.md');
    expect(host.textContent).not.toContain('open-other.md');

    await act(async () => {
      (host.querySelector('.nb-recent-more-btn') as HTMLButtonElement).click();
      await flushPromises();
    });
    expect(host.querySelectorAll('.nb-recent-row').length).toBe(12);
    expect(host.querySelector('.nb-recent-more-btn')).toBeNull();
  });

  it('不存在的文件置灰且不可选中或双击打开', async () => {
    mocks.listRecent.mockResolvedValue({
      files: [
        { path: 'C:/notes/alive.md', isDir: false, openedAt: 2 },
        { path: 'C:/notes/missing.md', isDir: false, openedAt: 1 },
      ],
      dirs: [],
    });
    mocks.pathExists.mockImplementation(async (p: string) => ({
      exists: !p.includes('missing'),
      isDir: false,
    }));
    useRecentFilesStore.setState({ modalOpen: true });

    await act(async () => {
      root.render(<RecentFilesModal />);
      await flushPromises();
    });

    const rows = Array.from(host.querySelectorAll<HTMLDivElement>('.nb-recent-row'));
    expect(rows.length).toBe(2);
    expect(rows[0].classList.contains('is-missing')).toBe(false);
    expect(rows[1].classList.contains('is-missing')).toBe(true);
    expect(rows[1].getAttribute('aria-disabled')).toBe('true');

    await act(async () => {
      rows[1].click();
      rows[1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await flushPromises();
    });
    expect(rows[1].getAttribute('aria-checked')).toBe('false');
    expect(mocks.openDocument).not.toHaveBeenCalled();

    // 全选只选中存在的文件，不会勾选不存在的条目
    const selectAllBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('全选'))!;
    await act(async () => { selectAllBtn.click(); });
    expect(rows[0].getAttribute('aria-checked')).toBe('true');
    expect(rows[1].getAttribute('aria-checked')).toBe('false');
  });

  it('支持多选当前窗口打开、新窗口打开及双击快捷打开', async () => {
    mocks.listRecent.mockResolvedValue({
      files: [
        { path: 'C:/notes/one.md', isDir: false, openedAt: 3 },
        { path: 'C:/notes/two.md', isDir: false, openedAt: 2 },
      ],
      dirs: [],
    });
    useRecentFilesStore.setState({ modalOpen: true });

    await act(async () => {
      root.render(<RecentFilesModal />);
      await flushPromises();
    });

    const rows = Array.from(host.querySelectorAll<HTMLDivElement>('.nb-recent-row'));
    await act(async () => {
      rows[0].click();
      rows[1].click();
    });

    const newWinBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === '新窗口打开')!;
    await act(async () => {
      newWinBtn.click();
      await flushPromises();
    });
    expect(mocks.createWindow).toHaveBeenCalledWith({
      type: 'open-files',
      paths: ['C:/notes/one.md', 'C:/notes/two.md'],
    });
    expect(useRecentFilesStore.getState().modalOpen).toBe(false);

    // 重新打开后测试当前窗口多选打开
    await act(async () => {
      useRecentFilesStore.setState({ modalOpen: true });
      root.render(<RecentFilesModal />);
      await flushPromises();
    });
    const reopenRows = Array.from(host.querySelectorAll<HTMLDivElement>('.nb-recent-row'));
    await act(async () => {
      reopenRows[0].click();
      reopenRows[1].click();
    });
    const openBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('.nb-recent-footer button')).find((b) => b.textContent === '打开')!;
    await act(async () => {
      openBtn.click();
      await flushPromises();
    });
    expect(mocks.openDocument).toHaveBeenNthCalledWith(1, 'C:/notes/one.md');
    expect(mocks.openDocument).toHaveBeenNthCalledWith(2, 'C:/notes/two.md');

    // 双击单行直接打开
    mocks.openDocument.mockClear();
    await act(async () => {
      useRecentFilesStore.setState({ modalOpen: true });
      root.render(<RecentFilesModal />);
      await flushPromises();
    });
    const dblRow = host.querySelector('.nb-recent-row') as HTMLDivElement;
    await act(async () => {
      dblRow.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await flushPromises();
    });
    expect(mocks.openDocument).toHaveBeenCalledWith('C:/notes/one.md');
  });

  it('原生移动端隐藏新窗口打开按钮', async () => {
    mocks.isMobileUi = true;
    mocks.isNativeMobile = true;
    mocks.listRecent.mockResolvedValue({
      files: [{ path: '/storage/a.md', isDir: false, openedAt: 1 }],
      dirs: [],
    });
    useRecentFilesStore.setState({ modalOpen: true });

    await act(async () => {
      root.render(<RecentFilesModal />);
      await flushPromises();
    });

    expect(host.textContent).not.toContain('新窗口打开');
    expect(useMobileStore.getState().overlays.some((o) => o.id === 'recent-files')).toBe(true);
  });
});

describe('最近打开三端入口位置', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    mocks.isMobileUi = false;
    mocks.isNativeMobile = false;
    useRecentFilesStore.setState({ modalOpen: false });
    useSyncStore.setState({ config: null });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
  });

  it('主界面最近打开位于同步文件夹之前，无同步文件夹时位于最后', async () => {
    const onOpenRecent = vi.fn();
    await act(async () => {
      root.render(<WelcomeScreen onOpenRecent={onOpenRecent} onOpenSyncFolder={vi.fn()} />);
    });
    const labelsNoSync = Array.from(host.querySelectorAll('button')).map((b) => b.textContent?.trim() ?? '');
    expect(labelsNoSync[labelsNoSync.length - 1]).toBe('最近打开');

    await act(async () => {
      useSyncStore.setState({
        config: { sync: { rootDir: 'C:/sync' } } as ReturnType<typeof useSyncStore.getState>['config'],
      });
      root.render(<WelcomeScreen onOpenRecent={onOpenRecent} onOpenSyncFolder={vi.fn()} />);
    });
    const labelsWithSync = Array.from(host.querySelectorAll('button')).map((b) => b.textContent?.trim() ?? '');
    expect(labelsWithSync.slice(-2)).toEqual(['最近打开', '打开同步文件夹']);
  });

  it('加号菜单最后一项为最近打开，点击触发弹窗', async () => {
    await act(async () => {
      root.render(<TabBar />);
    });
    const plusBtn = host.querySelector('button[aria-label="新建或打开"]') as HTMLButtonElement;
    await act(async () => {
      plusBtn.click();
    });
    const menuItems = Array.from(host.querySelectorAll<HTMLButtonElement>('div button')).filter((b) =>
      b.textContent?.includes('打开文件') || b.textContent?.includes('最近打开'),
    );
    const lastText = menuItems[menuItems.length - 1]?.textContent?.trim();
    expect(lastText).toBe('最近打开');

    await act(async () => {
      menuItems[menuItems.length - 1].click();
    });
    expect(useRecentFilesStore.getState().modalOpen).toBe(true);
  });

  it('移动端位置栏在同步文件夹之前展示最近打开，新建面板底部包含最近打开', async () => {
    mocks.isMobileUi = true;
    useSyncStore.setState({
      config: { sync: { rootDir: '/workspace/sync' } } as ReturnType<typeof useSyncStore.getState>['config'],
    });
    await act(async () => {
      root.render(<MobileHome />);
    });
    const chipTexts = Array.from(host.querySelectorAll('.nb-m-location .nb-m-chip')).map((el) => el.textContent?.trim());
    const recentIdx = chipTexts.findIndex((t) => t === '最近打开');
    const syncIdx = chipTexts.findIndex((t) => t === '同步文件夹');
    expect(recentIdx).toBeGreaterThanOrEqual(0);
    expect(syncIdx).toBeGreaterThan(recentIdx);

    const fab = host.querySelector('button[aria-label="新建"]') as HTMLButtonElement;
    await act(async () => { fab.click(); });
    const actions = Array.from(document.body.querySelectorAll('.nb-m-create-extra .nb-m-action'));
    expect(actions[actions.length - 1]?.textContent).toContain('最近打开');
  });
});
