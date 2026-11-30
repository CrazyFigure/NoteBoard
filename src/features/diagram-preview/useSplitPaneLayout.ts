// NoteBoard 分屏编辑器通用响应式布局与触屏拖拽调整 Hook
// 1. 手机竖屏（IS_MOBILE_UI 且宽度 < 640px）下自动隐藏「分屏」，默认进入「预览」，可在「源码 / 预览」间切换；
// 2. 手机横屏（宽度 >= 640px）自动恢复「分屏 / 源码 / 预览」左右分栏；
// 3. 桌面极窄模式与非移动端窄窗维持「上下分栏（源码在上、预览在下）」；
// 4. 统一使用 Pointer Events + Pointer Capture 驱动分隔条拖拽，兼容触屏与 iframe 穿透防丢帧。

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type SetStateAction,
} from 'react';
import { useLayoutStore } from '../../stores/layoutStore';
import { IS_MOBILE_UI } from '../../core/platform';

export type SplitLayoutMode = 'split' | 'code' | 'preview';

/** 宽度低于该阈值时：手机竖屏隐藏分屏、其他窄窗改为上下堆叠 */
export const SPLIT_STACK_BELOW_WIDTH = 640;

/** 宽度低于该阈值且处于移动端 UI 时收紧顶栏操作区（如缩放收进弹层、精简按钮文案） */
export const SPLIT_COMPACT_TOOLBAR_WIDTH = 560;

export interface SplitLayoutInput {
  width: number;
  compactMode: boolean;
  isMobileUi: boolean;
  layoutMode: SplitLayoutMode;
  isReading?: boolean;
}

export interface SplitLayoutState {
  /** 是否将仅移动端竖屏的分屏模式隐藏（进入直接全屏预览，仅切换源码/预览） */
  hideSplit: boolean;
  /** 分屏激活时是否采用上下堆叠（桌面极窄模式与非移动端窄屏） */
  stacked: boolean;
  /** 实际生效的视图模式 */
  paneMode: SplitLayoutMode;
  /** 工具栏是否进入紧凑布局 */
  compactToolbar: boolean;
}

/**
 * 纯函数：计算分屏编辑器的响应式布局状态（便于单元测试覆蓋各尺寸与端型）。
 */
export function resolveSplitLayoutState({
  width,
  compactMode,
  isMobileUi,
  layoutMode,
  isReading = false,
}: SplitLayoutInput): SplitLayoutState {
  const narrow = width > 0 && width < SPLIT_STACK_BELOW_WIDTH;
  const hideSplit = isMobileUi && narrow;
  // 手机竖屏已隐藏分屏，横屏宽屏才左右分栏；仅桌面极窄窗与非移动端窄屏走上下堆叠
  const stacked = compactMode || (narrow && !hideSplit);
  const effectiveLayout: SplitLayoutMode = hideSplit && layoutMode === 'split' ? 'preview' : layoutMode;
  const paneMode: SplitLayoutMode = isReading ? 'preview' : effectiveLayout;
  const compactToolbar = compactMode || (isMobileUi && width > 0 && width < SPLIT_COMPACT_TOOLBAR_WIDTH);
  return { hideSplit, stacked, paneMode, compactToolbar };
}

export function useSplitPaneLayout(
  observeRef: RefObject<HTMLElement | null>,
  layoutMode: SplitLayoutMode,
  setLayoutMode: Dispatch<SetStateAction<SplitLayoutMode>>,
  isReading: boolean,
) {
  const compactMode = useLayoutStore((s) => s.compactMode);
  // 移动端在首帧测得容器宽度前先按 window.innerWidth 初始化，避免竖屏首次挂载闪现一帧分屏
  const [containerWidth, setContainerWidth] = useState<number>(() =>
    IS_MOBILE_UI && typeof window !== 'undefined' ? window.innerWidth : 0,
  );
  const [splitRatio, setSplitRatio] = useState<number>(0.5);
  const [isResizing, setIsResizing] = useState<boolean>(false);

  // 监听主容器宽度变化（旋转横竖屏或窗口拖拽时实时响应）
  useEffect(() => {
    const el = observeRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      // 宽度为 0 表示标签处于保活隐藏状态，保持上次测得尺寸
      const w = entry?.contentRect.width ?? 0;
      if (w > 0) setContainerWidth(w);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [observeRef]);

  const resolved = resolveSplitLayoutState({
    width: containerWidth,
    compactMode,
    isMobileUi: IS_MOBILE_UI,
    layoutMode,
    isReading,
  });

  const hideSplitRef = useRef(resolved.hideSplit);
  hideSplitRef.current = resolved.hideSplit;

  // 在竖屏点选「预览」时记忆为 split，旋转到横屏可自动恢复双栏分屏
  const selectLayoutMode = useCallback(
    (mode: SplitLayoutMode) => {
      if (hideSplitRef.current && mode === 'preview') {
        setLayoutMode('split');
        return;
      }
      setLayoutMode(mode);
    },
    [setLayoutMode],
  );

  // 搜索跳转到源码时若处于隐藏源码态，竖屏切到源码、横屏/桌面切回分屏
  const revealSource = useCallback(() => {
    setLayoutMode((mode) => {
      if (hideSplitRef.current) return 'code';
      return mode === 'preview' ? 'split' : mode;
    });
  }, [setLayoutMode]);

  // 分隔条指针拖拽：统一鼠标与触屏（含 Pointer Capture 防止划过预览区域/iframe 时丢失事件）
  const handleResizerPointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setIsResizing(true);
  }, []);

  const stackedRef = useRef(resolved.stacked);
  stackedRef.current = resolved.stacked;

  const handleResizerPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!isResizing || !observeRef.current) return;
      const rect = observeRef.current.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const ratio = stackedRef.current
        ? (e.clientY - rect.top) / rect.height
        : (e.clientX - rect.left) / rect.width;
      setSplitRatio(Math.max(0.18, Math.min(0.82, ratio)));
    },
    [isResizing, observeRef],
  );

  const handleResizerPointerUp = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setIsResizing(false);
  }, []);

  const resetSplitRatio = useCallback(() => setSplitRatio(0.5), []);

  return {
    ...resolved,
    hideSplitRef,
    containerWidth,
    splitRatio,
    isResizing,
    selectLayoutMode,
    revealSource,
    resetSplitRatio,
    resizerProps: {
      onPointerDown: handleResizerPointerDown,
      onPointerMove: handleResizerPointerMove,
      onPointerUp: handleResizerPointerUp,
      onPointerCancel: handleResizerPointerUp,
      onDoubleClick: resetSplitRatio,
    },
  };
}
