// NoteBoard Markdown 块级快捷输入扩展（桌面 / 网页 / 移动端多端统一）
//
// 解决的问题：
// 1. EnterKeyBehavior（priority 1000）与 ListItem 回车快捷键会截断 CodeBlock 的回车输入规则，
//    导致手打 ```json + Enter 无法转为代码块、切源码时行首被自动加反斜杠转义；
// 2. 正文单次 Enter 写入段内 `\n` 后，续行开头输入 ``` / # / - / 1. / [ ] / > / --- / $$
//    不再满足原生 `^` 段首正则而全部失效；
// 3. 原生代码块语言正则仅匹配小写纯字母 [a-z]+，漏掉大写（含手机键盘自动首字母大写如 Json）、
//    数字与常见语言符号（c++ / c# / python3 / objective-c / .net 等）以及 4+ 反引号/波浪线；
// 4. 补齐 ```mermaid / ```infographic / ```mindmap 直接转可视化图表块，以及 $$ + Enter 转块级数学公式；
// 5. 移动端软键盘（Android / iOS）换行可能走 beforeinput(insertParagraph/insertLineBreak)
//    或 handleTextInput('\n')，输入法也可能在 compositionend 一次性上屏触发字符，在此统一接管。

import { Extension, type Editor } from '@tiptap/core';
import type { NodeType, ResolvedPos } from '@tiptap/pm/model';
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection } from '@tiptap/pm/state';
import { canJoin, canSplit, findWrapping } from '@tiptap/pm/transform';
import { SuggestionPluginKey } from '@tiptap/suggestion';
import { requestBlockEditFocus } from './blockEditFocus';
import { PREVIEW_FENCE_LANGUAGES } from './markdownFence';
import { createDefaultMindmapCode } from './mindmapBlockDefault';

// ── 块级语法正则 ──

// 围栏代码块（回车触发）：允许 0-3 前导空格、3 个及以上反引号、波浪线或中文输入法中点，以及可选空格与语言标识
const FENCE_ENTER_REGEX = /^ {0,3}(`{3,}|~{3,}|·{3,})[ \t]*([^\s`~]*)[ \t]*$/;
// 围栏代码块（空格触发）：紧接围栏与可选语言标识后键入空格
const FENCE_SPACE_REGEX = /^ {0,3}(`{3,}|~{3,}|·{3,})([a-zA-Z0-9_+#.-]*)$/;
// 块级数学公式（回车触发）
const MATH_BLOCK_ENTER_REGEX = /^ {0,3}\$\$[ \t]*$/;
// 分隔线（回车触发，兼容 macOS / iOS 自动替换产生的全角破折号 —-）
const HR_ENTER_REGEX = /^ {0,3}(?:---+|—-+|\*{3,}|_{3,})[ \t]*$/;
// 分隔线（输入第三个 `-` 即刻触发，兼容 macOS / iOS 的 —-）
const HR_DASH_REGEX = /^ {0,3}(?:---|—-)$/;
// 分隔线（输入空格触发）
const HR_SPACE_REGEX = /^ {0,3}(?:\*{3,}|_{3,}|---+|—-+)$/;
// ATX 标题（空格触发）
const HEADING_SPACE_REGEX = /^ {0,3}(#{1,6})$/;
// 无序列表（空格触发）
const BULLET_LIST_SPACE_REGEX = /^ {0,3}([-+*])$/;
// 有序列表（空格触发）
const ORDERED_LIST_SPACE_REGEX = /^ {0,3}(\d{1,9})\.$/;
// 任务列表（空格触发，支持单独 `[ ] ` / `[x] ` 及整段输入的 `- [ ] ` / `- [x] `）
const TASK_LIST_SPACE_REGEX = /^ {0,3}(?:[-+*][ \t]+)?\[([ xX]?)\]$/;
// 引用块（空格触发）
const BLOCKQUOTE_SPACE_REGEX = /^ {0,3}>$/;

const blockInputPluginKey = new PluginKey('nbMarkdownBlockInput');

/** 当前行上下文：从光标所在段落解析出本行起止范围、前后段内换行位置及行内余文 */
interface ParagraphLineContext {
  /** 本行光标前文本（不含行内原子节点） */
  lineBeforeCursor: string;
  /** 本行光标后到本行末尾的文本 */
  restOfLine: string;
  /** 本行在文档中的起始位置 */
  lineStartPos: number;
  /** 光标在文档中的位置 */
  cursorPos: number;
  /** 前一个段内 `\n` 的文档位置（非续行时为 -1） */
  prevBreakPos: number;
  /** 光标后第一个段内 `\n` 的文档位置（无后续行时为 -1） */
  nextBreakPos: number;
}

/** 光标是否处于表格单元格内（Markdown 表格单元格不支持块级结构，跳过快捷转换） */
function isInTableCell($pos: ResolvedPos): boolean {
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    const role = $pos.node(depth).type.spec.tableRole;
    if (role === 'cell' || role === 'header_cell') return true;
  }
  return false;
}

/** 选区是否处于斜杠/双链等联想菜单激活态 */
function isSuggestionActive(editor: Editor): boolean {
  return SuggestionPluginKey.getState(editor.state)?.active === true;
}

/**
 * 读取光标所在段落的当前行信息；不满足块级快捷输入前提时返回 null。
 * 要求：光标折叠在 paragraph 内、不在表格单元格内、本行光标前无原子节点与行内代码标记。
 */
function readParagraphLineContext(editor: Editor): ParagraphLineContext | null {
  const { state } = editor;
  const { selection } = state;
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  const { $from } = selection;
  const parent = $from.parent;
  if (parent.type.name !== 'paragraph' || isInTableCell($from)) return null;

  // 行内代码内部禁用块级快捷识别
  const activeMarks = state.storedMarks ?? $from.marks();
  if (activeMarks.some((mark) => mark.type.name === 'code')) return null;

  const beforeCursor = parent.textBetween(0, $from.parentOffset, '', '\0');
  const prevBreakOffset = beforeCursor.lastIndexOf('\n');
  const lineBeforeCursor = prevBreakOffset >= 0 ? beforeCursor.slice(prevBreakOffset + 1) : beforeCursor;
  if (lineBeforeCursor.includes('\0')) return null;

  const blockStart = $from.start();
  const lineStartOffset = prevBreakOffset >= 0 ? prevBreakOffset + 1 : 0;
  const lineStartPos = blockStart + lineStartOffset;

  // 检查本行已输入区间是否包含行内代码标记（避免紧贴行内代码后误触发）
  let hasCodeMark = false;
  state.doc.nodesBetween(lineStartPos, $from.pos, (node) => {
    if (node.isText && node.marks.some((mark) => mark.type.name === 'code')) {
      hasCodeMark = true;
      return false;
    }
    return true;
  });
  if (hasCodeMark) return null;

  const afterCursor = parent.textBetween($from.parentOffset, parent.content.size, '', '\0');
  const nextBreakOffset = afterCursor.indexOf('\n');
  const restOfLine = nextBreakOffset >= 0 ? afterCursor.slice(0, nextBreakOffset) : afterCursor;

  return {
    lineBeforeCursor,
    restOfLine,
    lineStartPos,
    cursorPos: $from.pos,
    prevBreakPos: prevBreakOffset >= 0 ? blockStart + prevBreakOffset : -1,
    nextBreakPos: nextBreakOffset >= 0 ? $from.pos + nextBreakOffset : -1,
  };
}

/**
 * 在单个 Transaction 中将当前行从段内续行中独立出来，并移除行首的 Markdown 触发前缀。
 * 返回转换目标段落的内容起点位置；若无法安全拆分则返回 null。
 */
function isolateLineAndStripPrefix(
  tr: Editor['state']['tr'],
  ctx: ParagraphLineContext,
  deleteEndPos: number,
  splitTrailingLine: boolean,
): number | null {
  // 1. 先处理光标后的段内换行（位于高位，不改变前面坐标）
  if (splitTrailingLine && ctx.nextBreakPos >= 0) {
    tr.delete(ctx.nextBreakPos, ctx.nextBreakPos + 1);
    if (!canSplit(tr.doc, ctx.nextBreakPos)) return null;
    tr.split(ctx.nextBreakPos);
  }

  // 2. 删除触发前缀
  if (deleteEndPos > ctx.lineStartPos) {
    tr.delete(ctx.lineStartPos, deleteEndPos);
  }

  // 3. 若处于段内续行，将前方的 `\n` 转为真实段落边界
  if (ctx.prevBreakPos >= 0) {
    tr.delete(ctx.prevBreakPos, ctx.prevBreakPos + 1);
    if (!canSplit(tr.doc, ctx.prevBreakPos)) return null;
    tr.split(ctx.prevBreakPos);
    // 拆分后插入了 `</p><p>`（占 2 个位置），新段落起点位于 prevBreakPos + 2
    return ctx.prevBreakPos + 2;
  }

  return ctx.lineStartPos;
}

/** 将独立出来的目标段落转为指定文本块类型（代码块 / 标题） */
function applyTextblockConversion(
  editor: Editor,
  ctx: ParagraphLineContext,
  deleteEndPos: number,
  targetType: NodeType,
  attrs: Record<string, unknown>,
): boolean {
  const tr = editor.state.tr;
  const targetPos = isolateLineAndStripPrefix(tr, ctx, deleteEndPos, true);
  if (targetPos === null) return false;

  const $target = tr.doc.resolve(targetPos);
  if (!$target.node(-1).canReplaceWith($target.index(-1), $target.indexAfter(-1), targetType)) {
    return false;
  }

  tr.setBlockType(targetPos, targetPos, targetType, attrs);
  tr.setSelection(TextSelection.create(tr.doc, targetPos));
  editor.view.dispatch(tr.scrollIntoView());
  return true;
}

/** 将独立出来的目标段落替换为原子块节点（图表预览块 / 块级公式） */
function applyAtomBlockConversion(
  editor: Editor,
  ctx: ParagraphLineContext,
  deleteEndPos: number,
  targetType: NodeType,
  attrs: Record<string, unknown>,
  autoFocusType?: 'mathBlock' | 'mermaidBlock' | 'infographicBlock',
): boolean {
  const tr = editor.state.tr;
  const targetPos = isolateLineAndStripPrefix(tr, ctx, deleteEndPos, true);
  if (targetPos === null) return false;

  const $target = tr.doc.resolve(targetPos);
  if (!$target.node(-1).canReplaceWith($target.index(-1), $target.indexAfter(-1), targetType)) {
    return false;
  }

  const blockPos = $target.before();
  const blockEnd = $target.after();
  const atomNode = targetType.create(attrs);
  tr.replaceWith(blockPos, blockEnd, atomNode);
  tr.setSelection(NodeSelection.create(tr.doc, blockPos));
  if (autoFocusType) {
    requestBlockEditFocus(autoFocusType);
  }
  editor.view.dispatch(tr.scrollIntoView());
  return true;
}

/** 将独立出来的目标段落替换为分隔线，并将光标落到其后的段落中 */
function applyHorizontalRuleConversion(
  editor: Editor,
  ctx: ParagraphLineContext,
  deleteEndPos: number,
): boolean {
  const hrType = editor.schema.nodes.horizontalRule;
  const paragraphType = editor.schema.nodes.paragraph;
  if (!hrType || !paragraphType) return false;

  const tr = editor.state.tr;
  const targetPos = isolateLineAndStripPrefix(tr, ctx, deleteEndPos, true);
  if (targetPos === null) return false;

  const $target = tr.doc.resolve(targetPos);
  if (!$target.node(-1).canReplaceWith($target.index(-1), $target.indexAfter(-1), hrType)) {
    return false;
  }

  const blockPos = $target.before();
  const blockEnd = $target.after();
  const hrNode = hrType.create();
  tr.replaceWith(blockPos, blockEnd, hrNode);

  const afterHrPos = blockPos + hrNode.nodeSize;
  const $after = tr.doc.resolve(afterHrPos);
  if ($after.nodeAfter) {
    tr.setSelection(Selection.near($after, 1));
  } else {
    // 分隔线在容器末尾时补一个新段落，便于直接继续输入
    const nextParagraph = paragraphType.create();
    tr.insert(afterHrPos, nextParagraph);
    tr.setSelection(TextSelection.create(tr.doc, afterHrPos + 1));
  }

  editor.view.dispatch(tr.scrollIntoView());
  return true;
}

/** 将独立出来的目标段落包裹进列表或引用容器，并按需与前一个同类型容器合并 */
function applyWrappingConversion(
  editor: Editor,
  ctx: ParagraphLineContext,
  deleteEndPos: number,
  wrapType: NodeType,
  attrs: Record<string, unknown> | undefined,
  joinPredicate?: (beforeNode: Editor['state']['doc']) => boolean,
): boolean {
  const tr = editor.state.tr;
  const targetPos = isolateLineAndStripPrefix(tr, ctx, deleteEndPos, true);
  if (targetPos === null) return false;

  const $target = tr.doc.resolve(targetPos);
  const blockRange = $target.blockRange();
  const wrapping = blockRange && findWrapping(blockRange, wrapType, attrs);
  if (!blockRange || !wrapping) return false;

  const beforeBlockPos = $target.before();
  const wrapStepStart = tr.steps.length;
  tr.wrap(blockRange, wrapping);

  // 若前一个兄弟节点是同类型容器且满足合并条件，自动接续（与 TipTap wrappingInputRule 一致）
  const outerType = wrapping[0]?.type;
  const $before = tr.doc.resolve(beforeBlockPos);
  const beforeNode = $before.nodeBefore;
  if (
    outerType
    && beforeNode
    && beforeNode.type === outerType
    && canJoin(tr.doc, beforeBlockPos)
    && (!joinPredicate || joinPredicate(beforeNode))
  ) {
    tr.join(beforeBlockPos);
  }

  // 显式将光标映射到包裹/合并后的目标段落内容起点，确保续行拆段与容器合并后落点稳定
  const cursorPos = tr.mapping.slice(wrapStepStart).map(targetPos, 1);
  tr.setSelection(TextSelection.create(tr.doc, cursorPos));
  editor.view.dispatch(tr.scrollIntoView());
  return true;
}

/**
 * 在空无序列表项内紧接输入 `[ ] ` / `[x] `（即用户连续键入 `- [ ] `）时，
 * 将单条无序列表直接转为任务列表，避免出现嵌套的「圆点 + 复选框」。
 */
function convertSingleBulletToTaskList(
  editor: Editor,
  ctx: ParagraphLineContext,
  deleteEndPos: number,
  checked: boolean,
): boolean {
  const { state, schema } = editor;
  const taskListType = schema.nodes.taskList;
  const taskItemType = schema.nodes.taskItem;
  if (!taskListType || !taskItemType) return false;

  const $from = state.doc.resolve(ctx.lineStartPos);
  // 仅当光标位于首行、所属 listItem 只有一个段落且外层 bulletList 仅此一项时直接替换
  if (ctx.prevBreakPos >= 0 || $from.depth < 3) return false;
  const itemDepth = $from.depth - 1;
  const listDepth = $from.depth - 2;
  const itemNode = $from.node(itemDepth);
  const listNode = $from.node(listDepth);
  if (itemNode.type.name !== 'listItem' || listNode.type.name !== 'bulletList') return false;
  if (itemNode.childCount !== 1 || listNode.childCount !== 1) return false;

  const tr = state.tr;
  const targetPos = isolateLineAndStripPrefix(tr, ctx, deleteEndPos, true);
  if (targetPos === null) return false;

  const $target = tr.doc.resolve(targetPos);
  const paragraphNode = $target.parent;
  const listStart = $target.before(listDepth);
  const listEnd = $target.after(listDepth);
  const taskListNode = taskListType.create(null, [
    taskItemType.create({ checked }, [paragraphNode]),
  ]);

  const $listParent = tr.doc.resolve(listStart);
  if (!$listParent.parent.canReplaceWith($listParent.index(), $listParent.index() + 1, taskListType)) {
    return false;
  }

  tr.replaceWith(listStart, listEnd, taskListNode);
  // 若前一个节点也是任务列表，自动合并进同一列表
  let cursorPos = listStart + 3;
  if (tr.doc.resolve(listStart).nodeBefore?.type === taskListType && canJoin(tr.doc, listStart)) {
    tr.join(listStart);
    cursorPos = listStart + 1;
  }
  tr.setSelection(TextSelection.create(tr.doc, cursorPos));
  editor.view.dispatch(tr.scrollIntoView());
  return true;
}

/** 按围栏与语言创建普通代码块或对应可视化图表块 */
function applyFenceBlock(
  editor: Editor,
  ctx: ParagraphLineContext,
  deleteEndPos: number,
  fence: string,
  rawLanguage: string,
): boolean {
  const langLower = rawLanguage.trim().toLowerCase();
  const previewNodeName = PREVIEW_FENCE_LANGUAGES[langLower];

  // ```mermaid / ```infographic / ```mindmap 直接生成对应可视化图表块
  if (previewNodeName) {
    const previewType = editor.schema.nodes[previewNodeName];
    if (previewType) {
      if (previewNodeName === 'mindmapBlock') {
        return applyAtomBlockConversion(editor, ctx, deleteEndPos, previewType, {
          code: createDefaultMindmapCode(),
        });
      }
      return applyAtomBlockConversion(
        editor,
        ctx,
        deleteEndPos,
        previewType,
        { code: '' },
        previewNodeName,
      );
    }
  }

  const codeBlockType = editor.schema.nodes.codeBlock;
  if (!codeBlockType) return false;

  // 语言标识统一小写，规避移动端软键盘自动首字母大写（如 Json -> json）
  const language = langLower || null;
  // 中文输入法的中点围栏转成等长反引号，以标准 Markdown 保存。
  const standardFence = fence.startsWith('·') ? '`'.repeat(fence.length) : fence;
  const sourceFence = standardFence === '```' ? null : standardFence;
  return applyTextblockConversion(editor, ctx, deleteEndPos, codeBlockType, {
    language,
    sourceFence,
  });
}

/**
 * 尝试在回车时触发块级快捷识别：
 * - ``` / ~~~ / ···（支持 4+ 围栏和可选语言名）→ 代码块或图表预览块
 * - $$ → 块级数学公式（自动进入编辑态）
 * - --- / *** / ___ → 分隔线
 */
export function tryApplyBlockEnterInput(editor: Editor): boolean {
  if (!editor.isEditable || isSuggestionActive(editor)) return false;
  const ctx = readParagraphLineContext(editor);
  if (!ctx || ctx.restOfLine.trim().length > 0) return false;

  // 消耗本行光标后的尾随空白，避免残留空格进入目标块或下方段落
  const deleteEndPos = ctx.cursorPos + ctx.restOfLine.length;

  const fenceMatch = FENCE_ENTER_REGEX.exec(ctx.lineBeforeCursor);
  if (fenceMatch) {
    return applyFenceBlock(editor, ctx, deleteEndPos, fenceMatch[1], fenceMatch[2] ?? '');
  }

  if (MATH_BLOCK_ENTER_REGEX.test(ctx.lineBeforeCursor)) {
    const mathBlockType = editor.schema.nodes.mathBlock;
    if (mathBlockType) {
      return applyAtomBlockConversion(editor, ctx, deleteEndPos, mathBlockType, { latex: '' }, 'mathBlock');
    }
  }

  if (HR_ENTER_REGEX.test(ctx.lineBeforeCursor)) {
    return applyHorizontalRuleConversion(editor, ctx, deleteEndPos);
  }

  return false;
}

/**
 * 尝试在文本输入时触发块级快捷识别（空格 / 第三个 `-` / 软键盘注入 `\n`）。
 * pendingText 为尚未写入文档的本次输入字符；传空字符串时表示文本已落盘（用于 compositionend 兜底）。
 */
export function tryApplyBlockTextInput(editor: Editor, pendingText: string): boolean {
  if (!editor.isEditable || isSuggestionActive(editor)) return false;

  // 移动端软键盘或输入法直接以文本形式注入换行符时，复用回车块级识别
  if (pendingText === '\n' || pendingText === '\r\n') {
    return tryApplyBlockEnterInput(editor);
  }

  const ctx = readParagraphLineContext(editor);
  if (!ctx) return false;

  // 组合输入已将触发字符落盘时，拆分最后 1 个字符做统一判定
  let prefixText = ctx.lineBeforeCursor;
  let triggerChar = pendingText;
  if (pendingText === '') {
    if (prefixText.length === 0) return false;
    triggerChar = prefixText.slice(-1);
    prefixText = prefixText.slice(0, -1);
  }

  // 1. 连字符触发分隔线（--- 或 macOS/iOS 智能破折号 —-）
  if (triggerChar === '-') {
    if (ctx.restOfLine.trim().length > 0) return false;
    const candidate = `${prefixText}-`;
    if (HR_DASH_REGEX.test(candidate)) {
      return applyHorizontalRuleConversion(editor, ctx, ctx.cursorPos + ctx.restOfLine.length);
    }
    return false;
  }

  // 2. 其余块级快捷输入均由空格触发（兼容全角/不间断空格不做误触，保持与标准 Markdown 一致）
  if (triggerChar !== ' ') return false;

  // 2a. 围栏代码块 / 图表块：仅在行尾按空格触发，避免行中误转化
  if (ctx.restOfLine.trim().length === 0) {
    const fenceMatch = FENCE_SPACE_REGEX.exec(prefixText);
    if (fenceMatch) {
      return applyFenceBlock(
        editor,
        ctx,
        ctx.cursorPos + ctx.restOfLine.length,
        fenceMatch[1],
        fenceMatch[2] ?? '',
      );
    }

    // 2b. 分隔线（*** / ___ / --- + 空格）
    if (HR_SPACE_REGEX.test(prefixText)) {
      return applyHorizontalRuleConversion(editor, ctx, ctx.cursorPos + ctx.restOfLine.length);
    }
  }

  // 2c. 标题（# ~ ###### + 空格）
  const headingMatch = HEADING_SPACE_REGEX.exec(prefixText);
  if (headingMatch) {
    const headingType = editor.schema.nodes.heading;
    if (headingType) {
      return applyTextblockConversion(editor, ctx, ctx.cursorPos, headingType, {
        level: headingMatch[1].length,
      });
    }
  }

  // 2d. 任务列表（[ ] / [x] / - [ ] / - [x] + 空格），优先于无序列表判定
  const taskMatch = TASK_LIST_SPACE_REGEX.exec(prefixText);
  if (taskMatch) {
    const checked = taskMatch[1]?.toLowerCase() === 'x';
    // 紧接 `- ` 后输入 `[ ] ` 时，把单条无序列表直接升级为任务列表
    if (convertSingleBulletToTaskList(editor, ctx, ctx.cursorPos, checked)) {
      return true;
    }
    const taskItemType = editor.schema.nodes.taskItem;
    if (taskItemType) {
      return applyWrappingConversion(editor, ctx, ctx.cursorPos, taskItemType, { checked });
    }
  }

  // 2e. 无序列表（- / * / + + 空格）
  if (BULLET_LIST_SPACE_REGEX.test(prefixText)) {
    const bulletListType = editor.schema.nodes.bulletList;
    if (bulletListType) {
      return applyWrappingConversion(editor, ctx, ctx.cursorPos, bulletListType, undefined);
    }
  }

  // 2f. 有序列表（1. + 空格）
  const orderedMatch = ORDERED_LIST_SPACE_REGEX.exec(prefixText);
  if (orderedMatch) {
    const orderedListType = editor.schema.nodes.orderedList;
    if (orderedListType) {
      const start = Number(orderedMatch[1]);
      return applyWrappingConversion(
        editor,
        ctx,
        ctx.cursorPos,
        orderedListType,
        { start },
        (beforeNode) => {
          const hasDefaultType = !beforeNode.attrs.type || beforeNode.attrs.type === '1';
          return hasDefaultType && beforeNode.childCount + Number(beforeNode.attrs.start ?? 1) === start;
        },
      );
    }
  }

  // 2g. 引用块（> + 空格）
  if (BLOCKQUOTE_SPACE_REGEX.test(prefixText)) {
    const blockquoteType = editor.schema.nodes.blockquote;
    if (blockquoteType) {
      return applyWrappingConversion(editor, ctx, ctx.cursorPos, blockquoteType, undefined);
    }
  }

  return false;
}

/**
 * Markdown 块级快捷输入插件：
 * 高于各内置块扩展优先级，统一接管段首与段内续行的快捷块识别，并适配移动端软键盘与输入法。
 */
export const MarkdownBlockInput = Extension.create({
  name: 'nbMarkdownBlockInput',
  priority: 1000,

  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin({
        key: blockInputPluginKey,
        props: {
          handleTextInput(view, from, to, text) {
            if (view.composing || from !== to) return false;
            return tryApplyBlockTextInput(editor, text);
          },
          handleDOMEvents: {
            // 移动端软键盘（Android / iOS）按换行键有时跳过 keydown(Enter) 直接派发 beforeinput
            beforeinput(view, rawEvent) {
              const event = rawEvent as InputEvent;
              if (view.composing || event.isComposing) return false;
              if (event.inputType === 'insertParagraph' || event.inputType === 'insertLineBreak') {
                if (tryApplyBlockEnterInput(editor)) {
                  event.preventDefault();
                  return true;
                }
              }
              return false;
            },
            // 输入法一次性提交完整触发文本（如 `# `、`- `、`---`、` ```json `）时补一次识别
            compositionend(view) {
              setTimeout(() => {
                if (editor.isDestroyed || view.composing) return;
                tryApplyBlockTextInput(editor, '');
              }, 0);
              return false;
            },
          },
        },
      }),
    ];
  },
});
