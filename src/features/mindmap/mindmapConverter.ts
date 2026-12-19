// NoteBoard 思维导图转换器
// 支持 NoteBoard 节点树 ⇄ XMind 格式 ⇄ Markdown 大纲双向转换
// 支持动态 import('jszip') 导入/导出 .xmind 压缩包
// 详见 docs/09-开发路线图.md

import { createExpansionGuard } from '../export/textExpansion';
import type {
  MindNode,
  MindmapDocumentData,
  MindmapEdgeStyle,
  MindmapLayout,
  XMindContentJson,
  XMindRelationship,
  XMindTopic,
  XMindSheet,
} from './mindmapTypes';
import { normalizeMarks } from './mindmapRichText';
import { normalizeNodeColor } from './mindmapNodeColors';
import { appendWithLimit, fileLinkName, MAX_NODE_FILES, MAX_NODE_IMAGES, normalizeNodeFiles, normalizeNodeImages } from './mindmapAttachments';
import { normalizeNodeStructures, pruneMindmapStructures, resolveRangeIndexes } from './mindmapStructures';
import { resolveBalancedSides } from './mindmapLayout';
import { cloneMindmapTree, findMindNode, findMindNodeParent, getMindmapTreeStats, getTopLevelMindNodeIds, mapMindmapTree, stringifyMindmapJson, walkMindNodes } from './mindmapTree';

/** 合法布局枚举（用于反序列化时的防御性校验） */
const VALID_LAYOUTS: MindmapLayout[] = [
  'right',
  'left',
  'balanced',
  'tree',
  'tree-up',
  'indent-right',
  'indent-left',
  'timeline',
  'fishbone',
];

/** 合法连线样式枚举 */
const VALID_EDGE_STYLES: MindmapEdgeStyle[] = ['curve', 'straight', 'elbow'];

export const DEFAULT_MINDMAP_LAYOUT: MindmapLayout = 'right';
export const DEFAULT_MINDMAP_THEME = 'classic';

/** 文档级外观元信息（布局 + 配色主题 + 连线样式 + 双向导图平衡选项） */
export interface MindmapDocumentMeta {
  layout: MindmapLayout;
  theme: string;
  /** 未设置时跟随配色主题 */
  edgeStyle?: MindmapEdgeStyle;
  /** 双向导图是否开启平衡分布（默认 false，允许自由分布） */
  balanced?: boolean;
}

let nextNodeId = 1;
export function generateNodeId(): string {
  return `node-${Date.now()}-${nextNodeId++}`;
}

/**
 * 创建默认空白思维导图根节点
 */
export function createDefaultMindmap(title = '中心主题'): MindNode {
  return {
    id: 'root',
    text: title,
    isExpanded: true,
    children: [
      {
        id: generateNodeId(),
        text: '主要分支 1',
        isExpanded: true,
        children: [
          { id: generateNodeId(), text: '子分支 1.1', children: [] },
          { id: generateNodeId(), text: '子分支 1.2', children: [] },
        ],
      },
      {
        id: generateNodeId(),
        text: '主要分支 2',
        isExpanded: true,
        children: [
          { id: generateNodeId(), text: '子分支 2.1', children: [] },
        ],
      },
      {
        id: generateNodeId(),
        text: '主要分支 3',
        isExpanded: true,
        children: [],
      },
    ],
  };
}

/**
 * 解析文档内容为思维导图节点树
 */
export function parseMindmapDocument(content: string): MindNode {
  const trimmed = content.trim();
  if (!trimmed) {
    return createDefaultMindmap();
  }

  // 1. 尝试按 JSON 解析
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      // 若为 NoteBoard Mindmap 格式（标题允许为空字符串）
      if (parsed.root && typeof parsed.root === 'object' && typeof parsed.root.text === 'string') {
        return withPrunedStructures(normalizeNode(parsed.root));
      }
      // 若直接为 MindNode
      if (typeof parsed.text === 'string' && Array.isArray(parsed.children)) {
        return withPrunedStructures(normalizeNode(parsed));
      }
      // 若为 XMind content.json 数组
      if (Array.isArray(parsed) && parsed[0]?.rootTopic) {
        return xmindTopicToMindNode(parsed[0].rootTopic);
      }
    } catch {
      // 忽略，转为 Markdown 解析
    }
  }

  // 2. 尝试按 Markdown 列表与大纲解析
  return markdownToMindNode(trimmed);
}

/** 清理概要 / 外框 / 联系线的失效引用后返回同一棵树 */
function withPrunedStructures(root: MindNode): MindNode {
  pruneMindmapStructures(root);
  return root;
}

/**
 * 确保节点属性完整
 */
function normalizeNode(node: Partial<MindNode>): MindNode {
  return mapMindmapTree(node, (source) => Array.isArray(source.children) ? source.children : [], (source) => ({
    id: source.id || generateNodeId(),
    text: source.text || '',
    icon: source.icon,
    note: source.note,
    // 多图与文件链接：兼容旧版单图 image 字段，并按上限截断
    images: normalizeNodeImages(source),
    files: normalizeNodeFiles(source.files),
    color: source.color,
    // 仅保留合法的手动宽度
    width:
      typeof source.width === 'number' && Number.isFinite(source.width) && source.width > 0
        ? source.width
        : undefined,
    // 富文本标记按文本长度裁剪校验；对齐与图片显示方式只接受合法枚举
    marks: normalizeMarks(source.marks, (source.text || '').length),
    textAlign: source.textAlign === 'left' || source.textAlign === 'center' ? source.textAlign : undefined,
    imageFit: source.imageFit === 'original' || source.imageFit === 'fill' ? source.imageFit : undefined,
    // 节点背景色 / 文字颜色只接受十六进制色
    fillColor: normalizeNodeColor(source.fillColor),
    textColor: normalizeNodeColor(source.textColor),
    // 概要 / 外框 / 联系线只保留结构合法的条目；概要主题子树按同一规则规范化
    ...normalizeNodeStructures(source, normalizeNode),
    side: source.side === 'left' || source.side === 'right' ? source.side : undefined,
    isExpanded: source.isExpanded !== false,
    children: [],
  }));
}

/**
 * 序列化思维导图为 JSON 文本
 * @param meta 文档级外观元信息（布局与配色主题），缺省时回退到默认外观
 */
export function serializeMindmapDocument(
  root: MindNode,
  meta?: { layout?: MindmapLayout; theme?: string; edgeStyle?: MindmapEdgeStyle; balanced?: boolean },
): string {
  const doc: MindmapDocumentData = {
    version: 1,
    root,
    layout: meta?.layout ?? DEFAULT_MINDMAP_LAYOUT,
    theme: meta?.theme ?? DEFAULT_MINDMAP_THEME,
  };
  // 连线样式只在显式选择时写入，缺省跟随主题
  if (meta?.edgeStyle) doc.edgeStyle = meta.edgeStyle;
  // 平衡导图开关仅在显式开启时写入，保证向后兼容
  if (meta?.balanced) doc.balanced = true;
  // 大图/深图使用用户确认的紧凑格式；显式栈同时避免合法深层树触发原生 stringify 栈溢出。
  const stats = getMindmapTreeStats(root);
  return stats.maxDepth > 100 ? stringifyMindmapJson(doc, false, withLegacySummaryText)
    : JSON.stringify(doc, (_key, value) => withLegacySummaryText(value), stats.nodeCount <= 500 ? 2 : undefined);
}

/**
 * 概要写入文件时额外带上概要主题的标题 text：旧版 NoteBoard 只认 text 字段，
 * 用旧版打开新文档时概要文字仍然可见（概要主题的子节点旧版无法显示）
 */
function withLegacySummaryText(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const item = value as { topic?: unknown; startId?: unknown; endId?: unknown };
  if (typeof item.startId !== 'string' || typeof item.endId !== 'string' || !item.topic || typeof item.topic !== 'object') return value;
  const topic = item.topic as MindNode;
  return { ...item, text: topic.text ?? '' };
}

/**
 * 仅读取文档级外观元信息（布局、配色主题与连线样式），不构建节点树
 * 非 JSON 文档（如 Markdown 大纲）统一返回默认外观
 */
export function parseMindmapDocumentMeta(content: string): MindmapDocumentMeta {
  const meta: MindmapDocumentMeta = {
    layout: DEFAULT_MINDMAP_LAYOUT,
    theme: DEFAULT_MINDMAP_THEME,
  };
  const trimmed = (content || '').trim();
  if (!trimmed.startsWith('{')) return meta;

  try {
    const parsed = JSON.parse(trimmed) as Partial<MindmapDocumentData>;
    if (parsed && typeof parsed === 'object') {
      if (typeof parsed.layout === 'string' && VALID_LAYOUTS.includes(parsed.layout as MindmapLayout)) {
        meta.layout = parsed.layout as MindmapLayout;
      }
      if (typeof parsed.theme === 'string' && parsed.theme.trim()) {
        meta.theme = parsed.theme;
      }
      if (
        typeof parsed.edgeStyle === 'string' &&
        VALID_EDGE_STYLES.includes(parsed.edgeStyle as MindmapEdgeStyle)
      ) {
        meta.edgeStyle = parsed.edgeStyle as MindmapEdgeStyle;
      }
      if (parsed.balanced === true) {
        meta.balanced = true;
      }
    }
  } catch {
    // 非法 JSON 时回退默认外观
  }
  return meta;
}

/**
 * XMind Topic 转换为 NoteBoard MindNode
 */
export function xmindTopicToMindNode(topic: XMindTopic): MindNode {
  // 显式栈保留全部层级，不再因单链主题过深而在转换阶段溢出。
  return mapMindmapTree(topic, (source) => source.children?.attached ?? [], (source) => ({
    id: source.id || generateNodeId(),
    text: typeof source.title === 'string' ? source.title : '分支',
    icon: source.markers?.[0]?.markerId,
    note: source.notes?.plain?.content ?? source.note?.plain?.content,
    images: source.image?.src ? [source.image.src] : undefined,
    isExpanded: source.branch !== 'folded',
    children: [],
  }));
}

/**
 * XMind content.json 整体转换为 MindNode
 */
export function xmindJsonToMindNode(sheets: XMindSheet[]): MindNode {
  if (!sheets || sheets.length === 0 || !sheets[0].rootTopic) {
    return createDefaultMindmap();
  }
  return xmindTopicToMindNode(sheets[0].rootTopic);
}

/**
 * NoteBoard MindNode 转换为 XMind Topic（含外框与概要；联系线属于画布级，见 mindNodeToXmindJson）
 */
export function mindNodeToXmindTopic(node: MindNode): XMindTopic {
  const create = (source: MindNode): XMindTopic => {
    const topic: XMindTopic = { id: source.id, title: source.text };
    if (source.icon) topic.markers = [{ markerId: source.icon }];
    // XMind 每个主题只支持一张图片，导出第一张
    if (source.images?.[0]) topic.image = { src: source.images[0] };
    if (source.note) {
      topic.notes = { plain: { content: source.note } };
      // 旧版 NoteBoard 读取 note，官方 XMind 读取 notes，同时写入以保留双方兼容。
      topic.note = { plain: { content: source.note } };
    }
    if (source.isExpanded === false) topic.branch = 'folded';
    // 外框：XMind 以子主题下标区间 "(起,止)" 表示范围；跨父范围不受支持，提升为包含首尾的子主题区间
    const boundaries = (source.boundaries ?? []).flatMap((boundary) => {
      const indexes = resolveRangeIndexes(source, boundary);
      if (!indexes) return [];
      return [{ id: boundary.id, range: `(${indexes[0]},${indexes[1]})`, ...(boundary.title ? { title: boundary.title } : {}) }];
    });
    if (boundaries.length > 0) topic.boundaries = boundaries;
    // 概要：范围 + 指向 children.summary 中的概要主题（概要主题整棵子树一并导出）
    const summaryTopics: XMindTopic[] = [];
    const summaries = (source.summaries ?? []).flatMap((summary) => {
      const indexes = resolveRangeIndexes(source, summary);
      if (!indexes) return [];
      const summaryTopic = mindNodeToXmindTopic(summary.topic);
      summaryTopics.push(summaryTopic);
      return [{ id: summary.id, range: `(${indexes[0]},${indexes[1]})`, topicId: summaryTopic.id }];
    });
    if (summaries.length > 0) {
      topic.summaries = summaries;
      topic.children = { summary: summaryTopics };
    }
    return topic;
  };
  const result = create(node);
  const stack = [{ source: node, target: result }];
  while (stack.length > 0) {
    const { source, target } = stack.pop()!;
    if (source.children.length === 0) continue;
    const attached: XMindTopic[] = [];
    target.children = { ...target.children, attached };
    for (const child of source.children) {
      const next = create(child);
      attached.push(next);
      stack.push({ source: child, target: next });
    }
  }
  return result;
}

/**
 * MindNode 转换为 XMind content.json 结构
 */
export function mindNodeToXmindJson(root: MindNode): XMindContentJson {
  const sheet: XMindSheet = {
    id: `sheet-${Date.now()}`,
    title: root.text || '画布 1',
    rootTopic: mindNodeToXmindTopic(root),
  };
  // 联系线在 XMind 中挂在画布上，以两端主题 id 相连
  const ids = new Set<string>();
  for (const node of walkMindNodes(root)) ids.add(node.id);
  const relationships: XMindRelationship[] = [];
  for (const node of walkMindNodes(root)) {
    for (const relation of node.relations ?? []) {
      if (!ids.has(relation.targetId) || relation.targetId === node.id) continue;
      relationships.push({
        id: relation.id,
        end1Id: node.id,
        end2Id: relation.targetId,
        ...(relation.title ? { title: relation.title } : {}),
      });
    }
  }
  if (relationships.length > 0) sheet.relationships = relationships;
  return [sheet];
}

/**
 * 提取文本开头的常用 Emoji 或标记
 */
function extractLeadingIcon(rawText: string): { icon?: string; text: string } {
  // 匹配前置常见 Emoji 符号或数字标记
  const emojiMatch = rawText.match(/^([\u{1F300}-\u{1FAFF}]|[\u{2600}-\u{27BF}]|[1-9]️⃣|🔟|⭐️|🚩|💡|🔥|📌|✅|❌|❓|🎯|🚀|📅|⚡️)\s*(.*)$/u);
  if (emojiMatch) {
    return {
      icon: emojiMatch[1],
      text: emojiMatch[2].trim(),
    };
  }
  return { text: rawText };
}

/** 标题中的节点内换行在 Markdown 大纲中写为 <br>，避免打断标题 / 列表结构 */
function toMarkdownTitle(text: string): string {
  return text.replace(/\n/g, '<br>');
}

/** Markdown 标题 / 列表项中的 <br> 还原为节点内换行 */
function fromMarkdownTitle(text: string): string {
  return text.replace(/\s*<br\s*\/?>\s*/gi, '\n');
}

/**
 * Markdown 大纲转换为 MindNode 树
 */
export function markdownToMindNode(md: string): MindNode {
  const lines = md.split('\n');
  const root: MindNode = {
    id: 'root',
    text: '思维导图',
    isExpanded: true,
    children: [],
  };

  interface StackItem {
    level: number;
    node: MindNode;
  }

  const stack: StackItem[] = [{ level: 0, node: root }];
  let hasSetRoot = false;

  for (let line of lines) {
    line = line.replace(/\r$/, '');
    if (!line.trim()) continue;

    // 解析备注引用块 >
    const quoteMatch = line.match(/^(\s*)>\s*(.*)$/);
    if (quoteMatch && stack.length > 0) {
      const quoteContent = quoteMatch[2].trim();
      const targetNode = stack[stack.length - 1].node;

      // 检查是否为 Markdown 图片语法 ![alt](url)：追加为节点图片（最多 10 张）
      const imgMatch = quoteContent.match(/^!\[.*?\]\((.*?)\)$/);
      // 单独一行的非网络链接 [名称](路径) 视为本地文件链接（路径含空格时写作 <路径>）
      const fileMatch = imgMatch ? null : quoteContent.match(/^\[(?:\\.|[^\]\\])*\]\((?:<([^>]+)>|([^)\s]+))\)$/);
      const filePath = fileMatch ? (fileMatch[1] ?? fileMatch[2]) : undefined;
      if (imgMatch) {
        targetNode.images = appendWithLimit(targetNode.images, [imgMatch[1]], MAX_NODE_IMAGES).next;
      } else if (filePath && !/^[a-z][a-z\d+.-]*:\/\//i.test(filePath) && !/^(mailto|tel):/i.test(filePath)) {
        targetNode.files = appendWithLimit(targetNode.files, [filePath], MAX_NODE_FILES, true).next;
      } else {
        targetNode.note = targetNode.note ? `${targetNode.note}\n${quoteContent}` : quoteContent;
      }
      continue;
    }

    let level = 0;
    let text = '';

    // 匹配 Markdown 标题 #, ##, ###
    const headingMatch = line.match(/^(#{1,6})\s+(.*)$/);
    if (headingMatch) {
      level = headingMatch[1].length;
      text = headingMatch[2].trim();

      const { icon, text: cleanText } = extractLeadingIcon(text);

      if (!hasSetRoot && level === 1) {
        root.text = fromMarkdownTitle(cleanText || text);
        root.icon = icon;
        hasSetRoot = true;
        continue;
      }
      text = cleanText || text;
    } else {
      // 匹配列表项 - , * , 1. , 以及前置空格缩进
      const listMatch = line.match(/^(\s*)(?:[-*+]|\d+\.)\s+(.*)$/);
      if (listMatch) {
        const indent = listMatch[1].length;
        level = Math.floor(indent / 2) + 2; // 列表层级
        text = listMatch[2].trim();
      } else {
        // 普通行文本
        const indentMatch = line.match(/^(\s*)(.*)$/);
        if (indentMatch) {
          level = Math.floor(indentMatch[1].length / 2) + 2;
          text = indentMatch[2].trim();
        }
      }
    }

    if (!text) continue;

    const { icon, text: cleanText } = extractLeadingIcon(text);

    const newNode: MindNode = {
      id: generateNodeId(),
      text: fromMarkdownTitle(cleanText || text),
      icon,
      isExpanded: true,
      children: [],
    };

    // 寻找父级
    while (stack.length > 1 && stack[stack.length - 1].level >= level) {
      stack.pop();
    }

    const parent = stack[stack.length - 1].node;
    parent.children.push(newNode);
    stack.push({ level, node: newNode });
  }

  if (root.children.length === 0 && !hasSetRoot) {
    return createDefaultMindmap();
  }

  return root;
}

/** 节点图片与文件链接在 Markdown 大纲中的引用行（不含 > 前缀） */
function markdownAttachmentLines(node: MindNode): string[] {
  const lines = (node.images ?? []).map((src) => `![图片](${src})`);
  for (const path of node.files ?? []) {
    // 路径含空格或括号时用尖括号包裹，保持链接语法完整
    const target = /[\s()]/.test(path) ? `<${path}>` : path;
    lines.push(`[${fileLinkName(path).replace(/[[\]]/g, '\\$&')}](${target})`);
  }
  return lines;
}

/**
 * MindNode 树转换为 Markdown 大纲
 */
export function mindNodeToMarkdown(root: MindNode, depth = 0): string {
  // 显式栈保留原先序顺序。深链的缩进总量按深度平方增长，生成字符串前先计算开销。
  const check = createExpansionGuard('Markdown 大纲');
  const stack = [{ node: root, level: depth }];
  const lines: string[] = [];
  while (stack.length) {
    const { node, level } = stack.pop()!;
    const note = node.note ? node.note.split('\n') : [];
    const attachments = markdownAttachmentLines(node);
    const spaces = Math.max(0, level - 1) * 2;
    check(spaces + level * 2 * (note.length + attachments.length));
    const indent = ' '.repeat(spaces);
    const prefix = node.icon ? `${node.icon} ` : '';
    const title = prefix + toMarkdownTitle(node.text);
    lines.push(level ? `${indent}- ${title}\n` : `# ${title}\n\n`);
    for (const group of [note, attachments]) {
      for (const line of group) lines.push(`${level ? indent + '  ' : ''}> ${line}\n`);
      if (!level && group.length) lines.push('\n');
    }
    for (let i = node.children.length - 1; i >= 0; i--) {
      stack.push({ node: node.children[i], level: level + 1 });
    }
  }
  return lines.join('');
}

/**
 * 动态加载 JSZip 并打包为 .xmind 格式
 */
export async function exportToXmindZip(root: MindNode): Promise<Blob> {
  const JSZip = (await import('jszip')).default;
  const zip = new JSZip();

  const contentJson = mindNodeToXmindJson(root);
  // 内嵌图片按标准 XMind 资源路径打包，不能只把 Data URL 留在 image.src 中。
  const topics = [contentJson[0].rootTopic];
  let imageIndex = 0;
  const imagePaths = new Map<string, string>();
  while (topics.length > 0) {
    const topic = topics.pop()!;
    for (const child of topic.children?.attached ?? []) topics.push(child);
    // 概要主题中的图片同样打包
    for (const child of topic.children?.summary ?? []) topics.push(child);
    const src = topic.image?.src;
    const embedded = src?.match(/^data:(image\/[\w.+-]+);base64,([\s\S]+)$/);
    if (!src || !embedded) continue;
    let path = imagePaths.get(src);
    if (!path) {
      const extension = embedded[1] === 'image/svg+xml' ? 'svg' : embedded[1].split('/')[1].replace('jpeg', 'jpg');
      path = `resources/image-${++imageIndex}.${extension}`;
      zip.file(path, embedded[2], { base64: true });
      imagePaths.set(src, path);
    }
    topic.image = { ...topic.image, src: `xap:${path}` };
  }
  zip.file('content.json', stringifyMindmapJson(contentJson, false));

  const manifestJson = {
    'file-entries': {
      'content.json': {},
      'metadata.json': {},
    },
  };
  for (const path of imagePaths.values()) (manifestJson['file-entries'] as Record<string, object>)[path] = {};
  zip.file('manifest.json', JSON.stringify(manifestJson, null, 2));

  const metadataJson = {
    creator: { name: 'NoteBoard', version: '0.1.3' },
  };
  zip.file('metadata.json', JSON.stringify(metadataJson, null, 2));

  return zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.xmind.workbook' });
}

/**
 * 动态加载 JSZip 并从 .xmind 压缩包解析出 MindNode 根节点
 */
export async function importFromXmindZip(buffer: ArrayBuffer, sheetId?: string): Promise<MindNode> {
  const { inspectXmindArchive, readXmindSheets, prepareXmindSheet, resolveXmindImages } = await import('./xmindImport');
  const archive = await inspectXmindArchive(buffer);
  const sheets = await readXmindSheets(archive);
  // 纯转换入口不能静默选第一张多画布内容；交互入口负责展示选择列表后传入确定的画布。
  if (sheets.length > 1 && sheetId === undefined) throw new Error('XMind 包含多个画布，请先选择要导入的画布');
  const sheet = sheets.find((entry) => entry.id === (sheetId ?? sheets[0].id));
  if (!sheet) throw new Error('所选 XMind 画布不存在');
  return resolveXmindImages(archive, prepareXmindSheet(archive, sheet).root);
}

/**
 * 检查 targetId 是否是 sourceId 本身或其子孙节点（防止循环挂载）
 */
export function isMindNodeDescendant(root: MindNode, sourceId: string, targetId: string): boolean {
  if (sourceId === targetId) return true;
  const sourceNode = findMindNode(root, sourceId);
  return sourceNode !== null && findMindNode(sourceNode, targetId) !== null;
}

/**
 * 纯函数：批量移动多个节点（各自整树搬移），返回新的树对象
 * 只搬顶层节点（祖先也在其中的忽略），保持原文档顺序整体插入到目标处；
 * 目标落在任一源子树内（含源节点本身）时原样返回。
 */
export function moveMindNodes(
  root: MindNode,
  sourceIds: Iterable<string>,
  targetId: string,
  position: 'before' | 'inside' | 'after' = 'after',
): MindNode {
  const ids = getTopLevelMindNodeIds(root, sourceIds);
  if (ids.length === 0 || ids.some((id) => isMindNodeDescendant(root, id, targetId))) {
    return root;
  }

  const cloned = cloneMindmapTree(root);
  // 1. 按文档顺序抽离全部源节点（顶层节点之间互不包含，抽离互不影响）
  const extracted: MindNode[] = [];
  for (const id of ids) {
    const parentInfo = findMindNodeParent(cloned, id);
    if (!parentInfo) return root;
    extracted.push(...parentInfo.parent.children.splice(parentInfo.index, 1));
  }

  // 2. 挂为目标的子节点（根节点只能挂入）
  if (targetId === cloned.id || position === 'inside') {
    const target = findMindNode(cloned, targetId);
    if (!target) return root;
    // 移入非根节点内部时清除原有的一级侧向标记
    if (target !== cloned) for (const item of extracted) delete item.side;
    target.children.push(...extracted);
    target.isExpanded = true;
    return cloned;
  }

  // 3. 作为兄弟节点整体插入到目标前 / 后
  const targetParent = findMindNodeParent(cloned, targetId);
  if (!targetParent) return root;
  if (targetParent.parent !== cloned) for (const item of extracted) delete item.side;
  const insertIndex = position === 'before' ? targetParent.index : targetParent.index + 1;
  targetParent.parent.children.splice(insertIndex, 0, ...extracted);
  return cloned;
}

/**
 * 原地固化双向导图一级分支当前所在侧（left / right），避免增删或移动某个分支时其余分支意外跳侧
 */
export function stampBalancedSides(root: MindNode, forceBalanced = false): void {
  const sides = resolveBalancedSides(root.children, forceBalanced);
  for (const child of root.children) {
    const side = sides.get(child.id);
    if (side) child.side = side;
  }
}

/**
 * 切换双向导图「平衡导图」开关时的平滑树迁移：
 * - 开启平衡导图时，按当前左右侧整理子节点顺序（右侧在前、左侧在后）并清理侧向标记，使数量均衡且最小化跳动
 * - 关闭平衡导图时，把当前平衡分配的左右侧固化到各一级分支，确保切换瞬间节点位置不变
 */
export function toggleBalancedSides(root: MindNode, nextBalanced: boolean): MindNode {
  const cloned = cloneMindmapTree(root);
  if (nextBalanced) {
    const currentSides = resolveBalancedSides(cloned.children, false);
    const rightNodes: MindNode[] = [];
    const leftNodes: MindNode[] = [];
    for (const child of cloned.children) {
      delete child.side;
      if (currentSides.get(child.id) === 'left') leftNodes.push(child);
      else rightNodes.push(child);
    }
    cloned.children = [...rightNodes, ...leftNodes];
    return cloned;
  }
  stampBalancedSides(cloned, true);
  return cloned;
}

/**
 * 结合当前布局语境搬移节点：支持双向导图跨侧移动（左右侧自由切换）与平衡模式跨中线重排
 */
export function moveMindNodesForLayout(
  root: MindNode,
  sourceIds: Iterable<string>,
  targetId: string,
  position: 'before' | 'inside' | 'after' = 'after',
  options?: {
    layout?: MindmapLayout;
    balancedSides?: boolean;
    dropSide?: 'left' | 'right';
  },
): MindNode {
  if (options?.layout !== 'balanced') {
    return moveMindNodes(root, sourceIds, targetId, position);
  }

  const ids = getTopLevelMindNodeIds(root, sourceIds);
  if (ids.length === 0 || ids.some((id) => isMindNodeDescendant(root, id, targetId))) {
    return root;
  }

  const forceBalanced = Boolean(options?.balancedSides);
  const cloned = cloneMindmapTree(root);

  // 先记录移动前各一级分支所在侧：平衡模式用于判断跨侧边界，非平衡模式用于锁定未动分支
  const prevSides = resolveBalancedSides(cloned.children, forceBalanced);
  const targetSideBefore = prevSides.get(targetId);
  if (!forceBalanced) {
    for (const child of cloned.children) {
      const side = prevSides.get(child.id);
      if (side) child.side = side;
    }
  }

  // 按文档顺序抽离全部源节点
  const extracted: MindNode[] = [];
  for (const id of ids) {
    const parentInfo = findMindNodeParent(cloned, id);
    if (!parentInfo) return root;
    extracted.push(...parentInfo.parent.children.splice(parentInfo.index, 1));
  }

  // 落点在中心主题：按 dropSide 归入左侧或右侧末尾
  if (targetId === cloned.id) {
    const targetSide = options?.dropSide ?? 'right';
    if (forceBalanced) {
      for (const item of extracted) delete item.side;
      if (targetSide === 'left') {
        cloned.children.push(...extracted);
      } else {
        const newSplit = Math.ceil((cloned.children.length + extracted.length) / 2);
        const insertIndex = Math.max(0, newSplit - extracted.length);
        cloned.children.splice(insertIndex, 0, ...extracted);
      }
    } else {
      for (const item of extracted) item.side = targetSide;
      if (targetSide === 'right') {
        let insertIndex = 0;
        cloned.children.forEach((child, idx) => {
          if (child.side !== 'left') insertIndex = idx + 1;
        });
        cloned.children.splice(insertIndex, 0, ...extracted);
      } else {
        cloned.children.push(...extracted);
      }
    }
    cloned.isExpanded = true;
    return cloned;
  }

  // 落点在普通节点内部：降级为子孙，清除一级侧向标记
  if (position === 'inside') {
    const target = findMindNode(cloned, targetId);
    if (!target) return root;
    for (const item of extracted) delete item.side;
    target.children.push(...extracted);
    target.isExpanded = true;
    return cloned;
  }

  // 落点在目标节点前 / 后
  const targetParent = findMindNodeParent(cloned, targetId);
  if (!targetParent) return root;

  if (targetParent.parent === cloned) {
    let insertIndex = position === 'before' ? targetParent.index : targetParent.index + 1;
    if (forceBalanced) {
      for (const item of extracted) delete item.side;
      const newSplit = Math.ceil((cloned.children.length + extracted.length) / 2);
      // 跨侧拖到右侧最末项下方或左侧首项上方时，确保落入目标所在侧
      if (targetSideBefore === 'right' && position === 'after' && insertIndex >= newSplit) {
        insertIndex = Math.max(0, newSplit - extracted.length);
      } else if (targetSideBefore === 'left' && position === 'before' && insertIndex < newSplit) {
        insertIndex = Math.min(cloned.children.length, newSplit);
      }
    } else {
      const targetSide = targetParent.parent.children[targetParent.index]?.side === 'left' ? 'left' : 'right';
      for (const item of extracted) item.side = targetSide;
    }
    cloned.children.splice(insertIndex, 0, ...extracted);
    return cloned;
  }

  for (const item of extracted) delete item.side;
  const insertIndex = position === 'before' ? targetParent.index : targetParent.index + 1;
  targetParent.parent.children.splice(insertIndex, 0, ...extracted);
  return cloned;
}

/**
 * 纯函数：在思维导图节点树中移动节点（整树搬移），返回新的树对象
 */
export function moveMindNode(
  root: MindNode,
  sourceId: string,
  targetId: string,
  position: 'before' | 'inside' | 'after' = 'after',
): MindNode {
  if (sourceId === targetId || isMindNodeDescendant(root, sourceId, targetId)) {
    return root;
  }

  const cloned = cloneMindmapTree(root);

  // 1. 查找并抽离 source 节点
  const sourceParent = findMindNodeParent(cloned, sourceId);
  if (!sourceParent) return root;
  const [extracted] = sourceParent.parent.children.splice(sourceParent.index, 1);

  // 2. 如果目标是根节点或者 position === 'inside'
  if (targetId === cloned.id || position === 'inside') {
    const target = findMindNode(cloned, targetId);
    if (!target) return root;
    if (target !== cloned) delete extracted.side;
    target.children.push(extracted);
    target.isExpanded = true;
    return cloned;
  }

  // 3. 作为兄弟节点插入 (before / after)
  const targetParent = findMindNodeParent(cloned, targetId);
  if (targetParent) {
    if (targetParent.parent !== cloned) {
      delete extracted.side;
    } else {
      const siblingSide = targetParent.parent.children[targetParent.index]?.side;
      if (siblingSide) extracted.side = siblingSide;
      else delete extracted.side;
    }
    const insertIndex = position === 'before' ? targetParent.index : targetParent.index + 1;
    targetParent.parent.children.splice(insertIndex, 0, extracted);
  } else {
    // 兜底：若未找到兄弟，追加到根节点
    if (!cloned.children) cloned.children = [];
    cloned.children.push(extracted);
  }

  return cloned;
}

