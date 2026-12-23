import { IS_MOBILE_UI, TARGET_PLATFORM } from '../platform';
import { showEditorKeyboard } from '../ipc/commands';
import { caretAt, attachSelectionHandles } from './touchSelection';
import { useCallback, useEffect, useRef, useState, type MouseEvent, type TouchEvent } from 'react';

export interface TextMenuPosition {
  x: number;
  y: number;
  touchHeight?: number;
}

// 手指松开后给原生选区手柄及编辑器同步选区留出时间，连续拖动会重新计时。
const SETTLE_MS = 240;
const HOLD_MS = 350;
// 单击立即定位光标，等第二次点按的窗口结束后才唤起软键盘。
const DOUBLE_TAP_MS = 250;
const DOUBLE_TAP_RADIUS = 32;
// 正文与菜单统一按 CSS 像素区分指尖抖动和滚动手势。
const TOUCH_SLOP = 10;

interface TouchKeyboard {
  show?: () => void;
  hide?: () => void;
  boundingRect?: DOMRect;
}

/** 键盘已打开时保留当前输入状态，Android 宿主会独立上报输入法可见性。 */
function keyboardVisible(keyboard?: TouchKeyboard) {
  return document.documentElement.hasAttribute('data-nb-ime') || (keyboard?.boundingRect?.height ?? 0) > 0;
}

// 格式命令可能在菜单卸载后的动画帧才重新聚焦正文。按编辑器保存恢复动作，
// 连续换色、加粗等操作共用首次点按前的状态，直到用户主动返回正文。
const menuKeyboard = new WeakMap<HTMLElement, () => void>();

export function releaseMenuKeyboard(root: HTMLElement) {
  const restore = menuKeyboard.get(root);
  if (!restore) return;
  menuKeyboard.delete(root);
  root.removeEventListener('pointerdown', resumeEditing, true);
  restore();
}

function resumeEditing(event: Event) {
  releaseMenuKeyboard(event.currentTarget as HTMLElement);
}

/**
 * 菜单点按只执行按钮动作。Android WebView 在触摸结束后还会合成一次鼠标点按，
 * 即便 mousedown 阻止了焦点切换，也可能为仍聚焦的正文重新唤起输入法。
 * React 的 touchstart 是被动监听，单独监听本次可取消的 touchend，保留列表原生滚动。
 */
export function handleTextMenuTouch(event: TouchEvent<HTMLElement>, root: HTMLElement) {
  const button = (event.target as Element).closest('button');
  if (!button || !event.currentTarget.contains(button) || event.touches.length !== 1) return;
  const start = event.touches[0];
  // 选区菜单的删除项固定在底部，实际滚动的是内层操作列表。
  const menu = button.closest('.nb-selection-actions') ?? event.currentTarget;
  const scrollTop = menu.scrollTop;
  const controller = new AbortController();
  const options = { signal: controller.signal, capture: true };
  // 只有有效点按才延续保护。滚动、取消和已经打开的键盘保持原状。
  const keyboard = (navigator as Navigator & { virtualKeyboard?: TouchKeyboard }).virtualKeyboard;
  // 长按已请求收起键盘，即使宿主的可见状态还没更新也应接续这次保护。
  const longPress = root.getAttribute('inputmode') === 'none' && root.getAttribute('virtualkeyboardpolicy') === 'manual';
  const protect = !menuKeyboard.has(root) && (longPress || !keyboardVisible(keyboard));
  let activated = false;
  if (protect) {
    const attr = 'virtualKeyboardPolicy' in root ? 'virtualkeyboardpolicy' : 'inputmode';
    const original = root.getAttribute(attr);
    root.setAttribute(attr, attr === 'inputmode' ? 'none' : 'manual');
    menuKeyboard.set(root, () => {
      if (original === null) root.removeAttribute(attr);
      else root.setAttribute(attr, original);
    });
    root.addEventListener('pointerdown', resumeEditing, true);
    controller.signal.addEventListener('abort', () => {
      if (!activated) releaseMenuKeyboard(root);
    }, { once: true });
  }
  let moved = false;
  // 与正文判定滚动的阈值一致，拖出再移回也不能误执行菜单命令。
  const track = (touch: Touch) => {
    if (Math.hypot(touch.clientX - start.clientX, touch.clientY - start.clientY) > TOUCH_SLOP) moved = true;
  };
  button.addEventListener('touchmove', e => {
    if (e.touches.length !== 1) moved = true;
    else track(e.touches[0]);
  }, { ...options, passive: true });
  button.addEventListener('touchcancel', () => controller.abort(), options);
  button.addEventListener('touchend', e => {
    try {
      if (e.defaultPrevented) return;
      // 不可取消时保留内核原生点击，但仍覆盖稍后执行的格式命令。
      if (e.cancelable) e.preventDefault();
      const end = e.changedTouches[0];
      if (!end || end.identifier !== start.identifier || e.touches.length) return;
      track(end);
      activated = !moved && menu.scrollTop === scrollTop && button.isConnected && !button.disabled;
      if (activated && e.cancelable) button.click();
    } finally {
      controller.abort();
    }
  }, { ...options, passive: false });
}

/** 优先放在选区外侧，跨屏选区退回避开松手点，长菜单在剩余空间内滚动。 */
function touchPosition(root: HTMLElement, x: number, y: number): TextMenuPosition {
  const selection = document.getSelection();
  const rect = selection?.rangeCount && root.contains(selection.anchorNode)
    ? selection.getRangeAt(0).getBoundingClientRect() : null;
  const height = window.visualViewport?.height ?? window.innerHeight;
  const gap = 36;
  let top = rect?.height ? rect.top : y;
  let bottom = rect?.height ? rect.bottom : y;
  if (Math.max(top, height - bottom) < 200) top = bottom = Math.max(0, Math.min(y, height));
  const above = top > height - bottom;
  // 长菜单最多占半屏，给选区上下文和后续拖动留出空间。
  const touchHeight = Math.max(80, Math.min(height / 2, (above ? top - 40 : height - bottom - 8) - gap));
  return { x, y: above ? top - gap - touchHeight : bottom + gap, touchHeight };
}

/** 部分 WebView 拦截原生菜单后不会选词。用实际排版坐标定位，保留已有选区内的长按。 */
function startSelection(root: HTMLElement, x: number, y: number) {
  const selection = document.getSelection();
  const start = caretAt(x, y);
  if (!selection || !start || !root.contains(start.node)) return;
  if (!selection.isCollapsed && root.contains(selection.anchorNode) &&
      selection.getRangeAt(0).isPointInRange(start.node, start.offset)) return start;

  // 先禁用软键盘再同步 DOM 焦点，确保两种编辑器都能接收 selectionchange。
  root.focus({ preventScroll: true });
  const node = start.node;
  const word = document.createRange();
  word.setStart(node, start.offset);
  word.collapse(true);
  if (node.nodeType === Node.TEXT_NODE && typeof Intl.Segmenter === 'function') {
    const text = node.textContent ?? '';
    const part = new Intl.Segmenter(undefined, { granularity: 'word' })
      .segment(text).containing(Math.min(start.offset, text.length - 1));
    if (part?.isWordLike) {
      word.setStart(node, part.index);
      word.setEnd(node, part.index + part.segment.length);
    }
  }
  selection.removeAllRanges();
  selection.addRange(word);
  return start;
}

/** 鼠标右键即时处理。触屏保留系统选词和拖柄，只延迟自绘菜单，不打断原生焦点。 */
export function useTextMenu(enabled: boolean, prepare: (point: TextMenuPosition, target: Element) => void,
  isObject?: (target: Element) => boolean) {
  const [position, setPosition] = useState<TextMenuPosition | null>(null);
  // 部分内核将轻点已选文字合成为鼠标菜单事件，记录最近一次轻点以识别它。
  const lastTap = useRef(-Infinity);
  const tapPoint = useRef<{ root: HTMLElement; x: number; y: number } | null>(null);
  const gesture = useRef<{ cancel: () => void; request: () => void } | null>(null);
  const close = useCallback(() => {
    gesture.current?.cancel();
    setPosition(null);
  }, []);

  useEffect(() => {
    if (!enabled) close();
    return () => gesture.current?.cancel();
  }, [enabled, close]);

  function onTouchStartCapture(event: TouchEvent) {
    const target = event.target as Element;
    if (target.closest('.nb-context-menu, .nb-bubble-menu')) return;
    close();
    const editable = target.closest<HTMLElement>('.ProseMirror, .cm-content');
    if (!enabled || !editable || event.touches.length !== 1 ||
        target.closest('input,textarea,select,button') ||
        (target.closest('[contenteditable="false"]') && !isObject?.(target))) return;

    const root = editable;
    // 部分 WebView 仅派发 touchstart，要先还原策略再识别单击和双击。
    releaseMenuKeyboard(root);
    // 保存固定的节点和偏移，避免编辑器重绘选区时实时 Range 被挪到行首。
    let anchor: ReturnType<typeof caretAt> | undefined;
    const start = event.touches[0];
    let x = start.clientX;
    let y = start.clientY;
    let down = true;
    let requested = false;
    let menuAction = false;
    let draggingHandle = false;
    let hasHandles = false;
    let object = false;
    // 已存在的脚本选区不代表系统刚完成选词，再次长按时也要恢复拖柄。
    const before = document.getSelection();
    const previous = before?.rangeCount && !before.isCollapsed ? before.getRangeAt(0).cloneRange() : null;
    let timer = 0;
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    const original = root.getAttribute('inputmode');
    const policy = root.getAttribute('virtualkeyboardpolicy');
    const keyboard = (navigator as Navigator & { virtualKeyboard?: TouchKeyboard }).virtualKeyboard;
    const android = TARGET_PLATFORM === 'android';
    const visible = keyboardVisible(keyboard);
    const manual = !!keyboard?.show && 'virtualKeyboardPolicy' in root;
    const defer = IS_MOBILE_UI && (manual || android) && !visible && original !== 'none' &&
      policy !== 'manual' && root.isContentEditable && !target.closest('[contenteditable="false"]');
    const prior = tapPoint.current;
    const doubleTap = prior?.root === root && performance.now() - lastTap.current <= DOUBLE_TAP_MS &&
      Math.hypot(x - prior.x, y - prior.y) <= DOUBLE_TAP_RADIUS;
    tapPoint.current = null;
    // 手动策略保留原生点按、双击选词和光标定位。旧版 Android 由原生桥负责单击唤起。
    if (defer) {
      if (manual) root.setAttribute('virtualkeyboardpolicy', 'manual');
      else root.setAttribute('inputmode', 'none');
    }

    function cancel() {
      clearTimeout(timer);
      controller.abort();
      if (requested || defer) {
        // 关闭长按菜单时把手势开始前的策略交给菜单保护，不能先还原再禁用。
        const restore = () => {
          if (original === null) root.removeAttribute('inputmode');
          else root.setAttribute('inputmode', original);
          if (policy === null) root.removeAttribute('virtualkeyboardpolicy');
          else root.setAttribute('virtualkeyboardpolicy', policy);
        };
        if (menuKeyboard.has(root)) menuKeyboard.set(root, restore);
        else restore();
      }
      gesture.current = null;
    }

    function settle() {
      if (down || draggingHandle || !requested) return;
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!root.isConnected) return close();
        const point = touchPosition(root, x, y);
        prepare(point, target);
        setPosition(point);
      }, SETTLE_MS);
    }

    // 长按沿用原先的收键盘逻辑，普通点按不主动关闭已有键盘。
    function request() {
      if (!requested) {
        requested = true;
        object = !!isObject?.(target);
        // 已在输入时先收起键盘。hide 要求手动策略，提前设置 none 会让请求失效。
        root.setAttribute('virtualkeyboardpolicy', 'manual');
        if (document.activeElement === root && original !== 'none') {
          keyboard?.hide?.();
        }
        // 尚未聚焦时直接禁止唤起，兼容没有 VirtualKeyboard API 的 WebView。
        root.setAttribute('inputmode', 'none');
      }
      settle();
    }

    // 双击时 WebView 也可能发送 contextmenu，只有仍在按住的长按可以主动收键盘。
    gesture.current = { cancel, request: () => { if (down && !doubleTap) request(); } };
    timer = window.setTimeout(request, HOLD_MS);
    document.addEventListener('touchmove', (e) => {
      if (!down) return;
      x = e.touches[0].clientX;
      y = e.touches[0].clientY;
      // 长按成立前的明显位移是滚动，不应在松手后弹菜单。
      if (!requested) {
        if (Math.hypot(x - start.clientX, y - start.clientY) > TOUCH_SLOP) cancel();
        return;
      }
      // 忽略指尖抖动，实际拖选时才接管手势。原子对象只由编辑器选中。
      if (object || (!anchor && Math.hypot(x - start.clientX, y - start.clientY) < 6)) return;
      anchor ??= startSelection(root, start.clientX, start.clientY);
      if (!anchor) return;
      if (e.cancelable) e.preventDefault();
      // 代码高亮重建文字节点后按初始触点重新定位。
      if (!root.contains(anchor.node) || (anchor.node instanceof Text && anchor.offset > anchor.node.length)) {
        anchor = caretAt(start.clientX, start.clientY);
      }
      const end = caretAt(x, y);
      if (anchor && root.contains(anchor.node) && end && root.contains(end.node)) {
        document.getSelection()?.setBaseAndExtent(anchor.node, anchor.offset, end.node, end.offset);
      }
    }, { ...options, passive: false });
    document.addEventListener('touchend', (e) => {
      down = false;
      if (!requested) {
        lastTap.current = performance.now();
        if (!doubleTap) tapPoint.current = { root, x, y };
        if (!defer) return cancel();
        // 手指离开后才会发生合成 click，双击期间继续保持策略，不能在 touchend 就还原。
        clearTimeout(timer);
        timer = window.setTimeout(() => {
          const show = !doubleTap && root.isConnected && document.activeElement === root &&
            document.getSelection()?.isCollapsed;
          if (show && manual) keyboard?.show?.();
          cancel();
          if (show && !manual) void showEditorKeyboard().catch(error => console.warn('唤起输入法失败', error));
        }, DOUBLE_TAP_MS);
        return;
      }
      // 原生长按已有选区时不改写它，保留系统手柄。没有选词或主动拖选时补齐两端。
      const selection = document.getSelection();
      const point = caretAt(start.clientX, start.clientY);
      const range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : null;
      const unchanged = range && previous && range.startContainer === previous.startContainer &&
        range.startOffset === previous.startOffset && range.endContainer === previous.endContainer &&
        range.endOffset === previous.endOffset;
      const native = !anchor && !unchanged && range && point && root.contains(range.commonAncestorContainer) &&
        range.isPointInRange(point.node, point.offset);
      if (!native && e.cancelable) e.preventDefault();
      if (!object && !native) {
        if (!anchor || selection?.isCollapsed) startSelection(root, start.clientX, start.clientY);
        hasHandles = true;
        attachSelectionHandles(root, controller.signal, (dragging, left, top) => {
          draggingHandle = dragging;
          menuAction = false;
          clearTimeout(timer);
          setPosition(null);
          x = left;
          y = top;
          if (!dragging) settle();
        });
      }
      settle();
    }, { ...options, passive: false, once: true });
    // 菜单内的滚动也会产生 touchcancel，只取消尚未结束的正文手势。
    document.addEventListener('touchcancel', () => { if (down) close(); }, options);
    // 只监听窗口失焦。捕获元素 blur 会在焦点从工具栏转入正文时提前取消长按。
    window.addEventListener('blur', close, { signal: controller.signal });
    document.addEventListener('pointerdown', (e) => {
      // 拖动手柄期间沿用这一轮长按的焦点和软键盘策略。
      if (hasHandles && (e.target as Element).closest('.nb-selection-handle')) return;
      // 菜单内扩选产生的 selectionchange 不应重开菜单或改变位置。
      if ((e.target as Element).closest('.nb-context-menu')) {
        menuAction = true;
        return;
      }
      close();
    }, options);
    document.addEventListener('selectionchange', () => {
      if (!requested || down || draggingHandle || menuAction) return;
      const selection = document.getSelection();
      if (!root.contains(selection?.anchorNode ?? null)) return close();
      setPosition(null);
      settle();
    }, options);
  }

  function onContextMenu(event: MouseEvent) {
    if (!enabled || (event.target as Element).closest('input,textarea,select,.nb-context-menu')) return;
    event.preventDefault();
    event.stopPropagation();
    if (gesture.current) {
      gesture.current.request();
      return;
    }
    // Android 轻点已有选区也可能补发 contextmenu，不能按鼠标右键重新聚焦。
    if ((event.nativeEvent as PointerEvent).pointerType === 'touch' ||
        (event.button !== 2 && performance.now() - lastTap.current < SETTLE_MS)) return;
    const point = { x: event.clientX, y: event.clientY };
    prepare(point, event.target as Element);
    setPosition(point);
  }

  return { position, close, handlers: { onContextMenu, onTouchStartCapture } };
}
