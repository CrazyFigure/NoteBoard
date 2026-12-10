// 更新中心的纯判定：把已安装插件与两个字体包状态换算成「可更新 / 可修复 / 可安装 / 校验中」。
// 不发起任何请求，Store 与界面共用同一套结论，避免各处重复实现出现分歧。

import { APP_VERSION } from '../../core/version';
import type { BoardFontPackStatus, FontPackStatus } from '../../core/ipc/types';
import { OFFICIAL_PLUGINS, isNewerPluginVersion, type CatalogPlugin, type InstalledPlugin, type PluginId } from '../plugins/pluginTypes';

/** 插件更新条目：只有已安装插件参与，未安装插件不算更新。 */
export interface PluginUpdateItem {
  id: PluginId;
  name: string;
  /** 本机已安装版本 */
  currentVersion: string;
  /** 官方目录中的目标版本 */
  latestVersion: string;
  /** 目录提供的更新说明 */
  changelog: string;
  /** 本机安装已损坏，本次操作是重新下载修复而非版本升级 */
  repair: boolean;
}

/** 字体包在更新中心的处理方式。 */
export type FontPackAction =
  // 目标版本缺失但本机仍有旧版本：列为可更新
  | 'update'
  // 目录存在但校验失败：列为可修复
  | 'repair'
  // 从未安装：只提供下载安装，不计入待更新
  | 'install'
  // 首次校验尚未完成：既不算缺失也不算最新
  | 'verifying'
  // 已是目标版本
  | 'none';

/** 单个字体包在更新中心的展示条目。 */
export interface FontPackItem {
  /** 任务键：font:core / font:board */
  key: 'font:core' | 'font:board';
  name: string;
  action: FontPackAction;
  /** 与主程序内置清单匹配的目标版本 */
  targetVersion: string;
  /** 本机实际安装版本；从未安装或旧宿主未返回时为空 */
  installedVersion: string | null;
  /** 下载体积说明用 */
  downloadSizeBytes: number;
}

/** 严格三段数字版本；格式非法时返回 null（与 Rust 校验一致，不能猜测兼容性）。 */
function parseVersion(value: string | null | undefined): [number, number, number] | null {
  if (typeof value !== 'string') return null;
  const parts = value.split('.');
  if (parts.length !== 3) return null;
  const numbers: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,5}$/.test(part)) return null;
    numbers.push(Number(part));
  }
  return [numbers[0], numbers[1], numbers[2]];
}

/** 比较两个三段版本；任一非法时返回 null。 */
function compareVersions(a: string | null | undefined, b: string | null | undefined): number | null {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return null;
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] > right[index] ? 1 : -1;
  }
  return 0;
}

/**
 * 目录条目能否安装到当前应用：Rust 侧要求 minAppVersion 不高于应用版本且格式合法，
 * 前端按同一规则过滤，避免把必定失败的版本当成可更新。
 */
export function isCatalogEntryCompatible(minAppVersion: string | null | undefined): boolean {
  const result = compareVersions(minAppVersion, APP_VERSION);
  return result !== null && result <= 0;
}

/**
 * 目录条目能否安装到当前应用：宿主协议必须是 1、版本号必须是合法三段数字，
 * 且 minAppVersion 不高于应用版本（与 Rust 安装校验一致），否则不列为可更新。
 */
export function isInstallableCatalogEntry(entry: CatalogPlugin): boolean {
  if (entry.apiVersion !== 1) return false;
  if (!parseVersion(entry.version)) return false;
  return isCatalogEntryCompatible(entry.minAppVersion);
}

/** 官方插件显示名：目录缺失时退回内置清单。 */
function pluginName(id: PluginId, catalog: CatalogPlugin | undefined, installed: InstalledPlugin): string {
  return catalog?.name || installed.manifest.name || OFFICIAL_PLUGINS.find((item) => item.id === id)?.name || id;
}

/**
 * 筛选已安装且目录条目可安装的更高版本；损坏且目录可提供不低于当前版本的包时标为修复。
 * 未安装插件、目录缺失、协议或版本非法、目录要求更高版本应用的条目都不计入。
 */
export function selectPluginUpdates(installed: readonly InstalledPlugin[], catalog: readonly CatalogPlugin[]): PluginUpdateItem[] {
  const items: PluginUpdateItem[] = [];
  for (const current of installed) {
    const id = current.manifest.id;
    const entry = catalog.find((item) => item.id === id);
    // 目录条目不可安装（协议不匹配、版本非法或要求更高版本应用）时不给出更新
    if (!entry || !isInstallableCatalogEntry(entry)) continue;
    const currentVersion = current.manifest.version;
    // 本机记录版本非法时无法比较新旧，同样不给出更新
    if (!parseVersion(currentVersion)) continue;
    if (current.invalid) {
      // 修复不降级：目录版本低于本机记录时后端会直接忽略，不应展示成可修复。
      const order = compareVersions(entry.version, currentVersion);
      if (order === null || order < 0) continue;
      items.push({ id, name: pluginName(id, entry, current), currentVersion, latestVersion: entry.version, changelog: entry.changelog ?? '', repair: true });
      continue;
    }
    if (!isNewerPluginVersion(entry.version, currentVersion)) continue;
    items.push({ id, name: pluginName(id, entry, current), currentVersion, latestVersion: entry.version, changelog: entry.changelog ?? '', repair: false });
  }
  return items;
}

/** 归类单个字体包；状态缺失（查询失败或尚未查询）时返回 null。 */
function classify(
  key: FontPackItem['key'],
  name: string,
  status: { version: string; state: string; installedVersion?: string | null; downloadSizeBytes: number } | null,
): FontPackItem | null {
  if (!status) return null;
  const installedVersion = status.installedVersion ?? null;
  let action: FontPackAction;
  if (status.state === 'verifying') {
    // 首次全量校验在后台执行，结论未出：既不能当缺失也不能当最新。
    action = 'verifying';
  } else if (status.state === 'invalid') {
    action = 'repair';
  } else if (status.state === 'missing') {
    // 目标版本缺失时，旧包仍在才算过期；否则是从未安装的可选组件。
    action = installedVersion && installedVersion !== status.version ? 'update' : 'install';
  } else {
    action = 'none';
  }
  return { key, name, action, targetVersion: status.version, installedVersion, downloadSizeBytes: status.downloadSizeBytes };
}

/** 核心字体包（字体增强包）条目。 */
export function classifyCoreFont(status: FontPackStatus | null): FontPackItem | null {
  return classify('font:core', '字体增强包', status);
}

/** 画板手写字体包条目。 */
export function classifyBoardFont(status: BoardFontPackStatus | null): FontPackItem | null {
  return classify('font:board', '画板手写字体', status);
}

/** 字体条目是否计入待更新总数、红点与批量更新。 */
export function isPendingFont(item: FontPackItem | null): boolean {
  return item?.action === 'update' || item?.action === 'repair';
}

/** 汇总待更新总数：应用算一项，插件与字体按条目计；可安装与校验中不计入。 */
export function countPendingUpdates(input: {
  appUpdateAvailable: boolean;
  pluginUpdates: readonly PluginUpdateItem[];
  coreFont: FontPackItem | null;
  boardFont: FontPackItem | null;
}): number {
  return (input.appUpdateAvailable ? 1 : 0)
    + input.pluginUpdates.length
    + (isPendingFont(input.coreFont) ? 1 : 0)
    + (isPendingFont(input.boardFont) ? 1 : 0);
}
