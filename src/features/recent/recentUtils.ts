// NoteBoard 最近打开工具函数
// 统一兼容桌面对象结构与 Web 数组结构、路径去重、排除已打开文件与分页梯次计算

import type { ListRecentResponse, RecentEntry } from '../../core/ipc/types';
import type { Tab } from '../../stores/windowStore';
import { basenameOf, dirnameOf, pathKey } from '../explorer/pathUtils';

/** 展示梯次：默认 10 → 20 → 50 → 100，达到 100 后不再提供「更多」按钮 */
export const RECENT_PAGE_TIERS = [10, 20, 50, 100] as const;

/** 最近打开列表最大展示条数 */
export const MAX_RECENT_VISIBLE = RECENT_PAGE_TIERS[RECENT_PAGE_TIERS.length - 1];

/** 归一化后的最近打开文件项 */
export interface RecentFileItem {
  path: string;
  name: string;
  dir: string;
  openedAt: number;
}

/**
 * 将后端返回的最近打开响应归一化为文件列表：
 * - 兼容 Rust `{ files, dirs }` 对象与 Web `RecentEntry[]` 数组
 * - 过滤目录与空白路径
 * - 按跨平台路径键去重，保留靠前（最新）的条目
 */
export function normalizeRecentFiles(raw: ListRecentResponse | null | undefined): RecentFileItem[] {
  let entries: RecentEntry[] = [];
  if (Array.isArray(raw)) {
    entries = raw;
  } else if (raw && Array.isArray(raw.files)) {
    entries = raw.files;
  }

  const seen = new Set<string>();
  const result: RecentFileItem[] = [];
  for (const entry of entries) {
    if (!entry || entry.isDir || typeof entry.path !== 'string') continue;
    const trimmed = entry.path.trim();
    if (!trimmed) continue;
    const key = pathKey(trimmed);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push({
      path: trimmed,
      name: basenameOf(trimmed),
      dir: dirnameOf(trimmed),
      openedAt: entry.openedAt ?? entry.lastOpened ?? 0,
    });
  }
  return result;
}

/**
 * 收集当前窗口正在打开的所有文件路径键（含普通标签、懒恢复标签及非未命名 key）
 */
export function collectLocalOpenPathKeys(tabs: readonly Tab[]): Set<string> {
  const keys = new Set<string>();
  const push = (p: string | null | undefined) => {
    if (!p || p.startsWith('untitled:')) return;
    const k = pathKey(p);
    if (k) keys.add(k);
  };
  for (const tab of tabs) {
    push(tab.path);
    push(tab.lazySource);
    push(tab.key);
  }
  return keys;
}

/**
 * 合并当前窗口与跨窗口已打开路径键并过滤最近打开列表
 */
export function filterOpenRecentFiles(
  files: readonly RecentFileItem[],
  openPathKeys: ReadonlySet<string>,
): RecentFileItem[] {
  if (openPathKeys.size === 0) return [...files];
  return files.filter((file) => !openPathKeys.has(pathKey(file.path)));
}

/** 计算当前档位对应的可见数量上限 */
export function tierLimit(tierIndex: number): number {
  const clamped = Math.max(0, Math.min(tierIndex, RECENT_PAGE_TIERS.length - 1));
  return RECENT_PAGE_TIERS[clamped];
}

/** 切换到下一档位（到达最大档位 100 后不再递增） */
export function nextTierIndex(current: number): number {
  return Math.min(current + 1, RECENT_PAGE_TIERS.length - 1);
}

/** 是否仍应显示「更多」按钮：未达 100 上限且还有未展示的条目 */
export function hasMoreRecent(totalCount: number, tierIndex: number): boolean {
  if (tierIndex >= RECENT_PAGE_TIERS.length - 1) return false;
  return totalCount > tierLimit(tierIndex);
}
