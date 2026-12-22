// 应用更新的下载与安装流程：桌面端交由后端统一持锁、校验签名、协调全部窗口刷盘并写入重启快照；
// Android 使用系统安装器。更新中心的单项更新与「更新全部」共用同一入口。

import * as ipc from '../../core/ipc/commands';
import type { UpdateChannel, UpdateCheckResult } from '../../core/ipc/types';

/** 安装阶段：下载中 / 即将重启安装中。 */
export type AppInstallPhase = 'downloading' | 'installing';

/** 流程结果：成功、失败（带中文原因）或当前平台没有可自动执行的安装方式。 */
export type AppInstallOutcome =
  | { status: 'done' }
  | { status: 'skipped' }
  | { status: 'failed'; message: string };

/** 应用是否可自动安装：桌面签名包，或 Android 安装包。 */
export function canAutoInstallApp(result: UpdateCheckResult | null, isNativeMobile: boolean): boolean {
  if (!result?.updateAvailable) return false;
  return Boolean(result.canUpdateInPlace && !isNativeMobile);
}

/** Android 是否具备可调起系统安装器的安装包。 */
export function canInstallApk(result: UpdateCheckResult | null, targetPlatform: string): boolean {
  return targetPlatform === 'android' && Boolean(result?.installerDownloadUrl && result?.installerAssetName);
}

/**
 * 执行应用更新。
 * 桌面：下载并验证官方更新包 → 调用后端协调全部存活窗口准备并重启。
 * Android：下载 APK 后调起系统安装器，退出时机由系统决定。
 */
export async function runAppUpdate(options: {
  result: UpdateCheckResult;
  channel: UpdateChannel;
  mode: 'in-place' | 'apk';
  onPhase: (phase: AppInstallPhase | null) => void;
}): Promise<AppInstallOutcome> {
  const { result, channel, mode, onPhase } = options;
  onPhase('downloading');
  try {
    if (mode === 'in-place') {
      const id = await ipc.stageDesktopUpdate(result.latestVersion, channel);
      onPhase('installing');
      await ipc.applyDesktopUpdate(id);
      return { status: 'done' };
    }
    if (!result.installerDownloadUrl || !result.installerAssetName) {
      onPhase(null);
      return { status: 'skipped' };
    }
    await ipc.downloadAndInstallUpdate({
      downloadUrl: result.installerDownloadUrl,
      assetName: result.installerAssetName,
      installerSize: result.installerSize,
    });
    return { status: 'done' };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    onPhase(null);
    return {
      status: 'failed',
      message: mode === 'apk'
        ? `安装包下载或安装失败：${msg}。可点击「Release 页面」在浏览器中下载。`
        : `更新未完成：${msg}`,
    };
  }
}
