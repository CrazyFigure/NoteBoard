import { describe, expect, it } from 'vitest';
import {
  SPLIT_COMPACT_TOOLBAR_WIDTH,
  SPLIT_STACK_BELOW_WIDTH,
  resolveSplitLayoutState,
} from '@/features/diagram-preview/useSplitPaneLayout';

describe('resolveSplitLayoutState', () => {
  // 移动端竖屏宽度小于分栏阈值时隐藏分屏按钮，并将默认分屏模式折算为仅预览
  it('hides split mode and resolves split to preview on narrow mobile portrait', () => {
    const state = resolveSplitLayoutState({
      width: 390,
      compactMode: false,
      isMobileUi: true,
      layoutMode: 'split',
    });

    expect(state).toEqual({
      hideSplit: true,
      stacked: false,
      paneMode: 'preview',
      compactToolbar: true,
    });
  });

  // 移动端竖屏切换到源码时应保持源码视图
  it('keeps code mode when toggled manually on narrow mobile portrait', () => {
    const state = resolveSplitLayoutState({
      width: 390,
      compactMode: false,
      isMobileUi: true,
      layoutMode: 'code',
    });

    expect(state).toEqual({
      hideSplit: true,
      stacked: false,
      paneMode: 'code',
      compactToolbar: true,
    });
  });

  // 旋转至移动端横屏达到宽屏阈值时恢复左右分屏与展开顶部栏
  it('restores side-by-side split mode on mobile landscape', () => {
    const state = resolveSplitLayoutState({
      width: 844,
      compactMode: false,
      isMobileUi: true,
      layoutMode: 'split',
    });

    expect(state).toEqual({
      hideSplit: false,
      stacked: false,
      paneMode: 'split',
      compactToolbar: false,
    });
  });

  // 桌面窄窗保留分屏与完整顶部栏按钮，并切换为上下堆叠；桌面紧凑模式再额外开启 compactToolbar
  it('keeps split with vertical stacking for narrow desktop windows', () => {
    const narrowDesktop = resolveSplitLayoutState({
      width: SPLIT_COMPACT_TOOLBAR_WIDTH - 10,
      compactMode: false,
      isMobileUi: false,
      layoutMode: 'split',
    });

    expect(narrowDesktop).toEqual({
      hideSplit: false,
      stacked: true,
      paneMode: 'split',
      compactToolbar: false,
    });

    const compactDesktop = resolveSplitLayoutState({
      width: 900,
      compactMode: true,
      isMobileUi: false,
      layoutMode: 'split',
    });

    expect(compactDesktop).toEqual({
      hideSplit: false,
      stacked: true,
      paneMode: 'split',
      compactToolbar: true,
    });
  });

  // 阅读模式下强制进入仅预览视图
  it('forces preview mode when reading mode is active', () => {
    const state = resolveSplitLayoutState({
      width: 844,
      compactMode: false,
      isMobileUi: true,
      layoutMode: 'code',
      isReading: true,
    });

    expect(state).toEqual({
      hideSplit: false,
      stacked: false,
      paneMode: 'preview',
      compactToolbar: false,
    });
  });

  // 移动端宽于紧凑工具栏阈值但窄于分屏阈值（如小折叠屏展开中间态）仍按移动端窄屏规则折叠
  it('handles intermediate mobile widths between compact toolbar and split thresholds', () => {
    const state = resolveSplitLayoutState({
      width: SPLIT_STACK_BELOW_WIDTH - 1,
      compactMode: false,
      isMobileUi: true,
      layoutMode: 'split',
    });

    expect(state).toEqual({
      hideSplit: true,
      stacked: false,
      paneMode: 'preview',
      compactToolbar: false,
    });
  });
});
