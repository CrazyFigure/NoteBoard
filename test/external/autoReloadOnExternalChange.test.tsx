// 外部文件修改自动重新加载回归测试
// 覆盖：默认关闭保持弹窗确认；开启后干净文档（含连续更新、等长替换、CodeMirror/TipTap 内核、后台回收文档）静默自动重载，
// 不抢焦点不触发自动保存；有未保存编辑或未物化暂存时仍弹窗保护；设置从关切开立即补查并重载。

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EditorView } from '@codemirror/view';
import { Text } from '@codemirror/state';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as ipc from '@/core/ipc/commands';
import { TooltipProvider } from '@/components/Tooltip';
import { CodeEditor } from '@/features/editor-code/CodeEditor';
import { TipTapEditor } from '@/features/editor-md/TipTapEditor';
import { MindmapEditor } from '@/features/mindmap/MindmapEditor';
import { serializeMindmapDocument } from '@/features/mindmap/mindmapConverter';
import { ExternalChangeDialog } from '@/features/external/ExternalChangeDialog';
import { getMdSourceView, getMdTipTapEditor } from '@/features/editor-md/editorInstances';
import { recheckDocument } from '@/features/explorer/directoryWatcher';
import { autoSaveDocument } from '@/features/editor-md/markdownAutoSave';
import { undoDocumentHistory } from '@/features/history/documentHistory';
import {
  discardPendingSourceSnapshot,
  discardPendingVisualSnapshot,
  stagePendingSourceSnapshot,
} from '@/features/editor-md/visualSnapshot';
import { registerEditorCapabilities, resetEditorRegistryForTest } from '@/core/editor/editorRegistry';
import { useDocumentStore } from '@/stores/documentStore';
import { DEFAULT_SETTINGS, useSettingsStore } from '@/stores/settingsStore';
import { useToastStore } from '@/stores/toastStore';
import { useWindowStore } from '@/stores/windowStore';

let watchHandler: ((event: { type: string; paths: string[] }) => void) | null = null;
vi.mock('@tauri-apps/plugin-fs', () => ({
  watchImmediate: vi.fn(async (_dir: string, cb: (event: { type: string; paths: string[] }) => void) => {
    watchHandler = cb;
    return () => {
      watchHandler = null;
    };
  }),
}));

vi.mock('@/core/ipc/commands', async (original) => ({
  ...await original<typeof import('@/core/ipc/commands')>(),
  readDir: vi.fn().mockResolvedValue([]),
  readDocument: vi.fn(),
  writeDocument: vi.fn().mockResolvedValue({ ok: true, mtime: 99, size: 10, error: null }),
  pathExists: vi.fn().mockResolvedValue({ exists: true, isDir: false }),
  setDocumentDirty: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/features/editor-md/markdownAutoSave', () => ({ autoSaveDocument: vi.fn() }));
vi.mock('@/features/editor-md/extensions', async () => {
  const { buildCoreExtensions } = await import('@/features/editor-md/extensions/core');
  return { buildExtensions: buildCoreExtensions };
});

const DIR = 'C:\\auto-reload';
const MD_KEY = 'C:\\auto-reload\\note.md';
const CODE_KEY = 'C:\\auto-reload\\config.json';
const MINDMAP_KEY = 'C:\\auto-reload\\map.mindmap';
const originalRect = Range.prototype.getBoundingClientRect;
const originalRects = Range.prototype.getClientRects;

function seedDocument(key: string, kind: 'markdown' | 'code', content: string, viewMode: 'visual' | 'source' | null = null) {
  const displayName = key.split('\\').pop()!;
  const language = kind === 'markdown' ? 'markdown' as const : 'json' as const;
  const payload = {
    key,
    displayName,
    dirPath: DIR,
    kind,
    language,
    content,
    encoding: 'utf8' as const,
    eol: 'lf' as const,
    size: content.length,
    mtime: 1,
    readonly: false,
  };
  useDocumentStore.getState().upsertFromPayload(payload);
  useWindowStore.getState().openTab({
    key,
    path: key,
    displayName,
    kind,
    language,
    isDirty: false,
    isPreview: false,
    viewMode,
    externalStatus: 'clean',
    isDetached: false,
  });
  return payload;
}

function setAutoReload(enabled: boolean): void {
  const next = structuredClone(useSettingsStore.getState().settings);
  next.file.autoReloadOnExternalChange = enabled;
  useSettingsStore.setState({ settings: next });
}

describe('外部修改自动重新加载设置与行为', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    vi.clearAllMocks();
    watchHandler = null;
    vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 200, 20);
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    resetEditorRegistryForTest();
    useDocumentStore.getState().clear();
    useWindowStore.setState({ tabs: [], activeKey: null, transferringKeys: [] });
    useToastStore.setState({ toasts: [] });
    useSettingsStore.setState({ settings: structuredClone(DEFAULT_SETTINGS) });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    discardPendingSourceSnapshot(MD_KEY);
    discardPendingSourceSnapshot(CODE_KEY);
    discardPendingVisualSnapshot(MD_KEY);
    useDocumentStore.getState().clear();
    useWindowStore.setState({ tabs: [], activeKey: null, transferringKeys: [] });
    // 冲刷 directoryWatcher 遗留的防抖定时器，防止 docRecheckTimer 未置空污染后续用例
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    vi.clearAllTimers();
    vi.useRealTimers();
    Range.prototype.getBoundingClientRect = originalRect;
    Range.prototype.getClientRects = originalRects;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const advance = (ms = 700) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  it('默认设置关闭：外部修改仍标记 modified 并弹出确认框，不自动替换', async () => {
    expect(DEFAULT_SETTINGS.file.autoReloadOnExternalChange).toBe(false);
    const payload = seedDocument(CODE_KEY, 'code', '{"v":1}');
    vi.mocked(ipc.readDocument).mockResolvedValue({ ...payload, content: '{"v":2}', mtime: 2 });

    await act(async () => root.render(<TooltipProvider><CodeEditor docKey={CODE_KEY} /><ExternalChangeDialog /></TooltipProvider>));
    await advance();

    expect(useDocumentStore.getState().getDocument(CODE_KEY)).toMatchObject({
      content: '{"v":1}',
      baselineContent: '{"v":1}',
      externalStatus: 'modified',
    });
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('文件在磁盘上已更改');
  });

  it('开启后干净 CodeEditor 文档通过监听连续自动重载：不抢焦点、不标脏、不触发写盘，且保留撤销回退能力', async () => {
    setAutoReload(true);
    const payload = seedDocument(CODE_KEY, 'code', '{"v":1}');
    // 让自动保存策略开启，确保外部重载本身绝不会反手写回磁盘
    const settings = structuredClone(useSettingsStore.getState().settings);
    settings.file.autoSaveOther = true;
    useSettingsStore.setState({ settings });
    useDocumentStore.getState().syncSavePolicies();

    vi.mocked(ipc.readDocument).mockResolvedValue(payload);
    await act(async () => root.render(<TooltipProvider><CodeEditor docKey={CODE_KEY} /><ExternalChangeDialog /></TooltipProvider>));
    await advance();

    const view = EditorView.findFromDOM(host.querySelector('.cm-editor')!)!;
    expect(view).toBeDefined();
    const focusSpy = vi.spyOn(view, 'focus');

    // 第一次外部修改（含 Windows CRLF 换行）
    vi.mocked(ipc.readDocument).mockResolvedValue({
      ...payload,
      content: '{\r\n  "v": 2\r\n}\r\n',
      eol: 'crlf',
      encoding: 'gbk',
      mtime: 2,
      size: 15,
    });
    watchHandler?.({ type: 'write', paths: [CODE_KEY] });
    await advance();

    expect(view.state.doc.toString()).toBe('{\n  "v": 2\n}\n');
    expect(useDocumentStore.getState().getDocument(CODE_KEY)).toMatchObject({
      content: '{\r\n  "v": 2\r\n}\r\n',
      baselineContent: '{\r\n  "v": 2\r\n}\r\n',
      eol: 'crlf',
      encoding: 'gbk',
      mtime: 2,
      isDirty: false,
      externalStatus: 'clean',
    });
    expect(useWindowStore.getState().getTab(CODE_KEY)).toMatchObject({ isDirty: false, externalStatus: 'clean' });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(focusSpy).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts).toEqual([]);

    // 连续第二次外部修改（v3）也能基于新基线继续自动加载
    vi.mocked(ipc.readDocument).mockResolvedValue({
      ...payload,
      content: '{\r\n  "v": 3\r\n}\r\n',
      eol: 'crlf',
      encoding: 'gbk',
      mtime: 3,
      size: 15,
    });
    watchHandler?.({ type: 'write', paths: [CODE_KEY] });
    await advance();
    expect(view.state.doc.toString()).toBe('{\n  "v": 3\n}\n');

    // 等待超过自动保存间隔，确认没有反向写盘
    await advance(1500);
    expect(ipc.writeDocument).not.toHaveBeenCalled();

    // 用户后续在编辑器中修改后撤销，应能撤销回磁盘最新版本并清除脏态
    await act(async () => {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '{"v":99}' } });
    });
    expect(useDocumentStore.getState().getDocument(CODE_KEY)?.isDirty).toBe(true);
    await act(async () => {
      expect(undoDocumentHistory(CODE_KEY)).toBe(true);
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(view.state.doc.toString()).toBe('{\n  "v": 3\n}\n');
    expect(useDocumentStore.getState().getDocument(CODE_KEY)?.isDirty).toBe(false);
  });

  it.each(['visual', 'source'] as const)('开启后干净 Markdown（%s 模式）外部修改自动重载且不触发自动保存', async (mode) => {
    setAutoReload(true);
    const payload = seedDocument(MD_KEY, 'markdown', '# 标题\n\n初始正文\n', mode);
    vi.mocked(ipc.readDocument).mockResolvedValue(payload);

    await act(async () => root.render(<TooltipProvider><TipTapEditor docKey={MD_KEY} /><ExternalChangeDialog /></TooltipProvider>));
    await advance();

    const editor = getMdTipTapEditor(MD_KEY);
    const source = getMdSourceView(MD_KEY);
    const target = mode === 'visual' ? editor!.view : source!;
    const focusSpy = vi.spyOn(target, 'focus');

    vi.mocked(ipc.readDocument).mockResolvedValue({ ...payload, content: '# 标题\n\n外部已更新正文\n', mtime: 2 });
    await act(async () => { await recheckDocument(MD_KEY); });

    expect(editor?.getText() ?? source!.state.doc.toString()).toContain('外部已更新正文');
    expect(useDocumentStore.getState().getDocument(MD_KEY)).toMatchObject({
      content: '# 标题\n\n外部已更新正文\n',
      baselineContent: '# 标题\n\n外部已更新正文\n',
      isDirty: false,
      externalStatus: 'clean',
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(focusSpy).not.toHaveBeenCalled();

    await advance(1100);
    expect(autoSaveDocument).not.toHaveBeenCalled();
  });

  it('开启后多行 CRLF Markdown（source 模式）末尾外部追加不会因选区越界报错而失败', async () => {
    setAutoReload(true);
    const initial = Array.from({ length: 10 }, (_, i) => `第${i + 1}行`).join('\r\n') + '\r\n';
    const updated = `${initial}外部追加末尾行\r\n`;
    const payload = {
      ...seedDocument(MD_KEY, 'markdown', initial, 'source'),
      eol: 'crlf' as const,
    };
    useDocumentStore.getState().upsertFromPayload(payload);
    vi.mocked(ipc.readDocument).mockResolvedValue(payload);

    await act(async () => root.render(<TooltipProvider><TipTapEditor docKey={MD_KEY} /><ExternalChangeDialog /></TooltipProvider>));
    await advance();

    const source = getMdSourceView(MD_KEY)!;
    expect(source).toBeDefined();

    vi.mocked(ipc.readDocument).mockResolvedValue({ ...payload, content: updated, mtime: 2, size: updated.length });
    await act(async () => { await recheckDocument(MD_KEY); });

    expect(source.state.doc.toString()).toContain('外部追加末尾行');
    expect(useDocumentStore.getState().getDocument(MD_KEY)).toMatchObject({
      content: updated,
      baselineContent: updated,
      isDirty: false,
      externalStatus: 'clean',
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('开启后干净 MindmapEditor 文档外部修改自动重载且不标脏不反向写盘', async () => {
    setAutoReload(true);
    const settings = structuredClone(useSettingsStore.getState().settings);
    settings.file.autoSaveMindmap = true;
    useSettingsStore.setState({ settings });

    const initialContent = serializeMindmapDocument(
      { id: 'root', text: '旧中心主题', isExpanded: true, children: [{ id: 'n1', text: '旧分支', children: [] }] },
      { layout: 'right', theme: 'classic' },
    );
    const nextContent = serializeMindmapDocument(
      { id: 'root', text: '新中心主题', isExpanded: true, children: [{ id: 'n1', text: '新分支', children: [] }] },
      { layout: 'balanced', theme: 'classic', balanced: true },
    );

    const payload = {
      key: MINDMAP_KEY,
      displayName: 'map.mindmap',
      dirPath: DIR,
      kind: 'mindmap' as const,
      language: 'json' as const,
      content: initialContent,
      encoding: 'utf8' as const,
      eol: 'lf' as const,
      size: initialContent.length,
      mtime: 1,
      readonly: false,
    };
    useDocumentStore.getState().upsertFromPayload(payload);
    useDocumentStore.getState().syncSavePolicies();
    useWindowStore.getState().openTab({
      key: MINDMAP_KEY,
      path: MINDMAP_KEY,
      displayName: 'map.mindmap',
      kind: 'mindmap',
      language: 'json',
      isDirty: false,
      isPreview: false,
      viewMode: null,
      externalStatus: 'clean',
      isDetached: false,
    });

    vi.mocked(ipc.readDocument).mockResolvedValue(payload);
    await act(async () => root.render(<TooltipProvider><MindmapEditor docKey={MINDMAP_KEY} /><ExternalChangeDialog /></TooltipProvider>));
    await advance();
    expect(host.textContent).toContain('旧中心主题');

    vi.mocked(ipc.readDocument).mockResolvedValue({ ...payload, content: nextContent, mtime: 2, size: nextContent.length });
    watchHandler?.({ type: 'write', paths: [MINDMAP_KEY] });
    await advance();

    expect(host.textContent).toContain('新中心主题');
    expect(host.textContent).toContain('新分支');
    expect(useDocumentStore.getState().getDocument(MINDMAP_KEY)).toMatchObject({
      content: nextContent,
      baselineContent: nextContent,
      isDirty: false,
      externalStatus: 'clean',
    });
    expect(useWindowStore.getState().getTab(MINDMAP_KEY)).toMatchObject({ isDirty: false, externalStatus: 'clean' });
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    await advance(1500);
    expect(ipc.writeDocument).not.toHaveBeenCalled();
  });

  it('开启后若文档有未保存更改或未物化输入，仍弹窗保护而不覆盖用户内容', async () => {
    setAutoReload(true);
    const payload = seedDocument(CODE_KEY, 'code', '{"v":1}');
    vi.mocked(ipc.readDocument).mockResolvedValue(payload);
    await act(async () => root.render(<TooltipProvider><CodeEditor docKey={CODE_KEY} /><ExternalChangeDialog /></TooltipProvider>));
    await advance();

    const view = EditorView.findFromDOM(host.querySelector('.cm-editor')!)!;
    await act(async () => {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '{"v":999}' } });
    });
    expect(useDocumentStore.getState().getDocument(CODE_KEY)?.isDirty).toBe(true);

    vi.mocked(ipc.readDocument).mockResolvedValue({ ...payload, content: '{"v":2}', mtime: 2 });
    await act(async () => { await recheckDocument(CODE_KEY); });

    expect(view.state.doc.toString()).toBe('{"v":999}');
    expect(useDocumentStore.getState().getDocument(CODE_KEY)?.externalStatus).toBe('modified');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('当前有未保存的修改');

    // 即使外部脏标被误清，只要 J2 仍有未物化暂存快照，同样拒绝覆盖并退回弹窗
    await act(async () => {
      useDocumentStore.getState().setDirty(CODE_KEY, false);
      useWindowStore.getState().setTabDirty(CODE_KEY, false);
      useDocumentStore.getState().setExternalStatus(CODE_KEY, 'clean');
      stagePendingSourceSnapshot(CODE_KEY, {
        mode: 'code',
        text: Text.of(['{"v":888}']),
        revision: 1,
        isNewGroup: true,
      });
      await recheckDocument(CODE_KEY);
    });
    expect(useDocumentStore.getState().getDocument(CODE_KEY)?.externalStatus).toBe('modified');
  });

  it('开启后后台已回收文档（无挂载能力）也能更新镜像、基线与 clean 状态', async () => {
    setAutoReload(true);
    const payload = seedDocument(CODE_KEY, 'code', '{"v":1}');
    vi.mocked(ipc.readDocument).mockResolvedValue({ ...payload, content: '{"v":2}', mtime: 2 });

    await recheckDocument(CODE_KEY);

    expect(useDocumentStore.getState().getDocument(CODE_KEY)).toMatchObject({
      content: '{"v":2}',
      baselineContent: '{"v":2}',
      isDirty: false,
      externalStatus: 'clean',
    });
    expect(useWindowStore.getState().getTab(CODE_KEY)?.externalStatus).toBe('clean');
  });

  it('设置从关闭切换为开启时，立即复查并自动重载已有外部变更的干净文档', async () => {
    const payload = seedDocument(CODE_KEY, 'code', '{"v":1}');
    vi.mocked(ipc.readDocument).mockResolvedValue({ ...payload, content: '{"v":2}', mtime: 2 });

    await act(async () => root.render(<TooltipProvider><ExternalChangeDialog /></TooltipProvider>));
    await advance();
    expect(useDocumentStore.getState().getDocument(CODE_KEY)?.externalStatus).toBe('modified');
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();

    // 开启设置后，useExternalFileChanges 自动补查并将新内容应用到会话
    await act(async () => { setAutoReload(true); });
    await advance();

    expect(useDocumentStore.getState().getDocument(CODE_KEY)).toMatchObject({
      content: '{"v":2}',
      baselineContent: '{"v":2}',
      externalStatus: 'clean',
      isDirty: false,
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('开启后若编辑器尚未就绪导致替换失败，保留 modified 冲突保护而不丢更新', async () => {
    setAutoReload(true);
    const payload = seedDocument(CODE_KEY, 'code', '{"v":1}');
    registerEditorCapabilities({
      docKey: CODE_KEY,
      instanceId: 'not-ready',
      getRevision: () => 0,
      flush: async () => null,
      replaceContent: () => false,
      focus: () => {},
      getSelectedText: () => '',
      canSuspend: () => false,
    });
    vi.mocked(ipc.readDocument).mockResolvedValue({ ...payload, content: '{"v":2}', mtime: 2 });

    await recheckDocument(CODE_KEY);

    expect(useDocumentStore.getState().getDocument(CODE_KEY)).toMatchObject({
      content: '{"v":1}',
      baselineContent: '{"v":1}',
      externalStatus: 'modified',
    });
  });

  it('开启后外部删除仍标记 deleted，文件树改后缀仍保留 renamed 确认', async () => {
    setAutoReload(true);
    seedDocument(CODE_KEY, 'code', '{"v":1}');
    vi.mocked(ipc.readDocument).mockRejectedValueOnce(new Error('not found'));
    vi.mocked(ipc.pathExists).mockResolvedValueOnce({ exists: false, isDir: false });

    await recheckDocument(CODE_KEY);
    expect(useDocumentStore.getState().getDocument(CODE_KEY)?.externalStatus).toBe('deleted');

    // renamed 状态下即使开启自动重载也不应静默覆盖后缀确认保护
    useDocumentStore.getState().setExternalStatus(CODE_KEY, 'renamed');
    useWindowStore.getState().setTabExternalStatus(CODE_KEY, 'renamed');
    vi.mocked(ipc.readDocument).mockResolvedValueOnce({
      key: CODE_KEY,
      displayName: 'config.json',
      dirPath: DIR,
      kind: 'code',
      language: 'json',
      content: '{"v":2}',
      encoding: 'utf8',
      eol: 'lf',
      size: 7,
      mtime: 2,
      readonly: false,
    });
    await recheckDocument(CODE_KEY);
    expect(useDocumentStore.getState().getDocument(CODE_KEY)?.externalStatus).toBe('renamed');
  });
});
