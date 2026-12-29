import { HIDE_SHORTCUTS } from '../../core/platform';
// NoteBoard 斜杠命令系统
// 采用悬展式（Flyout Submenu）二级子菜单（鼠标悬停/键盘右键直接在侧边展开，非点击跳转）
// 「清除格式」直接置于一级常用目录
// 兼顾全局模糊搜索直达能力（如直接输入 /h2, /ts, /todo, /bg 快速匹配执行）
// 详见 docs/09-开发路线图.md 8.7

import { useState, useEffect, useRef, type MutableRefObject, type ReactNode } from 'react';
import { ReactRenderer } from '@tiptap/react';
import { findSuggestionMatch, type SuggestionProps } from '@tiptap/suggestion';
import type { Editor, Range } from '@tiptap/core';
import { canSplit } from '@tiptap/pm/transform';
import {
  Heading,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  List,
  ListOrdered,
  CheckSquare,
  Table as TableIcon,
  Code2,
  Quote,
  Minus,
  Image as ImageIcon,
  Sigma,
  Workflow,
  Link2,
  Waypoints,
  Calendar,
  Clock,
  RemoveFormatting,
  ChevronRight,
  ChevronLeft,
  Boxes,
  BarChart3,
  ListCollapse,
  SquareCode,
  Columns2,
  Columns3,
  Columns4,
  Highlighter,
  Smile,
  Network,
} from 'lucide-react';
import { createDefaultMindmapCode } from './mindmapBlockDefault';
import { insertLocalImageWithDialog } from './imagePaste';
import { promptImageUrl } from '../../components/promptPresets';
import { useWindowStore } from '../../stores/windowStore';
import { emit } from '../../core/emitter';
import { insertWikiLinkInEditor } from '../wikilink/wikiLinkActions';
import { IS_MOBILE_UI } from '../../core/platform';
import { isTouchInteraction } from '../../core/inputModality';
import { DEFAULT_INFOGRAPHIC_CODE, INFOGRAPHIC_TEMPLATES } from '../infographic/infographicTemplates';
import { insertDetailsContent } from './detailsExtension';
import { insertColumnsBlock } from './columnsExtension';
import { insertCalloutBlock } from './calloutExtension';
import { ALERT_KINDS, AlertMenuIcon, alertMenuLabel, type AlertKind } from './alertExtension';
import { CALLOUT_EMOJI_GROUPS, CALLOUT_PRESETS, CalloutIconGlyph, CalloutPresetIcon } from './calloutPickers';
import { insertInlineEmoji } from './inlineEmoji';
import { Tooltip } from '../../components/Tooltip';
import { insertRawHtmlContent } from './rawHtmlBlockView';
import { CODE_LANGUAGES } from './codeLanguages';

/** 叶子具体执行命令项 */
export interface LeafCommandItem {
  id: string;
  label: string;
  description: string;
  groupId?: string;
  groupLabel?: string;
  aliases?: string[];
  shortcutHint?: string;
  icon: ReactNode;
  keywords?: string;
  /** 次级候选：仅精确命中别名时与常规命令同级，前缀/包含匹配排在常规命令之后 */
  secondary?: boolean;
  /** 低优先级候选（表情）：数量多，仅在精确命中或至少两个字符的前缀命中时靠前，其余匹配沉到末尾 */
  lowPriority?: boolean;
  /** 网格式二级菜单中的分组小标题（同组连续排列） */
  section?: string;
  action: (editor: Editor, range: Range) => void;
}

/** 一级分组定义 */
export interface GroupCommandItem {
  id: string;
  label: string;
  description: string;
  shortcutHint?: string;
  icon: ReactNode;
  isGroup: true;
  children: LeafCommandItem[];
  /** 二级菜单以图标网格呈现（表情），默认为列表 */
  layout?: 'grid';
}

export type MenuEntry =
  | { type: 'group'; item: GroupCommandItem }
  | { type: 'leaf'; item: LeafCommandItem };

// ── 叶子命令定义 ──

const HEADING_LEAFS: LeafCommandItem[] = [
  {
    id: 'heading1',
    label: '一级标题 (H1)',
    description: '最高层级大标题',
    groupId: 'headings',
    groupLabel: '标题',
    shortcutHint: '/h1',
    icon: <Heading1 size={17} />,
    aliases: ['h1', '1', 'biaoti1', 'bt1', 'heading1', 'title', 'yjbt'],
    keywords: '标题 一级标题 heading h1 biaoti yjbt',
    action: (editor, range) => editor.chain().focus().deleteRange(range).setNode('heading', { level: 1 }).run(),
  },
  {
    id: 'heading2',
    label: '二级标题 (H2)',
    description: '主要章节标题',
    groupId: 'headings',
    groupLabel: '标题',
    shortcutHint: '/h2',
    icon: <Heading2 size={17} />,
    aliases: ['h2', '2', 'biaoti2', 'bt2', 'heading2', 'subtitle', 'ejbt'],
    keywords: '标题 二级标题 heading h2 biaoti ejbt',
    action: (editor, range) => editor.chain().focus().deleteRange(range).setNode('heading', { level: 2 }).run(),
  },
  {
    id: 'heading3',
    label: '三级标题 (H3)',
    description: '小节与子要点标题',
    groupId: 'headings',
    groupLabel: '标题',
    shortcutHint: '/h3',
    icon: <Heading3 size={17} />,
    aliases: ['h3', '3', 'biaoti3', 'bt3', 'heading3', 'sjbt'],
    keywords: '标题 三级标题 heading h3 biaoti sjbt',
    action: (editor, range) => editor.chain().focus().deleteRange(range).setNode('heading', { level: 3 }).run(),
  },
  {
    id: 'heading4',
    label: '四级标题 (H4)',
    description: '子小节标题',
    groupId: 'headings',
    groupLabel: '标题',
    shortcutHint: '/h4',
    icon: <Heading4 size={17} />,
    aliases: ['h4', '4', 'biaoti4', 'bt4', 'heading4'],
    keywords: '标题 四级标题 heading h4 biaoti',
    action: (editor, range) => editor.chain().focus().deleteRange(range).setNode('heading', { level: 4 }).run(),
  },
  {
    id: 'heading5',
    label: '五级标题 (H5)',
    description: '细分内容标题',
    groupId: 'headings',
    groupLabel: '标题',
    shortcutHint: '/h5',
    icon: <Heading5 size={17} />,
    aliases: ['h5', '5', 'biaoti5', 'bt5', 'heading5'],
    keywords: '标题 五级标题 heading h5 biaoti',
    action: (editor, range) => editor.chain().focus().deleteRange(range).setNode('heading', { level: 5 }).run(),
  },
  {
    id: 'heading6',
    label: '六级标题 (H6)',
    description: '最低层级标题',
    groupId: 'headings',
    groupLabel: '标题',
    shortcutHint: '/h6',
    icon: <Heading6 size={17} />,
    aliases: ['h6', '6', 'biaoti6', 'bt6', 'heading6'],
    keywords: '标题 六级标题 heading h6 biaoti',
    action: (editor, range) => editor.chain().focus().deleteRange(range).setNode('heading', { level: 6 }).run(),
  },
];

const LIST_LEAFS: LeafCommandItem[] = [
  {
    id: 'taskList',
    label: '任务待办列表',
    description: '带有可勾选框的任务清单',
    groupId: 'lists',
    groupLabel: '列表',
    shortcutHint: '/todo',
    icon: <CheckSquare size={17} />,
    aliases: ['renwu', 'rw', 'todo', 'task', 'checkbox', 'daiban', 'db'],
    keywords: '任务 待办 task todo checkbox renwu daiban',
    action: (editor, range) => editor.chain().focus().deleteRange(range).toggleTaskList().run(),
  },
  {
    id: 'bulletList',
    label: '无序列表',
    description: '实心圆点项目符号列表',
    groupId: 'lists',
    groupLabel: '列表',
    shortcutHint: '/list',
    icon: <List size={17} />,
    aliases: ['wuxu', 'wx', 'list', 'bullet', 'ul', 'liebiao', 'lb'],
    keywords: '列表 无序列表 list bullet ul wuxu',
    action: (editor, range) => editor.chain().focus().deleteRange(range).toggleBulletList().run(),
  },
  {
    id: 'orderedList',
    label: '有序列表',
    description: '1, 2, 3 数字递增编号列表',
    groupId: 'lists',
    groupLabel: '列表',
    shortcutHint: '/ol',
    icon: <ListOrdered size={17} />,
    aliases: ['youxu', 'yx', 'list', 'ordered', 'ol', 'shuzi'],
    keywords: '列表 有序列表 编号 list ordered ol youxu',
    action: (editor, range) => editor.chain().focus().deleteRange(range).toggleOrderedList().run(),
  },
];

// GitHub 提示块：文案与图标取自 alertExtension，与工具栏、右键菜单保持一致
const ALERT_LEAF_CONFIG: Record<AlertKind, { description: string; shortcutHint: string; aliases: string[]; keywords: string }> = {
  note: {
    description: '用于补充说明或背景信息',
    shortcutHint: '/note',
    aliases: ['note', 'tishi', 'ts', 'info', 'alert'],
    keywords: '提示 note alert info tishi ts',
  },
  tip: {
    description: '提供操作技巧与最佳实践',
    shortcutHint: '/tip',
    aliases: ['tip', 'jianyi', 'jy', 'jiqiao', 'jq', 'alert'],
    keywords: '建议 技巧 tip jianyi jiqiao alert',
  },
  important: {
    description: '用户不应忽视的核心要点',
    shortcutHint: '/important',
    aliases: ['important', 'zhongyao', 'zy', 'point', 'alert'],
    keywords: '重要 关键 important zhongyao zy alert',
  },
  warning: {
    description: '需要特别警惕的注意事项',
    shortcutHint: '/warn',
    aliases: ['warning', 'warn', 'jinggao', 'jg', 'alert'],
    keywords: '警告 注意 warning alert warn jinggao jg',
  },
  caution: {
    description: '高风险操作或破坏性后果警示',
    shortcutHint: '/caution',
    aliases: ['caution', 'weixian', 'wx', 'danger', 'alert'],
    keywords: '危险 高危 caution danger weixian wx alert',
  },
};

const ALERT_LEAFS: LeafCommandItem[] = ALERT_KINDS.map((kind) => ({
  id: `alert${kind[0].toUpperCase()}${kind.slice(1)}`,
  label: alertMenuLabel(kind),
  description: ALERT_LEAF_CONFIG[kind].description,
  groupId: 'alerts',
  groupLabel: '提示块',
  shortcutHint: ALERT_LEAF_CONFIG[kind].shortcutHint,
  icon: <AlertMenuIcon kind={kind} size={17} />,
  aliases: ALERT_LEAF_CONFIG[kind].aliases,
  keywords: `GitHub 提示块 ${ALERT_LEAF_CONFIG[kind].keywords} github`,
  action: (editor: Editor, range: Range) => {
    editor.chain().focus().deleteRange(range).insertContent({ type: 'githubAlert', attrs: { kind }, content: [{ type: 'paragraph' }] }).run();
  },
}));

const TABLE_LEAFS: LeafCommandItem[] = [
  {
    id: 'table',
    label: '表格 (3x3)',
    description: '插入 3 行 3 列标准数据表格',
    groupId: 'tables',
    groupLabel: '表格',
    shortcutHint: '/table',
    icon: <TableIcon size={17} />,
    aliases: ['biaoge', 'bg', 'table', 'grid', '3x3'],
    keywords: '表格 table grid biaoge bg',
    action: (editor, range) => editor.chain().focus().deleteRange(range).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  {
    id: 'tableSmall',
    label: '表格 (2x2)',
    description: '插入 2 行 2 列紧凑表格',
    groupId: 'tables',
    groupLabel: '表格',
    shortcutHint: '/table2',
    icon: <TableIcon size={17} />,
    aliases: ['biaoge2', 'bg2', 'table2', '2x2'],
    keywords: '表格 紧凑表格 table small biaoge',
    action: (editor, range) => editor.chain().focus().deleteRange(range).insertTable({ rows: 2, cols: 2, withHeaderRow: true }).run(),
  },
  {
    id: 'tableLarge',
    label: '表格 (4x4)',
    description: '插入 4 行 4 列宽表格',
    groupId: 'tables',
    groupLabel: '表格',
    shortcutHint: '/table4',
    icon: <TableIcon size={17} />,
    aliases: ['biaoge4', 'bg4', 'table4', '4x4'],
    keywords: '表格 宽表格 table large 4x4 biaoge',
    action: (editor, range) => editor.chain().focus().deleteRange(range).insertTable({ rows: 4, cols: 4, withHeaderRow: true }).run(),
  },
];

const MATH_LEAFS: LeafCommandItem[] = [
  {
    id: 'mathInline',
    label: '行内公式 ($...$)',
    description: '嵌入行内的 KaTeX 数学公式',
    groupId: 'math',
    groupLabel: '公式与图表',
    shortcutHint: '/math',
    icon: <Sigma size={17} />,
    aliases: ['gongshi', 'gs', 'math', 'latex', 'inline', 'katex'],
    keywords: '公式 数学公式 math latex inline katex gongshi',
    action: (editor, range) => {
      editor.chain().focus().deleteRange(range).insertContent({ type: 'mathInline', attrs: { latex: 'E=mc^2' } }).run();
    },
  },
  {
    id: 'mathBlock',
    label: '块级公式 ($$...$$)',
    description: '独立成段居中的 KaTeX 数学公式块',
    groupId: 'math',
    groupLabel: '公式与图表',
    shortcutHint: '/blockmath',
    icon: <Sigma size={17} />,
    aliases: ['kuaijigongshi', 'kjgs', 'math', 'latex', 'block', 'katex'],
    keywords: '块级公式 数学公式 math latex block katex',
    action: (editor, range) => {
      editor.chain().focus().deleteRange(range).insertContent({ type: 'mathBlock', attrs: { latex: '' } }).run();
    },
  },
  {
    id: 'mermaid',
    label: 'Mermaid 图表',
    description: '流程图、时序图、状态图与类图等',
    groupId: 'math',
    groupLabel: '公式与图表',
    shortcutHint: '/mermaid',
    icon: <Workflow size={17} />,
    aliases: ['tubiao', 'tb', 'mermaid', 'diagram', 'chart', 'flowchart', 'tu'],
    keywords: '图表 流程图 mermaid diagram chart flowchart tubiao',
    action: (editor, range) => {
      editor.chain().focus().deleteRange(range).insertContent({ type: 'mermaidBlock', attrs: { code: 'graph TD\n  A[开始] --> B[处理]\n  B --> C[完成]' } }).run();
    },
  },
  {
    id: 'infographic',
    label: 'Infographic 信息图',
    description: '指标看板、时间线、流程步骤、对比表与图表',
    groupId: 'math',
    groupLabel: '公式与图表',
    shortcutHint: '/info',
    icon: <BarChart3 size={17} color="#3b82f6" />,
    aliases: ['infographic', 'info', 'xinxitu', 'xxt', 'kpi', 'timeline', 'funnel', 'comparison'],
    keywords: '信息图 infographic info xinxitu 指标 看板 时间线 流程 对比 漏斗 象限',
    action: (editor, range) => {
      editor.chain().focus().deleteRange(range).insertContent({ type: 'infographicBlock', attrs: { code: DEFAULT_INFOGRAPHIC_CODE } }).run();
    },
  },
  {
    id: 'mindmap',
    label: '思维导图',
    description: '可视化节点导图，支持多种结构布局与主题配色',
    groupId: 'math',
    groupLabel: '公式与图表',
    shortcutHint: '/mindmap',
    icon: <Network size={17} color="#f97316" />,
    aliases: ['mindmap', 'siwei', 'siweidaotu', 'swdt', 'naotu', 'nt', 'daotu', 'dt', 'xmind'],
    keywords: '思维导图 脑图 导图 mindmap xmind siweidaotu naotu',
    action: (editor, range) => {
      editor.chain().focus().deleteRange(range).insertContent({ type: 'mindmapBlock', attrs: { code: createDefaultMindmapCode() } }).run();
    },
  },
];

const INFOGRAPHIC_LEAFS: LeafCommandItem[] = INFOGRAPHIC_TEMPLATES.map((tmpl) => ({
  id: `info-${tmpl.id}`,
  label: tmpl.label,
  description: tmpl.description,
  groupId: 'infographics',
  groupLabel: '信息图模板',
  shortcutHint: `/info-${tmpl.id.slice(0, 4)}`,
  icon: <BarChart3 size={17} color="#3b82f6" />,
  aliases: ['info', 'infographic', 'xxt', tmpl.id],
  keywords: `信息图 ${tmpl.label} ${tmpl.description} infographic info`,
  action: (editor, range) => {
    editor.chain().focus().deleteRange(range).insertContent({ type: 'infographicBlock', attrs: { code: tmpl.code } }).run();
  },
}));

const DATETIME_LEAFS: LeafCommandItem[] = [
  {
    id: 'date',
    label: '当前日期',
    description: '插入当前日期（如 ' + new Date().toISOString().slice(0, 10) + '）',
    groupId: 'datetime',
    groupLabel: '日期时间',
    shortcutHint: '/date',
    icon: <Calendar size={17} />,
    aliases: ['riqi', 'rq', 'date', 'today', 'jinri'],
    keywords: '日期 今天 riqi rq date today',
    action: (editor, range) => {
      const d = new Date();
      const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      editor.chain().focus().deleteRange(range).insertContent(dateStr).run();
    },
  },
  {
    id: 'time',
    label: '当前时间',
    description: '插入当前时刻（如 ' + new Date().toTimeString().slice(0, 8) + '）',
    groupId: 'datetime',
    groupLabel: '日期时间',
    shortcutHint: '/time',
    icon: <Clock size={17} />,
    aliases: ['shijian', 'sj', 'time', 'now', 'xiansi'],
    keywords: '时间 时刻 time now shijian sj',
    action: (editor, range) => {
      const d = new Date();
      const timeStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
      editor.chain().focus().deleteRange(range).insertContent(timeStr).run();
    },
  },
  {
    id: 'datetime',
    label: '日期与时间',
    description: '插入完整日期时刻（如 ' + new Date().toISOString().slice(0, 10) + ' ' + new Date().toTimeString().slice(0, 8) + '）',
    groupId: 'datetime',
    groupLabel: '日期时间',
    shortcutHint: '/now',
    icon: <Calendar size={17} />,
    aliases: ['riqishijian', 'rqsj', 'datetime', 'now', 'dt'],
    keywords: '日期时间 日期 时间 datetime now riqishijian rqsj',
    action: (editor, range) => {
      const d = new Date();
      const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const timeStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
      editor.chain().focus().deleteRange(range).insertContent(`${dateStr} ${timeStr}`).run();
    },
  },
];

/** 独立常驻执行项定义 */
const CODE_BLOCK_LEAF: LeafCommandItem = {
  id: 'codeBlock',
  label: '代码块',
  description: '带语法高亮与语言切换的多行代码框',
  shortcutHint: '/code',
  icon: <Code2 size={17} />,
  // 具体语言（js、py 等）由 CODE_LANGUAGE_LEAFS 承接，直接插入对应语言的代码块
  aliases: ['daima', 'daimakuai', 'dm', 'code', 'codeblock', 'pre'],
  keywords: '代码 代码块 code codeblock daima dm',
  action: (editor, range) => editor.chain().focus().deleteRange(range).toggleCodeBlock().run(),
};

/** 指定语言的代码块（仅参与搜索联想：/java、/py 等直接插入带语言的代码块）；纯文本即通用代码块，不重复生成 */
const CODE_LANGUAGE_LEAFS: LeafCommandItem[] = CODE_LANGUAGES.filter((lang) => lang.value !== 'plaintext').map((lang) => ({
  id: `codeBlock-${lang.value}`,
  label: `${lang.label} 代码块`,
  description: `插入 ${lang.label} 语法高亮代码块`,
  groupId: 'codeLanguages',
  groupLabel: '代码块',
  shortcutHint: `/${lang.shortcut}`,
  icon: <Code2 size={17} />,
  aliases: [...new Set([lang.value, lang.shortcut, ...lang.aliases])],
  keywords: `代码 代码块 code codeblock daima ${lang.label}`,
  secondary: true,
  action: (editor, range) => editor.chain().focus().deleteRange(range).setCodeBlock({ language: lang.value }).run(),
}));

const BLOCKQUOTE_LEAF: LeafCommandItem = {
  id: 'blockquote',
  label: '引用块',
  description: '插入引述文字或要点摘录',
  shortcutHint: '/quote',
  icon: <Quote size={17} />,
  aliases: ['yinyong', 'yy', 'quote', 'blockquote'],
  keywords: '引用 quote blockquote yinyong yy',
  action: (editor, range) => editor.chain().focus().deleteRange(range).toggleBlockquote().run(),
};

const DETAILS_LEAF: LeafCommandItem = {
  id: 'details',
  label: '折叠块',
  description: '可展开/收起的内容块，兼容 GitHub 等平台',
  shortcutHint: '/fold',
  icon: <ListCollapse size={17} />,
  aliases: ['zhedie', 'zd', 'fold', 'details', 'collapse', 'toggle', 'zhankai', 'shouqi'],
  keywords: '折叠 折叠块 展开 收起 details summary collapse fold zhedie',
  action: (editor, range) => {
    editor.chain().focus().deleteRange(range).insertContent(insertDetailsContent()).run();
  },
};

/** 分栏卡片：两栏 / 三栏 / 四栏（插入后可在分栏工具栏中增减栏数，最多 6 栏） */
const COLUMNS_LEAFS: LeafCommandItem[] = [
  { count: 2, label: '两栏分栏', alias: 'col2', icon: <Columns2 size={17} /> },
  { count: 3, label: '三栏分栏', alias: 'col3', icon: <Columns3 size={17} /> },
  { count: 4, label: '四栏分栏', alias: 'col4', icon: <Columns4 size={17} /> },
].map(({ count, label, alias, icon }) => ({
  id: `columns${count}`,
  label,
  description: `并排的 ${count} 个卡片栏，可拖动调整栏宽，栏内支持任意 Markdown / HTML`,
  groupId: 'columns',
  groupLabel: '分栏卡片',
  shortcutHint: `/${alias}`,
  icon,
  aliases: [alias, `fl${count}`, `fenlan${count}`, ...(count === 2 ? ['fenlan', 'fl', 'columns', 'cols', 'col', 'lanmu'] : [])],
  keywords: `分栏 分列 多栏 卡片 并排 ${count}栏 columns column layout fenlan fl`,
  action: (editor: Editor, range: Range) => {
    insertColumnsBlock(editor, count, range);
  },
}));

/** 高亮块：常用颜色 + 图标组合（插入后可在块工具栏中随时更换颜色与图标） */
const CALLOUT_LEAFS: LeafCommandItem[] = CALLOUT_PRESETS.map((preset, index) => ({
  id: `callout-${preset.id}`,
  label: `${preset.label}高亮块`,
  description: `${preset.description}，块内支持任意 Markdown / HTML`,
  groupId: 'callout',
  groupLabel: '高亮块',
  shortcutHint: index === 0 ? '/highlight' : undefined,
  icon: <CalloutPresetIcon preset={preset} size={17} />,
  aliases:
    index === 0
      ? ['highlight', 'hl', 'gaoliang', 'gl', 'gaoliangkuai', 'glk', 'callout']
      : [`callout-${preset.id}`, `gl${preset.id}`],
  keywords: `高亮块 高亮 底色块 标注 highlight callout gaoliang ${preset.label} ${preset.description}`,
  action: (editor: Editor, range: Range) => {
    insertCalloutBlock(editor, preset, range);
  },
}));

/** 表情：写入标准 Unicode 表情字符，可视化模式下显示为与高亮块表情相同的 Noto 图案 */
const EMOJI_LEAFS: LeafCommandItem[] = CALLOUT_EMOJI_GROUPS.flatMap((group) => group.icons.map((emoji) => ({
  id: emoji.id,
  label: emoji.label,
  description: `插入表情 ${emoji.char}`,
  groupId: 'emoji',
  groupLabel: '表情',
  icon: <CalloutIconGlyph id={emoji.id} size={18} />,
  // 别名为英文名（如 /rocket、/thumbs-up），中文名经标签匹配
  aliases: [emoji.id.slice('emoji-'.length)],
  keywords: '表情 biaoqing bq emoji',
  lowPriority: true,
  section: group.label,
  action: (editor: Editor, range: Range) => {
    insertInlineEmoji(editor, emoji.char, range);
  },
})));

const RAW_HTML_LEAF: LeafCommandItem = {
  id: 'rawHtml',
  label: 'HTML 块',
  description: '直接书写 HTML（如居中标题、图文排版），按 GitHub 规则渲染',
  shortcutHint: '/html',
  icon: <SquareCode size={17} />,
  aliases: ['html', 'htm', 'yuanma', 'center', 'juzhong'],
  keywords: 'HTML html 源码 居中 排版 div center yuanma juzhong',
  action: (editor, range) => {
    editor.chain().focus().deleteRange(range).insertContent(insertRawHtmlContent()).run();
  },
};

const IMAGE_LOCAL_LEAF: LeafCommandItem = {
  id: 'image',
  label: '本地图片',
  description: '选择本地图片并自动保存到图片目录',
  shortcutHint: '/img',
  icon: <ImageIcon size={17} />,
  aliases: ['tupian', 'tp', 'image', 'img', 'photo', 'picture', 'bendi'],
  keywords: '图片 插入图片 本地图片 image img photo picture tupian tp bendi',
  action: (editor, range) => {
    editor.chain().focus().deleteRange(range).run();
    const activeKey = useWindowStore.getState().activeKey;
    if (activeKey) {
      insertLocalImageWithDialog(editor, activeKey);
    }
  },
};

const IMAGE_URL_LEAF: LeafCommandItem = {
  id: 'imageUrl',
  label: '网络图片',
  description: '通过在线网络 URL 插入图片',
  shortcutHint: '/urlimg',
  icon: <ImageIcon size={17} style={{ opacity: 0.7 }} />,
  aliases: ['urltp', 'wangluotp', 'imgurl', 'imageurl'],
  keywords: '网络图片 图片链接 image url img photo wangluo',
  action: (editor, range) => {
    // 先删掉斜杠指令文本再弹窗：取消时文档保持干净，确认后在原位置插入
    editor.chain().focus().deleteRange(range).run();
    void promptImageUrl().then((url) => {
      if (url && !editor.isDestroyed) {
        editor.chain().focus().setImage({ src: url }).run();
      }
    });
  },
};

const LINK_LEAF: LeafCommandItem = {
  id: 'link',
  label: '超链接',
  description: '插入网页链接或文档相对链接',
  shortcutHint: '/link',
  icon: <Link2 size={17} color="#3b82f6" />,
  aliases: ['link', 'url', 'lianjie', 'lj', 'chaolianjie', 'clj', 'http', 'https'],
  keywords: '超链接 链接 link url lianjie http https chaolianjie lj',
  action: (editor, range) => {
    editor.chain().focus().deleteRange(range).run();
    const activeKey = useWindowStore.getState().activeKey;
    if (activeKey) {
      emit('open-link-modal', { key: activeKey });
    }
  },
};

const WIKI_LINK_LEAF: LeafCommandItem = {
  id: 'wikiLink',
  label: '双向链接',
  description: '链接到仓库内的其它笔记',
  shortcutHint: '[[',
  icon: <Waypoints size={17} color="#8b5cf6" />,
  aliases: ['wiki', 'wikilink', 'shuanglian', 'sl', 'backlink', 'note', 'biji'],
  keywords: '双向链接 双链 笔记链接 反向链接 wiki wikilink shuanglian sl',
  // 弹窗中选择笔记、标题、显示名与链接 / 嵌入方式
  action: (editor, range) => {
    editor.chain().focus().deleteRange(range).run();
    void insertWikiLinkInEditor(editor, useWindowStore.getState().activeKey ?? '');
  },
};

const DIVIDER_LEAF: LeafCommandItem = {
  id: 'divider',
  label: '水平分割线',
  description: '插入 --- 横向视觉分隔线',
  shortcutHint: '/hr',
  icon: <Minus size={17} />,
  aliases: ['fengexian', 'fgx', 'fg', 'divider', 'hr', 'horizontal', 'line'],
  keywords: '分割线 分割 华丽分割线 divider hr fengexian',
  action: (editor, range) => editor.chain().focus().deleteRange(range).setHorizontalRule().run(),
};

const CLEAR_FORMAT_LEAF: LeafCommandItem = {
  id: 'clearFormat',
  label: '清除格式',
  description: '清除文本样式、高亮与多余格式',
  shortcutHint: '/clear',
  icon: <RemoveFormatting size={17} color="#ef4444" />,
  aliases: ['qingchu', 'qc', 'clear', 'clean', 'plain'],
  keywords: '清除格式 清空样式 clear clean format qingchu qc',
  action: (editor, range) => editor.chain().focus().deleteRange(range).unsetAllMarks().run(),
};

/** 一级菜单分组配置列表 */
const ROOT_GROUPS: GroupCommandItem[] = [
  {
    id: 'headings',
    label: '标题层级 (H1~H6)',
    description: '包含一级到六级标题',
    shortcutHint: '/h1~h6',
    icon: <Heading size={17} />,
    isGroup: true,
    children: HEADING_LEAFS,
  },
  {
    id: 'lists',
    label: '列表类型',
    description: '任务清单、无序圆点与有序编号',
    shortcutHint: '/todo, /list',
    icon: <List size={17} />,
    isGroup: true,
    children: LIST_LEAFS,
  },
  {
    id: 'alerts',
    label: 'GitHub 提示块',
    description: 'Note, Tip, Important, Warning, Caution',
    shortcutHint: '/alert',
    icon: <Boxes size={17} color="#3b82f6" />,
    isGroup: true,
    children: ALERT_LEAFS,
  },
  {
    id: 'callout',
    label: '高亮块',
    description: '带底色与图标的高亮块，颜色、图标可随时更换',
    shortcutHint: '/highlight',
    icon: <Highlighter size={17} color="#8b5cf6" />,
    isGroup: true,
    children: CALLOUT_LEAFS,
  },
  {
    id: 'columns',
    label: '分栏卡片',
    description: '两栏、三栏、四栏并排卡片，可拖动调整栏宽',
    shortcutHint: '/col2, /col3',
    icon: <Columns2 size={17} />,
    isGroup: true,
    children: COLUMNS_LEAFS,
  },
  {
    id: 'tables',
    label: '表格数据',
    description: '标准 3x3 表格、紧凑 2x2 与宽表格 4x4',
    shortcutHint: '/table',
    icon: <TableIcon size={17} />,
    isGroup: true,
    children: TABLE_LEAFS,
  },
  {
    id: 'math',
    label: '公式与图表',
    description: 'KaTeX 数学公式、Mermaid 流程图与思维导图',
    shortcutHint: '/math, /tb',
    icon: <Workflow size={17} />,
    isGroup: true,
    children: MATH_LEAFS,
  },
  {
    id: 'infographics',
    label: '信息图模板',
    description: '指标看板、时间线、步骤流程、对比表与漏斗',
    shortcutHint: '/info',
    icon: <BarChart3 size={17} color="#3b82f6" />,
    isGroup: true,
    children: INFOGRAPHIC_LEAFS,
  },
  {
    id: 'emoji',
    label: '表情',
    description: '插入标准 Unicode 表情，各平台通用',
    shortcutHint: '/emoji',
    icon: <Smile size={17} color="#f59e0b" />,
    isGroup: true,
    layout: 'grid',
    children: EMOJI_LEAFS,
  },
  {
    id: 'datetime',
    label: '日期时间',
    description: '当前日期、当前时刻、日期与时刻',
    shortcutHint: '/date, /time',
    icon: <Calendar size={17} />,
    isGroup: true,
    children: DATETIME_LEAFS,
  },
];

/** 全量叶子命令扁平池（优先级：标题 > 列表 > 代码块 > 各语言代码块 > 提示块 > 高亮块 > 引用块 > 折叠块 > 分栏 > HTML 块 > 表格 > 公式 > 信息图 > 图片 > 超链接 > 日期时间 > 分割线 > 清除格式 > 表情） */
const ALL_LEAFS: LeafCommandItem[] = [
  ...HEADING_LEAFS,
  ...LIST_LEAFS,
  CODE_BLOCK_LEAF,
  ...CODE_LANGUAGE_LEAFS,
  ...ALERT_LEAFS,
  ...CALLOUT_LEAFS,
  BLOCKQUOTE_LEAF,
  DETAILS_LEAF,
  ...COLUMNS_LEAFS,
  RAW_HTML_LEAF,
  ...TABLE_LEAFS,
  ...MATH_LEAFS,
  ...INFOGRAPHIC_LEAFS,
  IMAGE_LOCAL_LEAF,
  IMAGE_URL_LEAF,
  LINK_LEAF,
  WIKI_LINK_LEAF,
  ...DATETIME_LEAFS,
  DIVIDER_LEAF,
  CLEAR_FORMAT_LEAF,
  ...EMOJI_LEAFS,
];

/** 默认根级菜单项（严格遵循优先级：标题 > 列表 > 代码块 > GitHub提示 > 高亮块 > 引用块 > 折叠块 > 分栏 > HTML 块 > 表格 > 公式与图表 > 本地图片 > 网络图片 > 超链接 > 双向链接 > 表情 > 日期时间 > 分割线 > 清除格式） */
const ROOT_MENU_ENTRIES: MenuEntry[] = [
  { type: 'group', item: ROOT_GROUPS.find((g) => g.id === 'headings')! },
  { type: 'group', item: ROOT_GROUPS.find((g) => g.id === 'lists')! },
  { type: 'leaf', item: CODE_BLOCK_LEAF },
  { type: 'group', item: ROOT_GROUPS.find((g) => g.id === 'alerts')! },
  { type: 'group', item: ROOT_GROUPS.find((g) => g.id === 'callout')! },
  { type: 'leaf', item: BLOCKQUOTE_LEAF },
  { type: 'leaf', item: DETAILS_LEAF },
  { type: 'group', item: ROOT_GROUPS.find((g) => g.id === 'columns')! },
  { type: 'leaf', item: RAW_HTML_LEAF },
  { type: 'group', item: ROOT_GROUPS.find((g) => g.id === 'tables')! },
  { type: 'group', item: ROOT_GROUPS.find((g) => g.id === 'math')! },
  { type: 'leaf', item: IMAGE_LOCAL_LEAF },
  { type: 'leaf', item: IMAGE_URL_LEAF },
  { type: 'leaf', item: LINK_LEAF },
  { type: 'leaf', item: WIKI_LINK_LEAF },
  { type: 'group', item: ROOT_GROUPS.find((g) => g.id === 'emoji')! },
  { type: 'group', item: ROOT_GROUPS.find((g) => g.id === 'datetime')! },
  { type: 'leaf', item: DIVIDER_LEAF },
  { type: 'leaf', item: CLEAR_FORMAT_LEAF },
];

/** 全局打平搜索逻辑 */
function searchLeafCommands(query: string): LeafCommandItem[] {
  const q = query.toLowerCase().trim();
  if (!q) return ALL_LEAFS;

  const scored: { item: LeafCommandItem; score: number }[] = [];

  for (const item of ALL_LEAFS) {
    const label = item.label.toLowerCase();
    const desc = item.description.toLowerCase();
    const groupLabel = (item.groupLabel ?? '').toLowerCase();
    const keywords = (item.keywords ?? '').toLowerCase();
    const aliases = (item.aliases ?? []).map((a) => a.toLowerCase());

    let score = 0;
    if (item.lowPriority) {
      // 表情共 112 个：精确命中（/rocket、/庆祝）直接靠前；短前缀不抢占常规命令，模糊匹配沉底
      if (label === q || aliases.includes(q)) score = 140;
      else if (q.length >= 2 && (label.startsWith(q) || aliases.some((a) => a.startsWith(q)))) score = 65;
      else if (q.length >= 2 && (label.includes(q) || keywords.includes(q))) score = 40;
    } else if (item.secondary) {
      // 次级候选（具体语言代码块）：精确命中才与常规快捷词同级，前缀匹配低于常规命令的别名前缀，
      // 避免 /p、/t 等既有快捷词被 Python、TypeScript 抢占首位
      if (aliases.includes(q)) score = 150;
      else if (label.startsWith(q) || aliases.some((a) => a.startsWith(q))) score = 110;
      else if (label.includes(q) || aliases.some((a) => a.includes(q)) || keywords.includes(q)) score = 60;
    } else if (label.startsWith(q)) score = 160;
    else if (aliases.some((a) => a === q)) score = 150;
    else if (aliases.some((a) => a.startsWith(q))) score = 120;
    else if (label.includes(q)) score = 100 - label.indexOf(q);
    else if (aliases.some((a) => a.includes(q))) score = 80;
    else if (groupLabel.startsWith(q)) score = 75;
    else if (keywords.includes(q)) score = 70;
    else if (desc.includes(q)) score = 50;

    if (score > 0) {
      scored.push({ item, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.map((s) => s.item);
}

// 网格式二级菜单的列数：表情各分组数量均为 8 的倍数，按连续序号上下移动时列位置保持对齐
const SLASH_GRID_COLUMNS = 8;

/** 网格式二级菜单（表情）：按 section 分组排列图标，序号连续以便键盘按行列移动 */
function SlashGridSubmenu({
  items,
  selectedIndex,
  itemRefs,
  onHover,
  onExecute,
}: {
  items: LeafCommandItem[];
  selectedIndex: number;
  itemRefs: MutableRefObject<(HTMLButtonElement | null)[]>;
  onHover: (index: number) => void;
  onExecute: (leaf: LeafCommandItem) => void;
}) {
  // 相邻且 section 相同的项归为一组
  const sections: Array<{ label: string; entries: Array<{ leaf: LeafCommandItem; index: number }> }> = [];
  items.forEach((leaf, index) => {
    const label = leaf.section ?? '';
    const last = sections[sections.length - 1];
    if (last && last.label === label) last.entries.push({ leaf, index });
    else sections.push({ label, entries: [{ leaf, index }] });
  });

  return (
    <div style={{ padding: '0 2px 2px' }}>
      {sections.map((section) => (
        <div key={section.label}>
          {section.label && <div className="nb-callout-popover-title">{section.label}</div>}
          <div className="nb-callout-icon-grid nb-inline-emoji-grid" role="listbox" aria-label={section.label}>
            {section.entries.map(({ leaf, index }) => (
              <Tooltip key={leaf.id} content={leaf.label} side="top" sideOffset={4}>
                <button
                  ref={(el) => {
                    itemRefs.current[index] = el;
                  }}
                  type="button"
                  role="option"
                  aria-selected={index === selectedIndex}
                  aria-label={leaf.label}
                  className={`nb-callout-icon-cell${index === selectedIndex ? ' is-active' : ''}`}
                  onMouseEnter={() => onHover(index)}
                  onClick={() => onExecute(leaf)}
                >
                  {leaf.icon}
                </button>
              </Tooltip>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** 主菜单 300 + 间距 6 + 子菜单 290 + 两侧留白：窗口窄于此值时侧边子菜单左右都放不下 */
const SLASH_FLYOUT_MIN_VIEWPORT = 300 + 6 + 290 + 32;

/** 是否改用覆盖主面板的下钻式子页：移动端，或桌面窗口过窄（如极窄模式） */
function prefersSlashDrillDown(): boolean {
  return IS_MOBILE_UI || window.innerWidth < SLASH_FLYOUT_MIN_VIEWPORT;
}

/** 斜杠命令菜单组件（支持右键风格的悬展式二级菜单） */
function SlashMenu({
  command: executeLeaf,
  query,
}: SuggestionProps<unknown, LeafCommandItem>) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  // 当前鼠标或键盘悬展的二级分组 ID
  const [hoveredGroupId, setHoveredGroupId] = useState<string | null>(null);
  // 焦点是否位于悬展二级子菜单内部
  const [isFocusInSubmenu, setIsFocusInSubmenu] = useState(false);
  const [subSelectedIndex, setSubSelectedIndex] = useState(0);
  // 二级子菜单是否因右侧空间不足而向左翻转
  const [flipSubmenuLeft, setFlipSubmenuLeft] = useState(false);
  // 窄窗口子菜单改为下钻式子页（与移动端一致）；菜单存续期间不随窗口尺寸切换
  const [drillDown] = useState(prefersSlashDrillDown);
  // 二级子菜单的垂直布局：top 对齐到当前选中/悬展的一级项，maxHeight 限制以不撑出视口
  const [submenuLayout, setSubmenuLayout] = useState<{ top: number; maxHeight: number }>({
    top: 0,
    maxHeight: 370,
  });

  const containerRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const subItemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // 是否处于搜索模式
  const isSearching = Boolean(query && query.trim().length > 0);

  // 计算当前显示的根项或搜索项
  const displayedEntries: MenuEntry[] = isSearching
    ? searchLeafCommands(query).map((leaf) => ({ type: 'leaf', item: leaf }))
    : ROOT_MENU_ENTRIES;

  // 获取当前悬展的分组对象
  const activeGroup = ROOT_GROUPS.find((g) => g.id === hoveredGroupId);

  // 重算二级子菜单的垂直位置与最大高度：让子菜单顶部对齐到当前选中/悬展的一级项，
  // 同时根据选中项之下到视口底部（避开状态栏）的剩余空间限制 maxHeight，
  // 避免选中项靠下时子菜单被裁剪或挤出底部。水平方向顺便判断是否需要向左翻转。
  useEffect(() => {
    if (!activeGroup || !containerRef.current) return;
    const activeEl = itemRefs.current[selectedIndex];
    if (!activeEl) return;

    const containerRect = containerRef.current.getBoundingClientRect();
    const itemRect = activeEl.getBoundingClientRect();

    // 水平：右侧空间不足以容纳子菜单（290 + 12 间距）则左翻
    const spaceRight = window.innerWidth - containerRect.right;
    setFlipSubmenuLeft(spaceRight < 290 + 12);

    // 垂直：让子菜单顶部与选中项顶部对齐，最小不低于容器顶部
    const offsetTop = Math.max(0, Math.round(itemRect.top - containerRect.top));

    // 下方的可用空间 = 视口底部 - 状态栏 - 边距 - 选中项在视口中的 top
    const viewportHeight = window.innerHeight;
    const statusBarHeight = 36;
    const bottomPadding = 8;
    const spaceBelow = viewportHeight - statusBarHeight - bottomPadding - itemRect.top;
    // 上限仍维持原 370；列表至少保留 180px 防止只剩一截窄条，表情网格需要更高才能看清多行
    let maxHeight = Math.min(370, Math.floor(spaceBelow));
    let top = offsetTop;
    const minHeight = activeGroup.layout === 'grid' ? 330 : 180;
    if (maxHeight < minHeight) {
      // 下方放不下：整体上移，让子菜单底部贴住可用区域底边，而不是越出视口被裁掉（上移不越过顶部工具栏）
      const topbarHeight = 40;
      const shift = Math.min(minHeight - maxHeight, Math.max(0, Math.floor(itemRect.top - topbarHeight - bottomPadding)));
      top = offsetTop - shift;
      maxHeight += shift;
    }

    setSubmenuLayout({ top, maxHeight });
  }, [activeGroup, selectedIndex]);

  // query 变化时重置
  useEffect(() => {
    setSelectedIndex(0);
    setHoveredGroupId(null);
    setIsFocusInSubmenu(false);
    setSubSelectedIndex(0);
  }, [query]);

  // 主列表选中项滚动定位
  useEffect(() => {
    if (!isFocusInSubmenu) {
      const currentEl = itemRefs.current[selectedIndex];
      if (currentEl) {
        currentEl.scrollIntoView({ block: 'nearest' });
      }
    }
  }, [selectedIndex, isFocusInSubmenu]);

  // 子列表选中项滚动定位
  useEffect(() => {
    if (isFocusInSubmenu) {
      const subEl = subItemRefs.current[subSelectedIndex];
      if (subEl) {
        subEl.scrollIntoView({ block: 'nearest' });
      }
    }
  }, [subSelectedIndex, isFocusInSubmenu]);

  // 键盘导航
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      // 输入法组字期间，回车与方向键由输入法处理，避免误选插入命令。
      if (e.isComposing || displayedEntries.length === 0) return;

      if (isFocusInSubmenu && activeGroup) {
        // ── 焦点在二级子菜单中 ──
        const subCount = activeGroup.children.length;
        const isGrid = activeGroup.layout === 'grid';
        if (isGrid && e.key === 'ArrowDown') {
          // 网格：上下按整行移动，到边缘停住
          e.preventDefault();
          setSubSelectedIndex((i) => (i + SLASH_GRID_COLUMNS < subCount ? i + SLASH_GRID_COLUMNS : i));
        } else if (isGrid && e.key === 'ArrowUp') {
          e.preventDefault();
          setSubSelectedIndex((i) => (i - SLASH_GRID_COLUMNS >= 0 ? i - SLASH_GRID_COLUMNS : i));
        } else if (isGrid && e.key === 'ArrowRight') {
          e.preventDefault();
          setSubSelectedIndex((i) => Math.min(i + 1, subCount - 1));
        } else if (isGrid && e.key === 'ArrowLeft' && subSelectedIndex % SLASH_GRID_COLUMNS !== 0) {
          // 网格：非首列时左移一格；首列再按 ← 落入下方分支退回一级菜单
          e.preventDefault();
          setSubSelectedIndex((i) => i - 1);
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          setSubSelectedIndex((i) => (i + 1) % subCount);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          setSubSelectedIndex((i) => (i - 1 + subCount) % subCount);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          const targetLeaf = activeGroup.children[subSelectedIndex];
          if (targetLeaf) {
            executeLeaf(targetLeaf);
          }
        } else if (e.key === 'ArrowLeft' || e.key === 'Escape') {
          e.preventDefault();
          setIsFocusInSubmenu(false);
        }
      } else {
        // ── 焦点在一级主菜单中 ──
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          const nextIdx = (selectedIndex + 1) % displayedEntries.length;
          setSelectedIndex(nextIdx);
          const entry = displayedEntries[nextIdx];
          if (entry && entry.type === 'group') {
            setHoveredGroupId(entry.item.id);
            setSubSelectedIndex(0);
          } else {
            setHoveredGroupId(null);
          }
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          const prevIdx = (selectedIndex - 1 + displayedEntries.length) % displayedEntries.length;
          setSelectedIndex(prevIdx);
          const entry = displayedEntries[prevIdx];
          if (entry && entry.type === 'group') {
            setHoveredGroupId(entry.item.id);
            setSubSelectedIndex(0);
          } else {
            setHoveredGroupId(null);
          }
        } else if (e.key === 'ArrowRight') {
          const entry = displayedEntries[selectedIndex];
          if (entry && entry.type === 'group') {
            e.preventDefault();
            setHoveredGroupId(entry.item.id);
            setIsFocusInSubmenu(true);
            setSubSelectedIndex(0);
          }
        } else if (e.key === 'Enter') {
          e.preventDefault();
          const entry = displayedEntries[selectedIndex];
          if (!entry) return;
          if (entry.type === 'group') {
            // 回车展开并进入二级子菜单
            setHoveredGroupId(entry.item.id);
            setIsFocusInSubmenu(true);
            setSubSelectedIndex(0);
          } else {
            // 执行单项
            executeLeaf(entry.item);
          }
        }
      }
    };

    document.addEventListener('keydown', handleKey, true);
    return () => document.removeEventListener('keydown', handleKey, true);
  }, [displayedEntries, selectedIndex, isFocusInSubmenu, activeGroup, subSelectedIndex, executeLeaf]);

  if (displayedEntries.length === 0) {
    return (
      <div
        style={{
          background: 'var(--editor-surface, #ffffff)',
          border: '1px solid var(--editor-border, rgba(0,0,0,0.12))',
          borderRadius: 8,
          boxShadow: '0 8px 24px -4px rgba(0, 0, 0, 0.15)',
          padding: '12px 16px',
          fontSize: 13,
          color: 'var(--editor-text-secondary, #64748b)',
        }}
      >
        未找到匹配的命令
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      style={{
        position: 'relative',
        display: 'flex',
        alignItems: 'flex-start',
      }}
    >
      {/* ── 一级主菜单面板 ── */}
      <div
        style={{
          background: 'var(--editor-surface, #ffffff)',
          border: '1px solid var(--editor-border, rgba(0,0,0,0.12))',
          borderRadius: 8,
          boxShadow: '0 10px 30px -4px rgba(0, 0, 0, 0.18), 0 3px 8px -2px rgba(0, 0, 0, 0.1)',
          backdropFilter: 'blur(10px)',
          overflow: 'hidden',
          // 窄屏（手机）下不超出视口：弹层左侧固定留 16px，右侧同样保留 16px
          width: drillDown ? 'min(300px, calc(100vw - 32px))' : 300,
          maxHeight: 370,
          display: 'flex',
          flexDirection: 'column',
          zIndex: 10000,
        }}
      >
        <div
          style={{
            padding: '6px 10px',
            fontSize: 11,
            fontWeight: 600,
            color: 'var(--editor-text-secondary, #64748b)',
            borderBottom: '1px solid var(--editor-border, rgba(0,0,0,0.06))',
            background: 'var(--editor-bg, rgba(0,0,0,0.02))',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <span>{isSearching ? `搜索命令: "${query}"` : '插入块或命令'}</span>
          {!HIDE_SHORTCUTS && !drillDown && <span style={{ fontSize: 10, opacity: 0.8 }}>↑↓ 移动 · → 伸展子项</span>}
        </div>

        <div
          style={{
            overflowY: 'auto',
            padding: '4px',
            maxHeight: 330,
          }}
        >
          {displayedEntries.map((entry, index) => {
            const isSelected = index === selectedIndex && !isFocusInSubmenu;
            const isGroup = entry.type === 'group';
            const isGroupHovered = isGroup && hoveredGroupId === entry.item.id;
            const { item } = entry;

            return (
              <button
                key={item.id}
                ref={(el) => {
                  itemRefs.current[index] = el;
                }}
                type="button"
                aria-label={!HIDE_SHORTCUTS && item.shortcutHint ? `快捷触发词：${item.shortcutHint}` : undefined}
                onMouseEnter={() => {
                  // 触屏补发的兼容 mouseenter 不参与悬展：移动端二级菜单会覆盖在主面板上，
                  // 若在 click 之前就弹出，同一次点按可能落到刚出现的子项上被误执行
                  if (isTouchInteraction()) return;
                  setSelectedIndex(index);
                  if (isGroup) {
                    setHoveredGroupId(item.id);
                    setSubSelectedIndex(0);
                  } else {
                    setHoveredGroupId(null);
                  }
                  setIsFocusInSubmenu(false);
                }}
                onClick={() => {
                  if (isGroup) {
                    setSelectedIndex(index);
                    setHoveredGroupId(item.id);
                    setIsFocusInSubmenu(true);
                    setSubSelectedIndex(0);
                  } else {
                    executeLeaf(item as LeafCommandItem);
                  }
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  width: '100%',
                  padding: '7px 10px',
                  textAlign: 'left',
                  border: 'none',
                  background:
                    isSelected || isGroupHovered
                      ? 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))'
                      : 'transparent',
                  borderRadius: 6,
                  color: 'var(--editor-text, #1e293b)',
                  cursor: 'pointer',
                  transition: 'background 100ms ease',
                  userSelect: 'none',
                }}
              >
                {/* 图标 */}
                <div
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 6,
                    background:
                      isSelected || isGroupHovered
                        ? 'var(--editor-surface, #ffffff)'
                        : 'var(--editor-bg, rgba(0,0,0,0.04))',
                    border: '1px solid var(--editor-border, rgba(0,0,0,0.08))',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color:
                      isSelected || isGroupHovered
                        ? 'var(--accent-500, #3b82f6)'
                        : 'var(--editor-text-secondary, #475569)',
                    flexShrink: 0,
                  }}
                >
                  {item.icon}
                </div>

                {/* 文本 */}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      fontSize: 13,
                      fontWeight: 500,
                      lineHeight: 1.3,
                    }}
                  >
                    <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {item.label}
                    </span>
                    {!isGroup && 'groupLabel' in item && item.groupLabel && isSearching && (
                      <span
                        style={{
                          fontSize: 10,
                          padding: '1px 4px',
                          borderRadius: 3,
                          background: 'rgba(59, 130, 246, 0.1)',
                          color: 'var(--accent-500, #3b82f6)',
                          marginLeft: 6,
                          flexShrink: 0,
                        }}
                      >
                        {item.groupLabel}
                      </span>
                    )}
                  </div>
                  <div
                    style={{
                      fontSize: 11,
                      color: 'var(--editor-text-secondary, #64748b)',
                      lineHeight: 1.2,
                      marginTop: 1,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {item.description}
                  </div>
                </div>

                {/* 主菜单和子菜单的斜杠触发词统一使用 12px。 */}
                {!HIDE_SHORTCUTS && item.shortcutHint && (
                  <span
                    style={{
                      fontSize: 12,
                      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                      padding: '2px 6px',
                      borderRadius: 4,
                      background:
                        isSelected || isGroupHovered
                          ? 'rgba(59, 130, 246, 0.15)'
                          : 'var(--editor-bg, rgba(0, 0, 0, 0.05))',
                      color:
                        isSelected || isGroupHovered
                          ? 'var(--accent-500, #3b82f6)'
                          : 'var(--editor-text-secondary, #64748b)',
                      fontWeight: 500,
                      flexShrink: 0,
                      letterSpacing: '0.01em',
                      transition: 'all 120ms ease',
                    }}
                  >
                    {item.shortcutHint}
                  </span>
                )}

                {/* 悬展箭头 */}
                {isGroup && (
                  <ChevronRight
                    size={15}
                    style={{
                      color:
                        isSelected || isGroupHovered
                          ? 'var(--accent-500, #3b82f6)'
                          : 'var(--editor-text-secondary, #94a3b8)',
                      flexShrink: 0,
                      marginLeft: -2,
                    }}
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* ── 伸展式二级子菜单面板 (Flyout Submenu) ──
          移动端屏宽放不下侧边浮层（左右翻转都会落到屏幕外），改为覆盖主面板的下钻式子页，
          且仅在进入子菜单（点按 / 回车 / →）后显示，键盘在一级项间移动时不遮挡主列表 */}
      {!isSearching && activeGroup && (!drillDown || isFocusInSubmenu) && (
        <div
          onMouseEnter={() => setIsFocusInSubmenu(true)}
          style={{
            position: 'absolute',
            ...(drillDown
              ? { top: 0, left: 0, right: 0, bottom: 0 }
              : {
                  top: submenuLayout.top,
                  ...(flipSubmenuLeft
                    ? { right: 'calc(100% + 6px)' }
                    : { left: 'calc(100% + 6px)' }),
                  width: 290,
                  maxHeight: submenuLayout.maxHeight,
                }),
            background: 'var(--editor-surface, #ffffff)',
            border: '1px solid var(--editor-border, rgba(0,0,0,0.12))',
            borderRadius: 8,
            boxShadow: '0 10px 30px -4px rgba(0, 0, 0, 0.2), 0 3px 8px -2px rgba(0, 0, 0, 0.08)',
            backdropFilter: 'blur(10px)',
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
            zIndex: 10001,
          }}
        >
          <div
            style={{
              padding: '6px 10px',
              fontSize: 11,
              fontWeight: 600,
              color: 'var(--accent-500, #3b82f6)',
              borderBottom: '1px solid var(--editor-border, rgba(0,0,0,0.06))',
              background: 'var(--editor-bg, rgba(0,0,0,0.02))',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            {drillDown ? (
              // 下钻子页（移动端 / 窄窗口）：标题即返回按钮
              <button
                type="button"
                className="nb-slash-submenu-back"
                onClick={() => {
                  setIsFocusInSubmenu(false);
                  setHoveredGroupId(null);
                }}
              >
                <ChevronLeft size={14} />
                <span>{activeGroup.label}</span>
              </button>
            ) : (
              <span>{activeGroup.label}</span>
            )}
            <span style={{ fontSize: 10, color: 'var(--editor-text-secondary, #64748b)' }}>
              {/* 网格只有图案没有文字：键盘移动时在标题栏显示当前项名称 */}
              {activeGroup.layout === 'grid' && isFocusInSubmenu && activeGroup.children[subSelectedIndex]
                ? activeGroup.children[subSelectedIndex].label
                : `${activeGroup.children.length} 个选项`}
            </span>
          </div>

          <div
            style={{
              overflowY: 'auto',
              padding: '4px',
              flex: 1,
              minHeight: 0,
            }}
          >
            {activeGroup.layout === 'grid' ? (
              <SlashGridSubmenu
                items={activeGroup.children}
                selectedIndex={isFocusInSubmenu ? subSelectedIndex : -1}
                itemRefs={subItemRefs}
                onHover={(subIdx) => {
                  setIsFocusInSubmenu(true);
                  setSubSelectedIndex(subIdx);
                }}
                onExecute={executeLeaf}
              />
            ) : activeGroup.children.map((subLeaf, subIdx) => {
              const isSubSelected = isFocusInSubmenu && subIdx === subSelectedIndex;

              return (
                <button
                  key={subLeaf.id}
                  ref={(el) => {
                    subItemRefs.current[subIdx] = el;
                  }}
                  type="button"
                  aria-label={subLeaf.shortcutHint ? `快捷触发词：${subLeaf.shortcutHint}` : undefined}
                  onMouseEnter={() => {
                    setIsFocusInSubmenu(true);
                    setSubSelectedIndex(subIdx);
                  }}
                  onClick={() => executeLeaf(subLeaf)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    width: '100%',
                    padding: '7px 10px',
                    textAlign: 'left',
                    border: 'none',
                    background: isSubSelected
                      ? 'var(--editor-selection-background, rgba(59, 130, 246, 0.12))'
                      : 'transparent',
                    borderRadius: 6,
                    color: 'var(--editor-text, #1e293b)',
                    cursor: 'pointer',
                    transition: 'background 100ms ease',
                    userSelect: 'none',
                  }}
                >
                  <div
                    style={{
                      width: 26,
                      height: 26,
                      borderRadius: 5,
                      background: isSubSelected
                        ? 'var(--editor-surface, #ffffff)'
                        : 'var(--editor-bg, rgba(0,0,0,0.04))',
                      border: '1px solid var(--editor-border, rgba(0,0,0,0.08))',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: isSubSelected
                        ? 'var(--accent-500, #3b82f6)'
                        : 'var(--editor-text-secondary, #475569)',
                      flexShrink: 0,
                    }}
                  >
                    {subLeaf.icon}
                  </div>

                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 12.5,
                        fontWeight: 500,
                        lineHeight: 1.3,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {subLeaf.label}
                    </div>
                    <div
                      style={{
                        fontSize: 11,
                        color: 'var(--editor-text-secondary, #64748b)',
                        lineHeight: 1.2,
                        marginTop: 1,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {subLeaf.description}
                    </div>
                  </div>

                  {/* 二级菜单快捷斜杠触发命令优雅 Badge */}
                  {subLeaf.shortcutHint && (
                    <span
                      style={{
                        fontSize: 12,
                        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                        padding: '1px 5px',
                        borderRadius: 3,
                        background: isSubSelected
                          ? 'rgba(59, 130, 246, 0.15)'
                          : 'var(--editor-bg, rgba(0, 0, 0, 0.05))',
                        color: isSubSelected
                          ? 'var(--accent-500, #3b82f6)'
                          : 'var(--editor-text-secondary, #64748b)',
                        fontWeight: 500,
                        flexShrink: 0,
                        letterSpacing: '0.01em',
                        transition: 'all 120ms ease',
                      }}
                    >
                      {subLeaf.shortcutHint}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/** 执行续行开头的命令时，把段内换行转为段落边界，并更新命令范围。 */
function splitCommandLine(editor: Editor, range: Range): Range {
  const { state } = editor;
  const $trigger = state.doc.resolve(range.from);
  if ($trigger.parent.type.name !== 'paragraph') return range;

  // 保留触发符前的缩进，把行内节点视为正文，避免把行中命令当作续行开头。
  const beforeTrigger = $trigger.parent.textBetween(0, $trigger.parentOffset, '', '\0');
  const linePrefix = /\n[ \t]*$/.exec(beforeTrigger)?.[0];
  if (!linePrefix) return range;

  const breakPos = range.from - linePrefix.length;
  const tr = state.tr.delete(breakPos, breakPos + 1);
  if (!canSplit(tr.doc, breakPos)) return range;

  tr.split(breakPos);
  const newRange = { from: tr.mapping.map(range.from), to: tr.mapping.map(range.to) };
  editor.view.dispatch(tr);
  return newRange;
}

/** 斜杠命令 suggestion 配置 */
export const slashSuggestion = {
  char: '/',
  // 正文单次回车会在当前段落写入换行字符，续行开头也是触发位置。
  allowedPrefixes: [' ', '\n'],
  // 两种触发符共用一个联想状态，按光标前最近的触发符匹配，保留原字符和命令范围。
  findSuggestionMatch: (config: Parameters<typeof findSuggestionMatch>[0]) => {
    const text = config.$position.nodeBefore?.text;
    if (!text) return null;

    const slashIndex = text.lastIndexOf(config.char);
    const commaIndex = text.lastIndexOf('、');
    if (slashIndex === -1 && commaIndex === -1) return null;

    return findSuggestionMatch({ ...config, char: commaIndex > slashIndex ? '、' : config.char });
  },
  items: ({ query }: { query: string }) => {
    return searchLeafCommands(query).map((i) => ({ label: i.label, id: i.id }));
  },
  // 鼠标和键盘确认均从这里执行，打开、搜索或取消菜单时不改段落。
  command: ({ editor, range, props }: { editor: Editor; range: Range; props: LeafCommandItem }) => {
    props.action(editor, splitCommandLine(editor, range));
  },
  render: () => {
    let component: ReactRenderer | null = null;
    let popup: HTMLElement | null = null;

    // 精确计算斜杠菜单弹出位置，自动避开底部状态栏与顶部工具栏
    const updatePosition = (props: SuggestionProps) => {
      if (!props.clientRect || !popup) return;
      const rect = props.clientRect();
      if (!rect) return;

      const menuWidth = 300;
      const submenuWidth = 270;
      const windowWidth = window.innerWidth;
      // 下钻式子页覆盖在主面板上，只需容纳主面板本身
      const totalWidth = prefersSlashDrillDown() ? menuWidth : menuWidth + 6 + submenuWidth; // ~576px
      const menuHeight = 370;
      const statusbarHeight = 36;
      const topbarHeight = 40;
      const windowHeight = window.innerHeight;

      // 1. 水平位置计算：优先跟随光标，若右侧空间不足则向左移动，确保二级子菜单完整显示
      let left = rect.left;
      if (left + totalWidth > windowWidth - 16) {
        left = Math.max(16, windowWidth - totalWidth - 16);
      }
      if (left < 16) {
        left = 16;
      }

      // 2. 垂直位置计算：判断下方是否有足够空间（扣除底部状态栏高度）
      const spaceBelow = windowHeight - statusbarHeight - rect.bottom - 8;
      const spaceAbove = rect.top - topbarHeight - 8;

      // 判断是否在光标上方展开：下方空间不足且上方空间更大时向上展开
      const isAbove = spaceBelow < menuHeight && (spaceAbove >= menuHeight || spaceAbove >= spaceBelow);

      if (isAbove) {
        // 向上展开：将底部锚定在光标上方 8px，使用 bottom 定位使筛选时内容变少自适应贴近光标
        popup.style.top = 'auto';
        popup.style.bottom = `${Math.round(windowHeight - rect.top + 8)}px`;
        const maxAvailableHeight = Math.max(100, spaceAbove);
        popup.style.maxHeight = `${Math.min(menuHeight, maxAvailableHeight)}px`;
      } else {
        // 向下展开：将顶部锚定在光标下方 8px，使用 top 定位
        popup.style.bottom = 'auto';
        popup.style.top = `${Math.round(rect.bottom + 8)}px`;
        const maxAvailableHeight = Math.max(100, spaceBelow);
        popup.style.maxHeight = `${Math.min(menuHeight, maxAvailableHeight)}px`;
      }

      popup.style.left = `${Math.round(left)}px`;
      popup.style.right = 'auto';
    };

    return {
      onStart: (props: SuggestionProps) => {
        component = new ReactRenderer(SlashMenu, {
          props,
          editor: props.editor,
        });

        if (props.clientRect && component.element) {
          popup = document.createElement('div');
          popup.style.position = 'fixed';
          // 挂在 body 下：层级需高于多维表格单元格编辑弹层（100002），否则菜单被遮罩挡住
          popup.style.zIndex = '100005';
          updatePosition(props);
          popup.appendChild(component.element);
          document.body.appendChild(popup);
        }
      },
      onUpdate: (props: SuggestionProps) => {
        component?.updateProps(props);
        if (props.clientRect && popup) {
          updatePosition(props);
        }
      },
      onKeyDown: (props: { event: KeyboardEvent }) => {
        if (props.event.key === 'Escape') {
          if (popup) {
            popup.remove();
            popup = null;
          }
          return true;
        }
        return false;
      },
      onExit: () => {
        if (popup) {
          popup.remove();
          popup = null;
        }
        component?.destroy();
        component = null;
      },
    };
  },
};


