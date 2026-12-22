import { HIDE_SHORTCUTS } from '../core/platform';
// NoteBoard 统一 Tooltip 悬浮提示组件
// 基于 @radix-ui/react-tooltip 封装，自适应晨光/琥珀/墨夜主题，支持自定义延迟与微动效
// 详见 docs/07-UI布局与交互规范.md

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as RadixTooltip from '@radix-ui/react-tooltip';
import { formatShortcut } from '../core/shortcuts';

export interface TooltipProps {
  /** 提示文本或节点 */
  content: React.ReactNode;
  /** 可选：快捷键文本（按 Windows 书写，Mac 上自动显示为 Cmd / Option），以微型按键徽标形式在右侧展示 */
  shortcut?: string;
  /** 触发元素 */
  children: React.ReactNode;
  /** 弹出方向，默认 'bottom' */
  side?: 'top' | 'right' | 'bottom' | 'left';
  /** 对齐方式，默认 'center' */
  align?: 'start' | 'center' | 'end';
  /** 与触发源的间距，默认 6px */
  sideOffset?: number;
  /** 是否将属性直接合并至子节点（默认 true） */
  asChild?: boolean;
  /** 是否禁用 Tooltip */
  disabled?: boolean;
  /** 显式指定延迟时间（毫秒），默认 100ms */
  delayDuration?: number;
  /**
   * 跟随鼠标指针显示
   * 适合「触发元素本身很宽 / 很高」的场景（如甘特图条形可能横跨上千像素）：
   * 锚定元素中心的提示会离指针非常远。该模式不包裹子元素、只克隆并追加事件，
   * 因此不会因为 disabled 切换而重建 DOM —— 这点很关键，否则会打断双击等连续手势。
   */
  followCursor?: boolean;
}

/**
 * Tooltip 根 Provider，提供统一的延迟配置（100ms）与邻近快速触发体验
 */
export function TooltipProvider({
  children,
  delayDuration = 100,
  skipDelayDuration = 300,
}: {
  children: React.ReactNode;
  delayDuration?: number;
  skipDelayDuration?: number;
}) {
  return (
    <RadixTooltip.Provider
      delayDuration={delayDuration}
      skipDelayDuration={skipDelayDuration}
      disableHoverableContent
    >
      {children}
    </RadixTooltip.Provider>
  );
}

/**
 * 鼠标跟随提示
 * 仅克隆子元素并追加指针事件，不额外包裹节点 —— 触发元素的 DOM 保持稳定，
 * 双击、拖拽等需要「同一元素连续事件」的手势不会被重建打断。
 */
function FollowCursorTooltip({
  content,
  shortcut,
  children,
  delayDuration,
  disabled,
}: {
  content: React.ReactNode;
  shortcut?: string;
  children: React.ReactNode;
  delayDuration: number;
  disabled: boolean;
}) {
  // 显隐才交给 React；高频指针坐标留在 ref，避免提示出现后每次移动都重绘触发元素。
  const [visible, setVisible] = useState(false);
  const pointRef = useRef({ x: 0, y: 0 });
  const positionRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  /** 每个显示帧只移动一次提示图层；沿用原有横向夹紧与向上偏移规则。 */
  const syncPosition = useCallback(() => {
    frameRef.current = null;
    const point = pointRef.current;
    const x = Math.min(Math.max(point.x, 90), window.innerWidth - 90);
    if (positionRef.current) positionRef.current.style.transform = `translate3d(${x}px, ${point.y - 14}px, 0) translate(-50%, -100%)`;
  }, []);

  /** 取消尚未绘制的坐标，防止鼠标离开、禁用或卸载后再次移动已隐藏的提示。 */
  const cancelFrame = useCallback(() => {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
  }, []);

  useEffect(() => () => { clearTimer(); cancelFrame(); }, [clearTimer, cancelFrame]);

  useEffect(() => {
    if (disabled) {
      clearTimer();
      cancelFrame();
      setVisible(false);
    }
  }, [disabled, clearTimer, cancelFrame]);

  // 泛型参数用于确保 cloneElement 时追加的事件属性类型合法
  const child = React.isValidElement<Record<string, unknown>>(children) ? children : null;
  const originalProps = (child?.props ?? {}) as {
    onMouseEnter?: (e: React.MouseEvent) => void;
    onMouseMove?: (e: React.MouseEvent) => void;
    onMouseLeave?: (e: React.MouseEvent) => void;
  };

  const handleMouseEnter = (e: React.MouseEvent) => {
    originalProps.onMouseEnter?.(e);
    if (disabled) return;
    clearTimer();
    pointRef.current = { x: e.clientX, y: e.clientY };
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setVisible(true);
    }, delayDuration);
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    originalProps.onMouseMove?.(e);
    // 尚未显示也记录最新坐标，但不重置 100ms 延迟；显示后按帧合并移动，不更新组件状态。
    pointRef.current = { x: e.clientX, y: e.clientY };
    if (!disabled && positionRef.current && frameRef.current === null) frameRef.current = requestAnimationFrame(syncPosition);
  };

  const handleMouseLeave = (e: React.MouseEvent) => {
    originalProps.onMouseLeave?.(e);
    clearTimer();
    cancelFrame();
    setVisible(false);
  };

  if (!child) return <>{children}</>;

  const hasContent = Boolean(content) || Boolean(shortcut);
  const point = pointRef.current;
  const clampedX = Math.min(Math.max(point.x, 90), window.innerWidth - 90);

  return (
    <>
      {React.cloneElement(child, {
        onMouseEnter: handleMouseEnter,
        onMouseMove: handleMouseMove,
        onMouseLeave: handleMouseLeave,
      })}
      {visible &&
        hasContent &&
        createPortal(
          // 外层负责定位，内层承载动画：动画 keyframes 会覆盖 transform，写在同一个节点上会让定位失效
          <div
            ref={positionRef}
            style={{
              position: 'fixed',
              left: 0,
              top: 0,
              transform: `translate3d(${clampedX}px, ${point.y - 14}px, 0) translate(-50%, -100%)`,
              zIndex: 1000001,
              pointerEvents: 'none',
            }}
          >
            <div
              className="nb-tooltip-content"
              style={{
                position: 'relative',
                animation: 'nb-tooltip-slide-down-and-fade 120ms cubic-bezier(0.16, 1, 0.3, 1)',
              }}
            >
              {typeof content === 'string' ? <span>{content}</span> : content}
              {shortcut && <kbd className="nb-tooltip-kbd">{formatShortcut(shortcut)}</kbd>}
              <span
                style={{
                  position: 'absolute',
                  bottom: -3.5,
                  left: '50%',
                  width: 6,
                  height: 6,
                  transform: 'translateX(-50%) rotate(45deg)',
                  background: 'var(--editor-surface)',
                  borderRight: '1px solid var(--editor-border)',
                  borderBottom: '1px solid var(--editor-border)',
                }}
              />
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

/**
 * 通用 Tooltip 组件
 */
export function Tooltip({
  content,
  shortcut,
  children,
  side = 'bottom',
  align = 'center',
  sideOffset = 6,
  asChild = true,
  disabled = false,
  delayDuration = 100,
  followCursor = false,
}: TooltipProps) {
  // 同时处理跟随指针提示，避免留下空键帽。
  if (HIDE_SHORTCUTS) {
    shortcut = undefined;
    if (typeof content === 'string') content = formatShortcut(content);
  }
  // 跟随指针模式必须始终使用同一组件形态，否则 disabled 切换会重建子元素 DOM
  if (followCursor) {
    return (
      <FollowCursorTooltip
        content={content}
        shortcut={shortcut}
        delayDuration={delayDuration}
        disabled={disabled}
      >
        {children}
      </FollowCursorTooltip>
    );
  }

  // 无内容或显式禁用时，直接返回子节点
  if (disabled || (!content && !shortcut)) {
    return <>{children}</>;
  }

  return (
    <RadixTooltip.Root delayDuration={delayDuration}>
      <RadixTooltip.Trigger asChild={asChild}>
        {children}
      </RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content
          side={side}
          align={align}
          sideOffset={sideOffset}
          className="nb-tooltip-content"
        >
          {typeof content === 'string' ? <span>{content}</span> : content}
          {shortcut && (
            <kbd className="nb-tooltip-kbd">
              {formatShortcut(shortcut)}
            </kbd>
          )}
          <RadixTooltip.Arrow className="nb-tooltip-arrow" width={8} height={4} />
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  );
}
