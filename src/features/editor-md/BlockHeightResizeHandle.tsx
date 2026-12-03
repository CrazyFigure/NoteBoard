// Markdown 块级节点底部高度调整手柄与原子块控件事件隔离工具
// 供 Mermaid / PlantUML / Infographic / 代码块 / HTML 块共用，支持拖动调高、双击恢复自适应高度，
// 并阻止 ProseMirror 拦截块内输入框、按钮子元素与调高手柄的交互事件。

import React, { useCallback, useRef, useState } from 'react';
import { Tooltip } from '../../components/Tooltip';
import { IS_MOBILE_UI } from '../../core/platform';

/** 高度调整手柄 DOM 标记属性，供 ProseMirror / 拖选 / 拖拽把手插件统一识别放行 */
export const BLOCK_RESIZE_HANDLE_ATTR = 'data-nb-block-resize-handle';

const DEFAULT_MIN_HEIGHT = 120;
const DEFAULT_MAX_HEIGHT = 1600;

/** 钳制高度值到合法整数像素范围 */
function clampBlockHeight(height: number, minHeight: number, maxHeight: number): number {
  return Math.max(minHeight, Math.min(maxHeight, Math.round(height)));
}

export interface SyncedBlockHeightOptions {
  minHeight: number;
  maxHeight: number;
  defaultEditMinHeight: number;
}

/**
 * 块级节点编辑态与预览态高度同步 Hook：
 * - 用户通过手柄调整的高度在预览与编辑之间双向共享；
 * - 未手动调高时，进入编辑态按当前预览实测高度承接（不低于编辑框默认最小高度），避免高度跳变；
 * - 双击手柄复位时同时清空手动高度与临时承接高度，恢复默认自适应。
 */
export function useSyncedBlockHeight({
  minHeight,
  maxHeight,
  defaultEditMinHeight,
}: SyncedBlockHeightOptions) {
  const [customHeight, setCustomHeight] = useState<number | null>(null);
  const [editFallbackHeight, setEditFallbackHeight] = useState<number | null>(null);

  const handleHeightChange = useCallback((next: number | null) => {
    setCustomHeight(next);
    if (next === null) {
      setEditFallbackHeight(null);
    }
  }, []);

  const syncHeightBeforeEdit = useCallback(
    (previewEl: HTMLElement | null) => {
      if (customHeight !== null) return;
      const measured = previewEl?.getBoundingClientRect().height ?? 0;
      if (measured > 0) {
        setEditFallbackHeight(clampBlockHeight(Math.max(defaultEditMinHeight, measured), minHeight, maxHeight));
      } else {
        setEditFallbackHeight(null);
      }
    },
    [customHeight, defaultEditMinHeight, minHeight, maxHeight],
  );

  return {
    customHeight,
    editHeight: customHeight ?? editFallbackHeight ?? undefined,
    editMinHeight: customHeight !== null ? minHeight : defaultEditMinHeight,
    textareaResize: (IS_MOBILE_UI ? 'vertical' : 'none') as 'vertical' | 'none',
    handleHeightChange,
    syncHeightBeforeEdit,
  };
}

/**
 * 原子块（Mermaid / PlantUML / Infographic / Math / RawHtml）的 ProseMirror stopEvent 守卫：
 * - 命中调高手柄时直接放行给手柄自行处理；
 * - 命中 input / textarea / select / button（含按钮内部 svg/span 子元素）且非拖放事件时放行，
 *   避免 ProseMirror 将点击/拖选误判为节点选中。
 */
export function stopAtomBlockControlEvent({ event }: { event: Event }): boolean {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return false;
  if (target.closest(`[${BLOCK_RESIZE_HANDLE_ATTR}]`)) return true;
  const isDragOrDrop = event.type.startsWith('drag') || event.type === 'drop';
  if (!isDragOrDrop && target.closest('input, textarea, select, button')) {
    return true;
  }
  return false;
}

export interface BlockHeightResizeHandleProps {
  /** 被调整高度的内容容器引用（初次拖动从空高度起手时读取其当前渲染高度） */
  targetRef: React.RefObject<HTMLElement | null>;
  /** 当前手动高度（null 表示自适应高度） */
  height: number | null;
  /** 高度变化回调；传入 null 表示恢复自适应默认高度 */
  onHeightChange: (next: number | null) => void;
  minHeight?: number;
  maxHeight?: number;
  label?: string;
  /** 覆盖在底部边缘的浮层样式（如 HTML 块无需常驻额外底条） */
  overlay?: boolean;
  disabled?: boolean;
}

/** 块级内容底部高度拖拽调整手柄 */
export function BlockHeightResizeHandle({
  targetRef,
  height,
  onHeightChange,
  minHeight = DEFAULT_MIN_HEIGHT,
  maxHeight = DEFAULT_MAX_HEIGHT,
  label = '调整高度',
  overlay = false,
  disabled = false,
}: BlockHeightResizeHandleProps) {
  const [isDragging, setIsDragging] = useState(false);
  const sessionRef = useRef<{
    pointerId: number;
    startY: number;
    startHeight: number;
  } | null>(null);

  // 移动端无鼠标拖拽交互；只读等禁用场景也不渲染调高手柄
  if (IS_MOBILE_UI || disabled) return null;

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // jsdom 等无指针捕获实现时安全跳过
    }
    const measured = targetRef.current?.getBoundingClientRect().height ?? minHeight;
    const startHeight = clampBlockHeight(height ?? (measured > 0 ? measured : minHeight), minHeight, maxHeight);
    sessionRef.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      startHeight,
    };
    setIsDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const session = sessionRef.current;
    if (!session || session.pointerId !== e.pointerId) return;
    e.stopPropagation();
    onHeightChange(clampBlockHeight(session.startHeight + (e.clientY - session.startY), minHeight, maxHeight));
  };

  const endResize = (e: React.PointerEvent<HTMLDivElement>) => {
    const session = sessionRef.current;
    if (!session || session.pointerId !== e.pointerId) return;
    e.stopPropagation();
    sessionRef.current = null;
    setIsDragging(false);
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    onHeightChange(null);
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <Tooltip content="拖动调整高度，双击恢复默认" side="bottom" sideOffset={4} followCursor disabled={isDragging}>
      <div
        contentEditable={false}
        role="separator"
        aria-orientation="horizontal"
        aria-label={label}
        data-nb-block-resize-handle=""
        data-dragging={isDragging}
        data-resized={height !== null ? 'true' : undefined}
        className={overlay ? 'nb-block-resize-handle is-overlay' : 'nb-block-resize-handle'}
        onMouseDown={handleMouseDown}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endResize}
        onPointerCancel={endResize}
        onDoubleClick={handleDoubleClick}
      />
    </Tooltip>
  );
}
