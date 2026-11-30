// NoteBoard 紧凑缩放控件
// 桌面 / 横屏展开为「缩小 · 100% · 放大 · 复位」工具条；
// 手机竖屏等窄宽顶栏收敛为单个可点击的「100%」按钮，点开悬浮弹层再调缩放，腾出单行顶栏空间。

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { Tooltip } from '../../components/Tooltip';

interface SplitZoomControlProps {
  zoom: number;
  compact: boolean;
  onZoomOut: () => void;
  onZoomIn: () => void;
  onReset: () => void;
  /** 可选附加操作（如思维导图「重置全部节点宽度」） */
  extraButton?: React.ReactNode;
  buttonClassName?: string;
}

export function SplitZoomControl({
  zoom,
  compact,
  onZoomOut,
  onZoomIn,
  onReset,
  extraButton,
  buttonClassName = 'nb-editor-icon-btn',
}: SplitZoomControlProps) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const pctText = `${Math.round(zoom * 100)}%`;

  // 收起紧凑弹层：外部点击 / Esc / 视口变化
  useEffect(() => {
    if (!open || !compact) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onResize = () => setOpen(false);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open, compact]);

  // 依据触发按钮与实测宽度定位弹层，夹进视口左右边缘
  useLayoutEffect(() => {
    if (!open || !compact || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const panelWidth = panelRef.current?.offsetWidth ?? 176;
    const rawLeft = rect.left + rect.width / 2 - panelWidth / 2;
    const left = Math.max(8, Math.min(rawLeft, window.innerWidth - panelWidth - 8));
    setPos({ top: rect.bottom + 6, left });
  }, [open, compact, pctText]);

  if (!compact) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        <Tooltip content="缩小" side="bottom" sideOffset={4}>
          <button
            type="button"
            className={buttonClassName}
            onClick={onZoomOut}
            aria-label="缩小"
            style={{ padding: '2px 6px' }}
          >
            <ZoomOut size={13} />
          </button>
        </Tooltip>
        <span style={{ fontSize: 11, minWidth: 40, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
          {pctText}
        </span>
        <Tooltip content="放大" side="bottom" sideOffset={4}>
          <button
            type="button"
            className={buttonClassName}
            onClick={onZoomIn}
            aria-label="放大"
            style={{ padding: '2px 6px' }}
          >
            <ZoomIn size={13} />
          </button>
        </Tooltip>
        <Tooltip content="复位视图" side="bottom" sideOffset={4}>
          <button
            type="button"
            className={buttonClassName}
            onClick={onReset}
            aria-label="复位视图"
            style={{ padding: '2px 6px' }}
          >
            <RotateCcw size={13} />
          </button>
        </Tooltip>
        {extraButton}
      </div>
    );
  }

  return (
    <>
      <Tooltip content="调整缩放比例" disabled={open} side="bottom" sideOffset={4}>
        <button
          ref={triggerRef}
          type="button"
          className={buttonClassName}
          aria-label={`缩放比例 ${pctText}`}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          style={{
            padding: '0 8px',
            minWidth: 46,
            height: 28,
            fontSize: 11,
            fontWeight: 600,
            fontVariantNumeric: 'tabular-nums',
            background: open ? 'var(--toolbar-active, rgba(59, 130, 246, 0.14))' : undefined,
            color: open ? 'var(--editor-accent, #3b82f6)' : undefined,
            borderColor: open ? 'var(--editor-accent, #3b82f6)' : undefined,
          }}
        >
          {pctText}
        </button>
      </Tooltip>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label="缩放控制"
            style={{
              position: 'fixed',
              top: pos?.top ?? 88,
              left: pos?.left ?? 8,
              zIndex: 100001,
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '6px 8px',
              background: 'var(--editor-surface, #ffffff)',
              border: '1px solid var(--editor-border, #e2e8f0)',
              borderRadius: 8,
              boxShadow: '0 8px 24px rgba(0, 0, 0, 0.16)',
            }}
          >
            <Tooltip content="缩小" side="bottom" sideOffset={4}>
              <button
                type="button"
                className={buttonClassName}
                onClick={onZoomOut}
                aria-label="缩小"
                style={{ width: 32, height: 32, padding: 0 }}
              >
                <ZoomOut size={15} />
              </button>
            </Tooltip>
            <button
              type="button"
              className="nb-editor-toolbar-btn"
              onClick={() => {
                onReset();
                setOpen(false);
              }}
              aria-label="复位为 100%"
              style={{
                height: 32,
                padding: '0 10px',
                fontSize: 12,
                fontWeight: 600,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {pctText}
            </button>
            <Tooltip content="放大" side="bottom" sideOffset={4}>
              <button
                type="button"
                className={buttonClassName}
                onClick={onZoomIn}
                aria-label="放大"
                style={{ width: 32, height: 32, padding: 0 }}
              >
                <ZoomIn size={15} />
              </button>
            </Tooltip>
            {extraButton}
          </div>,
          document.body,
        )}
    </>
  );
}
