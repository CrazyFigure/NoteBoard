// NoteBoard 更新 Store 单元测试
// 验证静默检查、主动检查、红点标记以及弹窗开关状态

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { useUpdateStore } from '../../src/stores/updateStore';
import { DEFAULT_SETTINGS, useSettingsStore } from '../../src/stores/settingsStore';
import type { BoardFontPackStatus, FontPackStatus, UpdateCheckResult } from '../../src/core/ipc/types';
import * as ipc from '../../src/core/ipc/commands';

// Mock ipc 命令模块
vi.mock('../../src/core/ipc/commands', () => ({
  checkForUpdates: vi.fn(),
  downloadAndInstallUpdate: vi.fn(),
  openExternalUrl: vi.fn(),
  saveSettings: vi.fn(),
  getFontPackStatus: vi.fn(),
  refreshFontPackStatus: vi.fn(),
  getBoardFontPackStatus: vi.fn(),
  downloadFontPack: vi.fn(),
  downloadBoardFontPack: vi.fn(),
  getDesktopUpdateStatus: vi.fn(),
  beginDesktopUpdate: vi.fn(),
  releaseDesktopUpdate: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(),
  invoke: vi.fn(),
}));

// 事件总线：捕获字体状态广播监听，便于验证监听就绪顺序与按包记序。
const eventBus = vi.hoisted(() => ({
  handlers: new Map<string, Array<(event: { payload: unknown }) => void>>(),
  /** 命中后本次订阅抛错，模拟监听注册失败 */
  failFor: new Set<string>(),
  calls: [] as string[],
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, handler: (event: { payload: unknown }) => void) => {
    eventBus.calls.push(name);
    if (eventBus.failFor.delete(name)) throw new Error('监听注册失败');
    const list = eventBus.handlers.get(name) ?? [];
    list.push(handler);
    eventBus.handlers.set(name, list);
    return () => {
      eventBus.handlers.set(name, (eventBus.handlers.get(name) ?? []).filter((item) => item !== handler));
    };
  },
  emit: async () => {},
}));

const CORE_FONT_EVENT = 'noteboard-font-pack-changed';
const BOARD_FONT_EVENT = 'noteboard-board-font-pack-changed';

/** 投递一次原生广播 */
function emitEvent(name: string, payload: unknown): void {
  for (const handler of [...(eventBus.handlers.get(name) ?? [])]) handler({ payload });
}

// 默认两个字体包均为未安装的可选组件，不能触发更新红点。
const missingCore: FontPackStatus = {
  id: 'core', version: '1.0.0', state: 'missing', installedSizeBytes: 1,
  downloadSizeBytes: 1, downloadUrl: '', faces: [],
};
const missingBoard: BoardFontPackStatus = {
  id: 'board', version: '1.0.0', state: 'missing', family: 'Xiaolai',
  installedSizeBytes: 1, downloadSizeBytes: 1, baseDir: '', faces: [],
};
const currentApp: UpdateCheckResult = {
  currentVersion: '0.9.7', latestVersion: '0.9.7', updateAvailable: false, releaseUrl: '',
};

describe('useUpdateStore 状态管理与检查逻辑', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(ipc.saveSettings).mockResolvedValue(1);
    vi.mocked(ipc.getDesktopUpdateStatus).mockResolvedValue({ state: 'idle' });
    vi.mocked(ipc.beginDesktopUpdate).mockResolvedValue({ state: 'updating', ownerLabel: 'nb-main', phase: 'components' });
    vi.mocked(ipc.releaseDesktopUpdate).mockResolvedValue(undefined);
    vi.mocked(ipc.getFontPackStatus).mockResolvedValue(missingCore);
    vi.mocked(ipc.refreshFontPackStatus).mockResolvedValue(missingCore);
    vi.mocked(ipc.getBoardFontPackStatus).mockResolvedValue(missingBoard);
    vi.mocked(invoke).mockImplementation(async (_cmd, args) =>
      args && 'operation' in args && args.operation === 'catalog' ? { schemaVersion: 1, plugins: [] } : [],
    );
    useSettingsStore.setState({ settings: DEFAULT_SETTINGS });
    useUpdateStore.setState({
      checking: false,
      hasUpdate: false,
      updateResult: null,
      checkError: null,
      modalOpen: false,
      // 新增状态显式复位，避免用例之间互相污染
      appUpdateAvailable: false,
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
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('主动检查更新：发现新版本时应打开弹窗并标记 hasUpdate = true', async () => {
    vi.mocked(ipc.checkForUpdates).mockResolvedValueOnce({
      currentVersion: '0.1.0',
      latestVersion: '0.2.0',
      updateAvailable: true,
      releaseUrl: 'https://github.com/CrazyFigure/NoteBoard/releases',
    });

    const promise = useUpdateStore.getState().checkForUpdates(false);
    expect(useUpdateStore.getState().modalOpen).toBe(true);
    expect(useUpdateStore.getState().checking).toBe(true);

    await promise;

    const state = useUpdateStore.getState();
    expect(state.checking).toBe(false);
    expect(state.hasUpdate).toBe(true);
    expect(state.updateResult?.latestVersion).toBe('0.2.0');
    expect(state.checkError).toBeNull();
    expect(ipc.checkForUpdates).toHaveBeenCalledExactlyOnceWith('github');
    expect(ipc.saveSettings).not.toHaveBeenCalled();
  });

  it('静默检查更新：发现新版本时只标记 hasUpdate = true，不主动弹窗', async () => {
    vi.mocked(ipc.checkForUpdates).mockResolvedValueOnce({
      currentVersion: '0.1.0',
      latestVersion: '0.2.0',
      updateAvailable: true,
      releaseUrl: 'https://github.com/CrazyFigure/NoteBoard/releases',
    });

    await useUpdateStore.getState().checkForUpdates(true);

    const state = useUpdateStore.getState();
    expect(state.modalOpen).toBe(false);
    expect(state.hasUpdate).toBe(true);
    expect(state.updateResult?.latestVersion).toBe('0.2.0');
  });

  it('静默检查更新：无新版本时 hasUpdate 应为 false 且不弹窗', async () => {
    vi.mocked(ipc.checkForUpdates).mockResolvedValueOnce({
      currentVersion: '0.1.0',
      latestVersion: '0.1.0',
      updateAvailable: false,
      releaseUrl: 'https://github.com/CrazyFigure/NoteBoard/releases',
    });

    await useUpdateStore.getState().checkForUpdates(true);

    const state = useUpdateStore.getState();
    expect(state.modalOpen).toBe(false);
    expect(state.hasUpdate).toBe(false);
  });

  it('应用失败时仍能更新插件，插件全部更新后清除红点', async () => {
    const plugin = {
      id: 'pdf', name: 'PDF 查看', description: '', apiVersion: 1, minAppVersion: '0.1.0',
      version: '1.0.0', codeSha256: '', changelog: '', licenses: '',
    };
    let installedVersion = plugin.version;
    vi.mocked(ipc.checkForUpdates).mockRejectedValue(new Error('update_error:http_status:503'));
    vi.mocked(invoke).mockImplementation(async (_cmd, args) => {
      if (args && 'operation' in args && args.operation === 'catalog') {
        return { schemaVersion: 1, plugins: [{ ...plugin, version: '1.1.0', url: '', sha256: '', size: 1 }] };
      }
      if (args && 'operation' in args && args.operation === 'install') {
        installedVersion = '1.1.0';
        return null;
      }
      return [{ manifest: { ...plugin, version: installedVersion }, enabled: false }];
    });

    await useUpdateStore.getState().checkForUpdates(false);

    expect(useUpdateStore.getState()).toMatchObject({
      checking: false, hasUpdate: true, checkError: expect.stringContaining('503'),
    });

    expect(await useUpdateStore.getState().updateComponent('plugin:pdf')).toBe(true);
    expect(useUpdateStore.getState()).toMatchObject({ hasUpdate: false, pluginUpdates: [] });
  });

  it('应用已是最新时仍提示旧字体包可以更新', async () => {
    vi.mocked(ipc.checkForUpdates).mockResolvedValueOnce(currentApp);
    vi.mocked(ipc.getBoardFontPackStatus).mockResolvedValue({ ...missingBoard, installedVersion: '0.9.0' });

    await useUpdateStore.getState().checkForUpdates(true);

    expect(useUpdateStore.getState()).toMatchObject({
      hasUpdate: true, modalOpen: false, updateResult: currentApp,
    });
    expect(ipc.getFontPackStatus).toHaveBeenCalled();
    expect(ipc.getBoardFontPackStatus).toHaveBeenCalled();
  });

  it('批量更新遇到字体下载失败时继续其它条目，并保留失败的更新', async () => {
    vi.mocked(ipc.checkForUpdates).mockResolvedValueOnce(currentApp);
    vi.mocked(ipc.getFontPackStatus).mockResolvedValue({ ...missingCore, installedVersion: '0.9.0' });
    vi.mocked(ipc.getBoardFontPackStatus).mockResolvedValue({ ...missingBoard, installedVersion: '0.9.0' });
    vi.mocked(ipc.downloadFontPack).mockRejectedValue(new Error('临时网络故障'));
    const updatedBoard: BoardFontPackStatus = { ...missingBoard, state: 'ready', installedVersion: '1.0.0' };
    vi.mocked(ipc.downloadBoardFontPack).mockResolvedValue(updatedBoard);
    await useUpdateStore.getState().checkForUpdates(false);

    const result = await useUpdateStore.getState().updateAllComponents();

    expect(result.failed).toBe(1);
    expect(ipc.downloadBoardFontPack).toHaveBeenCalledTimes(1);
    expect(useUpdateStore.getState()).toMatchObject({
      boardFont: updatedBoard, hasUpdate: true, batch: null,
      componentErrors: { 'font:core': expect.stringContaining('临时网络故障') },
    });
  });

  it('主动检查失败：应记录错误提示并展示在弹窗中', async () => {
    vi.mocked(ipc.checkForUpdates).mockRejectedValue(
      new Error('update_error:network:Connection timed out')
    );

    await useUpdateStore.getState().checkForUpdates(false);

    const state = useUpdateStore.getState();
    expect(state.modalOpen).toBe(true);
    expect(state.checking).toBe(false);
    expect(state.checkError).toContain('网络连接失败');
    expect(state.checkError).toContain('GitHub');
    expect(state.checkError).toContain('腾讯云 CNB');
    expect(ipc.checkForUpdates).toHaveBeenNthCalledWith(1, 'github');
    expect(ipc.checkForUpdates).toHaveBeenNthCalledWith(2, 'cnb');
    expect(ipc.saveSettings).not.toHaveBeenCalled();
  });

  it.each([false, true])('GitHub 失败后回退 CNB 并保存下载渠道，静默模式为 %s', async (silent) => {
    const result: UpdateCheckResult = {
      currentVersion: '0.1.0', latestVersion: '0.2.0', updateAvailable: true,
      releaseUrl: 'https://cnb.cool/crazy-figure/NoteBoard/-/releases/tag/v0.2.0',
      installerDownloadUrl: 'https://cnb.cool/crazy-figure/NoteBoard/-/releases/download/v0.2.0/setup.exe',
    };
    vi.mocked(ipc.checkForUpdates)
      .mockRejectedValueOnce(new Error('update_error:forbidden'))
      .mockResolvedValueOnce(result);

    await useUpdateStore.getState().checkForUpdates(silent);

    expect(vi.mocked(ipc.checkForUpdates).mock.calls).toEqual([['github'], ['cnb']]);
    expect(useSettingsStore.getState().settings.system?.updateChannel).toBe('cnb');
    expect(ipc.saveSettings).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      system: expect.objectContaining({ updateChannel: 'cnb' }),
    }));
    expect(useUpdateStore.getState()).toMatchObject({
      checking: false, checkError: null, hasUpdate: true, updateResult: result, modalOpen: !silent,
    });
  });

  it.each([false, true])('所选渠道为 CNB 时优先检测 CNB，可用则不改设置，静默模式为 %s', async (silent) => {
    useSettingsStore.setState({ settings: {
      ...DEFAULT_SETTINGS, system: { ...DEFAULT_SETTINGS.system, updateChannel: 'cnb' },
    } });
    vi.mocked(ipc.checkForUpdates).mockResolvedValueOnce({
      currentVersion: '0.1.0', latestVersion: '0.1.0', updateAvailable: false,
      releaseUrl: 'https://cnb.cool/crazy-figure/NoteBoard/-/releases',
    });

    await useUpdateStore.getState().checkForUpdates(silent);

    expect(ipc.checkForUpdates).toHaveBeenCalledExactlyOnceWith('cnb');
    expect(useSettingsStore.getState().settings.system?.updateChannel).toBe('cnb');
    expect(ipc.saveSettings).not.toHaveBeenCalled();
    expect(useUpdateStore.getState().hasUpdate).toBe(false);
  });

  it('所选渠道为 CNB 且不通时回退 GitHub，并把渠道改为 GitHub', async () => {
    useSettingsStore.setState({ settings: {
      ...DEFAULT_SETTINGS, system: { ...DEFAULT_SETTINGS.system, updateChannel: 'cnb' },
    } });
    vi.mocked(ipc.checkForUpdates)
      .mockRejectedValueOnce(new Error('update_error:network:超时'))
      .mockResolvedValueOnce({
        currentVersion: '0.1.0', latestVersion: '0.1.0', updateAvailable: false, releaseUrl: '',
      });

    await useUpdateStore.getState().checkForUpdates(true);

    expect(vi.mocked(ipc.checkForUpdates).mock.calls).toEqual([['cnb'], ['github']]);
    expect(useSettingsStore.getState().settings.system?.updateChannel).toBe('github');
    expect(ipc.saveSettings).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      system: expect.objectContaining({ updateChannel: 'github' }),
    }));
  });

  it('探测结束前保留原渠道，重复检测不会启动额外请求', async () => {
    let rejectGithub!: (reason: Error) => void;
    vi.mocked(ipc.checkForUpdates)
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectGithub = reject; }))
      .mockResolvedValueOnce({
        currentVersion: '0.1.0', latestVersion: '0.1.0', updateAvailable: false, releaseUrl: '',
      });
    const pending = useUpdateStore.getState().checkForUpdates(false);
    await useUpdateStore.getState().checkForUpdates(true);
    expect(ipc.checkForUpdates).toHaveBeenCalledExactlyOnceWith('github');
    expect(ipc.saveSettings).not.toHaveBeenCalled();
    rejectGithub(new Error('update_error:network:超时'));
    await pending;
    expect(useSettingsStore.getState().settings.system?.updateChannel).toBe('cnb');
  });

  it('主动点击会显示正在进行的静默检测，不重复发起请求', async () => {
    let resolveCheck!: (result: UpdateCheckResult) => void;
    const appCheckResponse = new Promise<UpdateCheckResult>((resolve) => { resolveCheck = resolve; });
    vi.mocked(ipc.checkForUpdates).mockReturnValueOnce(appCheckResponse);

    const silentCheck = useUpdateStore.getState().checkForUpdates(true);
    const manualCheck = useUpdateStore.getState().checkForUpdates(false);
    // 在网络请求完成前记录弹窗状态，确认用户点击后可以立即看到检测进度。
    const { modalOpen, checking } = useUpdateStore.getState();
    resolveCheck({ currentVersion: '0.1.0', latestVersion: '0.1.0', updateAvailable: false, releaseUrl: '' });
    await Promise.all([silentCheck, manualCheck]);

    expect(modalOpen).toBe(true);
    expect(checking).toBe(true);
    expect(ipc.checkForUpdates).toHaveBeenCalledExactlyOnceWith('github');
  });

  it('探测期间用户手动改选渠道时，回退成功也不覆盖用户选择', async () => {
    let rejectGithub!: (reason: Error) => void;
    vi.mocked(ipc.checkForUpdates)
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectGithub = reject; }))
      .mockResolvedValueOnce({
        currentVersion: '0.1.0', latestVersion: '0.1.0', updateAvailable: false, releaseUrl: '',
      });
    const pending = useUpdateStore.getState().checkForUpdates(true);
    // 模拟用户在 GitHub 探测中手动改选 CNB：回退结果不应再写入设置
    useSettingsStore.setState({ settings: {
      ...DEFAULT_SETTINGS, system: { ...DEFAULT_SETTINGS.system, updateChannel: 'cnb' },
    } });
    rejectGithub(new Error('update_error:network:超时'));
    await pending;
    expect(ipc.saveSettings).not.toHaveBeenCalled();
    expect(useSettingsStore.getState().settings.system?.updateChannel).toBe('cnb');
  });

  it('应用先成功提示更新后连续失败，仍保留已知应用提醒', async () => {
    const plugin = {
      id: 'pdf', name: 'PDF 查看', description: '', apiVersion: 1, minAppVersion: '0.1.0',
      version: '1.0.0', codeSha256: '', changelog: '', licenses: '',
    };
    let installedVersion = plugin.version;
    vi.mocked(invoke).mockImplementation(async (_cmd, args) => {
      const operation = (args as { operation?: string } | undefined)?.operation;
      if (operation === 'catalog') {
        return { schemaVersion: 1, plugins: [{ ...plugin, version: '1.1.0', url: '', sha256: '', size: 1 }] };
      }
      if (operation === 'install') {
        installedVersion = '1.1.0';
        return null;
      }
      return [{ manifest: { ...plugin, version: installedVersion }, enabled: false }];
    });
    // 第一轮成功：应用确有新版本，同时存在待更新插件
    vi.mocked(ipc.checkForUpdates).mockResolvedValueOnce({
      currentVersion: '0.1.0', latestVersion: '0.2.0', updateAvailable: true, releaseUrl: '',
    });
    await useUpdateStore.getState().checkForUpdates(true);
    expect(useUpdateStore.getState()).toMatchObject({
      hasUpdate: true, appUpdateAvailable: true, pluginUpdates: [expect.objectContaining({ id: 'pdf' })],
    });

    // 之后连续两轮两个渠道都失败：不能把「没查到」当成「已是最新」，也不能丢掉已知应用提醒
    vi.mocked(ipc.checkForUpdates).mockRejectedValue(new Error('update_error:http_status:503'));
    await useUpdateStore.getState().checkForUpdates(true);
    await useUpdateStore.getState().checkForUpdates(true);

    expect(vi.mocked(ipc.checkForUpdates).mock.calls.slice(1)).toEqual([['github'], ['cnb'], ['github'], ['cnb']]);
    expect(ipc.saveSettings).not.toHaveBeenCalled();
    expect(useUpdateStore.getState()).toMatchObject({
      checking: false, modalOpen: false, checkError: null, hasUpdate: true, appUpdateAvailable: true,
    });

    // 组件全部更新后组件红点清除，但已知应用提醒仍在
    expect(await useUpdateStore.getState().updateAllComponents()).toEqual({ failed: 0 });
    expect(useUpdateStore.getState()).toMatchObject({
      pluginUpdates: [], appUpdateAvailable: true, hasUpdate: true,
    });
  });

  it('启动回退到 CNB 后，定时检测优先 CNB，不再自动切回 GitHub', async () => {
    vi.useFakeTimers();
    const result: UpdateCheckResult = {
      currentVersion: '0.1.0', latestVersion: '0.1.0', updateAvailable: false, releaseUrl: '',
    };
    vi.mocked(ipc.checkForUpdates)
      .mockRejectedValueOnce(new Error('update_error:network:超时'))
      .mockResolvedValueOnce(result)
      .mockResolvedValueOnce(result);
    const stop = useUpdateStore.getState().initAutoUpdateTimer();

    await vi.advanceTimersByTimeAsync(3000);
    expect(useSettingsStore.getState().settings.system?.updateChannel).toBe('cnb');
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000 - 3000);
    expect(vi.mocked(ipc.checkForUpdates).mock.calls).toEqual([['github'], ['cnb'], ['cnb']]);
    expect(useSettingsStore.getState().settings.system?.updateChannel).toBe('cnb');
    expect(useUpdateStore.getState().modalOpen).toBe(false);
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('关闭自动检查更新后定时器跳过检查，重新开启后下一轮恢复', async () => {
    vi.useFakeTimers();
    useSettingsStore.setState({ settings: {
      ...DEFAULT_SETTINGS, system: { ...DEFAULT_SETTINGS.system, autoCheckUpdate: false },
    } });
    vi.mocked(ipc.checkForUpdates).mockResolvedValue({
      currentVersion: '0.1.0', latestVersion: '0.1.0', updateAvailable: false, releaseUrl: '',
    });
    const stop = useUpdateStore.getState().initAutoUpdateTimer();

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(ipc.checkForUpdates).not.toHaveBeenCalled();

    // 重新开启后无需重建定时器，下一轮即检查
    useSettingsStore.setState({ settings: DEFAULT_SETTINGS });
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(ipc.checkForUpdates).toHaveBeenCalledExactlyOnceWith('github');
    stop();
  });

  it('openModal 与 closeModal 能正常切换弹窗显示状态', () => {
    const { openModal, closeModal } = useUpdateStore.getState();
    openModal();
    expect(useUpdateStore.getState().modalOpen).toBe(true);
    closeModal();
    expect(useUpdateStore.getState().modalOpen).toBe(false);
  });

  it('组件任务在途时不发起新一轮检查，避免过期结果交错', async () => {
    useUpdateStore.setState({ batch: { total: 1, done: 0, failed: 0, current: '字体增强包' } });

    await useUpdateStore.getState().checkForUpdates(false);

    expect(ipc.checkForUpdates).not.toHaveBeenCalled();
    // 主动点击仍然打开弹窗展示进行中的任务
    expect(useUpdateStore.getState().modalOpen).toBe(true);
  });

  it('检查在途时拒绝启动组件更新', async () => {
    let resolveApp!: (result: UpdateCheckResult) => void;
    vi.mocked(ipc.checkForUpdates).mockReturnValueOnce(new Promise((resolve) => { resolveApp = resolve; }));
    const round = useUpdateStore.getState().checkForUpdates(false);

    expect(await useUpdateStore.getState().updateComponent('font:core')).toBe(false);
    expect(await useUpdateStore.getState().updateAllComponents()).toEqual({ failed: 0 });
    expect(ipc.downloadFontPack).not.toHaveBeenCalled();

    resolveApp(currentApp);
    await round;
  });
});

// 字体监听与查询顺序依赖模块内的订阅状态，单独用全新模块实例验证，避免与上面的用例互相影响。
describe('字体监听就绪与按包记序', () => {
  let store: typeof import('../../src/stores/updateStore')['useUpdateStore'];
  let commands: typeof import('../../src/core/ipc/commands');
  let invokeMock: typeof import('@tauri-apps/api/core')['invoke'];

  beforeEach(async () => {
    vi.resetModules();
    eventBus.handlers.clear();
    eventBus.failFor.clear();
    eventBus.calls.length = 0;
    commands = await import('../../src/core/ipc/commands');
    invokeMock = (await import('@tauri-apps/api/core')).invoke;
    store = (await import('../../src/stores/updateStore')).useUpdateStore;
    vi.mocked(commands.saveSettings).mockResolvedValue(1);
    vi.mocked(commands.checkForUpdates).mockResolvedValue(currentApp);
    vi.mocked(commands.getFontPackStatus).mockResolvedValue(missingCore);
    vi.mocked(commands.getBoardFontPackStatus).mockResolvedValue(missingBoard);
    vi.mocked(invokeMock).mockImplementation(async (_cmd, args) => (
      args && 'operation' in args && args.operation === 'catalog' ? { schemaVersion: 1, plugins: [] } : []
    ) as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('监听就绪后才查询各自状态', async () => {
    const observed: string[] = [];
    vi.mocked(commands.getFontPackStatus).mockImplementation(async () => {
      observed.push(`core:${eventBus.handlers.get(CORE_FONT_EVENT)?.length ?? 0}`);
      return missingCore;
    });
    vi.mocked(commands.getBoardFontPackStatus).mockImplementation(async () => {
      observed.push(`board:${eventBus.handlers.get(BOARD_FONT_EVENT)?.length ?? 0}`);
      return missingBoard;
    });

    await store.getState().checkForUpdates(true);

    expect(observed).toEqual(['core:1', 'board:1']);
  });

  it('监听失败仍继续查询，并在下一轮重试订阅', async () => {
    eventBus.failFor.add(CORE_FONT_EVENT);

    await store.getState().checkForUpdates(true);

    expect(commands.getFontPackStatus).toHaveBeenCalled();
    expect(store.getState().broadcastError).toContain('监听失败');

    await store.getState().checkForUpdates(true);

    expect(store.getState().broadcastError).toBeNull();
    expect(eventBus.calls.filter((name) => name === CORE_FONT_EVENT)).toHaveLength(2);
  });

  it('画板广播不会让核心查询快照被丢弃', async () => {
    let resolveCore!: (status: FontPackStatus) => void;
    vi.mocked(commands.getFontPackStatus).mockReturnValueOnce(new Promise((resolve) => { resolveCore = resolve; }));
    const round = store.getState().checkForUpdates(true);
    await vi.waitFor(() => expect(commands.getFontPackStatus).toHaveBeenCalled());

    // 画板广播先抵达：核心快照仍应写入
    emitEvent(BOARD_FONT_EVENT, { ...missingBoard, state: 'ready', installedVersion: '1.0.0' });
    const coreSnapshot: FontPackStatus = { ...missingCore, installedVersion: '0.9.0' };
    resolveCore(coreSnapshot);
    await round;

    expect(store.getState().coreFont).toEqual(coreSnapshot);
    expect(store.getState().boardFont?.state).toBe('ready');
  });

  it('核心广播不会让画板查询快照被丢弃', async () => {
    let resolveBoard!: (status: BoardFontPackStatus) => void;
    vi.mocked(commands.getBoardFontPackStatus).mockReturnValueOnce(new Promise((resolve) => { resolveBoard = resolve; }));
    const round = store.getState().checkForUpdates(true);
    await vi.waitFor(() => expect(commands.getBoardFontPackStatus).toHaveBeenCalled());

    emitEvent(CORE_FONT_EVENT, { ...missingCore, state: 'ready', installedVersion: '1.0.0' });
    const boardSnapshot: BoardFontPackStatus = { ...missingBoard, installedVersion: '0.9.0' };
    resolveBoard(boardSnapshot);
    await round;

    expect(store.getState().boardFont).toEqual(boardSnapshot);
    expect(store.getState().coreFont?.state).toBe('ready');
  });

  it('本包广播先抵达时保留广播结果，不用较旧快照覆盖', async () => {
    let resolveCore!: (status: FontPackStatus) => void;
    vi.mocked(commands.getFontPackStatus).mockReturnValueOnce(new Promise((resolve) => { resolveCore = resolve; }));
    const round = store.getState().checkForUpdates(true);
    await vi.waitFor(() => expect(commands.getFontPackStatus).toHaveBeenCalled());

    const broadcast: FontPackStatus = { ...missingCore, state: 'ready', installedVersion: '1.0.0' };
    emitEvent(CORE_FONT_EVENT, broadcast);
    resolveCore({ ...missingCore, installedVersion: '0.9.0' });
    await round;

    expect(store.getState().coreFont).toEqual(broadcast);
  });

  it('字体检查不等应用探测，插件目录等渠道回退落盘后再请求', async () => {
    const order: string[] = [];
    let resolveFallback!: (result: UpdateCheckResult) => void;
    vi.mocked(commands.saveSettings).mockImplementation(async () => { order.push('save'); return 1; });
    vi.mocked(invokeMock).mockImplementation(async (_cmd, args) => {
      const operation = (args as { operation?: string } | undefined)?.operation;
      if (operation === 'catalog') { order.push('catalog'); return { schemaVersion: 1, plugins: [] }; }
      return [];
    });
    // 首选渠道失败、回退渠道成功：目录必须等渠道保存之后
    vi.mocked(commands.checkForUpdates)
      .mockRejectedValueOnce(new Error('update_error:network:超时'))
      .mockReturnValueOnce(new Promise((resolve) => { resolveFallback = resolve; }));

    const round = store.getState().checkForUpdates(true);
    await vi.waitFor(() => expect(commands.getFontPackStatus).toHaveBeenCalled());
    // 应用探测尚未结束时字体已查询，目录仍未请求
    expect(order).not.toContain('catalog');

    resolveFallback(currentApp);
    await round;

    expect(order).toContain('save');
    expect(order.indexOf('catalog')).toBeGreaterThan(order.indexOf('save'));
  });
});
