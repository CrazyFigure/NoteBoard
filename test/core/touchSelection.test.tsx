// 模拟 WebView 已选词和未选词两条路径；真实布局与手柄拖动另用触屏浏览器验证。
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useTextMenu } from '@/core/editor/useTextMenu';

function Editor() {
  const { handlers } = useTextMenu(true, () => {});
  return <div className="ProseMirror" tabIndex={0} {...handlers}>hello world</div>;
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
