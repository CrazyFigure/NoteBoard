import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ToastContainer } from '@/components/Toast';
import { exportBlobWithDialog } from '@/features/export/chartExport';
import { FolderTransferDialogHost } from '@/features/noteTransfer/FolderTransferDialog';
import { showFolderTransfer } from '@/features/noteTransfer/folderTransferStore';
import { buildNoteArchive } from '@/features/noteTransfer/noteArchiveExport';
import type { NoteImportPlan } from '@/features/noteTransfer/noteImportTypes';
import { saveImportedNotes, suggestImportFolder } from '@/features/noteTransfer/noteImportStorage';
import { loadNoteImporter } from '@/features/plugins/pluginService';
import { useExportResultStore } from '@/stores/exportResultStore';
import { usePromptDialogStore } from '@/stores/promptDialogStore';
import { useToastStore } from '@/stores/toastStore';

vi.mock('@/components/Tooltip', () => ({ Tooltip: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/features/export/chartExport', () => ({ exportBlobWithDialog: vi.fn() }));
vi.mock('@/features/noteTransfer/noteArchiveExport', () => ({ buildNoteArchive: vi.fn() }));
vi.mock('@/features/noteTransfer/noteImportStorage', () => ({ saveImportedNotes: vi.fn(), suggestImportFolder: vi.fn() }));
vi.mock('@/features/plugins/pluginService', () => ({ loadNoteImporter: vi.fn() }));
vi.mock('@/stores/pluginStore', () => {
  const pluginState = { initialized: true, installed: [{ enabled: true, manifest: { id: 'note-import', version: '1.0.0' } }] };
  return { usePluginStore: (select: (state: typeof pluginState) => unknown) => select(pluginState) };
});

let host: HTMLDivElement;
let root: Root;

/** 挂载真实弹窗和提示层，文件读写由测试控制在各异步阶段。 */
beforeEach(async () => {
  vi.resetAllMocks();
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  useToastStore.setState({ toasts: [] });
  useExportResultStore.getState().close();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    showFolderTransfer('/workspace/项目', '/workspace', vi.fn().mockResolvedValue(undefined));
    root.render(<><FolderTransferDialogHost /><ToastContainer /></>);
  });
});

afterEach(async () => {
  usePromptDialogStore.getState().settle(null);
  await act(async () => root.unmount());
  host.remove();
});

it('导入准备时显示转圈，写入时显示实际文件数，发布后关闭弹窗', async () => {
  const plan: NoteImportPlan = {
    name: '思源', notes: 2, attachments: 0, directories: [], warnings: [],
    files: ['a.md', 'b.md'].map((path) => ({ path, size: 0, read: async () => new Uint8Array() })),
  };
  let finishPreparing!: (value: NoteImportPlan) => void;
  const prepared = new Promise<NoteImportPlan>((resolve) => { finishPreparing = resolve; });
  vi.mocked(loadNoteImporter).mockResolvedValue({ prepareNoteImport: () => prepared });
  vi.mocked(suggestImportFolder).mockResolvedValue(plan.name);
  let finishWriting!: () => void;
  vi.mocked(saveImportedNotes).mockImplementation(() => new Promise((resolve) => { finishWriting = resolve; }));

  const zip = document.querySelector<HTMLInputElement>('input[type="file"][accept]')!;
  Object.defineProperty(zip, 'files', { value: [new File([], '思源.zip')] });
  await act(async () => zip.dispatchEvent(new Event('change', { bubbles: true })));
  expect(document.querySelector('[role="status"]')?.textContent).toBe('正在检查导入内容');
  expect(document.querySelector('[role="status"] svg')?.classList).toContain('nb-prompt-spin');
  expect(document.querySelector('progress')).toBeNull();

  await act(async () => {
    finishPreparing(plan);
    await vi.waitFor(() => expect(suggestImportFolder).toHaveBeenCalled());
  });
  expect(document.querySelector('[role="status"]')).toBeNull();
  await act(async () => {
    document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(saveImportedNotes).toHaveBeenCalled());
  });
  const progress = document.querySelector('progress')!;
  expect([progress.value, progress.max]).toEqual([0, 2]);
  const onFileWritten = vi.mocked(saveImportedNotes).mock.calls[0][3]!;
  await act(async () => onFileWritten(1));
  expect(progress.value).toBe(1);
  await act(async () => onFileWritten(2));
  expect(document.querySelector('[role="status"]')?.textContent).toBe('正在完成导入');

  await act(async () => finishWriting());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(useToastStore.getState().toasts).toContainEqual(expect.objectContaining({ type: 'success', message: '已导入 2 篇笔记到「思源」' }));
});

it.each(['success', 'cancel', 'error'] as const)('导出等待保存时持续显示加载，%s 后清除提示', async (outcome) => {
  let finishSaving!: () => void;
  const generateAsync = vi.fn().mockResolvedValue(new Blob());
  vi.mocked(buildNoteArchive).mockResolvedValue({
    archive: { generateAsync } as unknown as Awaited<ReturnType<typeof buildNoteArchive>>['archive'],
    warnings: new Set(),
  });
  vi.mocked(exportBlobWithDialog).mockImplementation(() => new Promise((resolve, reject) => {
    finishSaving = () => {
      if (outcome === 'error') reject(new Error('写入失败'));
      else resolve(outcome === 'cancel' ? null : { path: '/导出/项目-备份.zip', fileName: '项目-备份.zip' });
    };
  }));

  const backup = Array.from(document.querySelectorAll<HTMLButtonElement>('.nb-transfer-action'))
    .find((button) => button.textContent?.startsWith('导出文件夹备份'))!;
  await act(async () => {
    backup.click();
    await vi.waitFor(() => expect(exportBlobWithDialog).toHaveBeenCalled());
  });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.querySelector('[role="status"]')?.textContent).toBe('正在导出文件夹备份');
  expect(useToastStore.getState().toasts).toContainEqual(expect.objectContaining({ type: 'loading', duration: 0 }));
  expect(exportBlobWithDialog).toHaveBeenCalledWith(expect.any(Blob), '项目-备份.zip', expect.any(Array));

  await act(async () => finishSaving());
  expect(document.querySelector('[role="status"]')).toBeNull();
  const result = useExportResultStore.getState().request;
  expect(result?.status ?? 'cancel').toBe(outcome);
});
