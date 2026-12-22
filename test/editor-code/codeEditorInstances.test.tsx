// NoteBoard 编辑器能力注册表测试（S02/S03：按 docKey+instanceId 注册）
// 覆盖：多标签各自实例不串线、卸载清理、旧实例清理不误删新实例（代际保护）、
//       双标签保存时 syncDocumentContent 经统一 flush 取到各自权威内容

import { describe, it, expect, beforeEach, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CodeEditor } from '@/features/editor-code/CodeEditor';
import { EditorView } from '@codemirror/view';
import { clearAllDocumentHistories, redoDocumentHistory, undoDocumentHistory } from '@/features/history/documentHistory';
import { hasPendingSourceSnapshot } from '@/features/editor-md/visualSnapshot';
import { syncDocumentContent } from '@/features/editor-code/orchestration/syncDocumentContent';
import {
  getEditorCapabilities,
  resetEditorRegistryForTest,
} from '@/core/editor/editorRegistry';
import { useDocumentStore } from '@/stores/documentStore';
import { useWindowStore } from '@/stores/windowStore';

// CodeEditor 挂载路径会用到的 IPC 调用全部 mock，测试不触碰真实后端
vi.mock('@/core/ipc/commands', () => ({
  setDocumentDirty: vi.fn().mockResolvedValue(undefined),
  writeDocument: vi.fn().mockResolvedValue({ ok: true, mtime: 0, size: 0, error: null }),
}));

// React act 环境标记
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const KEY_A = 'C:\\test\\a.json';
const KEY_B = 'C:\\test\\b.txt';

function mountEditor(docKey: string): { root: Root; host: HTMLDivElement } {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(<CodeEditor docKey={docKey} />);
  });
  return { root, host };
}

function unmountEditor(root: Root, host: HTMLDivElement): void {
  act(() => {
    root.unmount();
  });
  host.remove();
}

/** 构造一个可保存的 code 文档 payload 并写入 documentStore */
function seedDocument(key: string, content: string): void {
  useDocumentStore.getState().upsertFromPayload({
    key,
    displayName: key.split('\\').pop() ?? key,
    dirPath: key.substring(0, key.lastIndexOf('\\')) || key,
    kind: 'code',
    language: key.endsWith('.json') ? 'json' : 'plaintext',
    content,
    encoding: 'utf8',
    eol: 'lf',
    size: content.length,
    mtime: 0,
    readonly: false,
  });
}

describe('编辑器能力注册表（code 实例）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearAllDocumentHistories();
    useWindowStore.setState({ tabs: [], activeKey: null });
    useDocumentStore.setState({ documents: new Map() });
    resetEditorRegistryForTest();
    seedDocument(KEY_A, '{"a":1}');
    seedDocument(KEY_B, 'hello b');
  });

  it('触屏等待松手与选区稳定，取消或关闭时恢复键盘输入模式', () => {
    const { root, host } = mountEditor(KEY_B);
    const keyboard = Object.getOwnPropertyDescriptor(navigator, 'virtualKeyboard');
    const rect = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect');
    vi.useFakeTimers();
    try {
      const body = host.querySelector<HTMLElement>('.cm-content')!;
      const touch = (type: string) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        const touches = [{ clientX: 20, clientY: 100 }];
        Object.assign(event, { touches, targetTouches: touches });
        act(() => { body.dispatchEvent(event); });
      };
      touch('touchstart');
      touch('touchcancel');
      act(() => { vi.advanceTimersByTime(500); });
      expect(body.hasAttribute('inputmode')).toBe(false);
      // 先轻点编辑，键盘已打开时 hide 必须早于 inputmode=none，且正文仍有焦点。
      const hide = vi.fn(() => [document.activeElement, body.getAttribute('virtualkeyboardpolicy'), body.getAttribute('inputmode')]);
      Object.defineProperty(navigator, 'virtualKeyboard', { configurable: true, value: { hide } });
      body.setAttribute('virtualkeyboardpolicy', 'auto');
      act(() => body.focus());
      // jsdom 不做排版，编辑器同步时会重建选区，测试期间为新旧选区提供相同位置。
      Range.prototype.getBoundingClientRect = () => new DOMRect(20, 100, 30, 20);
      touch('touchstart');
      touch('contextmenu');
      act(() => { vi.advanceTimersByTime(700); });
      expect(hide).toHaveBeenCalledOnce();
      expect(hide).toHaveReturnedWith([body, 'manual', null]);
      expect(body.getAttribute('inputmode')).toBe('none');
      expect(host.querySelector('[role="menu"]')).toBeNull();
      touch('touchend');
      act(() => { vi.advanceTimersByTime(100); });
      expect(host.querySelector('[role="menu"]')).toBeNull();
      act(() => { vi.advanceTimersByTime(300); });
      const menu = host.querySelector<HTMLElement>('[role="menu"]')!;
      expect(parseFloat(menu.style.top)).toBeGreaterThan(120);
      touch('pointerdown');
      expect(body.getAttribute('virtualkeyboardpolicy')).toBe('auto');
      expect(body.hasAttribute('inputmode')).toBe(false);
      expect(host.querySelector('[role="menu"]')).toBeNull();
    } finally {
      if (rect) Object.defineProperty(Range.prototype, 'getBoundingClientRect', rect);
      else Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
      if (keyboard) Object.defineProperty(navigator, 'virtualKeyboard', keyboard);
      else Reflect.deleteProperty(navigator, 'virtualKeyboard');
      vi.useRealTimers();
      unmountEditor(root, host);
    }
  });

  it('右键扩选逻辑行再全选，菜单保持挂载并复制最新范围', async () => {
    const text = '第一行\n第二行';
    seedDocument(KEY_B, text);
    const { root, host } = mountEditor(KEY_B);
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      const view = EditorView.findFromDOM(host.querySelector('.cm-editor')!)!;
      act(() => view.dispatch({ selection: { anchor: 6, head: 5 } }));
      act(() => { view.contentDOM.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })); });
      const [copy, , select] = host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
      expect(select.textContent).toBe('扩选整段');
      act(() => select.click());
      expect(view.state.selection.main).toMatchObject({ from: 4, to: 7 });
      expect(select.textContent).toBe('全选');
      act(() => select.click());
      expect(copy.isConnected).toBe(true);
      await act(async () => copy.click());
      expect(writeText).toHaveBeenCalledWith(text);
    } finally {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
      unmountEditor(root, host);
    }
  });

  it('光标处扩选才出现末尾删除按钮，删除后可以撤销且不写剪贴板', () => {
    const { root, host } = mountEditor(KEY_B);
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = vi.fn();
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      const view = EditorView.findFromDOM(host.querySelector('.cm-editor')!)!;
      act(() => { view.contentDOM.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })); });
      const menu = host.querySelector<HTMLElement>('[role="menu"]')!;
      expect(menu.textContent).not.toContain('删除选区');
      act(() => (menu.lastElementChild as HTMLButtonElement).click());
      const remove = menu.lastElementChild as HTMLButtonElement;
      expect(remove.textContent).toBe('删除选区');
      act(() => remove.click());
      expect(view.state.doc.length).toBe(0);
      expect(menu.isConnected).toBe(false);
      expect(writeText).not.toHaveBeenCalled();
      act(() => { expect(undoDocumentHistory(KEY_B)).toBe(true); });
      expect(view.state.doc.toString()).toBe('hello b');
    } finally {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
      unmountEditor(root, host);
    }
  });

  it('输入暂存后立即保存/撤销不丢字，改回基线立即消除脏态', async () => {
    const mounted = mountEditor(KEY_B);
    try {
      const view = EditorView.findFromDOM(mounted.host.querySelector('.cm-editor')!)!;
      act(() => view.dispatch({ changes: { from: 0, insert: 'x' } }));
      expect(hasPendingSourceSnapshot(KEY_B)).toBe(true);
      expect(useDocumentStore.getState().getDocument(KEY_B)?.content).toBe('hello b');
      expect(useDocumentStore.getState().getDocument(KEY_B)?.isDirty).toBe(true);
      await act(async () => { await getEditorCapabilities(KEY_B)!.flush('save'); });
      expect(useDocumentStore.getState().getDocument(KEY_B)?.content).toBe('xhello b');
      expect(hasPendingSourceSnapshot(KEY_B)).toBe(false);
      act(() => { expect(undoDocumentHistory(KEY_B)).toBe(true); });
      expect(view.state.doc.toString()).toBe('hello b');
      expect(useDocumentStore.getState().getDocument(KEY_B)?.isDirty).toBe(false);
      act(() => { expect(redoDocumentHistory(KEY_B)).toBe(true); });
      expect(view.state.doc.toString()).toBe('xhello b');
    } finally {
      unmountEditor(mounted.root, mounted.host);
    }
  });

  it('两个代码标签各自注册能力，flush 取到互不串线的权威内容', async () => {
    const a = mountEditor(KEY_A);
    const b = mountEditor(KEY_B);
    try {
      const capsA = getEditorCapabilities(KEY_A);
      const capsB = getEditorCapabilities(KEY_B);
      expect(capsA).not.toBeNull();
      expect(capsB).not.toBeNull();
      expect(capsA!.instanceId).not.toBe(capsB!.instanceId);

      const capturedA = await capsA!.flush('save');
      const capturedB = await capsB!.flush('save');
      // 🔴 修复前的全局单例会指向最后挂载的实例，导致 A 拿到 B 的内容
      expect(capturedA!.content).toBe('{"a":1}');
      expect(capturedB!.content).toBe('hello b');
    } finally {
      unmountEditor(a.root, a.host);
      unmountEditor(b.root, b.host);
    }
  });

  it('卸载其中一个标签后其能力注销，另一个不受影响', async () => {
    const a = mountEditor(KEY_A);
    const b = mountEditor(KEY_B);
    unmountEditor(a.root, a.host);
    try {
      expect(getEditorCapabilities(KEY_A)).toBeNull();
      const capsB = getEditorCapabilities(KEY_B);
      expect(capsB).not.toBeNull();
      expect((await capsB!.flush('save'))!.content).toBe('hello b');
    } finally {
      unmountEditor(b.root, b.host);
    }
  });

  it('同 key 重挂载后旧实例的清理不得误删新实例（代际保护）', async () => {
    // rootA 挂载 KEY_A（instance 1）
    const a = mountEditor(KEY_A);
    // rootB 再挂载同一 KEY_A（instance 2，覆盖注册表）
    const b = mountEditor(KEY_A);
    const capsAfterRemount = getEditorCapabilities(KEY_A);
    expect(capsAfterRemount).not.toBeNull();

    // 旧实例（rootA）此时才卸载：其 disposer 必须发现注册表已是新实例而不删除
    unmountEditor(a.root, a.host);
    expect(getEditorCapabilities(KEY_A)).toBe(capsAfterRemount);
    expect((await capsAfterRemount!.flush('save'))!.content).toBe('{"a":1}');

    // 新实例卸载后注册表清空
    unmountEditor(b.root, b.host);
    expect(getEditorCapabilities(KEY_A)).toBeNull();
  });

  it('两个代码标签保存时 syncDocumentContent 经统一 flush 取到各自权威内容', async () => {
    const a = mountEditor(KEY_A);
    const b = mountEditor(KEY_B);
    try {
      const capsA = getEditorCapabilities(KEY_A)!;
      const capsB = getEditorCapabilities(KEY_B)!;
      const revA0 = capsA.getRevision();
      const revB0 = capsB.getRevision();

      // 后台标签 B 也要能取到权威内容（不再依赖 activeKey 校验与滞后镜像）
      // 切换活动标签会驱动已挂载组件，须在 act 内提交并等待渲染。
      act(() => useWindowStore.setState({ activeKey: KEY_A }));
      const docB = await syncDocumentContent(KEY_B);
      const docA = await syncDocumentContent(KEY_A);
      expect(docA?.content).toBe('{"a":1}');
      expect(docB?.content).toBe('hello b');

      // 未发生新编辑时 revision 不变（递增逻辑由 editorRegistry 单测覆盖）
      expect(capsA.getRevision()).toBe(revA0);
      expect(capsB.getRevision()).toBe(revB0);
    } finally {
      unmountEditor(a.root, a.host);
      unmountEditor(b.root, b.host);
    }
  });
});
