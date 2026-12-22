import type { RefObject } from 'react';
import type { EditorView } from '@codemirror/view';
import { useTextMenu } from '../../core/editor/useTextMenu';
import { CodeEditorContextMenu } from './CodeEditorContextMenu';

/** 普通文本和各源码视图共用菜单，触屏选区由浏览器同步，避免主动聚焦拉起键盘。 */
export function useCodeMenu(ref: RefObject<EditorView | null>, enabled = true) {
  const { position, handlers, close } = useTextMenu(enabled, (point) => {
    if (!point.touchHeight) ref.current?.focus();
  });
  const menu = position && ref.current && (
    <CodeEditorContextMenu view={ref.current} position={position} onClose={close} />
  );
  return { handlers, menu };
}
