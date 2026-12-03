import * as Dialog from '@radix-ui/react-dialog';
import { Archive, FileDown, FolderInput, Import, Loader2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Tooltip } from '../../components/Tooltip';
import { IS_NATIVE_MOBILE } from '../../core/platform';
import { usePluginStore } from '../../stores/pluginStore';
import { showToast } from '../../stores/toastStore';
import { canManageInstance, isSharedPath } from '../account/accountState';
import { openPluginSettings } from '../plugins/openPluginSettings';
import { loadNoteImporter } from '../plugins/pluginService';
import { validArchiveName } from './archivePaths';
import { useFolderTransferStore } from './folderTransferStore';
import { exportNoteArchive } from './noteArchiveExportFlow';
import type { NoteImportPlan, NoteImportSource } from './noteImportTypes';
import './noteTransfer.css';

/** 两端壳层各挂载一次，操作目标来自资源管理器或移动文件列表。 */
export function FolderTransferDialogHost() {
  const target = useFolderTransferStore((state) => state.target);
  return target ? <FolderTransferDialog key={target.folder} target={target} /> : null;
}

type Target = NonNullable<ReturnType<typeof useFolderTransferStore.getState>['target']>;

function FolderTransferDialog({ target }: { target: Target }) {
  const installed = usePluginStore((state) => state.installed.find((item) => item.manifest.id === 'note-import'));
  const initialized = usePluginStore((state) => state.initialized);
  const [plan, setPlan] = useState<NoteImportPlan | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<'prepare' | 'save' | null>(null);
  // 写入进度只记录已完成的文件，准备和发布目录时继续显示等待状态。
  const [writtenFiles, setWrittenFiles] = useState(0);
  const totalFiles = plan?.files.length ?? 0;
  const busyMessage = busy === 'prepare'
    ? '正在检查导入内容'
    : writtenFiles < totalFiles ? '正在写入笔记和附件' : '正在完成导入';
  const [error, setError] = useState('');
  const dialogRef = useRef<HTMLDivElement>(null);
  const zipInput = useRef<HTMLInputElement>(null);
  const directoryInput = useRef<HTMLInputElement>(null);
  const zipFormat = useRef<'obsidian' | 'siyuan'>('obsidian');
  const previousFocus = useRef(document.activeElement);
  const canImport = !isSharedPath(target.folder);
  // 原生移动端使用系统 ZIP 文件选择器，桌面浏览器另外提供直接选择文件夹。
  const folderPicker = !IS_NATIVE_MOBILE && 'webkitdirectory' in HTMLInputElement.prototype;
  const close = () => useFolderTransferStore.setState({ target: null });

  useEffect(() => {
    if (!initialized && canImport) void usePluginStore.getState().refresh();
  }, [initialized, canImport]);

  const prepare = async (source: NoteImportSource) => {
    if (!installed?.enabled || busy) return;
    setBusy('prepare');
    setError('');
    try {
      const importer = await loadNoteImporter(installed.manifest.version);
      const { scanMarkdownDestinations, rewriteMarkdownDestinations } = await import('./markdownDestinations');
      const next = await importer.prepareNoteImport(source, { scan: scanMarkdownDestinations, rewrite: rewriteMarkdownDestinations });
      const { suggestImportFolder } = await import('./noteImportStorage');
      setName(await suggestImportFolder(target.folder, next.name));
      setPlan(next);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally { setBusy(null); }
  };

  const save = async () => {
    if (!plan || busy) return;
    setError('');
    setWrittenFiles(0);
    setBusy('save');
    try {
      const { saveImportedNotes } = await import('./noteImportStorage');
      await saveImportedNotes(target.folder, name.trim(), plan, setWrittenFiles);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setBusy(null);
      return;
    }
    close();
    showToast(`已导入 ${plan.notes} 篇笔记到「${name.trim()}」`, 'success');
    void target.refresh().catch(() => {});
  };

  const exportFolder = (kind: 'markdown' | 'backup') => {
    close();
    void exportNoteArchive({ kind, path: target.folder, workspace: target.workspace });
  };
  const pickZip = (format: 'obsidian' | 'siyuan') => {
    zipFormat.current = format;
    zipInput.current?.click();
  };

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open && !busy) close(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="nb-prompt-overlay">
          <Dialog.Content ref={dialogRef} className="nb-prompt nb-transfer-dialog"
            onOpenAutoFocus={(event) => {
              // 打开时聚焦对话框标题区域，用户按 Tab 后再进入具体操作。
              event.preventDefault();
              dialogRef.current?.focus({ preventScroll: true });
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (previousFocus.current instanceof HTMLElement && previousFocus.current.isConnected) previousFocus.current.focus({ preventScroll: true });
            }}
            onEscapeKeyDown={(event) => { if (busy) event.preventDefault(); }}
            onPointerDownOutside={(event) => { if (busy) event.preventDefault(); }}
          >
            <div className="nb-prompt-head">
              <div className="nb-prompt-icon"><Archive size={18} /></div>
              <div className="nb-prompt-heading">
                <Dialog.Title className="nb-prompt-title">{plan ? '确认导入笔记' : '文件夹导入与导出'}</Dialog.Title>
                <Dialog.Description className="nb-prompt-desc">{target.folder}</Dialog.Description>
              </div>
              <Tooltip content="关闭" shortcut="Esc">
                <Dialog.Close className="nb-prompt-close" aria-label="关闭" disabled={!!busy}><X size={16} /></Dialog.Close>
              </Tooltip>
            </div>
            <div className="nb-prompt-body nb-transfer-body">
              {plan ? (
                <form id="nb-note-import-form" className="nb-transfer-list" onSubmit={(event) => { event.preventDefault(); void save(); }}>
                  <div>{plan.notes} 篇笔记 · {plan.attachments} 个附件</div>
                  <label htmlFor="nb-note-import-name">新建文件夹名称</label>
                  <div className="nb-prompt-field">
                    <input id="nb-note-import-name" className="nb-prompt-input" value={name} disabled={!!busy}
                      onChange={(event) => { setName(event.target.value); setError(''); }} />
                  </div>
                  {name !== plan.name && <div className="nb-transfer-detail">导入将保存到「{name}」。</div>}
                  {plan.warnings.length > 0 && <ul className="nb-transfer-warnings">{plan.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
                </form>
              ) : (
                <div className="nb-transfer-list">
                  <button type="button" className="nb-transfer-action" disabled={!!busy} onClick={() => exportFolder('markdown')}>
                    <FileDown size={17} /><span>导出 Markdown（带附件）<small>保留子目录，打包已保存的笔记及引用的本地附件</small></span>
                  </button>
                  <button type="button" className="nb-transfer-action" disabled={!!busy} onClick={() => exportFolder('backup')}>
                    <Archive size={17} /><span>导出文件夹备份<small>打包整个文件夹及笔记引用的本地文件</small></span>
                  </button>
                  {canImport && <div className="nb-transfer-list nb-transfer-import">
                    {installed?.enabled && !installed.invalid ? <>
                      {folderPicker && <button type="button" className="nb-transfer-action" disabled={!!busy} onClick={() => directoryInput.current?.click()}>
                        <FolderInput size={17} /><span>导入 Obsidian 文件夹</span>
                      </button>}
                      <button type="button" className="nb-transfer-action" disabled={!!busy} onClick={() => pickZip('obsidian')}>
                        <Import size={17} /><span>导入 Obsidian ZIP</span>
                      </button>
                      <button type="button" className="nb-transfer-action" disabled={!!busy} onClick={() => pickZip('siyuan')}>
                        <Import size={17} /><span>导入思源 Markdown ZIP</span>
                      </button>
                    </> : initialized && (canManageInstance()
                      ? <button type="button" className="nb-transfer-action" onClick={() => { close(); openPluginSettings('plugin:note-import'); }}>
                        <Import size={17} /><span>设置笔记导入插件<small>安装并启用插件后，可导入 Obsidian 和思源笔记</small></span>
                      </button>
                      : <div className="nb-transfer-detail">请联系管理员启用笔记导入插件</div>)}
                  </div>}
                </div>
              )}
              {busy && (
                <div className="nb-transfer-progress">
                  <div className="nb-transfer-progress-row">
                    <div className="nb-transfer-status" role="status">
                      <Loader2 size={16} className="nb-prompt-spin" aria-hidden="true" />
                      {busyMessage}
                    </div>
                    {busy === 'save' && totalFiles > 0 && <span aria-hidden="true">{writtenFiles} / {totalFiles} 个文件</span>}
                  </div>
                  {busy === 'save' && totalFiles > 0 && (
                    <progress className="nb-transfer-progress-bar" aria-label="文件写入进度" value={writtenFiles} max={totalFiles} />
                  )}
                </div>
              )}
              {error && <div role="alert" className="nb-transfer-error">{error}</div>}
              <input ref={zipInput} hidden type="file" accept=".zip,application/zip,application/x-zip-compressed" onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void prepare({ format: zipFormat.current, archive: file });
              }} />
              {folderPicker && <input ref={directoryInput} hidden type="file" {...{ webkitdirectory: '' }} onChange={(event) => {
                const files = [...(event.target.files ?? [])];
                event.target.value = '';
                const rootName = files[0]?.webkitRelativePath.split('/')[0];
                if (!rootName) return;
                void prepare({
                  format: 'obsidian', name: rootName,
                  folder: files.map((file) => ({
                    path: file.webkitRelativePath.slice(rootName.length + 1), size: file.size,
                    read: async () => new Uint8Array(await file.arrayBuffer()),
                  })),
                });
              }} />}
            </div>
            {plan && <div className="nb-prompt-foot">
              <button type="button" className="nb-btn-secondary" disabled={!!busy} onClick={() => { setPlan(null); setError(''); }}>返回</button>
              <button type="submit" form="nb-note-import-form" className="nb-btn-primary" disabled={!!busy || !validArchiveName(name.trim()) || name.trim().startsWith('.')}>导入笔记</button>
            </div>}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
