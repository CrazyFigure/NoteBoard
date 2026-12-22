// 更新中心「软件」页签：应用版本概览、分版本更新日志、下载进度与失败提示。
// 应用结论与组件结论相互独立：应用检查失败只展示错误，不影响组件页签的结果。

import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { AlertCircle, ArrowRight, CheckCircle2, RefreshCw } from 'lucide-react';
import { useUpdateStore } from '../../stores/updateStore';
import { UpdateReleaseNotes } from '../UpdateReleaseNotes';
import { RELEASE_CHANNELS, alternateUpdateChannel, useUpdateChannel } from '../../core/releaseChannel';
import type { AppInstallPhase } from '../../features/updates/appUpdateInstall';
import type { UpdateDownloadProgress, UpdateReleaseNote } from '../../core/ipc/types';

/** 格式化字节数 */
function formatBytes(bytes?: number | null): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) {
    return '未知大小';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** 发布时间格式化为 YYYY-MM-DD */
function formatDate(value?: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const pad = (num: number) => String(num).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

interface AppUpdatePanelProps {
  /** 当前安装阶段；null 表示没有进行中的下载或安装 */
  phase: AppInstallPhase | null;
  /** 原生推送的下载进度 */
  progress: UpdateDownloadProgress | null;
  /** 安装失败提示 */
  installError: string | null;
  onOpenUrl: (url: string) => void;
}

export function AppUpdatePanel({ phase, progress, installError, onOpenUrl }: AppUpdatePanelProps) {
  const { checking, checkError, updateResult } = useUpdateStore(useShallow((state) => ({
    checking: state.checking,
    checkError: state.checkError,
    updateResult: state.updateResult,
  })));
  const selectedChannel = useUpdateChannel();
  const channel = updateResult?.updateChannel ?? selectedChannel;
  const channelLabel = RELEASE_CHANNELS[channel].label;
  const showDetail = Boolean(updateResult?.updateAvailable && !checkError && !checking);
  const latestDate = formatDate(updateResult?.publishedAt);

  // 分版本更新日志；兼容旧结构（仅有最新版正文）时合成单个版本条目
  const releaseNotes = useMemo<UpdateReleaseNote[]>(() => {
    if (!updateResult) return [];
    if (updateResult.releaseNotes && updateResult.releaseNotes.length > 0) return updateResult.releaseNotes;
    return [{
      version: updateResult.latestVersion,
      name: updateResult.releaseName,
      url: updateResult.releaseUrl,
      publishedAt: updateResult.publishedAt,
      body: updateResult.releaseBody,
    }];
  }, [updateResult]);

  // 下载进度百分比：优先使用后端给出的百分比，其次按字节数换算
  const progressPercent = useMemo(() => {
    if (progress?.percent !== undefined) return Math.min(100, Math.max(0, progress.percent));
    if (progress && progress.totalBytes && progress.totalBytes > 0) {
      return Math.min(100, Math.max(0, Math.round((progress.downloadedBytes / progress.totalBytes) * 100)));
    }
    return 0;
  }, [progress]);

  return (
    <div className="nb-uc-panel">
      {/* 1. 正在检查中 */}
      {checking && (
        <div className="nb-uc-status">
          <RefreshCw size={24} className="spin" style={{ animation: 'spin 1s linear infinite' }} color="var(--accent-strong)" />
          <span>
            正在检查最新版本，优先 {channelLabel}，不通时尝试 {RELEASE_CHANNELS[alternateUpdateChannel(channel)].label}
          </span>
        </div>
      )}

      {/* 2. 检查失败提示 */}
      {!checking && checkError && (
        <div className="nb-uc-alert" role="alert">
          <AlertCircle size={18} color="#ef4444" />
          <div>{checkError}</div>
        </div>
      )}

      {/* 3. 应用已是最新版本 */}
      {!checking && !checkError && updateResult && !updateResult.updateAvailable && (
        <div className="nb-uc-status">
          <CheckCircle2 size={32} color="#10b981" />
          <div className="nb-uc-status-title">应用已是最新版本</div>
          <div className="nb-uc-note">NoteBoard 当前版本 (v{updateResult.currentVersion}) 已是最新版本。</div>
        </div>
      )}

      {/* 4. 发现新版本详情 */}
      {showDetail && updateResult && (
        <>
          <div className="nb-update-hero">
            <div className="nb-update-hero-versions">
              <div className="nb-update-hero-version">
                <span className="nb-update-hero-label">当前版本</span>
                <span className="nb-update-hero-value is-current">v{updateResult.currentVersion}</span>
              </div>
              <ArrowRight size={16} className="nb-update-hero-arrow" />
              <div className="nb-update-hero-version">
                <span className="nb-update-hero-label">最新版本{latestDate ? ` · ${latestDate}` : ''}</span>
                <span className="nb-update-hero-value is-latest">v{updateResult.latestVersion}</span>
              </div>
            </div>
            <div className="nb-update-hero-meta">
              {releaseNotes.length > 1 && (
                <span className="nb-update-chip">
                  {updateResult.releaseNotesTruncated ? `${releaseNotes.length}+` : releaseNotes.length} 个版本待更新
                </span>
              )}
              <span className="nb-update-hero-size">
                <span className="nb-update-hero-label">安装包 </span>
                {formatBytes(updateResult.installerSize)}
              </span>
            </div>
          </div>

          <UpdateReleaseNotes
            key={updateResult.latestVersion}
            notes={releaseNotes}
            truncated={Boolean(updateResult.releaseNotesTruncated)}
            onOpenUrl={onOpenUrl}
          />
        </>
      )}

      {/* 安装失败提示：单项更新与批量更新共用同一入口，失败后可重试 */}
      {installError && (
        <div className="nb-uc-alert" role="alert">
          <AlertCircle size={18} color="#ef4444" />
          <div>{installError}</div>
        </div>
      )}

      {/* 下载进度条 */}
      {phase !== null && (
        <div className="nb-uc-progress">
          <div className="nb-uc-progress-head">
            <span>
              {phase === 'installing'
                ? '正在准备并安装更新，所有窗口即将重启'
                : progressPercent >= 100
                  ? '下载完成，正在准备安装'
                  : '正在下载安装包'}
            </span>
            <span>
              {phase === 'installing' ? null : progress
                ? `${formatBytes(progress.downloadedBytes)} / ${formatBytes(progress.totalBytes)} (${progressPercent}%)`
                : `${progressPercent}%`}
            </span>
          </div>
          <div className="nb-update-progress-track">
            <div className="nb-update-progress-bar" style={{ width: `${phase === 'installing' ? 100 : progressPercent}%` }} />
          </div>
        </div>
      )}
    </div>
  );
}
