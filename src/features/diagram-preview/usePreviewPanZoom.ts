// NoteBoard 图表/信息图预览画布指针平移与双指捏合缩放 Hook
// 兼容鼠标左键拖动画布、滚轮 Ctrl+缩放，以及移动端单指拖拽平移与双指捏合缩放。

import { useCallback, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from 'react';

interface PanZoomOptions {
  minZoom?: number;
  maxZoom?: number;
  /** 用户主动缩放或拖动平移时通知调用方退出自动适配模式 */
  onUserTransform?: () => void;
}

/** 滚轮缩放乘法步长（与 DiagramFullscreenModal 保持对称手感） */
const WHEEL_ZOOM_FACTOR = 1.1;

export function usePreviewPanZoom(options: PanZoomOptions = {}) {
  const { minZoom = 0.15, maxZoom = 8, onUserTransform } = options;

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);

  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const panRef = useRef(pan);
  panRef.current = pan;
  const onUserTransformRef = useRef(onUserTransform);
  onUserTransformRef.current = onUserTransform;

  // 当前按下的指针（支持单指平移与双指捏合缩放）
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const dragStartRef = useRef({ x: 0, y: 0 });
  const pinchStartRef = useRef<{ dist: number; zoom: number } | null>(null);

  const clampZoom = useCallback(
    (next: number) => Math.max(minZoom, Math.min(maxZoom, next)),
    [minZoom, maxZoom],
  );

  const resetView = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  const handlePointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    // 鼠标仅响应左键；触控与手写笔不限 button
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    e.currentTarget.setPointerCapture?.(e.pointerId);

    if (pointersRef.current.size === 1) {
      pinchStartRef.current = null;
      setIsDragging(true);
      dragStartRef.current = { x: e.clientX - panRef.current.x, y: e.clientY - panRef.current.y };
    } else if (pointersRef.current.size === 2) {
      const [p1, p2] = Array.from(pointersRef.current.values());
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      if (dist > 0) {
        pinchStartRef.current = { dist, zoom: zoomRef.current };
      }
      setIsDragging(false);
    }
  }, []);

  const handlePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!pointersRef.current.has(e.pointerId)) return;
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pointersRef.current.size === 2 && pinchStartRef.current) {
        const [p1, p2] = Array.from(pointersRef.current.values());
        const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        if (dist > 0) {
          onUserTransformRef.current?.();
          const nextZoom = clampZoom(pinchStartRef.current.zoom * (dist / pinchStartRef.current.dist));
          setZoom(nextZoom);
        }
        return;
      }

      if (pointersRef.current.size === 1 && isDragging) {
        const nextX = e.clientX - dragStartRef.current.x;
        const nextY = e.clientY - dragStartRef.current.y;
        if (nextX !== panRef.current.x || nextY !== panRef.current.y) {
          onUserTransformRef.current?.();
        }
        setPan({
          x: nextX,
          y: nextY,
        });
      }
    },
    [clampZoom, isDragging],
  );

  const handlePointerUpOrCancel = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.delete(e.pointerId);
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    if (pointersRef.current.size < 2) {
      pinchStartRef.current = null;
    }
    if (pointersRef.current.size === 1) {
      // 双指放开剩单指时重设平移基准，避免跳变
      const [rest] = Array.from(pointersRef.current.values());
      dragStartRef.current = { x: rest.x - panRef.current.x, y: rest.y - panRef.current.y };
      setIsDragging(true);
    } else if (pointersRef.current.size === 0) {
      setIsDragging(false);
    }
  }, []);

  const handleWheel = useCallback(
    (e: ReactWheelEvent<HTMLDivElement>) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        onUserTransformRef.current?.();
        const factor = e.deltaY < 0 ? WHEEL_ZOOM_FACTOR : 1 / WHEEL_ZOOM_FACTOR;
        setZoom((z) => clampZoom(z * factor));
      }
    },
    [clampZoom],
  );

  return {
    zoom,
    setZoom,
    pan,
    setPan,
    isDragging,
    resetView,
    canvasProps: {
      onPointerDown: handlePointerDown,
      onPointerMove: handlePointerMove,
      onPointerUp: handlePointerUpOrCancel,
      onPointerCancel: handlePointerUpOrCancel,
      onWheel: handleWheel,
    },
  };
}
