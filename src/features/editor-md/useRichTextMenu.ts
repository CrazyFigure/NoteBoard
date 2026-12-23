import type { Editor } from '@tiptap/core';
import { useEffect } from 'react';
import { releaseMenuKeyboard } from '../../core/editor/touchKeyboard';
import { useTextMenu } from '../../core/editor/useTextMenu';

// 只认编辑器实际渲染的原子节点。图片和画布由各自的交互层接管。
function objectPosition(editor: Editor, target: Element) {
  const root = target.closest('[data-node-view-wrapper], [data-wiki-link], [data-footnote-ref], [data-footnote-definition], [data-front-matter], [data-raw-html-inline], hr');
  if (!root || !editor.view.dom.contains(root) || target.closest('button, input, textarea, .nb-mindmap-canvas')) return null;
  const pos = editor.view.posAtDOM(root, 0, -1);
  for (const candidate of [pos, pos - 1]) {
    if (candidate < 0 || candidate >= editor.state.doc.content.size) continue;
    const node = editor.state.doc.nodeAt(candidate);
    if (!node?.isAtom || node.isText || ['image', 'inlineImage'].includes(node.type.name)) continue;
    if (editor.view.nodeDOM(candidate)?.contains(target)) return candidate;
  }
  return null;
}

/** 选区内保留原范围，点按选区外的独立对象时让菜单跟随目标。 */
export function useRichTextMenu(editor: Editor | null, enabled: boolean) {
  // 切换文档或退出编辑模式时，还原该编辑器自己的输入属性。
  useEffect(() => {
    if (!enabled || !editor || editor.isDestroyed) return;
    const root = editor.view?.dom;
    if (root) return () => releaseMenuKeyboard(root);
  }, [editor, enabled]);
  return useTextMenu(enabled && !!editor, ({ x, y }, target) => {
    if (!editor || editor.isDestroyed) return;
    const selection = editor.state.selection;
    const object = objectPosition(editor, target);
    if (object !== null) {
      if (object < selection.from || object >= selection.to) editor.commands.setNodeSelection(object);
      return;
    }
    if (!selection.empty) return;
    const pos = editor.view.posAtCoords({ left: x, top: y });
    if (pos && pos.pos !== selection.from) editor.commands.setTextSelection(pos.pos);
  }, target => !!editor && !editor.isDestroyed && objectPosition(editor, target) !== null);
}
