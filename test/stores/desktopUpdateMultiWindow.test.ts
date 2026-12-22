// 桌面多窗口更新互斥、弹窗锁定态与重启协调准备协议单元测试

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '../../src/components/Tooltip';

const eventListeners = vi.hoisted(() => new Map<string, (event: { payload: unknown }) => void>());

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    label: 'nb-1',
    show: vi.fn().mockResolvedValue(undefined),
    unminimize: vi.fn().mockResolvedValue(undefined),
    setFocus: vi.fn().mockResolvedValue(undefined),
    hide: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: vi.fn().mockResolvedValue(() => {}),
  }),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (name: string, handler: (event: { payload: unknown }) => void) => {
    eventListeners.set(name, handler);
    return () => {
      eventListeners.delete(name);
    };
  }),
}));

vi.mock('../../src/core/ipc/commands', () => ({
  checkForUpdates: vi.fn(),
  downloadAndInstallUpdate: vi.fn(),
  stageDesktopUpdate: vi.fn(),
  applyDesktopUpdate: vi.fn(),
  getDesktopUpdateStatus: vi.fn().mockResolvedValue({ state: 'idle' }),
  beginDesktopUpdate: vi.fn().mockResolvedValue({ state: 'updating', ownerLabel: 'nb-1', phase: 'components' }),
  releaseDesktopUpdate: vi.fn().mockResolvedValue(undefined),
  reportDesktopUpdatePrepare: vi.fn().mockResolvedValue(undefined),
  openExternalUrl: vi.fn(),
  saveSettings: vi.fn().mockResolvedValue(1),
  getFontPackStatus: vi.fn(),
  getBoardFontPackStatus: vi.fn(),
  downloadFontPack: vi.fn(),
  downloadBoardFontPack: vi.fn(),
}));

import * as ipc from '../../src/core/ipc/commands';
import { UpdateModal } from '../../src/components/UpdateModal';
import { runAppUpdate } from '../../src/features/updates/appUpdateInstall';
import { useUpdateStore } from '../../src/stores/updateStore';
import { useDocumentStore } from '../../src/stores/documentStore';
import { useWindowStore } from '../../src/stores/windowStore';
import { startEventListeners, stopEventListeners } from '../../src/features/window/windowManager';

/** 在 jsdom 容器中挂载 UpdateModal，返回容器节点与卸载函数。 */
async function mountUpdateModal(): Promise<{ host: HTMLDivElement; unmount: () => Promise<void> }> {
  const host = document.createElement('div');
  document.body.append(host);
  const root: Root = createRoot(host);
  await act(async () => {
    root.render(
      createElement(
        TooltipProvider,
        null,
        createElement(UpdateModal, { isOpen: true, onClose: vi.fn() }),
      ),
    );
  });
  return {
    host,
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    },
  };
}

/** 按按钮文案查找弹窗内按钮。 */
function findButtonByText(host: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll('button')).find((btn) => btn.textContent?.includes(text));
}

describe('桌面多窗口更新互斥与准备协调', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.clearAllMocks();
    eventListeners.clear();
    useWindowStore.setState({ tabs: [], activeKey: null, transferringKeys: [], isWindowClosing: false, pendingCloseKeys: [] });
    useDocumentStore.setState({ documents: new Map() });
    useUpdateStore.setState({
      checking: false,
      hasUpdate: true,
      appUpdateAvailable: true,
      updateResult: {
        currentVersion: '0.9.12',
        latestVersion: '0.9.13',
        updateAvailable: true,
        canUpdateInPlace: true,
        releaseUrl: 'https://github.com/CrazyFigure/NoteBoard/releases/tag/v0.9.13',
      },
      checkError: null,
      modalOpen: true,
      pluginUpdates: [],
      pluginError: null,
      coreFont: null,
      coreFontError: null,
      boardFont: null,
      boardFontError: null,
      broadcastError: null,
      updatingKey: null,
      componentErrors: {},
      batch: null,
      desktopUpdateLock: { state: 'idle' },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('其他窗口正在更新时，当前窗口弹窗显示锁定提示并禁用操作按钮', async () => {
    vi.mocked(ipc.getDesktopUpdateStatus).mockResolvedValue({
      state: 'updating',
      ownerLabel: 'nb-main',
      phase: 'downloading',
      version: '0.9.13',
    });
    useUpdateStore.setState({
      desktopUpdateLock: {
        state: 'updating',
        ownerLabel: 'nb-main',
        phase: 'downloading',
        version: '0.9.13',
      },
    });

    const mounted = await mountUpdateModal();
    try {
      expect(mounted.host.textContent).toContain('另一窗口正在更新，当前窗口不可重复更新');
      expect(findButtonByText(mounted.host, '更新全部')?.disabled).toBe(true);
      expect(findButtonByText(mounted.host, '重新检查')?.disabled).toBe(true);

      // 主动检查与组件更新均被拦截
      await useUpdateStore.getState().checkForUpdates(false);
      expect(ipc.checkForUpdates).not.toHaveBeenCalled();
      expect(await useUpdateStore.getState().updateComponent('font:core')).toBe(false);
      expect(ipc.beginDesktopUpdate).not.toHaveBeenCalled();
    } finally {
      await mounted.unmount();
    }
  });

  it('应用重启中时，显示全窗口重启提示并锁定更新入口', async () => {
    vi.mocked(ipc.getDesktopUpdateStatus).mockResolvedValue({
      state: 'restarting',
      ownerLabel: 'nb-main',
      version: '0.9.13',
    });
    useUpdateStore.setState({
      desktopUpdateLock: { state: 'restarting', ownerLabel: 'nb-main', version: '0.9.13' },
    });

    const mounted = await mountUpdateModal();
    try {
      expect(mounted.host.textContent).toContain('应用正在重启以完成更新，所有窗口即将关闭并重新打开');
      expect(findButtonByText(mounted.host, '更新全部')?.disabled).toBe(true);
    } finally {
      await mounted.unmount();
    }
  });

  it('runAppUpdate 桌面模式先 stage 再 apply，失败时复位阶段并返回错误', async () => {
    const phases: Array<string | null> = [];
    vi.mocked(ipc.stageDesktopUpdate).mockResolvedValueOnce('upd-1');
    vi.mocked(ipc.applyDesktopUpdate).mockRejectedValueOnce(new Error('请先保存未保存的文档'));

    const outcome = await runAppUpdate({
      result: {
        currentVersion: '0.9.12',
        latestVersion: '0.9.13',
        updateAvailable: true,
        canUpdateInPlace: true,
        releaseUrl: '',
      },
      channel: 'github',
      mode: 'in-place',
      onPhase: (phase) => phases.push(phase),
    });

    expect(phases).toEqual(['downloading', 'installing', null]);
    expect(outcome).toEqual({
      status: 'failed',
      message: expect.stringContaining('请先保存未保存的文档'),
    });
  });

  it('windowManager 响应更新准备请求：含未保存文档时上报文件名，干净窗口上报快照', async () => {
    await startEventListeners();
    try {
      const prepareHandler = eventListeners.get('nb://update-prepare-request');
      expect(prepareHandler).toBeDefined();

      // 1. 干净窗口上报 ok 并携带窗口快照
      useWindowStore.setState({
        tabs: [{
          key: 'C:\\notes\\clean.md',
          displayName: 'clean.md',
          path: 'C:\\notes\\clean.md',
          kind: 'markdown',
          language: 'markdown',
          isDirty: false,
          isPreview: false,
          viewMode: null,
          externalStatus: null,
          isDetached: false,
        }],
        activeKey: 'C:\\notes\\clean.md',
      });
      prepareHandler?.({ payload: { prepareId: 'prep-ok', ownerLabel: 'nb-main' } });
      await vi.waitFor(() => {
        expect(ipc.reportDesktopUpdatePrepare).toHaveBeenCalledWith(expect.objectContaining({
          prepareId: 'prep-ok',
          ok: true,
          window: expect.objectContaining({
            seq: 1,
            activeKey: 'C:\\notes\\clean.md',
          }),
        }));
      });

      // 2. 存在未保存文档时上报失败并携带文件名
      vi.mocked(ipc.reportDesktopUpdatePrepare).mockClear();
      useDocumentStore.getState().upsertFromPayload({
        key: 'untitled:markdown:1',
        displayName: '草稿.md',
        dirPath: '',
        kind: 'markdown',
        language: 'markdown',
        content: '未保存内容',
        encoding: 'utf8',
        eol: 'lf',
        size: 15,
        mtime: 0,
        readonly: false,
      });
      useWindowStore.setState({
        tabs: [{
          key: 'untitled:markdown:1',
          displayName: '草稿.md',
          path: null,
          kind: 'markdown',
          language: 'markdown',
          isDirty: true,
          isPreview: false,
          viewMode: null,
          externalStatus: null,
          isDetached: false,
        }],
      });
      prepareHandler?.({ payload: { prepareId: 'prep-dirty', ownerLabel: 'nb-main' } });
      await vi.waitFor(() => {
        expect(ipc.reportDesktopUpdatePrepare).toHaveBeenCalledWith(expect.objectContaining({
          prepareId: 'prep-dirty',
          ok: false,
          unsavedNames: ['草稿.md'],
        }));
      });
    } finally {
      stopEventListeners();
    }
  });
});
