// 插件更新日志：内置日志与目录 / 已安装包里的新版本合并，供设置页与更新中心共用。
import pluginChangelog from './pluginChangelog.json';
import { isNewerPluginVersion, type PluginId } from './pluginTypes';

export interface PluginChangelogEntry {
  version: string;
  date?: string;
  changelog: string;
}

const PLUGIN_CHANGELOG = pluginChangelog as Partial<Record<PluginId, PluginChangelogEntry[]>>;

/** 每个插件最多展示的版本数，避免更新中心与设置页铺开全部历史。 */
export const CHANGELOG_LIMIT = 10;

/**
 * 合并内置日志与额外来源（线上目录或已安装包），新版在上。
 * 主程序未升级时也能看到线上目录里更新的版本说明。
 */
export function pluginHistory(id: PluginId, ...extra: Array<{ version: string; changelog: string } | undefined>): PluginChangelogEntry[] {
  const entries = new Map((PLUGIN_CHANGELOG[id] ?? []).map((entry) => [entry.version, entry]));
  for (const item of extra) {
    if (item?.changelog && !entries.has(item.version)) entries.set(item.version, { version: item.version, changelog: item.changelog });
  }
  return [...entries.values()]
    .sort((a, b) => (isNewerPluginVersion(a.version, b.version) ? -1 : isNewerPluginVersion(b.version, a.version) ? 1 : 0))
    .slice(0, CHANGELOG_LIMIT);
}
