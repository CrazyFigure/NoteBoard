// NoteBoard Markdown 编辑器右键双模上下文菜单
// 1. 选中文本：浮现缩进和对齐(二级菜单)、文字格式(加粗/斜体/下划线/删除线二级菜单)、行内代码、字体颜色(二级菜单)、多色高亮(二级菜单)、标题转换(H1~H6二级菜单)、转为代码块/提示块/高亮块/引用块/折叠块、复制剪切
// 2. 未选中文本：浮现标题(H1~H6二级菜单)、提示块(二级菜单)、高亮块(二级菜单)、列表(二级菜单)、代码块、引用块、折叠块、分栏(二级菜单)、表格(二级菜单)、公式与图表(二级菜单)、图片(二级菜单)、表情(二级面板)等
// 详见 docs/07-UI布局与交互规范.md

import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { closeHistory } from '@tiptap/pm/history';
import { deleteSelectionAcrossTables } from './tableCrossDelete';
import { TextSelection } from '@tiptap/pm/state';
import { inlineKeys } from './inlineFormat';
import { handleTextMenuTouch, type TextMenuPosition } from '../../core/editor/useTextMenu';
import type { Editor } from '@tiptap/core';
import { ALTERNATE_COPY_SHORTCUT, copySelectionAs, getAlternateCopyFormat, pasteFromClipboard } from './markdownClipboard';
import { DEFAULT_DETAILS_SUMMARY, insertDetailsContent, requestDetailsSummaryFocus } from './detailsExtension';
import { insertColumnsBlock } from './columnsExtension';
import { insertCalloutBlock } from './calloutExtension';
import { ContextActions } from './ContextActions';
import { IS_MOBILE_UI } from '../../core/platform';
import { selectionActions } from './selectionActions';
import { convertSelectionToCodeBlock, wrapSelectionInBlock } from './blockConvert';
import { ALERT_KINDS, AlertMenuIcon, alertMenuLabel } from './alertExtension';
import { CALLOUT_PRESETS, CalloutPresetIcon } from './calloutPickers';
import { insertRawHtmlContent } from './rawHtmlBlockView';
import { InlineEmojiGrid, insertInlineEmoji } from './inlineEmoji';
import { insertLocalImageWithDialog } from './imagePaste';
import { DEFAULT_INFOGRAPHIC_CODE } from '../infographic/infographicTemplates';
import { createDefaultMindmapCode } from './mindmapBlockDefault';
import { promptImageUrl, promptLinkUrl } from '../../components/promptPresets';
import { useWindowStore } from '../../stores/windowStore';
import { insertWikiLinkInEditor } from '../wikilink/wikiLinkActions';
import { activeBlockAlign, canChangeBlockIndent, canSetBlockAlign, changeBlockIndent, setBlockAlign } from './blockFormat';
import { ALIGN_OPTIONS, AlignIcon, INDENT_OPTIONS, TextColorIcon } from './formatPickers';
import { TEXT_COLORS } from './markdownInlineMarks';
import { useCustomColors, useSettingsStore } from '../../stores/settingsStore';
import { mixHex } from '../../components/colorPicker/colorMath';
import {
  Bold,
  Italic,
  Underline,
  Strikethrough,
  Code,
  Highlighter,
  Link,
  Heading,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  List,
  ListOrdered,
  ListTodo,
  Quote,
  ListCollapse,
  SquareCode,
  Columns2,
  Columns3,
  Columns4,
  Table,
  FileCode,
  Sigma,
  Workflow,
  BarChart3,
  Image as ImageIcon,
  Boxes,
  Minus,
  Copy,
  Scissors,
  Clipboard,
  TextSelect,
  Trash2,
  ClipboardType,
  ClipboardCopy,
  ChevronRight,
  RemoveFormatting,
  Smile,
  Waypoints,
  X,
  Type,
  Network,
} from 'lucide-react';
import { ShortcutBadge } from '../../components/ShortcutBadge';

interface EditorContextMenuProps {
  docKey?: string;
  editor: Editor;
  position: TextMenuPosition | null;
  hasSelection: boolean;
  onClose: () => void;
  onOpenLinkModal?: () => void;
}

/** 高亮颜色选项 */
const HIGHLIGHT_COLOR_OPTIONS = [
  { name: '柠檬黄', color: '#fef08a', border: '#facc15' },
  { name: '清新绿', color: '#bbf7d0', border: '#4ade80' },
  { name: '天空蓝', color: '#bfdbfe', border: '#60a5fa' },
  { name: '浅紫', color: '#e9d5ff', border: '#c084fc' },
  { name: '蜜桃粉', color: '#fbcfe8', border: '#f472b6' },
  { name: '暖阳橙', color: '#fed7aa', border: '#fb923c' },
  { name: '珊瑚红', color: '#fecaca', border: '#f87171' },
  { name: '湖水青', color: '#a5f3fc', border: '#22d3ee' },
];

/**
 * 「文字格式」二级子菜单的候选项（加粗 / 斜体 / 下划线 / 删除线）。
 * 收进二级菜单是为了压缩选中文本时的主菜单高度；顺序与浮层工具栏保持一致。
 * 快捷键独立于菜单文案，交给 ShortcutBadge 做平台适配，isActive 用于在子菜单里标出已生效的格式。
 */
const TEXT_FORMAT_ITEMS: Array<{
  key: string;
  /** 菜单文案 */
  label: string;
  shortcut?: string;
  Icon: typeof Bold;
  /** 选区内是否已应用该格式 */
  isActive: (editor: Editor) => boolean;
  /** 切换该格式（有选区时作用于选区） */
  run: (editor: Editor) => void;
}> = [
  {
    key: 'bold',
    label: '加粗',
    shortcut: inlineKeys.bold,
    Icon: Bold,
    isActive: (editor) => editor.isActive('bold'),
    run: (editor) => void editor.chain().focus().toggleBold().run(),
  },
  {
    key: 'italic',
    label: '斜体',
    shortcut: inlineKeys.italic,
    Icon: Italic,
    isActive: (editor) => editor.isActive('italic'),
    run: (editor) => void editor.chain().focus().toggleItalic().run(),
  },
  {
    key: 'underline',
    label: '下划线',
    shortcut: inlineKeys.underline,
    Icon: Underline,
    isActive: (editor) => editor.isActive('underline'),
    run: (editor) => void editor.chain().focus().toggleUnderline().run(),
  },
  {
    key: 'strike',
    label: '删除线',
    shortcut: inlineKeys.strike,
    Icon: Strikethrough,
    isActive: (editor) => editor.isActive('strike'),
    run: (editor) => void editor.chain().focus().toggleStrike().run(),
  },
];

export function EditorContextMenu({
  docKey,
  editor,
  position,
  hasSelection: initialSelection,
  onClose,
  onOpenLinkModal,
}: EditorContextMenuProps) {
  // 只扩展同一文本块中的文字，行内标记、软换行不会切断段落。节点及表格多选直接全选。
  const selection = editor.state.selection;
  const { $from, $to } = selection;
  const expand = selection instanceof TextSelection && $from.sameParent($to) &&
    ($from.parentOffset !== 0 || $to.parentOffset !== $to.parent.content.size);
  const actions = selectionActions(editor);
  const [expanded, setExpanded] = useState(0);
  const hasSelection = expanded > 0 ? !selection.empty : initialSelection;
  const menuRef = useRef<HTMLDivElement>(null);
  // 二级子菜单容器引用，防止全局 mousedown 误判为点击外部而关闭
  const submenuRef = useRef<HTMLDivElement>(null);
  // 当前激活的二级子菜单标识
  const [activeSubmenu, setActiveSubmenu] = useState<string | null>(null);
  // 已固定的自定义颜色追加在内置色之后（取色盘在工具栏与悬浮菜单中，右键菜单只负责快速选用）
  const pinnedTextColors = useCustomColors('text');
  const pinnedHighlightColors = useCustomColors('highlight');
  // 订阅复制格式设置，菜单打开期间切换设置也能即时更新「另一种格式复制」项
  const copyFormat = useSettingsStore((s) => (s.settings.editor.copyFormat === 'plain' ? 'plain' : 'markdown'));
  const alternateCopyFormat = getAlternateCopyFormat(editor, copyFormat);
  const textColorItems = [
    ...TEXT_COLORS,
    ...pinnedTextColors.map((color) => ({ name: color.toUpperCase(), color })),
  ];
  const highlightColorItems = [
    ...HIGHLIGHT_COLOR_OPTIONS,
    ...pinnedHighlightColors.map((color) => ({ name: color.toUpperCase(), color, border: mixHex(color, '#000000', 0.8) })),
  ];
  const [submenuPos, setSubmenuPos] = useState<{ top: number; left: number; flipLeft: boolean }>({
    top: 0,
    left: 0,
    flipLeft: false,
  });
  // 按子菜单实际高度做底部越界防护后的 top，避免矮子菜单也被按固定高度上推而与触发项错位
  const [submenuTop, setSubmenuTop] = useState<number | null>(null);

  useLayoutEffect(() => {
    const el = submenuRef.current;
    if (!activeSubmenu || !el) return;
    // 绘制前量出子菜单真实高度，仅在确实会超出视口底部时才上移
    const maxTop = window.innerHeight - el.offsetHeight - 8;
    setSubmenuTop(Math.max(8, Math.min(submenuPos.top, maxTop)));
  }, [activeSubmenu, submenuPos]);

  // 主菜单按实际高度做底部越界防护（选中文本模式菜单项较多，固定高度估算会让菜单出现滚动条或越出视口）
  const [menuTop, setMenuTop] = useState<number | null>(null);

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!position || !el) return;
    const maxTop = window.innerHeight - el.offsetHeight - 8;
    setMenuTop(Math.max(40, Math.min(position.y, maxTop)));
  }, [position, hasSelection, expanded]);

  useEffect(() => {
    if (!position) return;
    const handleDown = (e: MouseEvent) => {
      const target = e.target as Node;
      // 检查点击目标是否在主菜单或二级子菜单内部
      const isInsideMenu = menuRef.current?.contains(target);
      const isInsideSubmenu = submenuRef.current?.contains(target);
      if (!isInsideMenu && !isInsideSubmenu) {
        onClose();
      }
    };
    // Esc 只关闭菜单本身：捕获阶段拦截，避免同时关闭外层弹层（如多维表格的单元格编辑弹层）
    const handleKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    document.addEventListener('mousedown', handleDown);
    document.addEventListener('keydown', handleKey, true);
    return () => {
      document.removeEventListener('mousedown', handleDown);
      document.removeEventListener('keydown', handleKey, true);
    };
  }, [position, onClose]);

  if (!position) return null;

  const btnStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    width: '100%',
    padding: '7px 12px',
    background: 'transparent',
    border: 'none',
    textAlign: 'left',
    cursor: 'pointer',
    fontSize: 13,
    color: 'var(--editor-text, #1e293b)',
    borderRadius: 6,
    userSelect: 'none',
    transition: 'background 100ms ease',
  };

  const dividerStyle: React.CSSProperties = {
    height: 1,
    background: 'var(--editor-border, rgba(0,0,0,0.08))',
    margin: '4px 0',
  };

  // 计算主菜单位置与越界防护
  const adjustedX = Math.min(position.x, window.innerWidth - 220);
  const adjustedY = Math.min(position.y, window.innerHeight - 440);

  // 打开二级子菜单并计算位置
  const handleOpenSubmenu = (submenuKey: string, e: React.MouseEvent<HTMLButtonElement>) => {
    if (IS_MOBILE_UI && e.type === 'mouseenter') return;
    const rect = e.currentTarget.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    // 表情面板为 8 列网格，比普通列表子菜单宽
    const submenuWidth = submenuKey === 'insert-emoji' ? 310 : 185;
    const spaceOnRight = viewportWidth - rect.right;
    const flipLeft = spaceOnRight < submenuWidth + 5;
    // 窄屏（手机）左右两侧都放不下子菜单时，改为在触发项下方展开并夹进视口，避免被推到屏幕外
    const fitsSide = !flipLeft || rect.left - submenuWidth >= 8;
    const rawLeft = fitsSide ? (flipLeft ? rect.left - submenuWidth : rect.right + 4) : rect.left + 16;
    setSubmenuPos({
      top: fitsSide ? rect.top : rect.bottom + 2,
      left: Math.max(8, Math.min(rawLeft, viewportWidth - submenuWidth - 8)),
      flipLeft,
    });
    setActiveSubmenu(submenuKey);
  };

  // 有选区时在“粘贴”下面提供另一种格式的复制（与 Ctrl+C 互补）：默认带格式时为纯文本复制，
  // 设置为纯文本时改为带格式复制；嵌入式编辑器不受设置影响，始终为纯文本复制。没有选区时隐藏，避免误复制整篇。
  const alternateCopyLabel = alternateCopyFormat === 'plain' ? '纯文本复制' : '带格式复制';
  const AlternateCopyIcon = alternateCopyFormat === 'plain' ? ClipboardType : ClipboardCopy;
  const alternateCopyButton = (
    <button
      type="button"
      disabled={!hasSelection}
      style={{ ...btnStyle, opacity: hasSelection ? 1 : 0.45, cursor: hasSelection ? 'pointer' : 'default' }}
      onMouseDown={(e) => {
        // 保留编辑器的文字/单元格选区，并提供与 hover 一致的按下反馈。
        e.preventDefault();
        if (hasSelection) e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))';
      }}
      onClick={async () => {
        onClose();
        await copySelectionAs(editor, alternateCopyFormat);
      }}
      onMouseEnter={(e) => {
        setActiveSubmenu(null);
        if (hasSelection) e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))';
      }}
      onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <AlternateCopyIcon size={15} color="var(--accent-500, #3b82f6)" />
        <span>{alternateCopyLabel}</span>
      </div>
      <ShortcutBadge shortcut={ALTERNATE_COPY_SHORTCUT} />
    </button>
  );

  // 直接更新编辑器选区，不关闭菜单、不重新聚焦，保留滚动位置与后续复制操作。
  const selectButton = (
    <button
      type="button"
      className="nb-text-select"
      style={btnStyle}
      onMouseEnter={() => setActiveSubmenu(null)}
      onClick={() => {
        if (expand) editor.commands.setTextSelection({ from: $from.start(), to: $from.end() });
        else editor.commands.selectAll();
        setActiveSubmenu(null);
        setExpanded(count => count + 1);
      }}
    >
      <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <TextSelect size={15} color="var(--accent-500, #3b82f6)" />
        {expand ? '扩选整段' : '全选'}
      </span>
    </button>
  );

  return (
    <>
      {/* ── 主右键菜单容器 ── */}
      <div
        ref={menuRef}
        onTouchStartCapture={event => handleTextMenuTouch(event, editor.view.dom)}
        className={position.touchHeight ? 'nb-context-menu nb-touch-text-menu' : 'nb-context-menu'}
        style={{
          position: 'fixed',
          top: menuTop ?? Math.max(adjustedY, 40),
          left: Math.max(adjustedX, 10),
          zIndex: 9999,
          background: 'var(--editor-surface, #ffffff)',
          border: '1px solid var(--editor-border, rgba(0,0,0,0.12))',
          borderRadius: 8,
          boxShadow: '0 10px 30px -4px rgba(0, 0, 0, 0.16), 0 3px 8px -2px rgba(0, 0, 0, 0.08)',
          backdropFilter: 'blur(8px)',
          padding: '5px',
          minWidth: 195,
          // 上方预留 40px（与 top 下限一致）、下方 8px，只有视口实在放不下时才滚动
          // 触屏选区菜单只滚动格式操作，末尾删除按钮始终可见。
          display: position.touchHeight && hasSelection ? 'flex' : undefined,
          flexDirection: 'column',
          maxHeight: position.touchHeight ?? 'calc(100vh - 48px)',
          overflowY: 'auto',
        }}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => e.stopPropagation()}
      >
        {hasSelection ? (
          // ── 模式 A：选中文本时的格式化与编辑菜单（剪切复制置顶） ──
          <div className="nb-selection-actions">
            {/* ── 剪贴板操作组（置顶） ── */}
            {editor.isEditable && (<>
            <button
              type="button"
              style={btnStyle}
              onClick={() => {
                onClose();
                document.execCommand('cut');
              }}
              onMouseEnter={(e) => {
                setActiveSubmenu(null);
                e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))';
              }}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Scissors size={15} color="var(--accent-500, #3b82f6)" />
                <span>剪切</span>
              </div>
              <ShortcutBadge shortcut="Ctrl+X" />
            </button>
            </>)}

            <button
              type="button"
              style={btnStyle}
              onClick={() => {
                onClose();
                document.execCommand('copy');
              }}
              onMouseEnter={(e) => {
                setActiveSubmenu(null);
                e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))';
              }}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Copy size={15} color="var(--accent-500, #3b82f6)" />
                <span>复制</span>
              </div>
              <ShortcutBadge shortcut="Ctrl+C" />
            </button>

            {editor.isEditable && (<>
            <button
              type="button"
              style={btnStyle}
              onClick={() => {
                onClose();
                void pasteFromClipboard(editor);
              }}
              onMouseEnter={(e) => {
                setActiveSubmenu(null);
                e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))';
              }}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Clipboard size={15} color="var(--accent-500, #3b82f6)" />
                <span>粘贴</span>
              </div>
              <ShortcutBadge shortcut="Ctrl+V" />
            </button>
            </>)}

            {alternateCopyButton}
            {selectButton}
            <ContextActions editor={editor} docKey={docKey} actions={actions} onClose={onClose} style={btnStyle} />

            {editor.isEditable && (<>
            <div className="nb-menu-separator" style={dividerStyle} />

            {/* ── 文本格式化组 ── */}
            {actions.align && (canSetBlockAlign(editor) || canChangeBlockIndent(editor, 1) || canChangeBlockIndent(editor, -1)) && (<>
            {/* ── 缩进和对齐 (带对齐 / 缩进二级子菜单) ── */}
            <button
              type="button"
              style={{
                ...btnStyle,
                background:
                  activeSubmenu === 'selection-align'
                    ? 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))'
                    : 'transparent',
              }}
              onMouseEnter={(e) => handleOpenSubmenu('selection-align', e)}
              onClick={(e) => handleOpenSubmenu('selection-align', e)}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <AlignIcon align={activeBlockAlign(editor)} size={15} />
                <span>缩进和对齐</span>
              </div>
              <ChevronRight size={14} style={{ opacity: 0.6 }} />
            </button>

            </>)}
            {actions.style && (<>
            {/* ── 文字格式 (加粗 / 斜体 / 下划线 / 删除线，二级子菜单) ── */}
            <button
              type="button"
              style={{
                ...btnStyle,
                background:
                  activeSubmenu === 'selection-text-format'
                    ? 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))'
                    : 'transparent',
              }}
              onMouseEnter={(e) => handleOpenSubmenu('selection-text-format', e)}
              onClick={(e) => handleOpenSubmenu('selection-text-format', e)}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Type size={15} color="var(--accent-500, #3b82f6)" />
                <span>文字格式</span>
              </div>
              <ChevronRight size={14} style={{ opacity: 0.6 }} />
            </button>
            </>)}

            {actions.inline && (<>
            <button
              type="button"
              style={btnStyle}
              onClick={() => {
                onClose();
                editor.chain().focus().toggleCode().run();
              }}
              onMouseEnter={(e) => {
                setActiveSubmenu(null);
                e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))';
              }}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Code size={15} />
                <span>{editor.isActive('code') ? '取消行内代码' : '行内代码'}</span>
              </div>
              <ShortcutBadge shortcut={inlineKeys.code} />
            </button>

            </>)}
            {actions.color && (<>
            {/* ── 字体颜色 (带颜色二级子菜单) ── */}
            <button
              type="button"
              style={{
                ...btnStyle,
                background:
                  activeSubmenu === 'selection-text-color'
                    ? 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))'
                    : 'transparent',
              }}
              onMouseEnter={(e) => handleOpenSubmenu('selection-text-color', e)}
              onClick={(e) => handleOpenSubmenu('selection-text-color', e)}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <TextColorIcon color={editor.getAttributes('textColor').color} size={15} />
                <span>字体颜色</span>
              </div>
              <ChevronRight size={14} style={{ opacity: 0.6 }} />
            </button>

            </>)}
            {actions.style && (<>
            {/* ── 文本高亮 (带多色二级子菜单) ── */}
            <button
              type="button"
              style={{
                ...btnStyle,
                background:
                  activeSubmenu === 'selection-highlight'
                    ? 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))'
                    : 'transparent',
              }}
              onMouseEnter={(e) => handleOpenSubmenu('selection-highlight', e)}
              onClick={(e) => handleOpenSubmenu('selection-highlight', e)}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Highlighter size={15} color="#eab308" />
                <span>文本高亮</span>
              </div>
              <ChevronRight size={14} style={{ opacity: 0.6 }} />
            </button>

            </>)}
            <div className="nb-menu-separator" style={dividerStyle} />

            {actions.heading && (<>
            {/* ── 转为标题 (带 H1~H6 二级子菜单) ── */}
            <button
              type="button"
              style={{
                ...btnStyle,
                background:
                  activeSubmenu === 'selection-heading'
                    ? 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))'
                    : 'transparent',
              }}
              onMouseEnter={(e) => handleOpenSubmenu('selection-heading', e)}
              onClick={(e) => handleOpenSubmenu('selection-heading', e)}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Heading size={15} color="var(--accent-500, #3b82f6)" />
                <span>转为标题 (H1~H6)</span>
              </div>
              <ChevronRight size={14} style={{ opacity: 0.6 }} />
            </button>

            </>)}
            {actions.convert && (<>
            {/* ── 转为代码块（多个段落合并为一个代码块，每段一行） ── */}
            <button
              type="button"
              style={btnStyle}
              onClick={() => {
                onClose();
                convertSelectionToCodeBlock(editor);
              }}
              onMouseEnter={(e) => {
                setActiveSubmenu(null);
                e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))';
              }}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <FileCode size={15} color="var(--accent-strong, #6366f1)" />
                <span>{actions.code ? '转为正文' : '转为代码块'}</span>
              </div>
            </button>

            </>)}
            {actions.alert && (<>
            {/* ── 转为 GitHub 提示块 (带类型二级子菜单) ── */}
            <button
              type="button"
              style={{
                ...btnStyle,
                background:
                  activeSubmenu === 'selection-alert'
                    ? 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))'
                    : 'transparent',
              }}
              onMouseEnter={(e) => handleOpenSubmenu('selection-alert', e)}
              onClick={(e) => handleOpenSubmenu('selection-alert', e)}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Boxes size={15} color="#3b82f6" />
                <span>{actions.inside('githubAlert') ? '更改提示类型' : '转为 GitHub 提示块'}</span>
              </div>
              <ChevronRight size={14} style={{ opacity: 0.6 }} />
            </button>

            </>)}
            {actions.callout && (<>
            {/* ── 转为高亮块 (带预设二级子菜单) ── */}
            <button
              type="button"
              style={{
                ...btnStyle,
                background:
                  activeSubmenu === 'selection-callout'
                    ? 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))'
                    : 'transparent',
              }}
              onMouseEnter={(e) => handleOpenSubmenu('selection-callout', e)}
              onClick={(e) => handleOpenSubmenu('selection-callout', e)}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Highlighter size={15} color="#8b5cf6" />
                <span>{actions.inside('calloutBlock') ? '更改高亮块样式' : '转为高亮块'}</span>
              </div>
              <ChevronRight size={14} style={{ opacity: 0.6 }} />
            </button>
            </>)}

            {actions.quote && (<>
            <button
              type="button"
              style={btnStyle}
              onClick={() => {
                onClose();
                editor.chain().focus().toggleBlockquote().run();
              }}
              onMouseEnter={(e) => {
                setActiveSubmenu(null);
                e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))';
              }}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Quote size={15} />
                <span>{actions.inside('blockquote') ? '取消引用' : '转为引用块'}</span>
              </div>
            </button>

            </>)}
            {actions.details && (<>
            {/* ── 转为折叠块（选中内容作为折叠正文，随后聚焦标题输入框） ── */}
            <button
              type="button"
              style={btnStyle}
              onClick={() => {
                onClose();
                requestDetailsSummaryFocus();
                wrapSelectionInBlock(editor, 'detailsBlock', { summary: DEFAULT_DETAILS_SUMMARY });
              }}
              onMouseEnter={(e) => {
                setActiveSubmenu(null);
                e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))';
              }}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <ListCollapse size={15} />
                <span>转为折叠块</span>
              </div>
            </button>

            </>)}
            <div className="nb-menu-separator" style={dividerStyle} />

            {actions.link && (<>
            {/* ── 超链接 ── */}
            <button
              type="button"
              style={btnStyle}
              onClick={() => {
                onClose();
                if (onOpenLinkModal) {
                  onOpenLinkModal();
                } else {
                  const previousUrl = editor.getAttributes('link').href || '';
                  void promptLinkUrl(previousUrl).then((url) => {
                    if (url === null || editor.isDestroyed) return;
                    if (url === '') {
                      editor.chain().focus().unsetLink().run();
                    } else {
                      editor.chain().focus().setLink({ href: url }).run();
                    }
                  });
                }
              }}
              onMouseEnter={(e) => {
                setActiveSubmenu(null);
                e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))';
              }}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Link size={15} />
                <span>{editor.isActive('link') ? '编辑超链接' : '超链接'}</span>
              </div>
              <ShortcutBadge shortcut="Ctrl+K" />
            </button>
            </>)}

            {actions.marked && !actions.object && (<>
            <button
              type="button"
              style={btnStyle}
              onClick={() => {
                onClose();
                editor.chain().focus().unsetAllMarks().run();
              }}
              onMouseEnter={(e) => {
                setActiveSubmenu(null);
                e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))';
              }}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <RemoveFormatting size={15} color="#ef4444" />
                <span>清除文字格式</span>
              </div>
            </button>
            </>)}
            </>)}
          </div>
        ) : (
          // ── 模式 B：未选中文本时的富文本插入菜单（剪贴板置顶，插入项严格遵循：标题 > 列表 > 代码块 > github提示 > 引用块 > 表格 > 其他） ──
          <>
            {/* ── 剪贴板操作组（置顶） ── */}
            {editor.isEditable && (<>
            <button
              type="button"
              style={btnStyle}
              onClick={() => {
                onClose();
                void pasteFromClipboard(editor);
              }}
              onMouseEnter={(e) => {
                setActiveSubmenu(null);
                e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))';
              }}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Clipboard size={15} color="var(--accent-500, #3b82f6)" />
                <span>粘贴</span>
              </div>
              <ShortcutBadge shortcut="Ctrl+V" />
            </button>
            </>)}

            {selectButton}
            <ContextActions editor={editor} docKey={docKey} actions={actions} onClose={onClose} style={btnStyle} />

            {editor.isEditable && !actions.code && !actions.inlineCode && (<>
            <div className="nb-menu-separator" style={dividerStyle} />

            {actions.block && (<>
            {/* 1. 插入标题 (带 H1~H6 二级子菜单) */}
            <button
              type="button"
              style={{
                ...btnStyle,
                background:
                  activeSubmenu === 'insert-heading'
                    ? 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))'
                    : 'transparent',
              }}
              onMouseEnter={(e) => handleOpenSubmenu('insert-heading', e)}
              onClick={(e) => handleOpenSubmenu('insert-heading', e)}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Heading size={15} color="var(--accent-500, #3b82f6)" />
                <span>插入标题 (H1~H6)</span>
              </div>
              <ChevronRight size={14} style={{ opacity: 0.6 }} />
            </button>

            {/* 2. 插入列表 (带二级子菜单) */}
            <button
              type="button"
              style={{
                ...btnStyle,
                background:
                  activeSubmenu === 'insert-list'
                    ? 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))'
                    : 'transparent',
              }}
              onMouseEnter={(e) => handleOpenSubmenu('insert-list', e)}
              onClick={(e) => handleOpenSubmenu('insert-list', e)}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <List size={15} />
                <span>插入列表</span>
              </div>
              <ChevronRight size={14} style={{ opacity: 0.6 }} />
            </button>

            {/* 3. 插入代码块 */}
            <button
              type="button"
              style={btnStyle}
              onClick={() => {
                onClose();
                editor.chain().focus().toggleCodeBlock().run();
              }}
              onMouseEnter={(e) => {
                setActiveSubmenu(null);
                e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))';
              }}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <FileCode size={15} color="var(--accent-strong, #6366f1)" />
                <span>插入代码块</span>
              </div>
            </button>

            {/* 4. GitHub 提示块 (带二级子菜单) */}
            <button
              type="button"
              style={{
                ...btnStyle,
                background:
                  activeSubmenu === 'insert-alert'
                    ? 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))'
                    : 'transparent',
              }}
              onMouseEnter={(e) => handleOpenSubmenu('insert-alert', e)}
              onClick={(e) => handleOpenSubmenu('insert-alert', e)}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Boxes size={15} color="#3b82f6" />
                <span>插入 GitHub 提示块</span>
              </div>
              <ChevronRight size={14} style={{ opacity: 0.6 }} />
            </button>

            {/* 4.5 高亮块 (带二级子菜单：常用颜色与图标组合) */}
            <button
              type="button"
              style={{
                ...btnStyle,
                background:
                  activeSubmenu === 'insert-callout'
                    ? 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))'
                    : 'transparent',
              }}
              onMouseEnter={(e) => handleOpenSubmenu('insert-callout', e)}
              onClick={(e) => handleOpenSubmenu('insert-callout', e)}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Highlighter size={15} color="#8b5cf6" />
                <span>插入高亮块</span>
              </div>
              <ChevronRight size={14} style={{ opacity: 0.6 }} />
            </button>

            {/* 5. 插入引用块 */}
            <button
              type="button"
              style={btnStyle}
              onClick={() => {
                onClose();
                editor.chain().focus().toggleBlockquote().run();
              }}
              onMouseEnter={(e) => {
                setActiveSubmenu(null);
                e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))';
              }}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Quote size={15} />
                <span>插入引用块</span>
              </div>
            </button>

            {/* 5.1 插入折叠块（<details>，可展开/收起） */}
            <button
              type="button"
              style={btnStyle}
              onClick={() => {
                onClose();
                editor.chain().focus().insertContent(insertDetailsContent()).run();
              }}
              onMouseEnter={(e) => {
                setActiveSubmenu(null);
                e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))';
              }}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <ListCollapse size={15} />
                <span>插入折叠块</span>
              </div>
            </button>

            {/* 5.15 插入分栏卡片 (带二级子菜单：两栏 / 三栏 / 四栏) */}
            <button
              type="button"
              style={{
                ...btnStyle,
                background:
                  activeSubmenu === 'insert-columns'
                    ? 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))'
                    : 'transparent',
              }}
              onMouseEnter={(e) => handleOpenSubmenu('insert-columns', e)}
              onClick={(e) => handleOpenSubmenu('insert-columns', e)}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Columns2 size={15} />
                <span>插入分栏</span>
              </div>
              <ChevronRight size={14} style={{ opacity: 0.6 }} />
            </button>

            {/* 5.2 插入 HTML 块（插入后直接进入源码编辑） */}
            <button
              type="button"
              style={btnStyle}
              onClick={() => {
                onClose();
                editor.chain().focus().insertContent(insertRawHtmlContent()).run();
              }}
              onMouseEnter={(e) => {
                setActiveSubmenu(null);
                e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))';
              }}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <SquareCode size={15} />
                <span>插入 HTML 块</span>
              </div>
            </button>

            {/* 6. 插入表格 (带二级子菜单：3x3 / 2x2 / 4x4，与工具栏「插入」下拉一致) */}
            <button
              type="button"
              style={{
                ...btnStyle,
                background:
                  activeSubmenu === 'insert-table'
                    ? 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))'
                    : 'transparent',
              }}
              onMouseEnter={(e) => handleOpenSubmenu('insert-table', e)}
              onClick={(e) => handleOpenSubmenu('insert-table', e)}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Table size={15} />
                <span>插入表格</span>
              </div>
              <ChevronRight size={14} style={{ opacity: 0.6 }} />
            </button>

            <div className="nb-menu-separator" style={dividerStyle} />

            </>)}
            {!actions.table && (<>
            {/* 7. 公式与图表 (带二级子菜单：行内公式 / 独立公式块 / Mermaid / Infographic，与工具栏「插入」下拉一致) */}
            <button
              type="button"
              style={{
                ...btnStyle,
                background:
                  activeSubmenu === 'insert-math'
                    ? 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))'
                    : 'transparent',
              }}
              onMouseEnter={(e) => handleOpenSubmenu('insert-math', e)}
              onClick={(e) => handleOpenSubmenu('insert-math', e)}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Sigma size={15} />
                <span>插入公式与图表</span>
              </div>
              <ChevronRight size={14} style={{ opacity: 0.6 }} />
            </button>

            {/* 8. 图片 (带二级子菜单：本地图片 / 网络图片) */}
            <button
              type="button"
              style={{
                ...btnStyle,
                background:
                  activeSubmenu === 'insert-image'
                    ? 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))'
                    : 'transparent',
              }}
              onMouseEnter={(e) => handleOpenSubmenu('insert-image', e)}
              onClick={(e) => handleOpenSubmenu('insert-image', e)}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <ImageIcon size={15} />
                <span>插入图片</span>
              </div>
              <ChevronRight size={14} style={{ opacity: 0.6 }} />
            </button>

            </>)}
            {/* 8.5 表情 (带二级表情面板，写入标准 Unicode 表情) */}
            <button
              type="button"
              style={{
                ...btnStyle,
                background:
                  activeSubmenu === 'insert-emoji'
                    ? 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))'
                    : 'transparent',
              }}
              onMouseEnter={(e) => handleOpenSubmenu('insert-emoji', e)}
              onClick={(e) => handleOpenSubmenu('insert-emoji', e)}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Smile size={15} color="#f59e0b" />
                <span>插入表情</span>
              </div>
              <ChevronRight size={14} style={{ opacity: 0.6 }} />
            </button>

            {/* 9. 插入超链接 */}
            <button
              type="button"
              style={btnStyle}
              onClick={() => {
                onClose();
                if (onOpenLinkModal) {
                  onOpenLinkModal();
                } else {
                  void promptLinkUrl().then((url) => {
                    if (url && !editor.isDestroyed) {
                      editor.chain().focus().setLink({ href: url }).run();
                    }
                  });
                }
              }}
              onMouseEnter={(e) => {
                setActiveSubmenu(null);
                e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))';
              }}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Link size={15} color="var(--accent-500, #3b82f6)" />
                <span>插入超链接</span>
              </div>
            </button>

            {/* 9.5 插入双向链接：弹窗选择笔记与显示方式（未启用双链的编辑器不显示） */}
            {editor.schema.nodes.wikiLink && (
              <button
                type="button"
                style={btnStyle}
                onClick={() => {
                  onClose();
                  void insertWikiLinkInEditor(editor, useWindowStore.getState().activeKey ?? '');
                }}
                onMouseEnter={(e) => {
                  setActiveSubmenu(null);
                  e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))';
                }}
                onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Waypoints size={15} color="#8b5cf6" />
                  <span>插入双向链接…</span>
                </div>
              </button>
            )}

            {actions.block && (<>
            {/* 10. 水平分割线 */}
            <button
              type="button"
              style={btnStyle}
              onClick={() => {
                onClose();
                editor.chain().focus().setHorizontalRule().run();
              }}
              onMouseEnter={(e) => {
                setActiveSubmenu(null);
                e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))';
              }}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Minus size={15} />
                <span>插入水平分割线 (---)</span>
              </div>
            </button>
            </>)}
            </>)}
          </>
        )}
        {/* 删除放在主菜单末尾，与剪切分开，避免覆盖剪贴板。 */}
        {hasSelection && editor.isEditable && !selection.empty && (
          <button
            type="button"
            className="nb-text-select"
            style={btnStyle}
            onMouseEnter={() => setActiveSubmenu(null)}
            onClick={() => {
              onClose();
              if (editor.isDestroyed || !editor.isEditable || editor.state.selection.empty) return;
              // 复用跨表格删除规则，单独记录一次撤销，不主动聚焦唤起键盘。
              const { state, view } = editor;
              const tr = deleteSelectionAcrossTables(state) ?? state.tr.deleteSelection();
              view.dispatch(closeHistory(tr).scrollIntoView());
            }}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Trash2 size={15} color="#ef4444" />
              {actions.cells ? '清空所选单元格' : '删除选区'}
            </span>
          </button>
        )}
      </div>

      {/* ── 独立二级子菜单浮层 ── */}
      {activeSubmenu && (
        <div
          ref={submenuRef}
          onTouchStartCapture={event => handleTextMenuTouch(event, editor.view.dom)}
          className="nb-context-menu"
          style={{
            position: 'fixed',
            top: submenuTop ?? submenuPos.top,
            left: submenuPos.left,
            zIndex: 10000,
            background: 'var(--editor-surface, #ffffff)',
            border: '1px solid var(--editor-border, rgba(0,0,0,0.12))',
            borderRadius: 8,
            boxShadow: '0 10px 30px -4px rgba(0, 0, 0, 0.18), 0 3px 8px -2px rgba(0, 0, 0, 0.08)',
            backdropFilter: 'blur(8px)',
            padding: '5px',
            minWidth: 170,
            maxHeight: 'calc(100dvh - 48px)',
            maxWidth: 'calc(100vw - 16px)',
            overflowY: 'auto',
          }}
          onMouseDown={e => e.preventDefault()}
          onClick={(e) => e.stopPropagation()}
        >
          {/* 二级：缩进和对齐（列表项、表格内不可对齐，缩进改为调整列表层级） */}
          {activeSubmenu === 'selection-align' && (
            <>
              {ALIGN_OPTIONS.map(({ align, label, Icon }) => {
                const alignable = canSetBlockAlign(editor);
                const active = alignable && activeBlockAlign(editor) === align;
                return (
                  <button
                    key={align}
                    type="button"
                    disabled={!alignable}
                    style={{
                      ...btnStyle,
                      background: active ? 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))' : 'transparent',
                      color: active ? 'var(--accent-500, #3b82f6)' : btnStyle.color,
                      opacity: alignable ? 1 : 0.4,
                      cursor: alignable ? 'pointer' : 'not-allowed',
                    }}
                    onClick={() => {
                      // 设置选中段落 / 标题的对齐方式
                      setBlockAlign(editor, align);
                      onClose();
                    }}
                    onMouseEnter={(e) => {
                      if (alignable && !active) e.currentTarget.style.background = 'var(--editor-hover-background, rgba(0, 0, 0, 0.06))';
                    }}
                    onMouseLeave={(e) => {
                      if (!active) e.currentTarget.style.background = 'transparent';
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <Icon size={15} />
                      <span>{label}</span>
                    </div>
                  </button>
                );
              })}
              <div className="nb-menu-separator" style={dividerStyle} />
              {INDENT_OPTIONS.map(({ delta, label, Icon }) => {
                const enabled = canChangeBlockIndent(editor, delta);
                return (
                  <button
                    key={delta}
                    type="button"
                    disabled={!enabled}
                    style={{ ...btnStyle, opacity: enabled ? 1 : 0.4, cursor: enabled ? 'pointer' : 'not-allowed' }}
                    onClick={() => {
                      // 段落 / 标题调整缩进级别，列表项调整层级
                      changeBlockIndent(editor, delta);
                      onClose();
                    }}
                    onMouseEnter={(e) => {
                      if (enabled) e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))';
                    }}
                    onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <Icon size={15} />
                      <span>{label}</span>
                    </div>
                  </button>
                );
              })}
            </>
          )}

          {/* 二级：文字格式（加粗 / 斜体 / 下划线 / 删除线），已生效的格式以强调色标出 */}
          {activeSubmenu === 'selection-text-format' && (
            <>
              {TEXT_FORMAT_ITEMS.map((item) => {
                if (!actions.emphasis && (item.key === 'bold' || item.key === 'italic')) return null;
                const active = item.isActive(editor);
                return (
                  <button
                    key={item.key}
                    type="button"
                    style={{
                      ...btnStyle,
                      background: active ? 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))' : 'transparent',
                      color: active ? 'var(--accent-500, #3b82f6)' : btnStyle.color,
                    }}
                    onClick={() => {
                      // 切换行内标记，保持选区后关闭菜单
                      item.run(editor);
                      onClose();
                    }}
                    onMouseEnter={(e) => {
                      if (!active) e.currentTarget.style.background = 'var(--editor-hover-background, rgba(0, 0, 0, 0.06))';
                    }}
                    onMouseLeave={(e) => {
                      if (!active) e.currentTarget.style.background = 'transparent';
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <item.Icon size={15} />
                      <span>{item.label}{!active && actions.marks.has(item.key) && '（部分）'}</span>
                    </div>
                    <ShortcutBadge shortcut={item.shortcut} />
                  </button>
                );
              })}
            </>
          )}

          {/* 二级：字体颜色挑选 */}
          {activeSubmenu === 'selection-text-color' && (
            <>
              <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--editor-text-secondary, #64748b)', padding: '4px 8px' }}>
                选择字体颜色
              </div>
              {textColorItems.map((item) => (
                <button
                  key={item.color}
                  type="button"
                  style={btnStyle}
                  onClick={() => {
                    // 设置选中文字的颜色
                    editor.chain().focus().setMark('textColor', { color: item.color }).run();
                    onClose();
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {/* 色样与正文同样在深色主题下提亮 */}
                    <span
                      className="nb-text-color-preview"
                      style={{ '--nb-text-color': item.color, width: 15, textAlign: 'center', fontWeight: 700 } as React.CSSProperties}
                    >
                      A
                    </span>
                    <span>{item.name}</span>
                  </div>
                </button>
              ))}
              <div className="nb-menu-separator" style={dividerStyle} />
              <button
                type="button"
                style={btnStyle}
                onClick={() => {
                  // 恢复默认文字颜色
                  editor.chain().focus().unsetMark('textColor').run();
                  onClose();
                }}
                onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))')}
                onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--editor-text-secondary, #64748b)' }}>
                  <X size={14} />
                  <span>默认颜色</span>
                </div>
              </button>
            </>
          )}

          {/* 二级：高亮颜色挑选 */}
          {activeSubmenu === 'selection-highlight' && (
            <>
              <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--editor-text-secondary, #64748b)', padding: '4px 8px' }}>
                选择高亮颜色
              </div>
              {highlightColorItems.map((item) => (
                <button
                  key={item.color}
                  type="button"
                  style={btnStyle}
                  onClick={() => {
                    // 执行文本高亮
                    editor.chain().focus().toggleHighlight({ color: item.color }).run();
                    onClose();
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <div
                      style={{
                        width: 14,
                        height: 14,
                        borderRadius: 3,
                        background: item.color,
                        border: `1px solid ${item.border}`,
                      }}
                    />
                    <span>{item.name}</span>
                  </div>
                </button>
              ))}
              <div className="nb-menu-separator" style={dividerStyle} />
              <button
                type="button"
                style={btnStyle}
                onClick={() => {
                  // 清除高亮标记
                  editor.chain().focus().unsetHighlight().run();
                  onClose();
                }}
                onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))')}
                onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--editor-text-secondary, #64748b)' }}>
                  <X size={14} />
                  <span>清除高亮</span>
                </div>
              </button>
            </>
          )}

          {/* 二级：标题 H1~H6 */}
          {(activeSubmenu === 'selection-heading' || activeSubmenu === 'insert-heading') && (
            <>
              <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--editor-text-secondary, #64748b)', padding: '4px 8px' }}>
                标题层级 (H1~H6)
              </div>
              {[
                { level: 1 as const, label: '一级标题 (H1)', icon: <Heading1 size={15} /> },
                { level: 2 as const, label: '二级标题 (H2)', icon: <Heading2 size={15} /> },
                { level: 3 as const, label: '三级标题 (H3)', icon: <Heading3 size={15} /> },
                { level: 4 as const, label: '四级标题 (H4)', icon: <Heading4 size={15} /> },
                { level: 5 as const, label: '五级标题 (H5)', icon: <Heading5 size={15} /> },
                { level: 6 as const, label: '六级标题 (H6)', icon: <Heading6 size={15} /> },
              ].map((h) => (
                <button
                  key={h.level}
                  type="button"
                  style={btnStyle}
                  onClick={() => {
                    // 设置或切换对应层级的标题
                    editor.chain().focus().toggleHeading({ level: h.level }).run();
                    onClose();
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {h.icon}
                    <span>{editor.isActive('heading', { level: h.level }) ? '转为正文（当前 H' + h.level + '）' : h.label}</span>
                  </div>
                </button>
              ))}
            </>
          )}

          {/* 二级：列表类型 */}
          {activeSubmenu === 'insert-list' && (
            <>
              <button
                type="button"
                style={btnStyle}
                onClick={() => {
                  // 插入或切换任务待办列表
                  editor.chain().focus().toggleTaskList().run();
                  onClose();
                }}
                onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))')}
                onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <ListTodo size={15} color="#10b981" />
                  <span>任务清单 (Todo)</span>
                </div>
              </button>

              <button
                type="button"
                style={btnStyle}
                onClick={() => {
                  // 插入或切换无序圆点列表
                  editor.chain().focus().toggleBulletList().run();
                  onClose();
                }}
                onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))')}
                onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <List size={15} />
                  <span>无序列表 (Bullet)</span>
                </div>
              </button>

              <button
                type="button"
                style={btnStyle}
                onClick={() => {
                  // 插入或切换数字编号有序列表
                  editor.chain().focus().toggleOrderedList().run();
                  onClose();
                }}
                onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))')}
                onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <ListOrdered size={15} />
                  <span>有序列表 (Numbered)</span>
                </div>
              </button>
            </>
          )}

          {/* 二级：高亮块（插入 / 选区转换共用） */}
          {(activeSubmenu === 'insert-callout' || activeSubmenu === 'selection-callout') && (
            <>
              {CALLOUT_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  style={btnStyle}
                  onClick={() => {
                    if (activeSubmenu === 'selection-callout') {
                      // 用预设颜色与图标的高亮块包裹选中的块
                      if (actions.inside('calloutBlock')) editor.commands.updateAttributes('calloutBlock', { color: preset.color, icon: preset.icon });
                      else wrapSelectionInBlock(editor, 'calloutBlock', { color: preset.color, icon: preset.icon });
                    } else {
                      // 插入预设颜色与图标的高亮块，光标落在块内
                      insertCalloutBlock(editor, preset);
                    }
                    onClose();
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <CalloutPresetIcon preset={preset} />
                    <span>{preset.label}</span>
                    <span style={{ fontSize: 12, opacity: 0.55 }}>{preset.description.split(' · ')[0]}</span>
                  </div>
                </button>
              ))}
            </>
          )}

          {/* 二级：表情面板 */}
          {activeSubmenu === 'insert-emoji' && (
            <InlineEmojiGrid
              onSelect={(char) => {
                // 在右键位置的光标处插入表情字符
                insertInlineEmoji(editor, char);
                onClose();
              }}
            />
          )}

          {/* 二级：分栏卡片 */}
          {activeSubmenu === 'insert-columns' && (
            <>
              {[
                { count: 2, label: '两栏', icon: <Columns2 size={15} /> },
                { count: 3, label: '三栏', icon: <Columns3 size={15} /> },
                { count: 4, label: '四栏', icon: <Columns4 size={15} /> },
              ].map((c) => (
                <button
                  key={c.count}
                  type="button"
                  style={btnStyle}
                  onClick={() => {
                    // 插入均分的分栏卡片，光标落在第一栏
                    insertColumnsBlock(editor, c.count);
                    onClose();
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {c.icon}
                    <span>{c.label}</span>
                  </div>
                </button>
              ))}
            </>
          )}

          {/* 二级：表格尺寸 */}
          {activeSubmenu === 'insert-table' && (
            <>
              {[
                { rows: 3, cols: 3, label: '标准表格 (3x3)' },
                { rows: 2, cols: 2, label: '紧凑表格 (2x2)' },
                { rows: 4, cols: 4, label: '宽表格 (4x4)' },
              ].map((t) => (
                <button
                  key={t.label}
                  type="button"
                  style={btnStyle}
                  onClick={() => {
                    // 插入带表头行的指定尺寸表格
                    editor.chain().focus().insertTable({ rows: t.rows, cols: t.cols, withHeaderRow: true }).run();
                    onClose();
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Table size={15} />
                    <span>{t.label}</span>
                  </div>
                </button>
              ))}
            </>
          )}

          {/* 二级：公式与图表 */}
          {activeSubmenu === 'insert-math' && (
            <>
              {[
                { key: 'mathInline', label: '行内公式 ($...$)', icon: <Sigma size={15} />, content: { type: 'mathInline', attrs: { latex: 'E=mc^2' } } },
                { key: 'mathBlock', label: '独立公式块 ($$...$$)', icon: <Sigma size={15} />, content: { type: 'mathBlock', attrs: { latex: '' } } },
                {
                  key: 'mermaid',
                  label: 'Mermaid 流程图表',
                  icon: <Workflow size={15} color="var(--accent-500, #3b82f6)" />,
                  content: { type: 'mermaidBlock', attrs: { code: 'graph TD\n  A[开始] --> B[处理]\n  B --> C[完成]' } },
                },
                {
                  key: 'infographic',
                  label: 'Infographic 现代信息图',
                  icon: <BarChart3 size={15} color="#3b82f6" />,
                  // 默认信息图模板与工具栏、斜杠命令共用
                  content: { type: 'infographicBlock', attrs: { code: DEFAULT_INFOGRAPHIC_CODE } },
                },
                {
                  key: 'mindmap',
                  label: '思维导图',
                  icon: <Network size={15} color="#f97316" />,
                  content: { type: 'mindmapBlock', attrs: { code: createDefaultMindmapCode() } },
                },
              ].map((m) => (
                <button
                  key={m.key}
                  type="button"
                  style={btnStyle}
                  onClick={() => {
                    editor.chain().focus().insertContent(m.content).run();
                    onClose();
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {m.icon}
                    <span>{m.label}</span>
                  </div>
                </button>
              ))}
            </>
          )}

          {/* 二级：图片 */}
          {activeSubmenu === 'insert-image' && (
            <>
              <button
                type="button"
                style={btnStyle}
                onClick={() => {
                  onClose();
                  // 选择本地图片并保存到当前文档的 img 目录（与斜杠命令一致，按活动标签定位文档）
                  const docKey = useWindowStore.getState().activeKey;
                  if (docKey) {
                    void insertLocalImageWithDialog(editor, docKey);
                  }
                }}
                onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))')}
                onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <ImageIcon size={15} />
                  <span>本地图片</span>
                </div>
              </button>
              <button
                type="button"
                style={btnStyle}
                onClick={() => {
                  onClose();
                  void promptImageUrl().then((url) => {
                    // 弹窗期间标签可能已被关闭，编辑器实例随之销毁
                    if (url && !editor.isDestroyed) {
                      editor.chain().focus().setImage({ src: url }).run();
                    }
                  });
                }}
                onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))')}
                onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <ImageIcon size={15} style={{ opacity: 0.7 }} />
                  <span>网络图片</span>
                </div>
              </button>
            </>
          )}

          {/* 二级：GitHub 提示块（插入 / 选区转换共用） */}
          {(activeSubmenu === 'insert-alert' || activeSubmenu === 'selection-alert') && (
            <>
              {/* 文案与图标取自 alertExtension，与斜杠命令、工具栏保持一致 */}
              {ALERT_KINDS.map((kind) => ({ kind, label: alertMenuLabel(kind), icon: <AlertMenuIcon kind={kind} /> })).map((a) => (
                <button
                  key={a.kind}
                  type="button"
                  style={btnStyle}
                  onClick={() => {
                    if (activeSubmenu === 'selection-alert') {
                      // 用对应类型的提示块包裹选中的块
                      if (actions.inside('githubAlert')) editor.commands.updateAttributes('githubAlert', { kind: a.kind });
                      else wrapSelectionInBlock(editor, 'githubAlert', { kind: a.kind });
                    } else {
                      // 插入 GitHub 风格的彩色提示警告块
                      editor.chain().focus().insertContent({ type: 'githubAlert', attrs: { kind: a.kind }, content: [{ type: 'paragraph' }] }).run();
                    }
                    onClose();
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {a.icon}
                    <span>{a.label}</span>
                  </div>
                </button>
              ))}
            </>
          )}
        </div>
      )}
    </>
  );
}

