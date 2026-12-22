import type { Editor } from '@tiptap/core';
import { useTextMenu } from '../../core/editor/useTextMenu';

/** 正文和嵌入富文本沿用同一规则，已有选区时不移动光标。 */
export function useRichTextMenu(editor: Editor | null, enabled: boolean) {
  return useTextMenu(enabled && !!editor, ({ x, y }) => {
    if (!editor || editor.isDestroyed || !editor.state.selection.empty) return;
    const pos = editor.view.posAtCoords({ left: x, top: y });
    if (pos && pos.pos !== editor.state.selection.from) editor.commands.setTextSelection(pos.pos);
  });
}
