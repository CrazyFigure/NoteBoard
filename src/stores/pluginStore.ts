// 插件状态按 WebView 维护，实际安装状态由原生层或网页服务持久化。
import { create } from 'zustand';
import { emit, listen } from '@tauri-apps/api/event';
import { fetchPluginCatalog, listPlugins, pluginCommand } from '../features/plugins/pluginService';
import type { CatalogPlugin, InstalledPlugin, PluginId } from '../features/plugins/pluginTypes';

/** 原生端按字节广播下载进度；网页端没有事件时 percent 保持 null，界面显示不确定进度。 */
export interface PluginProgress { id: PluginId; percent: number | null }

interface PluginStore {
  installed: InstalledPlugin[];
  progress: PluginProgress | null;
  catalog: CatalogPlugin[];
  initialized: boolean;
  busy: string;
  error: string | null;
  refresh: () => Promise<void>;
  /** 检查插件目录更新；silent 为 true 时失败不展示错误（进入页面自动检查） */
  check: (silent?: boolean) => Promise<void>;
  act: (operation: 'install' | 'toggle' | 'remove', id: PluginId, enabled?: boolean) => Promise<void>;
  /**
   * 更新中心使用：一次返回已安装列表与官方目录，成功时同步写入 Store，失败时抛出。
   * 同一时刻只发一次请求，避免更新中心与设置页重复拉取目录。
   */
  snapshot: () => Promise<{ installed: InstalledPlugin[]; catalog: CatalogPlugin[] }>;
  /**
   * 更新中心单项与批量共用：安装（升级或修复）指定插件并返回结果。
   * 启用状态由后端按原开关保留，这里不额外切换；失败信息由调用方独立记录。
   */
  installForUpdate: (id: PluginId) => Promise<{ ok: boolean; error: string | null }>;
}

// 更新中心与设置页共用的目录快照请求；并发调用复用同一个 Promise，结束后清空以便重新检查。
let snapshotRequest: Promise<{ installed: InstalledPlugin[]; catalog: CatalogPlugin[] }> | null = null;


export const usePluginStore = create<PluginStore>((set, get) => ({
  installed: [], progress: null, catalog: [], initialized: false, busy: '', error: null,
  refresh: async () => {
    try { set({ installed: await listPlugins(), initialized: true }); }
    catch (error) { set({ initialized: true, error: String(error) }); }
  },
  check: async (silent = false) => {
    if (get().busy) return;
    set({ busy: 'catalog', ...(silent ? {} : { error: null }) });
    try { set({ catalog: (await fetchPluginCatalog()).plugins }); }
    // 静默检查失败不展示错误，保留手动检查的提示
    catch (error) { if (!silent) set({ error: String(error) }); }
    finally { set({ busy: '' }); }
  },
  act: async (operation, id, enabled) => {
    if (get().busy) return;
    set({ busy: `${operation}:${id}`, error: null, progress: operation === 'install' ? { id, percent: null } : null });
    try {
      await pluginCommand(operation, id, enabled);
      await get().refresh();
      await emit('nb://plugins-changed');
    } catch (error) { set({ error: String(error) }); }
    finally { set({ busy: '', progress: null }); }
  },
  snapshot: () => {
    if (snapshotRequest) return snapshotRequest;
    snapshotRequest = (async () => {
      // 目录请求由原生端按已保存渠道读取，调用方必须在渠道回退落盘之后再发起。
      const [installed, catalog] = await Promise.all([listPlugins(), fetchPluginCatalog()]);
      set({ installed, catalog: catalog.plugins, initialized: true });
      return { installed, catalog: catalog.plugins };
    })().finally(() => { snapshotRequest = null; });
    return snapshotRequest;
  },
  installForUpdate: async (id) => {
    // 重复点击保护：已有插件操作在途时不并发写盘，直接把原因交给调用方展示。
    if (get().busy) return { ok: false, error: '已有插件操作进行中，请稍后重试' };
    set({ busy: `install:${id}`, progress: { id, percent: null } });
    try {
      await pluginCommand('install', id);
      await get().refresh();
      await emit('nb://plugins-changed');
      return { ok: true, error: null };
    } catch (error) {
      // 失败不写入全局 error：更新中心按条目独立展示，避免覆盖设置页的提示。
      return { ok: false, error: String(error) };
    } finally {
      set({ busy: '', progress: null });
    }
  },
}));

let initialization: Promise<void> | undefined;
/** 安装状态变动广播到其它窗口，重新获得焦点时也校对共享网页实例。 */
export function initializePlugins(): Promise<void> {
  if (!initialization) initialization = (async () => {
    await listen('nb://plugins-changed', () => void usePluginStore.getState().refresh());
    // 进度只更新正在安装的同一插件，避免迟到事件覆盖已结束的状态。
    await listen<{ id: PluginId; downloaded: number; total: number | null }>('nb://plugin-download-progress', ({ payload }) => {
      const current = usePluginStore.getState().progress;
      if (current?.id !== payload.id) return;
      usePluginStore.setState({ progress: { id: payload.id, percent: payload.total ? Math.min(100, Math.round(payload.downloaded / payload.total * 100)) : null } });
    });
    window.addEventListener('focus', () => void usePluginStore.getState().refresh());
    await usePluginStore.getState().refresh();
  })().catch((error) => { initialization = undefined; throw error; });
  return initialization;
}
