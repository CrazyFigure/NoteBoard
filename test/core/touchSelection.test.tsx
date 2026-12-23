// 模拟 WebView 已选词和未选词两条路径；真实布局与手柄拖动另用触屏浏览器验证。
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { showEditorKeyboard } from '@/core/ipc/commands';
import { handleTextMenuTouch, useTextMenu } from '@/core/editor/useTextMenu';

vi.mock('@/core/platform', () => ({ IS_MOBILE_UI: true, TARGET_PLATFORM: 'android' }));
vi.mock('@/core/ipc/commands', () => ({ showEditorKeyboard: vi.fn(async () => {}) }));

function Editor() {
  const { handlers, position, close } = useTextMenu(true, () => {});
  return <>
    <div className="ProseMirror" tabIndex={0} {...handlers}>hello world</div>
    {position && <div className="nb-context-menu" onTouchStartCapture={event => handleTextMenuTouch(event, editor)}>
      <button onClick={close}>蓝色</button>
    </div>}
  </>;
}

let host: HTMLDivElement;
let root: Root;
let editor: HTMLElement;
let text: Node;

function touch(type: string) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : [{ clientX: 10, clientY: 20 }] });
  act(() => { editor.dispatchEvent(event); });
  return event;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<Editor />));
  editor = host.firstElementChild as HTMLElement;
  text = editor.firstChild!;
  Object.defineProperty(editor, 'isContentEditable', { value: true });
  Object.defineProperty(document, 'caretPositionFromPoint', {
    configurable: true, value: () => ({ offsetNode: text, offset: 2 }),
  });
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
    configurable: true, value: () => new DOMRect(10, 10, 1, 20),
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.getSelection()?.removeAllRanges();
  Reflect.deleteProperty(document, 'caretPositionFromPoint');
  Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
  document.documentElement.removeAttribute('data-nb-ime');
  Reflect.deleteProperty(navigator, 'virtualKeyboard');
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('长按先等系统选词，松手后保留系统选区和手柄', () => {
  touch('touchstart');
  act(() => { vi.advanceTimersByTime(500); });
  expect(document.getSelection()?.toString()).toBe('');
  document.getSelection()?.setBaseAndExtent(text, 0, text, 4);
  expect(touch('touchend').defaultPrevented).toBe(false);
  expect(document.getSelection()?.toString()).toBe('hell');
  expect(document.querySelector('.nb-selection-handle')).toBeNull();
});

it('系统未选词时补选并生成两个手柄，轻点后清理且不拦截双击', () => {
  touch('touchstart');
  act(() => { vi.advanceTimersByTime(500); });
  expect(touch('touchend').defaultPrevented).toBe(true);
  expect(document.getSelection()?.toString()).toBe('hello');
  expect(document.querySelectorAll('.nb-selection-handle:not([hidden])')).toHaveLength(2);
  for (let i = 0; i < 2; i++) {
    touch('touchstart');
    expect(touch('touchend').defaultPrevented).toBe(false);
  }
  expect(document.querySelector('.nb-selection-handle')).toBeNull();
  act(() => { vi.advanceTimersByTime(300); });
  expect(editor.hasAttribute('inputmode')).toBe(false);
});

it('再次长按已有高亮时不缩短范围，并补回两端手柄', () => {
  document.getSelection()?.setBaseAndExtent(text, 0, text, 8);
  touch('touchstart');
  act(() => { vi.advanceTimersByTime(500); });
  touch('touchend');
  expect(document.getSelection()?.toString()).toBe('hello wo');
  expect(document.querySelectorAll('.nb-selection-handle:not([hidden])')).toHaveLength(2);
});

// 手势判定期间焦点和原生双击选词仍由浏览器处理。
function tap() {
  touch('touchstart');
  editor.focus();
  touch('touchend');
}

it('旧 WebView 单击立即定位，仅在等待结束后唤起输入法', () => {
  tap();
  expect(document.activeElement).toBe(editor);
  expect(editor.getAttribute('inputmode')).toBe('none');
  act(() => { vi.advanceTimersByTime(249); });
  expect(showEditorKeyboard).not.toHaveBeenCalled();
  act(() => { vi.advanceTimersByTime(1); });
  expect(editor.hasAttribute('inputmode')).toBe(false);
  expect(showEditorKeyboard).toHaveBeenCalledOnce();
});

it.each([false, true])('双击不切换键盘，原本可见=%s', visible => {
  document.documentElement.toggleAttribute('data-nb-ime', visible);
  tap();
  expect(editor.getAttribute('inputmode')).toBe(visible ? null : 'none');
  act(() => { vi.advanceTimersByTime(120); });
  tap();
  touch('contextmenu');
  act(() => { vi.advanceTimersByTime(500); });
  expect(showEditorKeyboard).not.toHaveBeenCalled();
  expect(editor.hasAttribute('inputmode')).toBe(false);
});

it('提供手动策略的内核只在单击后调用 show，双击不调用 show 或 hide', () => {
  const keyboard = { show: vi.fn(), hide: vi.fn() };
  Object.defineProperty(navigator, 'virtualKeyboard', { configurable: true, value: keyboard });
  Object.defineProperty(editor, 'virtualKeyboardPolicy', { value: 'auto' });
  tap();
  expect(editor.getAttribute('virtualkeyboardpolicy')).toBe('manual');
  act(() => { vi.advanceTimersByTime(300); });
  expect(keyboard.show).toHaveBeenCalledOnce();
  tap();
  act(() => { vi.advanceTimersByTime(100); });
  tap();
  act(() => { vi.advanceTimersByTime(350); });
  expect(keyboard.show).toHaveBeenCalledOnce();
  expect(keyboard.hide).not.toHaveBeenCalled();
  expect(editor.hasAttribute('virtualkeyboardpolicy')).toBe(false);
});

it('长按换色关闭菜单后保持键盘抑制，直到重新点按正文', () => {
  editor.setAttribute('inputmode', 'text');
  touch('touchstart');
  act(() => { vi.advanceTimersByTime(500); });
  touch('touchend');
  act(() => { vi.advanceTimersByTime(300); });
  const color = host.querySelector('button')!;
  const point = { identifier: 1, clientX: 12, clientY: 42 };
  act(() => {
    color.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    color.dispatchEvent(Object.assign(new Event('touchstart', { bubbles: true }), { touches: [point] }));
    color.dispatchEvent(Object.assign(new Event('touchend', { bubbles: true, cancelable: true }), {
      touches: [], changedTouches: [point],
    }));
  });
  expect(host.querySelector('button')).toBeNull();
  act(() => { vi.advanceTimersByTime(1000); });
  expect(editor.getAttribute('inputmode')).toBe('none');
  expect(editor.getAttribute('virtualkeyboardpolicy')).toBe('manual');
  expect(showEditorKeyboard).not.toHaveBeenCalled();
  editor.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  expect(editor.getAttribute('inputmode')).toBe('text');
  expect(editor.hasAttribute('virtualkeyboardpolicy')).toBe(false);
});
