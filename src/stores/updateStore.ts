// NoteBoard 更新中心全局状态管理 Store
// 一轮统一检查覆盖应用、已安装官方插件、核心字体包与画板手写字体包：
// 启动静默检查与标题栏 / 关于页的主动入口复用同一轮请求，渠道回退语义保持不变；
// 各项失败独立记录，单项失败既不让其它结果消失，也不会被误判成「已是最新」。

import { create } from 'zustand';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type {
  BoardFontPackStatus,
  DesktopUpdateLockStatus,
  FontPackStatus,
  UpdateCheckResult,
} from '../core/ipc/types';
import * as ipc from '../core/ipc/commands';
import { onBoardFontPackChanged, onFontPackChanged } from '../core/ipc/events';
import { translateUpdateCheckError } from '../core/updates';
import { IS_NATIVE_MOBILE, IS_WEB } from '../core/platform';
import { RELEASE_CHANNELS, alternateUpdateChannel, currentUpdateChannel } from '../core/releaseChannel';
import { useSettingsStore } from './settingsStore';
import { usePluginStore } from './pluginStore';
import { useFontPackStore } from './fontPackStore';
import { useBoardFontPackStore } from './boardFontPackStore';
import { canManageInstance } from '../features/account/accountState';
import { syncBoardHandwritingFaces } from '../features/board/excalidrawAssetPath';
import type { PluginId } from '../features/plugins/pluginTypes';
import {
  classifyBoardFont,
  classifyCoreFont,
  countPendingUpdates,
  isPendingFont,
  selectPluginUpdates,
  type PluginUpdateItem,
} from '../features/updates/updateItems';

/** 组件更新任务键前缀：插件为 plugin:<id>，字体包为 font:core / font:board。 */
export const PLUGIN_TASK_PREFIX = 'plugin:';

/** 读取当前窗口 label（非 Tauri 测试环境安全降级为空字符串）。 */
export function getCurrentWindowLabelSafe(): string {
  try {
    return getCurrentWindow().label;
  } catch {
    return '';
  }
}

/** 判断进程级桌面更新锁是否正在锁定当前窗口的更新入口。 */
export function isDesktopUpdateLockedForCurrentWindow(
  lock: DesktopUpdateLockStatus,
  label = getCurrentWindowLabelSafe(),
): boolean {
  if (lock.state === 'restarting') return true;
  return lock.state === 'updating' && lock.ownerLabel !== label;
}

/** 批量更新进度；未进行时为 null。 */
export interface ComponentBatch {
  total: number;
  done: number;
  failed: number;
  /** 当前正在执行的条目名称 */
  current: string;
}

interface UpdateStore {
  /** 是否正在执行整轮检查（应用 + 组件） */
  checking: boolean;
  /** 是否存在实际可更新项（标题栏红点；覆盖应用、插件与字体） */
  hasUpdate: boolean;
  /**
   * 应用更新结论：只由成功的应用检查改写；检查失败或尚未完成时保持原值，
   * 避免把「没查到」误判成「已是最新」，也避免被组件结果污染。
   */
  appUpdateAvailable: boolean;
  /** 最近一次成功的应用检查结果 */
  updateResult: UpdateCheckResult | null;
  /** 应用检查失败时的中文错误描述 */
  checkError: string | null;
  /** 更新中心弹窗是否打开 */
  modalOpen: boolean;

  /** 已安装插件中可更新或可修复的条目；未安装插件不算更新 */
  pluginUpdates: PluginUpdateItem[];
  /** 插件目录或列表请求失败时的独立错误 */
  pluginError: string | null;
  /** 核心字体包最新状态 */
  coreFont: FontPackStatus | null;
  coreFontError: string | null;
  /** 画板手写字体包最新状态 */
  boardFont: BoardFontPackStatus | null;
  boardFontError: string | null;
  /** 字体状态广播监听失败时的提示；下一轮检查会重新订阅 */
  broadcastError: string | null;

  /** 正在执行的单个组件任务键；批量更新期间同样记录当前条目 */
  updatingKey: string | null;
  /** 组件条目独立失败信息，键为任务键 */
  componentErrors: Record<string, string>;
  /** 批量更新进度 */
  batch: ComponentBatch | null;

  /** 进程级桌面更新锁权威状态（由 Rust 查询与广播同步） */
  desktopUpdateLock: DesktopUpdateLockStatus;

  /** 同步进程级更新锁状态 */
  setDesktopUpdateLock: (status: DesktopUpdateLockStatus) => void;

  /** 主动向 Rust 查询并同步最新更新锁状态 */
  syncDesktopUpdateLock: () => Promise<DesktopUpdateLockStatus>;

  /**
   * 检查应用与组件更新
   * @param silent 是否为静默检查（启动或定时触发时为 true，不主动弹窗；用户主动点击时为 false）
   */
  checkForUpdates: (silent?: boolean) => Promise<void>;

  /** 打开更新中心弹窗 */
  openModal: () => void;

  /** 关闭更新中心弹窗 */
  closeModal: () => void;

  /** 初始化启动检测与 5 分钟定时自动轮询任务 */
  initAutoUpdateTimer: () => () => void;

  /** 更新单个组件（插件 / 字体包）；返回是否成功，失败原因写入 componentErrors */
  updateComponent: (key: string) => Promise<boolean>;

  /** 批量更新全部组件；单项失败继续其它组件并保留错误供重试 */
  updateAllComponents: (options?: { manageLock?: boolean }) => Promise<{ failed: number }>;

  /** 清除某个组件条目的失败提示 */
  clearComponentError: (key: string) => void;
}

// 自动检测轮询间隔：5 分钟（毫秒）
const AUTO_CHECK_INTERVAL_MS = 5 * 60 * 1000;

/** 自动检查更新开关：旧设置缺字段时视为开启 */
function autoCheckEnabled(): boolean {
  return useSettingsStore.getState().settings.system?.autoCheckUpdate !== false;
}

/** 统一检查轮次：静默与主动入口共用，避免重复请求与状态互相覆盖。 */
let round: Promise<void> | null = null;

/** 本轮是否被主动入口附着（或本身就是主动发起）：附着后本轮失败必须展示给用户。 */
let roundWatched = false;

/** 本轮应用检查的真实失败原因；手动附着时补展示，避免把旧结果当成本轮最新。 */
let roundFailure: string | null = null;

/**
 * 字体广播序号按包独立计数：查询请求期间若**本包**有更新的广播抵达，
 * 保留广播结果、不用较旧的查询快照覆盖；另一包的广播不影响本包。
 */
let coreBroadcastSeq = 0;
let boardBroadcastSeq = 0;

/** 字体广播订阅：成功一次后不再重复订阅；失败时清空以便下一轮重试。 */
let coreListener: Promise<boolean> | null = null;
let boardListener: Promise<boolean> | null = null;

/** 订阅核心字体包状态广播；返回是否订阅成功，失败原因写入 broadcastError 并允许下一轮重试。 */
function ensureCoreListener(): Promise<boolean> {
  if (coreListener) return coreListener;
  const task = (async () => {
    try {
      // 核心包首次校验在后台执行，完成后由原生广播最终状态。
      await onFontPackChanged((status) => {
        coreBroadcastSeq += 1;
        useUpdateStore.setState({ coreFont: status, coreFontError: null });
        recomputeHasUpdate();
      });
      return true;
    } catch (error) {
      useUpdateStore.setState({ broadcastError: `字体状态监听失败，可重新检查重试：${String(error)}` });
      return false;
    }
  })();
  coreListener = task;
  // 订阅失败后清空，下一轮重新订阅；成功则保留，避免重复监听。
  void task.then((ok) => { if (!ok && coreListener === task) coreListener = null; });
  return task;
}

/** 订阅画板手写字体包状态广播；语义同核心包。 */
function ensureBoardListener(): Promise<boolean> {
  if (boardListener) return boardListener;
  const task = (async () => {
    try {
      await onBoardFontPackChanged((status) => {
        boardBroadcastSeq += 1;
        useUpdateStore.setState({ boardFont: status, boardFontError: null });
        recomputeHasUpdate();
      });
      return true;
    } catch (error) {
      useUpdateStore.setState({ broadcastError: `画板字体状态监听失败，可重新检查重试：${String(error)}` });
      return false;
    }
  })();
  boardListener = task;
  void task.then((ok) => { if (!ok && boardListener === task) boardListener = null; });
  return task;
}

/** 当前状态下待更新的组件条目数（插件 + 可更新 / 可修复字体）。 */
function pendingComponentCount(state: Pick<UpdateStore, 'pluginUpdates' | 'coreFont' | 'boardFont'>): number {
  return countPendingUpdates({
    appUpdateAvailable: false,
    pluginUpdates: state.pluginUpdates,
    coreFont: classifyCoreFont(state.coreFont),
    boardFont: classifyBoardFont(state.boardFont),
  });
}

/**
 * 重算红点：应用按独立保存的最近一次结论，组件按当前条目统计；
 * 可安装与校验中的字体不计入，组件更新完成后红点随之清除。
 */
function recomputeHasUpdate(): void {
  const state = useUpdateStore.getState();
  useUpdateStore.setState({ hasUpdate: state.appUpdateAvailable || pendingComponentCount(state) > 0 });
}

/** 应用更新检查：优先所选渠道，不通才回退另一个；只有回退成功才改写设置。 */
async function checkApp(silent: boolean): Promise<void> {
  const preferred = currentUpdateChannel();
  const errors: string[] = [];
  for (const channel of [preferred, alternateUpdateChannel(preferred)]) {
    let result: UpdateCheckResult;
    try {
      result = await ipc.checkForUpdates(channel);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      const label = RELEASE_CHANNELS[channel].label;
      errors.push(`${label}：${translateUpdateCheckError(msg, label)}`);
      continue;
    }

    // 备用渠道返回有效结果即代表其可用，即使没有新版本也同步保存，后续下载统一使用该渠道；
    // 探测期间用户已手动改选渠道时尊重用户选择，不覆盖。
    if (channel !== preferred && currentUpdateChannel() === preferred) {
      await useSettingsStore.getState().setSystem({ updateChannel: channel });
    }
    useUpdateStore.setState({ updateResult: result, appUpdateAvailable: Boolean(result.updateAvailable) });
    return;
  }

  // 两个渠道均失败后才提示：静默轮次未被用户查看时不打扰；
  // 主动发起或被主动附着的轮次必须展示本轮真实失败，并清掉旧结果避免被当成本轮最新。
  const message = errors.join('\n');
  roundFailure = message;
  if (!silent || roundWatched) {
    useUpdateStore.setState({ checkError: message, updateResult: null });
  }
}

/**
 * 插件目录检查：目录请求由原生端按已保存渠道读取，
 * 必须在应用渠道回退落盘之后发起，避免与回退竞跑。
 */
async function checkPlugins(): Promise<void> {
  try {
    const { installed, catalog } = await usePluginStore.getState().snapshot();
    useUpdateStore.setState({ pluginUpdates: selectPluginUpdates(installed, catalog), pluginError: null });
  } catch (error) {
    // 失败独立记录，保留上一次结果，不让其它项消失或误报「已是最新」
    useUpdateStore.setState({ pluginError: String(error) });
  }
}

/** 核心字体包：监听就绪后再查询；监听失败仍继续查询，结论以本包广播序号为准。 */
async function checkCoreFont(): Promise<void> {
  await ensureCoreListener();
  const seq = coreBroadcastSeq;
  try {
    // 首次校验可能返回 verifying，此时既不算缺失也不算最新
    const status = await ipc.getFontPackStatus();
    // 查询期间本包已有更新的广播抵达时保留广播结果，不用较旧的查询快照覆盖
    if (coreBroadcastSeq === seq) useUpdateStore.setState({ coreFont: status, coreFontError: null });
  } catch (error) {
    useUpdateStore.setState({ coreFontError: String(error) });
  }
}

/** 画板手写字体包：每次重查都直接读原生接口，不复用首次查询的缓存。 */
async function checkBoardFont(): Promise<void> {
  // 网页版小赖随前端内置，不存在可下载的包
  if (IS_WEB) return;
  await ensureBoardListener();
  const seq = boardBroadcastSeq;
  try {
    const status = await ipc.getBoardFontPackStatus();
    if (boardBroadcastSeq === seq) useUpdateStore.setState({ boardFont: status, boardFontError: null });
  } catch (error) {
    useUpdateStore.setState({ boardFontError: String(error) });
  }
}

/** 执行一轮统一检查；状态在首个 await 之前同步写入，界面可立即看到进度。 */
async function runRound(silent: boolean): Promise<void> {
  roundWatched = !silent;
  roundFailure = null;
  useUpdateStore.setState({
    checking: true,
    checkError: null,
    // 每轮都重新尝试订阅监听：上一轮的监听失败提示在成功订阅后自然清除
    broadcastError: null,
    // 主动检测时立即打开弹窗并清空旧结果，静默检测则保持现有弹窗状态
    ...(silent ? {} : { modalOpen: true, updateResult: null }),
  });
  try {
    // 字体检查不依赖渠道回退，与应用网络探测并行推进
    const fonts = Promise.all([checkCoreFont(), checkBoardFont()]);
    // 插件目录必须等渠道回退落盘之后再发起
    await checkApp(silent);
    await Promise.all([fonts, checkPlugins()]);
  } finally {
    useUpdateStore.setState({ checking: false });
  }
  recomputeHasUpdate();
}

/** 当前需要执行的组件任务键（仅可更新 / 可修复，缺失未安装的字体不计入）。 */
function pendingComponentKeys(): string[] {
  const state = useUpdateStore.getState();
  const keys = state.pluginUpdates.map((item) => `${PLUGIN_TASK_PREFIX}${item.id}`);
  if (isPendingFont(classifyCoreFont(state.coreFont))) keys.push('font:core');
  if (isPendingFont(classifyBoardFont(state.boardFont))) keys.push('font:board');
  return keys;
}

/** 任务键对应的展示名，用于批量进度文案。 */
function componentLabel(key: string): string {
  const state = useUpdateStore.getState();
  if (key === 'font:core') return '字体增强包';
  if (key === 'font:board') return '画板手写字体';
  const id = key.slice(PLUGIN_TASK_PREFIX.length);
  return state.pluginUpdates.find((item) => item.id === id)?.name ?? id;
}

/** 读取实例管理权限；读取本身失败时按无权限处理并给出可重试的提示。 */
function canManage(): { ok: boolean; reason?: string } {
  try {
    return canManageInstance() ? { ok: true } : { ok: false, reason: '插件与字体由管理员统一安装和启用' };
  } catch (error) {
    return { ok: false, reason: `无法确认管理权限，请稍后重试：${String(error)}` };
  }
}

/** 执行单个组件更新；失败时写入该条目的独立错误并返回 false。 */
async function runComponentUpdate(key: string): Promise<boolean> {
  const recordError = (message: string) => {
    useUpdateStore.setState((state) => ({ componentErrors: { ...state.componentErrors, [key]: message } }));
  };
  // 网页多用户部署中插件与字体按实例共享，普通用户只能使用管理员安装的版本。
  const permission = canManage();
  if (!permission.ok) {
    recordError(permission.reason ?? '没有安装权限');
    return false;
  }
  useUpdateStore.setState((state) => {
    const next = { ...state.componentErrors };
    delete next[key];
    return { updatingKey: key, componentErrors: next };
  });
  try {
    if (key === 'font:core') {
      // 复用字体包 Store 下载与激活；返回空表示失败，原因取自 Store。
      const status = await useFontPackStore.getState().download();
      if (!status) throw new Error(useFontPackStore.getState().error ?? '字体包下载失败');
      useUpdateStore.setState({ coreFont: status, coreFontError: null });
    } else if (key === 'font:board') {
      const status = await useBoardFontPackStore.getState().download();
      if (!status) throw new Error(useBoardFontPackStore.getState().error ?? '画板手写字体下载失败');
      useUpdateStore.setState({ boardFont: status, boardFontError: null });
      // 画板已加载时补注册字体面，下载完成即可使用，无需重启。
      syncBoardHandwritingFaces(status, true);
    } else if (key.startsWith(PLUGIN_TASK_PREFIX)) {
      const id = key.slice(PLUGIN_TASK_PREFIX.length) as PluginId;
      const result = await usePluginStore.getState().installForUpdate(id);
      if (!result.ok) throw new Error(result.error ?? '插件安装失败');
      // 安装后已安装列表由插件 Store 刷新，这里按最新状态重算可更新条目。
      const pluginState = usePluginStore.getState();
      useUpdateStore.setState({ pluginUpdates: selectPluginUpdates(pluginState.installed, pluginState.catalog), pluginError: null });
    } else {
      throw new Error('未知的更新条目');
    }
    return true;
  } catch (error) {
    recordError(error instanceof Error ? error.message : String(error));
    return false;
  } finally {
    useUpdateStore.setState({ updatingKey: null });
  }
}

export const useUpdateStore = create<UpdateStore>((set, get) => ({
  checking: false,
  hasUpdate: false,
  appUpdateAvailable: false,
  updateResult: null,
  checkError: null,
  modalOpen: false,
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

  setDesktopUpdateLock: (status) => {
    set({ desktopUpdateLock: status });
  },

  syncDesktopUpdateLock: async () => {
    if (IS_WEB || IS_NATIVE_MOBILE) return { state: 'idle' };
    try {
      const status = await ipc.getDesktopUpdateStatus();
      set({ desktopUpdateLock: status });
      return status;
    } catch {
      return get().desktopUpdateLock;
    }
  },

  checkForUpdates: (silent = false) => {
    const lock = get().desktopUpdateLock;
    // 任一窗口正在更新或重启期间跳过静默轮询，避免无意义的并发探测与状态覆盖。
    if (silent && lock.state !== 'idle') return Promise.resolve();
    // 他窗更新或重启中，主动点击仅打开弹窗展示锁定状态，不再发起请求。
    if (!silent && isDesktopUpdateLockedForCurrentWindow(lock)) {
      set({ modalOpen: true });
      return Promise.resolve();
    }
    // 弹窗打开期间跳过静默检查：否则弹窗会闪回"检查中"状态，并重置用户展开的版本日志与下载进度
    if (silent && get().modalOpen) return Promise.resolve();
    // 组件任务在途时不发起新一轮检查：避免过期结果与进行中的更新交错覆盖
    if (get().updatingKey || get().batch) {
      if (!silent) set({ modalOpen: true });
      return Promise.resolve();
    }
    const running = round;
    if (running) {
      // 已有检查在途：主动点击只打开弹窗展示进度，复用同一轮结果，不重复发起请求
      if (!silent) {
        set({ modalOpen: true });
        roundWatched = true;
        // 附着时本轮应用检查若已失败，立即补展示本轮真实失败，不能把旧应用结果当成本轮最新
        if (roundFailure) set({ checkError: roundFailure, updateResult: null });
      }
      return silent ? Promise.resolve() : running;
    }
    const next = runRound(silent).finally(() => {
      round = null;
      roundWatched = false;
      roundFailure = null;
    });
    round = next;
    return next;
  },

  openModal: () => {
    set({ modalOpen: true });
  },

  closeModal: () => {
    set({ modalOpen: false });
  },

  initAutoUpdateTimer: () => {
    // 网页由部署者更新镜像，访问者不能触发服务器安装桌面程序。
    if (IS_WEB) return () => {};
    // 定时器常驻，触发时才读开关：关闭后跳过，重新开启后下一轮即恢复，无需重建定时器
    const tick = () => {
      if (autoCheckEnabled()) void get().checkForUpdates(true);
    };
    // 1. 启动时延时 3 秒执行首次静默检查，避开应用冷启动高负载
    const initialTimer = setTimeout(tick, 3000);

    // 2. 注册每隔 5 分钟的定时静默检查任务
    const intervalTimer = setInterval(tick, AUTO_CHECK_INTERVAL_MS);

    // 返回清理函数
    return () => {
      clearTimeout(initialTimer);
      clearInterval(intervalTimer);
    };
  },

  updateComponent: async (key) => {
    // 重复点击保护：已有单项或批量任务在途时不再并发执行
    if (get().updatingKey || get().batch) return false;
    // 检查在途时不启动更新：避免按过期结果操作，并与进行中的检查交错
    if (get().checking) return false;
    if (isDesktopUpdateLockedForCurrentWindow(get().desktopUpdateLock)) return false;

    const useDesktopLock = !IS_WEB && !IS_NATIVE_MOBILE;
    if (useDesktopLock) {
      try {
        const nextLock = await ipc.beginDesktopUpdate('components');
        set({ desktopUpdateLock: nextLock });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        set((state) => ({ componentErrors: { ...state.componentErrors, [key]: message } }));
        return false;
      }
    }
    try {
      const ok = await runComponentUpdate(key);
      recomputeHasUpdate();
      return ok;
    } finally {
      if (useDesktopLock) {
        await ipc.releaseDesktopUpdate().catch(() => {});
      }
    }
  },

  updateAllComponents: async (options) => {
    if (get().updatingKey || get().batch) return { failed: 0 };
    // 检查在途时不启动批量更新：避免按过期结果操作
    if (get().checking) return { failed: 0 };
    if (isDesktopUpdateLockedForCurrentWindow(get().desktopUpdateLock)) return { failed: 0 };
    const keys = pendingComponentKeys();
    if (keys.length === 0) return { failed: 0 };

    const manageLock = options?.manageLock !== false;
    const useDesktopLock = manageLock && !IS_WEB && !IS_NATIVE_MOBILE;
    if (useDesktopLock) {
      try {
        const nextLock = await ipc.beginDesktopUpdate('components');
        set({ desktopUpdateLock: nextLock });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        set((state) => ({ componentErrors: { ...state.componentErrors, [keys[0]]: message } }));
        return { failed: keys.length };
      }
    }
    try {
      set({ batch: { total: keys.length, done: 0, failed: 0, current: componentLabel(keys[0]) }, componentErrors: {} });
      let failed = 0;
      for (const key of keys) {
        set((state) => ({ batch: state.batch ? { ...state.batch, current: componentLabel(key) } : null }));
        // 单项失败继续其它组件，错误保留在 componentErrors 供用户重试
        const ok = await runComponentUpdate(key);
        if (!ok) failed += 1;
        set((state) => (state.batch
          ? { batch: { ...state.batch, done: state.batch.done + 1, failed } }
          : {}));
      }
      set({ batch: null });
      recomputeHasUpdate();
      return { failed };
    } finally {
      if (useDesktopLock) {
        await ipc.releaseDesktopUpdate().catch(() => {});
      }
    }
  },

  clearComponentError: (key) => {
    set((state) => {
      if (!state.componentErrors[key]) return {};
      const next = { ...state.componentErrors };
      delete next[key];
      return { componentErrors: next };
    });
  },
}));
