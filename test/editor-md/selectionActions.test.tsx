// 用真实菜单和 Markdown 解析器验证范围、操作名称与往返结果。
import { afterAll, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import { CellSelection } from '@tiptap/pm/tables';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildCoreExtensions } from '@/features/editor-md/extensions/core';
import { selectionActions } from '@/features/editor-md/selectionActions';
import { EditorContextMenu } from '@/features/editor-md/EditorContextMenu';
import { convertSelectionToCodeBlock } from '@/features/editor-md/blockConvert';
import { parseMarkdown, serializeMarkdown } from '@/features/editor-md/serialize';

const editor = new Editor({ extensions: buildCoreExtensions(), content: '' });
afterAll(() => editor.destroy());

function load(source: string) {
  expect(parseMarkdown(editor, source)).toBe(true);
  editor.state.doc.check();
  editor.commands.selectAll();
}
function menu() {
  const div = document.createElement('div');
  div.innerHTML = renderToStaticMarkup(<EditorContextMenu editor={editor} position={{ x: 40, y: 80 }}
    hasSelection={!editor.state.selection.empty} onClose={() => {}} />);
  return Array.from(div.querySelectorAll('button')).map(b => b.textContent).join('|');
}
function word() {
  let pos = -1;
  editor.state.doc.descendants((node, start) => {
    if (node.text?.includes('乙')) pos = start + node.text.indexOf('乙');
  });
  expect(pos).toBeGreaterThan(0);
  editor.commands.setTextSelection({ from: pos, to: pos + 1 });
}

it.each([
  ['无序列表', '- 甲乙丙\n- 其他', '移出列表'],
  ['勾选任务', '- [x] 甲乙丙\n- [ ] 其他', '标记为未完成'],
  ['行内代码', '\u0060甲乙丙\u0060', '取消行内代码'],
  ['代码块', '~~~js\n甲乙丙\n~~~', '复制整个代码块'],
  ['表格', '| 头 |\n| --- |\n| 甲乙丙 |', '文字格式'],
  ['引用', '> 甲乙丙', '取消引用'],
  ['折叠', '<details>\n<summary>摘要</summary>\n\n甲乙丙\n\n</details>', '解除折叠并保留标题'],
  ['链接', '[甲乙丙](https://a.cn)', '编辑超链接'],
  ...['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION'].map(kind => [kind, '> [!' + kind + ']\n> 甲乙丙', '更改提示类型']),
])('%s 使用对应命令', (_, source, label) => {
  load(source);
  word();
  const buttons = menu();
  expect(buttons).toContain(label);
  expect(buttons).toMatch(/删除选区$/);
  if (label.includes('代码')) expect(buttons).not.toMatch(/\|文字格式\||超链接|文本高亮|字体颜色/);
  if (label === '文字格式') expect(buttons).not.toMatch(/转为|缩进/);
  if (label === '移出列表' || label === '标记为未完成') expect(buttons).not.toMatch(/转为/);
});

it.each([
  '![图](a.png)', '~~~mermaid\ngraph TD\nA-->B\n~~~', '~~~mindmap\ntest\n~~~',
  '~~~infographic\ninfo\n~~~', '---', '<div class="x">a</div>', '甲[^1]丙\n\n[^1]: 内容',
  '甲<kbd>Ctrl</kbd>丙', '[文字](https://a.cn)', '- [x] 已完成',
])('混选不得丢失对象 %s', part => {
  load('首段\n\n' + part + '\n\n尾段');
  const before = editor.state.doc;
  expect(menu()).not.toContain('转为代码块');
  expect(convertSelectionToCodeBlock(editor)).toBe(false);
  expect(editor.state.doc.eq(before)).toBe(true);
});

it('多格选区仅提供统一操作并清楚标明清空范围', () => {
  load('| 头 | 尾 |\n| --- | --- |\n| 甲 | 乙 |\n| 丙 | 丁 |');
  const cells: number[] = [];
  const doc = editor.state.doc;
  doc.descendants((node, pos) => { if (node.type.name === 'tableCell') cells.push(pos); });
  editor.view.dispatch(editor.state.tr.setSelection(new CellSelection(doc.resolve(cells[3]), doc.resolve(cells[0]))));
  expect(menu()).toContain('清空所选单元格');
  expect(menu()).not.toMatch(/转为|超链接/);
  expect(convertSelectionToCodeBlock(editor)).toBe(false);
  editor.commands.toggleBold();
  expect(serializeMarkdown(editor)).toContain('| **甲** | **乙** |\n| **丙** | **丁** |');
});

it.each(['甲$x$乙', '甲[[笔记]]乙', '甲\n\n乙', '[甲](a)和[乙](b)'])('不允许覆盖复杂链接文本 %s', source => {
  load(source);
  expect(menu()).not.toContain('超链接 (');
});

it('代码块光标和选区都只显示一次转为正文', () => {
  load('~~~js\n甲乙丙\n~~~');
  word();
  expect(menu().match(/转为正文/g)).toHaveLength(1);
  editor.commands.setTextSelection(editor.state.selection.from);
  expect(menu().match(/转为正文/g)).toHaveLength(1);
});

it('跨链接或不同文字格式时不把标记包进行内代码', () => {
  load('[甲](a)和[乙](b)');
  editor.commands.setTextSelection({ from: 1, to: 4 });
  expect(menu()).not.toContain('行内代码');
  expect(selectionActions(editor).emphasis).toBe(false);
  expect(menu()).toContain('移除所选链接');
});

it.each([
  ['==甲乙丙==', '字体颜色'],
  ['甲乙丙  \n下一行', '转为标题'],
  ['> - 甲乙丙', '提升列表层级'],
])('避免错误转换或范围提示 %s', (source, label) => {
  load(source);
  word();
  expect(menu()).not.toContain(label);
});

it('局部拆分粗斜体时保留其他可用的文字格式', () => {
  load('***甲乙丙***');
  word();
  expect(selectionActions(editor).emphasis).toBe(false);
  expect(menu()).toContain('文字格式');
  expect(menu()).toContain('清除文字格式');
});
