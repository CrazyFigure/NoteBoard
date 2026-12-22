import type { Editor } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import { conversionRange } from './blockConvert';

/** 逐段检查选区。表格矩形可能包含多个范围，不能用首尾文字推断整片选区。 */
export function selectionActions(editor: Editor) {
  const { doc, selection } = editor.state;
  const { $from, $to, empty } = selection;
  const cells = '$anchorCell' in selection;
  const object = selection instanceof NodeSelection;
  const inside = (type: string) => {
    for (let depth = $from.sharedDepth($to.pos); depth > 0; depth--) {
      if ($from.node(depth).type.name === type) return depth;
    }
    return 0;
  };
  const code = $from.sameParent($to) && $from.parent.type.name === 'codeBlock';
  const table = cells || !!inside('table');
  let plain = !object && !code;
  const marks = new Set<string>();
  let inlineCode = empty && editor.isActive('code');
  let mixedBlocks = false;
  let textRuns = 0;
  let nestedEmphasis = false;
  let multiline = false;
  const links = new Set<string | undefined>();
  for (const { $from: start, $to: end } of selection.ranges) {
    if (empty) break;
    doc.nodesBetween(start.pos, end.pos, (node, pos) => {
      // 标题按整段转换；即使只选一字，也要检查本段其他位置的换行。
      if (node.isTextblock && !multiline) node.forEach(child => { multiline ||= child.type.name === 'hardBreak'; });
      if (node.isText) {
        textRuns++;
        nestedEmphasis ||= node.marks.some(m => m.type.name === 'bold') && node.marks.some(m => m.type.name === 'italic') &&
          (start.pos > pos || end.pos < pos + node.nodeSize);
        for (const mark of node.marks) marks.add(mark.type.name);
        inlineCode ||= node.marks.some(mark => mark.type.name === 'code');
        links.add(node.marks.find(mark => mark.type.name === 'link')?.attrs.href);
      } else if (node.isAtom || node.type.name === 'codeBlock') {
        plain = false;
      } else if (!node.isTextblock && (pos >= start.pos || pos + node.nodeSize <= end.pos)) {
        // 同一个提示块或分栏的祖先不算跨块；跨出容器才需要限制结构操作。
        mixedBlocks = true;
      }
    });
  }
  // AllSelection 的两个端点都在 doc 下，sameParent 也会返回真。只有行内父节点能承载单个链接。
  const single = $from.parent.inlineContent && $from.sameParent($to);
  const style = plain && (empty || textRuns > 0) && !inlineCode;
  // 跨链接的强调、局部拆分 *** 和在 == 内嵌颜色标签会让 Markdown 重读时出现字面标记。
  const emphasis = style && !nestedEmphasis && links.size <= 1;
  const color = style && !marks.has('highlight');
  const block = plain && !table && !object && !mixedBlocks && !code && !inside('listItem') && !inside('taskItem');
  const wrap = (type: string) => block && !!editor.schema.nodes[type] &&
    !!conversionRange(selection, editor.schema.nodes[type], true);
  return {
    cells, table, code, object, style, emphasis, color, inlineCode, marks, marked: marks.size > 0, block, inside,
    link: plain && !inlineCode && !cells && single && links.size <= 1,
    // 相邻且标记相同的文字在 ProseMirror 中已合并。跨标记加反引号会把内部标记变成源码。
    inline: plain && textRuns === 1 && !cells && single,
    align: plain && !table && !mixedBlocks && !inside('listItem') && !inside('taskItem'),
    heading: block && !multiline,
    convert: code || (!table && !object && !!editor.schema.nodes.codeBlock && !!conversionRange(selection, editor.schema.nodes.codeBlock, false)),
    alert: block && (!!inside('githubAlert') || wrap('githubAlert')),
    callout: block && (!!inside('calloutBlock') || wrap('calloutBlock')),
    details: !inside('detailsBlock') && wrap('detailsBlock'),
    quote: block && editor.can().toggleBlockquote(),
  };
}
