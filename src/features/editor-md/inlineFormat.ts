import { Extension } from '@tiptap/core';
import { Plugin, TextSelection } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import type { EditorView as SourceView } from '@codemirror/view';

// 菜单共用 Windows 键名，由 ShortcutBadge 和 Tooltip 根据平台转换。
export const inlineKeys = {
  bold: 'Ctrl+B', italic: 'Ctrl+I', underline: 'Ctrl+U', strike: 'Ctrl+Shift+X', code: 'Ctrl+E',
};

// 源码按钮和快捷键共用包裹逻辑，重复操作时取消选区两侧的标记。
const delimiters = { bold: '**', italic: '*', underline: '++', strike: '~~', code: '`' };
export function toggleSourceMark(view: SourceView, mark: keyof typeof delimiters) {
  if (view.state.readOnly) return false;
  const { from, to } = view.state.selection.main;
  const text = view.state.sliceDoc(from, to);
  const sym = delimiters[mark];
  const wrapped = text.length >= 2 * sym.length && text.startsWith(sym) && text.endsWith(sym);
  const insert = wrapped ? text.slice(sym.length, -sym.length) : sym + text + sym;
  view.dispatch({
    changes: { from, to, insert },
    selection: from === to ? { anchor: from + sym.length } : { anchor: from, head: from + insert.length },
  });
  return true;
}

// 双空格是退出手势，删除已输入的第一个空格，消费第二个，仅清除两种线条。
function exitLineMarks(view: EditorView, from: number, to: number, text: string) {
  if (!view.editable || view.composing || from !== to || (text !== ' ' && text !== '  ')) return false;
  const { selection, storedMarks, tr } = view.state;
  if (!(selection instanceof TextSelection) || selection.$cursor?.pos !== from) return false;
  const cursor = selection.$cursor;
  const marks = storedMarks ?? cursor.marks();
  const rest = marks.filter(mark => mark.type.name !== 'underline' && mark.type.name !== 'strike');
  if (rest.length === marks.length) return false;
  // 软键盘可能一次提交两个空格。逐键输入时仅消耗同一格式下的空格。
  if (text === ' ') {
    const before = cursor.nodeBefore;
    if (!before?.text?.endsWith(' ') || !marks.some(mark => !rest.includes(mark) && mark.isInSet(before.marks))) return false;
    tr.delete(from - 1, from);
  }
  view.dispatch(tr.setStoredMarks(rest));
  return true;
}

export const InlineFormat = Extension.create({
  name: 'inlineFormat',
  addKeyboardShortcuts() {
    // StarterKit 的默认键位与应用「另存为」冲突，使用菜单标注的组合键。
    return { 'Mod-Shift-x': () => this.editor.commands.toggleStrike() };
  },
  addProseMirrorPlugins() {
    return [new Plugin({
      props: {
        // 仅声明支持下划线的编辑器可在全局拦截前处理 Ctrl+U。
        attributes: { 'data-md-inline-format': '' },
        handleKeyDown(view, event) {
          if (event.key !== ' ' || event.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return false;
          const { from, to } = view.state.selection;
          return exitLineMarks(view, from, to, ' ');
        },
        handleTextInput: exitLineMarks,
      },
    })];
  },
});
