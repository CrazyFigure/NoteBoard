/** 优先使用标准坐标接口，旧版 WebView 通过 Range 获取同一位置。 */
export function caretAt(x: number, y: number) {
  const point = document.caretPositionFromPoint?.(x, y);
  if (point) return { node: point.offsetNode, offset: point.offset };
  const range = document.caretRangeFromPoint?.(x, y);
  return range && { node: range.startContainer, offset: range.startOffset };
}

/** 仅为脚本创建的文本选区补手柄。挂在正文之外，避免混入编辑器文档或历史记录。 */
export function attachSelectionHandles(root: HTMLElement, signal: AbortSignal,
  onDrag: (dragging: boolean, x: number, y: number) => void) {
  const handles = ['start', 'end'].map(side => {
    const el = document.createElement('div');
    el.className = 'nb-selection-handle';
    el.dataset.side = side;
    el.setAttribute('aria-hidden', 'true');
    document.body.append(el);
    return el;
  });
  let frame = 0;
  let dragging = false;

  function currentRange() {
    const selection = document.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed || !root.contains(selection.anchorNode) ||
        !root.contains(selection.focusNode)) return null;
    return selection.getRangeAt(0);
  }

  // 分别折叠到实际端点，跨行时不能用整段的外接矩形推算位置。
  function paint() {
    frame = 0;
    const range = currentRange();
    const viewport = root.closest('.cm-scroller, .nb-md-visual-scroller')?.getBoundingClientRect();
    handles.forEach((el, index) => {
      const edge = range?.cloneRange();
      edge?.collapse(index === 0);
      const rect = edge?.getBoundingClientRect();
      el.hidden = !rect?.height || !!viewport && (rect.bottom < viewport.top || rect.bottom > viewport.bottom);
      if (el.hidden || !rect) return;
      el.style.left = rect.left + 'px';
      el.style.top = rect.bottom + 'px';
    });
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(paint);
  }

  handles.forEach((el, index) => {
    el.addEventListener('pointerdown', event => {
      const range = currentRange();
      if (!range || dragging || !event.isPrimary) return;
      event.preventDefault();
      el.setPointerCapture(event.pointerId);
      dragging = true;
      // 记录手指相对文字的偏移，按下水滴不会把选区跳到下一行。
      const edge = range.cloneRange();
      edge.collapse(index === 0);
      const rect = edge.getBoundingClientRect();
      const dx = rect.left - event.clientX;
      const dy = rect.top + rect.height / 2 - event.clientY;
      const fixed = range.cloneRange();
      fixed.collapse(index !== 0);
      onDrag(true, rect.left, rect.top);
      const move = (e: PointerEvent) => {
        if (e.pointerId !== event.pointerId) return;
        const next = caretAt(e.clientX + dx, e.clientY + dy);
        if (!next || !root.contains(next.node) || !root.contains(fixed.startContainer)) return;
        // 防止收缩成单光标而丢掉拖动目标，允许越过固定端反向扩选。
        if (fixed.isPointInRange(next.node, next.offset)) return;
        document.getSelection()?.setBaseAndExtent(fixed.startContainer, fixed.startOffset, next.node, next.offset);
      };
      const finish = (e: PointerEvent) => {
        if (e.pointerId !== event.pointerId) return;
        dragging = false;
        el.removeEventListener('pointermove', move);
        el.removeEventListener('lostpointercapture', finish);
        onDrag(false, e.clientX + dx, e.clientY + dy);
      };
      el.addEventListener('pointermove', move, { signal });
      el.addEventListener('lostpointercapture', finish, { signal });
    }, { signal });
    el.addEventListener('contextmenu', e => e.preventDefault(), { signal });
  });

  document.addEventListener('selectionchange', schedule, { signal });
  document.addEventListener('scroll', schedule, { capture: true, signal });
  window.addEventListener('resize', schedule, { signal });
  signal.addEventListener('abort', () => {
    cancelAnimationFrame(frame);
    handles.forEach(el => el.remove());
  }, { once: true });
  paint();
}
