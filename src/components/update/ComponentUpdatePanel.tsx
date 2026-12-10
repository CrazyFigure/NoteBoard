// 更新中心「组件」页签：已安装官方插件与两个字体包的可更新 / 可修复 / 可安装条目。
// 每项独立展示进度与失败原因，单项失败不影响其它条目，也不会被显示成「已是最新」。

import { useEffect } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Download, RefreshCw } from 'lucide-react';
import { initializePlugins, usePluginStore } from '../../stores/pluginStore';
import { useFontPackStore } from '../../stores/fontPackStore';
import { useBoardFontPackStore } from '../../stores/boardFontPackStore';
import { PLUGIN_TASK_PREFIX, useUpdateStore } from '../../stores/updateStore';
import { classifyBoardFont, classifyCoreFont, isPendingFont, type FontPackItem } from '../../features/updates/updateItems';
import { canManageInstance } from '../../features/account/accountState';
import { ProgressRing } from '../../features/plugins/ProgressRing';
import { Tooltip } from '../Tooltip';
// 复用插件页的按钮与进度圈样式，保持同一套交互反馈
import '../../features/plugins/plugins.css';

/** 字体条目状态文案。 */
const FONT_STATE_TEXT: Record<FontPackItem['action'], string> = {
  update: '可更新',
  repair: '可修复',
  install: '未安装',
  verifying: '校验中',
  none: '已是目标版本',
};

/** 字节数转 MB，用于字体包体积说明。 */
function formatMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  return `约 ${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** 读取实例管理权限；读取失败时按只读处理，界面仍可查看状态并可重试。 */
function readManagePermission(): boolean {
  try {
    return canManageInstance();
  } catch {
    return false;
  }
}

interface ComponentUpdatePanelProps {
  /** 检查或软件安装在途时锁定组件操作，避免按过期结果操作 */
  locked?: boolean;
}

export function ComponentUpdatePanel({ locked = false }: ComponentUpdatePanelProps = {}) {
  const {
    checking,
    pluginUpdates,
    pluginError,
    coreFont,
    coreFontError,
    boardFont,
    boardFontError,
    broadcastError,
    updatingKey,
    componentErrors,
    batch,
    updateComponent,
  } = useUpdateStore(useShallow((state) => ({
    checking: state.checking,
    pluginUpdates: state.pluginUpdates,
    pluginError: state.pluginError,
    coreFont: state.coreFont,
    coreFontError: state.coreFontError,
    boardFont: state.boardFont,
    boardFontError: state.boardFontError,
    broadcastError: state.broadcastError,
    updatingKey: state.updatingKey,
    componentErrors: state.componentErrors,
    batch: state.batch,
    updateComponent: state.updateComponent,
  })));
  // 插件下载进度依赖安装时建立的进度监听，这里复用设置页的初始化；失败不影响查看与重试。
  useEffect(() => { void initializePlugins().catch(() => {}); }, []);
  const pluginProgress = usePluginStore((state) => state.progress);
  const coreProgress = useFontPackStore((state) => (state.action === 'download' ? state.progress : null));
  const boardProgress = useBoardFontPackStore((state) => (state.action === 'download' ? state.progress : null));
  const manage = readManagePermission();

  const coreItem = classifyCoreFont(coreFont);
  const boardItem = classifyBoardFont(boardFont);
  // 任一任务在途或被锁定时禁用其它条目，避免并发写盘、重复点击与使用过期结果。
  const busy = Boolean(updatingKey) || Boolean(batch) || locked;

  /** 渲染单个条目的操作按钮：进行中显示进度圈，失败后可直接重试。 */
  const renderAction = (key: string, label: string, percent: number | null | undefined, primary: boolean) => {
    const running = updatingKey === key;
    if (!manage) return <span className="nb-uc-note">由管理员安装</span>;
    return (
      <button
        type="button"
        className={`nb-plugin-button${primary ? ' primary' : ''}`}
        disabled={busy}
        onClick={() => void updateComponent(key)}
      >
        {running ? <ProgressRing percent={percent ?? null} /> : primary ? <RefreshCw size={14} /> : <Download size={14} />}
        {running ? (percent == null ? '正在处理' : `${percent}%`) : label}
      </button>
    );
  };

  /** 渲染字体条目；查询失败时只展示错误，不显示「已是目标版本」。 */
  const renderFont = (item: FontPackItem | null, error: string | null, progress: { percent?: number | null } | null) => {
    if (error) {
      return (
        <div className="nb-uc-row" role="alert">
          <div className="nb-uc-info">
            <div className="nb-uc-name">{item?.name ?? '字体包'}</div>
            <div className="nb-uc-error">{error}</div>
          </div>
        </div>
      );
    }
    if (!item) {
      return (
        <div className="nb-uc-row">
          <div className="nb-uc-info">
            <div className="nb-uc-name">字体包</div>
            <div className="nb-uc-note">{checking ? '正在检查…' : '暂无状态'}</div>
          </div>
        </div>
      );
    }
    const pending = isPendingFont(item);
    const actionLabel = item.action === 'update' ? '更新' : item.action === 'repair' ? '修复' : '下载安装';
    const itemError = componentErrors[item.key];
    return (
      <div className="nb-uc-row">
        <div className="nb-uc-info">
          <div className="nb-uc-name">
            {item.name}
            <span className={`nb-uc-chip is-${item.action}`}>{FONT_STATE_TEXT[item.action]}</span>
          </div>
          <div className="nb-uc-versions">
            {/* 版本相同（如已是目标版本）时不重复展示箭头 */}
            {item.installedVersion && item.installedVersion !== item.targetVersion ? `v${item.installedVersion} → ` : ''}v{item.targetVersion}
            {item.downloadSizeBytes > 0 ? ` · ${formatMb(item.downloadSizeBytes)}` : ''}
          </div>
          {item.action === 'verifying' && <div className="nb-uc-note">首次校验尚未完成，结论以校验结束为准</div>}
          {item.action === 'install' && <div className="nb-uc-note">可选组件，下载后即可使用</div>}
          {itemError && <div className="nb-uc-error" role="alert">{itemError}</div>}
        </div>
        <div className="nb-uc-actions">
          {item.action === 'none' || item.action === 'verifying'
            ? null
            : renderAction(item.key, actionLabel, progress?.percent ?? null, pending)}
        </div>
      </div>
    );
  };

  return (
    <div className="nb-uc-panel">
      {/* 监听失败不阻断检查：结论仍来自本轮查询，重新检查即可重新订阅 */}
      {broadcastError && <div className="nb-uc-error" role="alert">{broadcastError}</div>}
      <section className="nb-uc-section">
        <h3 className="nb-uc-section-title">插件</h3>
        {pluginError && <div className="nb-uc-error" role="alert">{pluginError}</div>}
        {pluginUpdates.map((item) => {
          const key = `${PLUGIN_TASK_PREFIX}${item.id}`;
          const percent = pluginProgress?.id === item.id ? pluginProgress.percent : null;
          const itemError = componentErrors[key];
          return (
            <div className="nb-uc-row" key={key}>
              <div className="nb-uc-info">
                <div className="nb-uc-name">
                  {item.name}
                  <span className={`nb-uc-chip ${item.repair ? 'is-repair' : 'is-update'}`}>{item.repair ? '可修复' : '可更新'}</span>
                </div>
                <div className="nb-uc-versions">v{item.currentVersion} → v{item.latestVersion}</div>
                {item.changelog && <div className="nb-uc-note">{item.changelog}</div>}
                {itemError && <div className="nb-uc-error" role="alert">{itemError}</div>}
              </div>
              <div className="nb-uc-actions">
                {renderAction(key, item.repair ? '修复' : '更新', percent, true)}
              </div>
            </div>
          );
        })}
        {!pluginError && pluginUpdates.length === 0 && (
          <div className="nb-uc-empty">
            {checking ? '正在检查插件…' : '已安装插件均为最新'}
          </div>
        )}
      </section>

      <section className="nb-uc-section">
        <h3 className="nb-uc-section-title">字体</h3>
        {renderFont(coreItem, coreFontError, coreProgress)}
        {renderFont(boardItem, boardFontError, boardProgress)}
      </section>

      {!manage && (
        <Tooltip content="插件与字体按实例共享，由管理员统一安装和启用" side="top" sideOffset={4}>
          <p className="nb-uc-note">插件与字体由管理员统一安装和启用</p>
        </Tooltip>
      )}
    </div>
  );
}
