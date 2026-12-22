import { HIDE_SHORTCUTS } from '../../core/platform';
// NoteBoard 代码/纯文本编辑器（CodeMirror 6）右键菜单
// 覆盖 txt、json、yaml、sql 等所有走 CodeEditor 的格式，选区按逻辑行扩展
// 视觉与 Markdown 编辑器右键菜单（editor-md/EditorContextMenu.tsx）保持一致，全部取主题 CSS 变量

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { isolateHistory } from '@codemirror/commands';
import type { EditorView } from '@codemirror/view';
import type { TextMenuPosition } from '../../core/editor/useTextMenu';
import { Copy, Clipboard, TextSelect, Trash2 } from 'lucide-react';
import { columnClipboardText, pasteIntoSelection } from './columnEdit';

interface CodeEditorContextMenuProps {
  view: EditorView;
  position: TextMenuPosition;
  onClose: () => void;
}

/** 读取当前所有非空选区的文本（多光标选区按行分隔符拼接） */
function getSelectedText(view: EditorView): string {
  const { state } = view;
  return columnClipboardText(state) ?? state.selection.ranges
    .filter((range) => !range.empty)
    .map((range) => state.sliceDoc(range.from, range.to))
    .join(state.lineBreak);
}

export function CodeEditorContextMenu({ view, position, onClose }: CodeEditorContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  // 按逻辑行判断，屏幕软换行不分段；多光标以整个选区覆盖范围为准。
  const { ranges } = view.state.selection;
  const from = ranges[0].from;
  const to = ranges[ranges.length - 1].to;
  const line = view.state.doc.lineAt(from);
  const expand = to <= line.to && (ranges.length > 1 || from !== line.from || to !== line.to);
  const canCopy = ranges.some((range) => !range.empty);
  // 编辑器事务不会触发菜单自身渲染，扩选后就地刷新按钮，复制时再取最新文本。
  const [, refresh] = React.useReducer((n: number) => n + 1, 0);
  const select = () => {
    view.dispatch({ selection: expand
      ? { anchor: line.from, head: line.to }
      : { anchor: 0, head: view.state.doc.length } });
    refresh();
  };
  // 只替换当前选中的范围，多光标中的空范围不删字；不经过剪贴板，也不重新聚焦。
  const deleteSelection = () => {
    onClose();
    const { state } = view;
    if (state.readOnly || state.selection.ranges.every((range) => range.empty)) return;
    view.dispatch(state.replaceSelection(''), {
      userEvent: 'delete.selection',
      annotations: isolateHistory.of('full'),
      scrollIntoView: true,
    });
  };

  // 实测菜单尺寸后的防溢出坐标
  const [pos, setPos] = useState(position);

  // 首帧布局后按真实尺寸修正位置，避免贴近窗口右/下边缘时溢出
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    const x = position.x + width > window.innerWidth - 8 ? Math.max(8, position.x - width) : position.x;
    const y = position.y + height > window.innerHeight - 8 ? Math.max(8, position.y - height) : position.y;
    setPos(position.touchHeight ? { x: Math.max(8, Math.min(position.x, window.innerWidth - width - 8)), y: position.y } : { x, y });
  }, [position, canCopy]);

  // 点击外部、按 Esc、滚动、窗口失焦或尺寸变化时关闭菜单
  useEffect(() => {
    const handleDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) onClose();
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        view.focus();
      }
    };
    document.addEventListener('mousedown', handleDown, true);
    document.addEventListener('keydown', handleKey, true);
    window.addEventListener('blur', onClose);
    window.addEventListener('resize', onClose);
    view.scrollDOM.addEventListener('scroll', onClose);
    return () => {
      document.removeEventListener('mousedown', handleDown, true);
      document.removeEventListener('keydown', handleKey, true);
      window.removeEventListener('blur', onClose);
      window.removeEventListener('resize', onClose);
      view.scrollDOM.removeEventListener('scroll', onClose);
    };
  }, [view, onClose]);

  // 复制：直接写入系统剪贴板（写权限无需授权），失败时回退原生 copy 命令
  const handleCopy = async () => {
    if (!canCopy) return;
    const selectedText = getSelectedText(view);
    onClose();
    if (!position.touchHeight) view.focus();
    try {
      await navigator.clipboard.writeText(selectedText);
    } catch {
      document.execCommand('copy');
    }
  };

  // 粘贴：读取剪贴板文本替换当前选区，标记为 input.paste 以进入统一撤销历史
  const handlePaste = async () => {
    onClose();
    if (!position.touchHeight) view.focus();
    try {
      const text = await navigator.clipboard.readText();
      // 等待剪贴板期间可能已切换为只读模式。
      if (!text || view.state.readOnly) return;
      view.dispatch(pasteIntoSelection(view.state, text), {
        userEvent: 'input.paste',
        scrollIntoView: true,
      });
    } catch {
      document.execCommand('paste');
    }
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      className={position.touchHeight ? 'nb-context-menu nb-touch-text-menu' : 'nb-context-menu'}
      style={{
        position: 'fixed',
        top: pos.y,
        left: pos.x,
        zIndex: 9999,
        background: 'var(--editor-surface, #ffffff)',
        border: '1px solid var(--editor-border, rgba(0,0,0,0.12))',
        borderRadius: 8,
        boxShadow: '0 10px 30px -4px rgba(0, 0, 0, 0.16), 0 3px 8px -2px rgba(0, 0, 0, 0.08)',
        backdropFilter: 'blur(8px)',
        padding: 5,
        minWidth: 168,
        maxHeight: position.touchHeight,
        overflowY: 'auto',
      }}
      onMouseDown={(e) => {
        // 阻止按下时编辑器失焦导致选区高亮消失
        e.preventDefault();
      }}
      onContextMenu={(e) => {
        // 菜单内右键不冒泡到编辑器容器，避免菜单被重新定位
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <MenuItem icon={Copy} label="复制" shortcut="Ctrl+C" disabled={!canCopy} onClick={handleCopy} />
      <MenuItem icon={Clipboard} label="粘贴" shortcut="Ctrl+V" disabled={view.state.readOnly} onClick={handlePaste} />
      <MenuItem icon={TextSelect} label={expand ? '扩选整段' : '全选'} onClick={select} />
      {canCopy && !view.state.readOnly && (
        <MenuItem icon={Trash2} iconColor="#ef4444" label="删除选区" onClick={deleteSelection} />
      )}
    </div>
  );
}

// ── 菜单项（具备 Hover / Active / Disabled 状态反馈） ──

function MenuItem({
  icon: Icon,
  iconColor = 'var(--accent-500, #3b82f6)',
  label,
  shortcut,
  disabled,
  onClick,
}: {
  icon: React.ComponentType<{ size: number; color?: string; style?: React.CSSProperties }>;
  iconColor?: string;
  label: string;
  shortcut?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  const [hover, setHover] = useState(false);
  const [active, setActive] = useState(false);

  // 背景色随交互状态切换：按下 > 悬停 > 默认透明；禁用态不响应
  let background = 'transparent';
  if (!disabled && active) background = 'var(--toolbar-active, rgba(125, 125, 125, 0.2))';
  else if (!disabled && hover) background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))';

  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      aria-disabled={disabled}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 16,
        width: '100%',
        padding: '7px 12px',
        background,
        border: 'none',
        textAlign: 'left',
        cursor: disabled ? 'not-allowed' : 'pointer',
        fontSize: 13,
        color: 'var(--editor-text, #1e293b)',
        opacity: disabled ? 0.4 : 1,
        borderRadius: 6,
        userSelect: 'none',
        transition: 'background 100ms ease',
      }}
      onClick={onClick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => {
        setHover(false);
        setActive(false);
      }}
      onMouseDown={() => setActive(true)}
      onMouseUp={() => setActive(false)}
    >
      <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Icon size={15} color={disabled ? 'currentColor' : iconColor} />
        <span>{label}</span>
      </span>
      {!HIDE_SHORTCUTS && shortcut && (
        <span style={{ fontSize: 11, color: 'var(--editor-text-muted, currentColor)', opacity: 0.7 }}>
          {shortcut}
        </span>
      )}
    </button>
  );
}
