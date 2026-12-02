// NoteBoard Markdown 顶部操作栏「导出」下拉菜单
// PDF 使用已渲染正文，Markdown ZIP 在源码与可视化模式中均可导出。

import React, { useCallback, useState } from 'react';
import type { Editor } from '@tiptap/core';
import { Download, FileDown, FileText, Loader2 } from 'lucide-react';
import type { Tab } from '../../stores/windowStore';
import { showToast } from '../../stores/toastStore';
import { showExportError, showExportSuccess } from '../../stores/exportResultStore';
import { getMdTipTapEditor } from '../editor-md/editorInstances';
import { defaultPdfPath, exportMarkdownPdf } from '../export/markdownPdfExport';
import { ToolbarButton, ToolbarDropdown, ToolbarDropdownItem } from './ToolbarComponents';
import { useExplorerStore } from '../explorer/explorerStore';

interface MarkdownExportMenuProps {
  tab: Tab;
  editor: Editor | null;
}

export function MarkdownExportMenu({ tab, editor: propEditor }: MarkdownExportMenuProps) {
  const [open, setOpen] = useState(false);
  const [exporting, setExporting] = useState(false);

  /** 单篇打包使用编辑器当前快照，无需先触发保存。 */
  const handleExportMarkdown = async () => {
    setOpen(false);
    if (exporting) return;
    setExporting(true);
    try {
      const { exportNoteArchive } = await import('../noteTransfer/noteArchiveExport');
      await exportNoteArchive({ kind: 'note', key: tab.key, path: tab.path, displayName: tab.displayName, workspace: useExplorerStore.getState().root });
    } catch (error) { showExportError(error, '导出 Markdown 失败'); }
    finally { setExporting(false); }
  };

  const handleExportPdf = useCallback(async () => {
    setOpen(false);
    if (exporting) return;

    // 导出依赖可视化模式已渲染的正文 DOM
    const editor = propEditor || getMdTipTapEditor(tab.key) || null;
    if (tab.viewMode === 'source' || !editor || editor.isDestroyed) {
      showToast('请切换到可视化模式后导出 PDF', 'info');
      return;
    }

    setExporting(true);
    try {
      const saved = await exportMarkdownPdf(editor, { defaultPath: defaultPdfPath(tab.displayName, tab.path) });
      if (saved) showExportSuccess(saved, '已导出 PDF');
    } catch (error) {
      showExportError(error, '导出 PDF 失败');
    } finally {
      setExporting(false);
    }
  }, [exporting, propEditor, tab.displayName, tab.key, tab.path, tab.viewMode]);

  return (
    <ToolbarDropdown
      isOpen={open}
      onOpenChange={(next) => setOpen(exporting ? false : next)}
      align="right"
      trigger={
        <ToolbarButton
          icon={
            exporting ? (
              <Loader2 size={15} strokeWidth={2.2} style={{ animation: 'nb-prompt-spin 0.9s linear infinite' }} />
            ) : (
              <Download size={15} strokeWidth={2.2} />
            )
          }
          title={exporting ? '正在导出' : '导出'}
          active={open}
          disabled={exporting}
          hasDropdown
        />
      }
    >
      <ToolbarDropdownItem icon={<FileDown size={14} />} label="导出 Markdown（带附件）" onClick={() => void handleExportMarkdown()} />
      <ToolbarDropdownItem
        icon={<FileText size={14} />}
        label="导出 PDF"
        onClick={() => void handleExportPdf()}
      />
    </ToolbarDropdown>
  );
}
