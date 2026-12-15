import type { EditorView, ViewUpdate } from '@codemirror/view';
import { emit } from '../../core/emitter';

/** 在源码、纯文本与双栏编辑器中只记录选区移动，连续输入不产生逐字历史。 */
export function trackCodeSelection(key: string, update: ViewUpdate): void {
  if (!update.selectionSet || update.docChanged) return;
  // 首次鼠标定位可能早于焦点事件，保留显式选区事务，排除挂载时恢复的选区。
  if (!update.view.hasFocus && !update.transactions.some((tr) => tr.isUserEvent('select'))) return;
  const before = update.startState.selection.main;
  if (!before.eq(update.state.selection.main)) {
    emit('cursor-moved', { key, anchor: before.anchor, head: before.head });
  }
}

/** 文件可能已被缩短，恢复时限制两个端点并让内核滚动到光标。 */
export function restoreCodeSelection(view: EditorView | null | undefined, anchor: number, head: number): boolean {
  if (!view) return false;
  const clamp = (pos: number) => Math.max(0, Math.min(pos, view.state.doc.length));
  view.dispatch({ selection: { anchor: clamp(anchor), head: clamp(head) }, scrollIntoView: true });
  view.focus();
  return true;
}
