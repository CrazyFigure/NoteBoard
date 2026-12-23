// NoteBoard MarkdownModeToggle
// Markdown 编辑器左下角模式切换悬浮胶囊：可视化 / 源码模式
// 交互规范：与左右把手 (RailToggle) 一致，默认隐藏 (opacity: 0)，鼠标靠近左下角热区 (0.75) 与悬停 (1) 时平滑显现

import { useEffect, useRef, useState } from 'react';
import { Eye, Code } from 'lucide-react';
import { Tooltip } from '../../components/Tooltip';

interface MarkdownModeToggleProps {
  viewMode: 'visual' | 'source';
  onToggle: (mode?: 'visual' | 'source') => void;
}

/** 仅测量命中位置前后各一个字符，避免大段落、全文选区产生大量布局矩形。 */
function textNearPoint(root: HTMLElement, x: number, y: number, area: DOMRect): boolean {
  // WebKit 旧版本只提供 caretRangeFromPoint。
  const caret = document.caretPositionFromPoint?.(x, y);
  const fallback = caret ? null : document.caretRangeFromPoint?.(x, y);
  const node = caret?.offsetNode ?? fallback?.startContainer;
  const offset = caret?.offset ?? fallback?.startOffset ?? 0;
  if (!(node instanceof Text) || !root.contains(node)) return false;
  const range = document.createRange();
  range.setStart(node, Math.max(0, offset - 1));
  range.setEnd(node, Math.min(node.length, offset + 1));
  return Array.from(range.getClientRects()).some((r) => intersects(r, area));
}

/** 预留淡入缩放和位移的空间，避免紧邻文字的按钮闪现。 */
function intersects(a: DOMRect, b: DOMRect) {
  return a.right >= b.left - 5 && a.left <= b.right + 5 && a.bottom >= b.top - 7 && a.top <= b.bottom + 2;
}

/** 在胶囊覆盖的可见区域抽样，与文档长度无关。空行也要避开正在编辑的插入光标。 */
function overlapsContent(root: HTMLElement, rect: DOMRect) {
  const selection = window.getSelection();
  if (selection?.isCollapsed && selection.rangeCount && root.contains(selection.anchorNode)
    && intersects(selection.getRangeAt(0).getBoundingClientRect(), rect)) return true;

  for (const y of [rect.top - 3, rect.top + rect.height / 2, rect.bottom]) {
    for (const x of [rect.left + 8, rect.left + rect.width / 2, rect.right - 8]) {
      if (textNearPoint(root, x, y, rect)) return true;
    }
  }
  return false;
}

export function MarkdownModeToggle({ viewMode, onToggle }: MarkdownModeToggleProps) {
  // 鼠标位于左下角热区且没有触发避让
  const [inHotZone, setInHotZone] = useState(false);
  // 是否直接悬停在胶囊按钮本体上
  const [isHovered, setIsHovered] = useState(false);
  // 是否获得键盘焦点
  const [isFocused, setIsFocused] = useState(false);
  const capsuleRef = useRef<HTMLDivElement>(null);

  // 只监听当前编辑区。滚动、输入、拖选后撤销唤出，等待鼠标再次主动靠近。
  useEffect(() => {
    const capsule = capsuleRef.current;
    const root = capsule?.parentElement;
    if (!root || !capsule) return;
    let frame = 0;
    let forced = false;
    let shown = false;
    // 按钮按下后，轻微位移和编辑器失焦引起的选区变化都不能在 click 前隐藏目标。
    let pressing: number | null = null;
    const hide = () => {
      if (pressing !== null) return;
      cancelAnimationFrame(frame);
      frame = 0;
      forced = false;
      if (!shown) return;
      shown = false;
      setInHotZone(false);
      setIsHovered(false);
    };

    // 每帧最多测量一次。底部 10px 是主动唤出入口，向上移到按钮时保持可点击。
    const move = (event: PointerEvent) => {
      if (pressing !== null) return;
      if (event.pointerType === 'touch' || event.buttons) return hide();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = 0;
        const box = root.getBoundingClientRect();
        const x = event.clientX - box.left;
        const bottom = box.bottom - event.clientY;
        if (x < 0 || x > 200 || bottom < 0 || bottom > 120) return hide();
        const rect = capsule.getBoundingClientRect();
        forced = bottom <= 10 || (forced && event.clientY >= rect.top - 4 && event.clientX <= rect.right + 6);
        if (!forced && !capsule.contains(event.target as Node)) {
          // 首次显示前检查按钮下方；显示后按钮本身会参与命中测试，仅检查指针附近。
          const pointer = new DOMRect(event.clientX - 5, event.clientY - 5, 10, 10);
          if (textNearPoint(root, event.clientX, event.clientY, pointer)) return hide();
          if (!shown && overlapsContent(root, rect)) return hide();
        }
        if (shown) return;
        shown = true;
        setInHotZone(true);
      });
    };
    const down = (event: PointerEvent) => {
      if (!capsule.contains(event.target as Node)) hide();
      else if (event.button === 0 && pressing === null) {
        cancelAnimationFrame(frame);
        frame = 0;
        pressing = event.pointerId;
      }
    };
    // 保留原生 click 的松手判定，移出松手或系统取消时恢复避让，不强制切换。
    const release = (event: PointerEvent) => {
      if (event.pointerId !== pressing) return;
      pressing = null;
      if (event.type === 'pointercancel' || !(event.target instanceof Node && capsule.contains(event.target))) hide();
    };
    const reset = () => {
      pressing = null;
      hide();
    };
    root.addEventListener('pointermove', move);
    root.addEventListener('pointerdown', down);
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    window.addEventListener('blur', reset);
    root.addEventListener('pointerleave', hide);
    root.addEventListener('scroll', hide, true);
    root.addEventListener('keydown', hide);
    document.addEventListener('selectionchange', hide);
    window.addEventListener('resize', hide);
    return () => {
      cancelAnimationFrame(frame);
      root.removeEventListener('pointermove', move);
      root.removeEventListener('pointerdown', down);
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', release, true);
      window.removeEventListener('blur', reset);
      root.removeEventListener('pointerleave', hide);
      root.removeEventListener('scroll', hide, true);
      root.removeEventListener('keydown', hide);
      document.removeEventListener('selectionchange', hide);
      window.removeEventListener('resize', hide);
    };
  }, []);

  const isHighlighted = (inHotZone && isHovered) || isFocused;
  const isVisible = isHighlighted || inHotZone;

  // 动态视觉透明度与位移动效（默认 0，靠近热区 0.75，悬停/聚焦 1）
  const opacity = isHighlighted ? 1 : inHotZone ? 0.75 : 0;
  const transform = isHighlighted
    ? 'translateY(0) scale(1)'
    : inHotZone
    ? 'translateY(0) scale(0.98)'
    : 'translateY(6px) scale(0.95)';

  return (
    <>
      {/* 悬浮胶囊组件本体 */}
      <div
        ref={capsuleRef}
        className="nb-md-mode-toggle"
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
        style={{
          position: 'absolute',
          bottom: 14,
          left: 18,
          zIndex: 25,
          display: 'flex',
          alignItems: 'center',
          gap: 2,
          padding: 3,
          borderRadius: 8,
          background: 'var(--editor-surface)',
          border: isHighlighted
            ? '1px solid var(--editor-border-focus)'
            : inHotZone
            ? '1px solid var(--editor-border)'
            : '1px solid transparent',
          boxShadow: isHighlighted
            ? '0 4px 14px rgba(0, 0, 0, 0.14)'
            : inHotZone
            ? '0 2px 8px rgba(0, 0, 0, 0.08)'
            : 'none',
          backdropFilter: 'blur(8px)',
          userSelect: 'none',
          opacity,
          transform,
          pointerEvents: isVisible ? 'auto' : 'none',
          transition:
            'opacity var(--transition-normal), transform var(--transition-fast), background var(--transition-fast), border-color var(--transition-fast), box-shadow var(--transition-fast)',
        }}
      >
        {/* 可视化模式按钮 */}
        <Tooltip content="可视化模式 (所见即所得)" side="top" sideOffset={6} disabled={!isVisible}>
          <button
            type="button"
            onClick={() => {
              if (viewMode !== 'visual') onToggle('visual');
            }}
            onFocus={(event) => setIsFocused(event.currentTarget.matches(':focus-visible'))}
            onBlur={() => setIsFocused(false)}
            aria-label="切换至可视化模式"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              padding: '4px 8px',
              borderRadius: 6,
              border: 'none',
              fontSize: 12,
              fontFamily: 'var(--ui-font-family, inherit)',
              cursor: 'pointer',
              transition: 'all var(--transition-fast)',
              background:
                viewMode === 'visual'
                  ? 'var(--tab-active-bg, var(--editor-bg))'
                  : 'transparent',
              color:
                viewMode === 'visual' ? 'var(--editor-text)' : 'var(--editor-text-muted)',
              fontWeight: viewMode === 'visual' ? 500 : 400,
              boxShadow:
                viewMode === 'visual' ? '0 1px 3px rgba(0, 0, 0, 0.08)' : 'none',
              outline:
                viewMode === 'visual'
                  ? '1px solid var(--editor-border-focus)'
                  : 'none',
            }}
            onMouseEnter={(e) => {
              if (viewMode !== 'visual') {
                e.currentTarget.style.background = 'var(--toolbar-hover)';
                e.currentTarget.style.color = 'var(--editor-text)';
              }
            }}
            onMouseLeave={(e) => {
              if (viewMode !== 'visual') {
                e.currentTarget.style.background = 'transparent';
                e.currentTarget.style.color = 'var(--editor-text-muted)';
              }
              e.currentTarget.style.transform = 'scale(1)';
            }}
            onMouseDown={(e) => {
              e.currentTarget.style.background = 'var(--toolbar-active)';
              e.currentTarget.style.transform = 'scale(0.94)';
            }}
            onMouseUp={(e) => {
              e.currentTarget.style.background =
                viewMode === 'visual'
                  ? 'var(--tab-active-bg, var(--editor-bg))'
                  : 'var(--toolbar-hover)';
              e.currentTarget.style.transform = 'scale(1)';
            }}
          >
            <Eye size={13} style={{ flexShrink: 0 }} />
            <span>可视化</span>
          </button>
        </Tooltip>

        {/* 源码模式按钮 */}
        <Tooltip content="源码模式 (Markdown 原文)" shortcut="Ctrl+/" side="top" sideOffset={6} disabled={!isVisible}>
          <button
            type="button"
            onClick={() => {
              if (viewMode !== 'source') onToggle('source');
            }}
            onFocus={(event) => setIsFocused(event.currentTarget.matches(':focus-visible'))}
            onBlur={() => setIsFocused(false)}
            aria-label="切换至源码模式"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              padding: '4px 8px',
              borderRadius: 6,
              border: 'none',
              fontSize: 12,
              fontFamily: 'var(--ui-font-family, inherit)',
              cursor: 'pointer',
              transition: 'all var(--transition-fast)',
              background:
                viewMode === 'source'
                  ? 'var(--tab-active-bg, var(--editor-bg))'
                  : 'transparent',
              color:
                viewMode === 'source' ? 'var(--editor-text)' : 'var(--editor-text-muted)',
              fontWeight: viewMode === 'source' ? 500 : 400,
              boxShadow:
                viewMode === 'source' ? '0 1px 3px rgba(0, 0, 0, 0.08)' : 'none',
              outline:
                viewMode === 'source'
                  ? '1px solid var(--editor-border-focus)'
                  : 'none',
            }}
            onMouseEnter={(e) => {
              if (viewMode !== 'source') {
                e.currentTarget.style.background = 'var(--toolbar-hover)';
                e.currentTarget.style.color = 'var(--editor-text)';
              }
            }}
            onMouseLeave={(e) => {
              if (viewMode !== 'source') {
                e.currentTarget.style.background = 'transparent';
                e.currentTarget.style.color = 'var(--editor-text-muted)';
              }
              e.currentTarget.style.transform = 'scale(1)';
            }}
            onMouseDown={(e) => {
              e.currentTarget.style.background = 'var(--toolbar-active)';
              e.currentTarget.style.transform = 'scale(0.94)';
            }}
            onMouseUp={(e) => {
              e.currentTarget.style.background =
                viewMode === 'source'
                  ? 'var(--tab-active-bg, var(--editor-bg))'
                  : 'var(--toolbar-hover)';
              e.currentTarget.style.transform = 'scale(1)';
            }}
          >
            <Code size={13} style={{ flexShrink: 0 }} />
            <span>源码</span>
          </button>
        </Tooltip>
      </div>
    </>
  );
}
