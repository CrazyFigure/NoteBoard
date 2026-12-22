// NoteBoard Markdown 编辑器：把选区所在的块转换为代码块 / 容器块（提示块、高亮块、折叠块）
// 供右键菜单「转为 …」使用；与「转为标题 / 引用块」一样按整块转换，不拆分段落

import { getTextBetween, getTextSerializersFromSchema, type Editor } from '@tiptap/core';
import { NodeRange, type NodeType, type ResolvedPos } from '@tiptap/pm/model';
import { TextSelection, type Selection } from '@tiptap/pm/state';
import { findWrapping } from '@tiptap/pm/transform';

// 仅允许扩大到完整覆盖的父块。列表首段不能直接替换，选一个字时不能连兄弟项一起改写。
function covers(range: NodeRange, $from: ResolvedPos, $to: ResolvedPos) {
  return TextSelection.findFrom($from.doc.resolve(range.start), 1)?.from === $from.pos &&
    TextSelection.findFrom($to.doc.resolve(range.end), -1)?.to === $to.pos;
}

/** 所有入口共用范围判定。表格选区可能有多个不连续范围，不能只处理头单元格。 */
export function conversionRange(selection: Selection, type: NodeType, wrap: boolean) {
  const { $from, $to } = selection;
  if ('$anchorCell' in selection || $from.depth === 0 && selection.empty) return null;
  let range = $from.blockRange($to);
  while (range) {
    if (range.parent.type.spec.tableRole) return null;
    // 跨容器时 blockRange 会直接返回公共祖先，需分别核对两端，避免带上未选的列表项。
    if ($from.depth > range.depth + 1 && TextSelection.findFrom($from.doc.resolve(range.start), 1)?.from !== $from.pos) return null;
    if ($to.depth > range.depth + 1 && TextSelection.findFrom($to.doc.resolve(range.end), -1)?.to !== $to.pos) return null;
    if (wrap ? findWrapping(range, type) : range.parent.canReplaceWith(range.startIndex, range.endIndex, type)) {
      let safe = true;
      // 检查将被替换的整块，包括选区两侧的行内对象。没有无损文本表示的对象不能被吞掉。
      $from.doc.nodesBetween(range.start, range.end, node => {
        if (node.type.spec.tableRole || ['columnsBlock', 'columnBlock'].includes(node.type.name)) safe = false;
        if (!wrap && !['paragraph', 'heading', 'text', 'hardBreak', 'mathInline', 'mathBlock', 'wikiLink',
          'bulletList', 'orderedList', 'listItem'].includes(node.type.name)) safe = false;
        if (!wrap && node.marks.some(mark => mark.type.name === 'link')) safe = false;
        return safe;
      });
      return safe ? range : null;
    }
    if (!range.depth) break;
    range = new NodeRange($from, $to, range.depth - 1);
    if (!covers(range, $from, $to)) break;
  }
  return null;
}

/**
 * 用容器块（content 为 block+）包裹选区覆盖的所有块
 * 选区所在层级不允许直接包裹时（如列表项首段必须是段落）仅允许完整覆盖的父块
 */
export function wrapSelectionInBlock(editor: Editor, typeName: string, attrs: Record<string, unknown>): boolean {
  const type = editor.schema.nodes[typeName];
  if (!type) return false;
  // 结果以文档修改是否成功为准（聚焦失败不影响操作本身）
  let applied = false;
  editor
    .chain()
    .focus()
    .command(({ tr }) => {
      const range = conversionRange(tr.selection, type, true);
      if (!range) return false;
      const wrapping = findWrapping(range, type, attrs);
      if (!wrapping) return false;
      tr.wrap(range, wrapping).scrollIntoView();
      applied = true;
      return true;
    })
    .run();
  return applied;
}

/** 选区是否整体位于同一个代码块内 */
function isSelectionInCodeBlock(editor: Editor, codeBlock: NodeType): boolean {
  const { $from, $to } = editor.state.selection;
  return $from.parent.type === codeBlock && $from.sameParent($to);
}

/**
 * 把选区覆盖的所有块合并成一个代码块：每个块的纯文本占一行，公式等原子节点按其 renderText 保留源码
 * 选区已在代码块内时与工具栏一致，切换回普通段落
 */
export function convertSelectionToCodeBlock(editor: Editor): boolean {
  const codeBlock = editor.schema.nodes.codeBlock;
  if (!codeBlock) return false;
  // 结果以文档修改是否成功为准（聚焦失败不影响操作本身）
  let applied = false;
  if (isSelectionInCodeBlock(editor, codeBlock)) {
    editor
      .chain()
      .focus()
      .command(({ commands }) => (applied = commands.toggleCodeBlock()))
      .run();
    return applied;
  }
  editor
    .chain()
    .focus()
    .command(({ tr }) => {
      const range = conversionRange(tr.selection, codeBlock, false);
      if (!range) return false;
      const textSerializers = getTextSerializersFromSchema(editor.schema);
      const lines: string[] = [];
      // 只按文本块逐行收集：列表等嵌套容器若按块分隔会在每层都插入换行，产生多余空行
      tr.doc.nodesBetween(range.start, range.end, (node, pos, parent, index) => {
        if (node.isTextblock) {
          lines.push(getTextBetween(node, { from: 0, to: node.content.size }, { textSerializers }));
          return false;
        }
        // 块级原子节点（如块级公式）按其 renderText 保留源码
        if (node.isBlock && node.isLeaf) {
          const serialize = textSerializers[node.type.name];
          if (serialize && parent) lines.push(serialize({ node, pos, parent, index, range: { from: pos, to: pos + node.nodeSize } }));
          return false;
        }
        return true;
      });
      const code = lines.join('\n');
      const node = codeBlock.create(null, code ? editor.schema.text(code) : null);
      tr.replaceWith(range.start, range.end, node);
      // 光标放到新代码块末尾，便于继续编辑
      tr.setSelection(TextSelection.create(tr.doc, range.start + 1 + code.length)).scrollIntoView();
      applied = true;
      return true;
    })
    .run();
  return applied;
}
