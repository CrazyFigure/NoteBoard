import { showExportError, showExportSuccess } from '../../stores/exportResultStore';
import { showConfirm } from '../../stores/promptDialogStore';
import { useToastStore } from '../../stores/toastStore';
import { basenameOf } from '../explorer/pathUtils';
import { exportBlobWithDialog } from '../export/chartExport';
import { MARKDOWN_FILE, suggestedArchiveName } from './archivePaths';
import type { ExportRequest } from './noteArchiveExport';

/** 各端共用 ZIP 导出流程，加载归档模块之前先显示反馈。 */
export async function exportNoteArchive(request: ExportRequest): Promise<void> {
  const { showToast, removeToast } = useToastStore.getState();
  const loadingMessage = request.kind === 'backup' ? '正在导出文件夹备份' : '正在导出 Markdown';
  let loadingId: string | null = showToast(loadingMessage, 'loading', 0);
  try {
    const { buildNoteArchive } = await import('./noteArchiveExport');
    const { archive, warnings } = await buildNoteArchive(request);
    // 缺失附件需要用户确认，等待选择时暂停加载反馈。
    if (warnings.size) {
      removeToast(loadingId);
      loadingId = null;
      const confirmed = await showConfirm({
        title: '部分附件无法打包',
        description: `有 ${warnings.size} 个引用指向不可访问或不在导出范围内的文件：${[...warnings].slice(0, 3).join('、')}。继续导出将保留原链接。`,
        confirmLabel: '继续导出',
      });
      if (!confirmed) return;
      loadingId = showToast(loadingMessage, 'loading', 0);
    }

    const base = request.kind === 'note' ? request.displayName.replace(MARKDOWN_FILE, '') : basenameOf(request.path);
    const name = suggestedArchiveName(base, request.kind === 'note' ? '未命名' : '文件夹');
    const blob = await archive.generateAsync({ type: 'blob', streamFiles: true, compression: 'DEFLATE', compressionOptions: { level: 3 } });
    const file = await exportBlobWithDialog(blob, `${name}${request.kind === 'backup' ? '-备份' : ''}.zip`, [{ name: 'ZIP 压缩包', extensions: ['zip'] }]);
    if (file) showExportSuccess({ ...file, openExternal: true }, request.kind === 'backup' ? '已导出文件夹备份' : '已导出 Markdown');
  } catch (error) {
    showExportError(error, '导出笔记失败');
  } finally {
    if (loadingId !== null) removeToast(loadingId);
  }
}
