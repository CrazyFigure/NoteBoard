import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { installMobileFocusGuard } from '@/mobile/focusGuard';
import { showEditorKeyboard } from '@/core/ipc/commands';

const platform = vi.hoisted(() => ({ TARGET_PLATFORM: 'web' }));
vi.mock('@/core/platform', () => platform);
vi.mock('@/core/ipc/commands', () => ({ showEditorKeyboard: vi.fn(async () => {}) }));

// 在独立测试页面安装真实的捕获监听和程序化焦点守卫。
beforeAll(() => installMobileFocusGuard(true));
afterEach(() => {
  platform.TARGET_PLATFORM = 'web';
  vi.clearAllMocks();
  vi.useRealTimers();
  document.body.replaceChildren();
  document.documentElement.removeAttribute('data-nb-ime');
});

function press(target: Element, pointerType = 'touch') {
  target.dispatchEvent(Object.assign(new Event('pointerdown', { bubbles: true }), { pointerType }));
}

function editorRoot(className: string) {
  const root = document.createElement('div');
  root.className = className;
  root.tabIndex = 0;
  root.setAttribute('contenteditable', 'true');
  Object.defineProperty(root, 'isContentEditable', { value: true });
  document.body.append(root);
  return root;
}

it.each(['ProseMirror', 'cm-content'])('%s 在任意外部控件、嵌套按钮和延迟回焦期间保持抑制', className => {
  const root = editorRoot(className);
  const text = document.createElement('p');
  const nested = document.createElement('button');
  const outside = document.createElement('div');
  root.append(text, nested);
  document.body.append(outside);
  press(text);
  root.focus();
  expect(root.hasAttribute('inputmode')).toBe(false);
  press(outside);
  expect(root.getAttribute('inputmode')).toBe('none');
  root.blur();
  root.focus();
  expect(document.activeElement).toBe(root);
  expect(root.getAttribute('inputmode')).toBe('none');
  press(nested);
  expect(root.getAttribute('inputmode')).toBe('none');
  press(text);
  expect(root.hasAttribute('inputmode')).toBe(false);
});

it.each(['search', 'dialog'])('%s 自动定位和导航不唤起，直接触摸恢复原输入模式', role => {
  const panel = document.createElement('div');
  panel.setAttribute('role', role);
  const input = document.createElement('input');
  input.inputMode = 'search';
  const button = document.createElement('button');
  panel.append(input, button);
  document.body.append(panel);
  press(button);
  input.focus();
  expect(document.activeElement).toBe(input);
  expect(input.inputMode).toBe('none');
  input.dispatchEvent(new Event('touchstart', { bubbles: true }));
  expect(input.inputMode).toBe('search');
  press(button);
  press(button);
  expect(input.inputMode).toBe('none');
  press(input);
  expect(input.inputMode).toBe('search');
});

it('已打开的键盘和鼠标操作不改变输入模式', () => {
  const root = editorRoot('ProseMirror');
  press(root);
  root.focus();
  document.documentElement.setAttribute('data-nb-ime', '');
  press(document.body);
  expect(root.hasAttribute('inputmode')).toBe(false);
  document.documentElement.removeAttribute('data-nb-ime');
  press(document.body, 'mouse');
  expect(root.hasAttribute('inputmode')).toBe(false);
});

// 通过同一组手势核对普通输入框、画板文本框、独立编辑器以及带多段样式的节点标题。
const gestures = ['单击', '双击', '长按', '移动', '取消', '改点导航'];
it.each(['input', 'textarea', 'cm-content', 'nb-mindmap-title-editor'].flatMap(kind =>
  gestures.map(action => ({ kind, action })),
))('Android $kind 仅单击唤起输入法，场景为$action', ({ kind, action }) => {
  vi.useFakeTimers();
  platform.TARGET_PLATFORM = 'android';
  const input = kind === 'input' || kind === 'textarea' ? document.createElement(kind) : editorRoot(kind);
  const first = document.createElement('span');
  const second = document.createElement('span');
  if (input.isContentEditable) input.append(first, second);
  let target = input.isContentEditable ? first : input;
  const next = document.createElement('button');
  document.body.append(input, next);
  const touch = (type: string, x = 10) => {
    const touches = type === 'touchend' ? [] : [{ clientX: x, clientY: 12 }];
    target.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { touches }));
  };
  press(target);
  touch('touchstart');
  input.focus();
  expect(input.getAttribute('inputmode')).toBe('none');
  if (action === '长按') vi.advanceTimersByTime(400);
  if (action === '移动') touch('touchmove', 60);
  touch(action === '取消' ? 'touchcancel' : 'touchend');
  vi.advanceTimersByTime(100);
  expect(showEditorKeyboard).not.toHaveBeenCalled();
  if (action === '双击') {
    if (input.isContentEditable) target = second;
    press(target);
    touch('touchstart');
    touch('touchend');
  }
  if (action === '改点导航') press(next);
  vi.advanceTimersByTime(350);
  expect(showEditorKeyboard).toHaveBeenCalledTimes(action === '单击' ? 1 : 0);
  expect(input.getAttribute('inputmode')).toBe(action === '单击' ? null : 'none');
});
