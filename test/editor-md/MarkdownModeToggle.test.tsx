// NoteBoard MarkdownModeToggle 单元测试
// 验证 MarkdownModeToggle 悬浮胶囊组件的渲染与交互行为

import { describe, it, expect, vi } from 'vitest';
import { TooltipProvider } from '@/components/Tooltip';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MarkdownModeToggle } from '@/features/editor-md/MarkdownModeToggle';

describe('MarkdownModeToggle 组件测试', () => {
  it('正确渲染为有效的 React 元素', () => {
    const handleToggle = vi.fn();
    const element = React.createElement(MarkdownModeToggle, {
      viewMode: 'visual',
      onToggle: handleToggle,
    });
    expect(React.isValidElement(element)).toBe(true);
  });

  it('支持传入 visual 和 source 两种模式', () => {
    const handleToggle = vi.fn();
    const visualEl = React.createElement(MarkdownModeToggle, {
      viewMode: 'visual',
      onToggle: handleToggle,
    });
    const sourceEl = React.createElement(MarkdownModeToggle, {
      viewMode: 'source',
      onToggle: handleToggle,
    });

    expect(visualEl.props.viewMode).toBe('visual');
    expect(sourceEl.props.viewMode).toBe('source');
  });
});

// 用固定的视口和字符矩形验证命中逻辑，无需在 jsdom 中构造整篇大文档。
describe('悬浮模式按钮避让', () => {
  it.each(['visual', 'source'] as const)('%s 模式避开正文，保留底边入口，拖选和滚动时隐藏', async (viewMode) => {
    vi.useFakeTimers();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      const onToggle = vi.fn();
      await act(async () => root.render(<TooltipProvider><p>正文</p><MarkdownModeToggle viewMode={viewMode} onToggle={onToggle} /></TooltipProvider>));
      const button = host.querySelector<HTMLElement>('.nb-md-mode-toggle')!;
      const text = host.querySelector('p')!.firstChild!;
      host.getBoundingClientRect = () => new DOMRect(0, 0, 500, 400);
      button.getBoundingClientRect = () => new DOMRect(18, 352, 135, 34);
      const hit = vi.fn((): { offsetNode: Node; offset: number } | null => ({ offsetNode: text, offset: 1 }));
      Object.defineProperty(document, 'caretPositionFromPoint', { configurable: true, value: hit });
      const range = document.createRange();
      range.getClientRects = () => [new DOMRect(40, 360, 28, 18)] as unknown as DOMRectList;
      vi.spyOn(document, 'createRange').mockReturnValue(range);

      // 同一帧的连续事件只检测最后一个位置。
      const move = (y: number, buttons = 0) => act(() => {
        for (let x = 60; x < 80; x++) {
          host.dispatchEvent(new MouseEvent('pointermove', { clientX: x, clientY: y, buttons }));
        }
        vi.advanceTimersByTime(20);
      });
      move(300);
      expect(button.style.pointerEvents).toBe('none');
      expect(hit.mock.calls.length).toBeLessThanOrEqual(10);
      move(396);
      move(365);
      expect(button.style.pointerEvents).toBe('auto');
      // 按下后轻微移动、选区变化不能让松手时的命中目标消失或被重建。
      const target = button.querySelectorAll('button')[viewMode === 'visual' ? 1 : 0]!;
      const pointer = (type: string) => act(() => {
        target.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true }), { pointerId: 1 }));
      });
      pointer('pointerdown');
      move(366, 1);
      act(() => { document.dispatchEvent(new Event('selectionchange')); });
      expect(button.style.pointerEvents).toBe('auto');
      expect(target.isConnected).toBe(true);
      pointer('pointerup');
      expect(onToggle).not.toHaveBeenCalled();
      act(() => target.click());
      expect(onToggle).toHaveBeenCalledExactlyOnceWith(viewMode === 'visual' ? 'source' : 'visual');
      // 系统取消手势后立即恢复隐藏和正文拖选避让。
      pointer('pointerdown');
      pointer('pointercancel');
      expect(button.style.pointerEvents).toBe('none');
      expect(onToggle).toHaveBeenCalledTimes(1);
      move(396);
      move(396, 1);
      expect(button.style.pointerEvents).toBe('none');
      hit.mockReturnValue(null);
      move(365);
      expect(button.style.pointerEvents).toBe('auto');
      act(() => { host.dispatchEvent(new Event('scroll')); });
      expect(button.style.pointerEvents).toBe('none');
    } finally {
      await act(async () => root.unmount());
      host.remove();
      Reflect.deleteProperty(document, 'caretPositionFromPoint');
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});
