import { TARGET_PLATFORM } from '../core/platform';
import { showEditorKeyboard } from '../core/ipc/commands';
import {
  DOUBLE_TAP_MS, HOLD_MS, TOUCH_SLOP,
  isEditingTap, isKeyboardTarget, protectMenuKeyboard, releaseMenuKeyboard,
} from '../core/editor/touchKeyboard';

// 移动端保留原有焦点限制，防止剪贴板代理、后台文档等抢焦点。
// 获取焦点和唤起输入法分别判断：查找、重命名可自动定位并全选，只有直接点按输入区才允许弹键盘。
const TAP_WINDOW_MS = 1200;
const REFOCUS_WINDOW_MS = 1500;

// 聚焦范围：点按发生在范围内即视为该范围内的编辑意图
const FOCUS_SCOPE_SELECTOR = '[data-nb-focus-scope], .ProseMirror, .cm-editor, .excalidraw';
// 允许程序化定位焦点的区域，不代表用户已点按输入框。
const ALLOW_SELECTOR = '[data-nb-allow-autofocus], [role="dialog"], [role="search"], .nb-m-dialog';
let lastTapTarget: Element | null = null;
let lastTapAt = 0;
let lastBlurTarget: Element | null = null;
let lastBlurAt = 0;
let installed = false;
let touchInteraction = false;
// 原生表单没有编辑器的选区手势处理器，同一时间只跟踪一个输入框。
let pendingField: HTMLElement | null = null;
let fieldGesture: AbortController | undefined;

/** 判断一次程序化聚焦是否放行 */
function shouldAllowFocus(element: HTMLElement): boolean {
  if (!isKeyboardTarget(element)) return true;
  if (element.closest(ALLOW_SELECTOR)) return true;
  const now = Date.now();
  // 已经处于聚焦状态（例如键盘已打开时的再次聚焦）不改变现状
  if (document.activeElement === element) return true;
  if (lastBlurTarget && now - lastBlurAt < REFOCUS_WINDOW_MS) {
    const scope = element.closest(FOCUS_SCOPE_SELECTOR) ?? element;
    if (scope === lastBlurTarget || scope.contains(lastBlurTarget)) return true;
  }
  if (lastTapTarget && now - lastTapAt < TAP_WINDOW_MS) {
    const scope = element.closest(FOCUS_SCOPE_SELECTOR) ?? element;
    if (scope.contains(lastTapTarget)) return true;
  }
  return false;
}

/** 点击正文之外的任意位置都终止上一次输入意图，覆盖浮层、导航及异步命令。 */
function recordTap(event: PointerEvent | TouchEvent) {
  // pointerdown 先于 touchstart，同一输入框的第二次按下要先保留双击判定。
  const repeated = pendingField !== null && pendingField === event.target;
  if (!repeated || !('pointerType' in event)) fieldGesture?.abort();
  touchInteraction = !('pointerType' in event) || event.pointerType === 'touch' || event.pointerType === 'pen';
  lastTapTarget = event.target instanceof Element ? event.target : null;
  lastTapAt = Date.now();
  if (!touchInteraction || !lastTapTarget || lastTapTarget.closest('.nb-selection-handle')) return;
  const active = document.activeElement;
  if (active instanceof HTMLElement && isKeyboardTarget(active) && !isEditingTap(active, lastTapTarget)) {
    protectMenuKeyboard(active);
  }
  // 部分 WebView 只有 touchstart，且点按时焦点可能仍在另一个控件上。
  const field = lastTapTarget.closest<HTMLElement>('input, textarea, [contenteditable]');
  if (!field || !isEditingTap(field, lastTapTarget)) return;
  releaseMenuKeyboard(field);
  if (TARGET_PLATFORM === 'android' && 'touches' in event &&
      (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && isKeyboardTarget(field)) {
    deferFieldTap(field, event, repeated);
  }
}

/** 在 focus 前处理脚本聚焦，捕获阶段再覆盖 select()、原生 autofocus 等路径。 */
function guardKeyboard(element: HTMLElement) {
  if (!touchInteraction || !isKeyboardTarget(element)) return;
  if (Date.now() - lastTapAt < TAP_WINDOW_MS && isEditingTap(element, lastTapTarget)) return;
  protectMenuKeyboard(element);
}

/** Android 普通输入框保留原生光标和选词，确认单击后才通过宿主打开键盘。 */
function deferFieldTap(field: HTMLElement, event: TouchEvent, repeated: boolean) {
  if (!protectMenuKeyboard(field) || repeated || event.touches.length !== 1) return;
  const start = event.touches[0];
  const started = performance.now();
  const controller = new AbortController();
  fieldGesture = controller;
  const options = { capture: true, passive: true, signal: controller.signal };
  // 输入框被卸载、切换应用或焦点转移后，不得为新的输入目标补弹键盘。
  window.addEventListener('blur', () => controller.abort(), { signal: controller.signal });
  field.addEventListener('blur', () => controller.abort(), options);
  window.addEventListener('touchcancel', () => controller.abort(), options);
  window.addEventListener('touchmove', move => {
    const point = move.touches[0];
    if (!point || Math.hypot(point.clientX - start.clientX, point.clientY - start.clientY) > TOUCH_SLOP) {
      controller.abort();
    }
  }, options);
  window.addEventListener('touchend', end => {
    if (end.touches.length || performance.now() - started >= HOLD_MS) return controller.abort();
    pendingField = field;
    const timer = window.setTimeout(() => {
      controller.abort();
      if (!field.isConnected || document.activeElement !== field || !document.hasFocus() || !isKeyboardTarget(field)) return;
      releaseMenuKeyboard(field);
      if (field.inputMode !== 'none') void showEditorKeyboard().catch(error => console.warn('唤起输入法失败', error));
    }, DOUBLE_TAP_MS);
    controller.signal.addEventListener('abort', () => {
      clearTimeout(timer);
      pendingField = null;
    }, { once: true });
  }, { ...options, once: true });
}

/** 宽屏平板同样监听触摸，只有移动布局接管程序化焦点。 */
export function installMobileFocusGuard(mobile: boolean): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  touchInteraction = mobile;
  window.addEventListener('pointerdown', recordTap, { capture: true, passive: true });
  window.addEventListener('touchstart', recordTap, { capture: true, passive: true });
  window.addEventListener('focus', event => {
    if (event.target instanceof HTMLElement) guardKeyboard(event.target);
  }, true);
  if (!mobile) return;
  window.addEventListener(
    'focusout',
    (event) => {
      if (event.target instanceof HTMLElement && isKeyboardTarget(event.target)) {
        lastBlurTarget = event.target;
        lastBlurAt = Date.now();
      }
    },
    { capture: true },
  );

  const originalFocus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function guardedFocus(this: HTMLElement, options?: FocusOptions) {
    if (!shouldAllowFocus(this)) return;
    guardKeyboard(this);
    originalFocus.call(this, options);
  };
}
