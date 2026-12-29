import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import { initShortcuts } from '@/core/shortcuts';
import { buildCoreExtensions } from '@/features/editor-md/extensions/core';
import { InlineFormat } from '@/features/editor-md/inlineFormat';

describe('Markdown 行内格式', () => {
  let editor: Editor;
  let dispose: () => void;
  beforeEach(() => {
    // 让键盘事件经过全局捕获和真实编辑器插件，避免仅测试命令本身。
    dispose = initShortcuts();
    editor = new Editor({
      element: document.body.appendChild(document.createElement('div')),
      extensions: [...buildCoreExtensions(), InlineFormat],
      content: '<p>正文</p>',
      editorProps: { handleScrollToSelection: () => true },
    });
  });
  afterEach(() => {
    dispose();
    editor.destroy();
    document.body.replaceChildren();
  });

  it.each([['u', 'underline'], ['X', 'strike'], ['e', 'code']])('%s 切换选区格式', (key, mark) => {
    editor.commands.selectAll();
    for (const active of [true, false]) {
      editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', {
        key, keyCode: key.toUpperCase().charCodeAt(0), ctrlKey: true, shiftKey: key === 'X', bubbles: true, cancelable: true,
      }));
      expect(editor.isActive(mark)).toBe(active);
    }
  });

  it('两次空格退出两种线条，不留空格且保留粗体', () => {
    editor.chain().selectAll().toggleBold().toggleUnderline().toggleStrike().setTextSelection(3).insertContent(' ').run();
    expect(editor.getText()).toBe('正文 ');
    const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    editor.view.dom.dispatchEvent(space);
    expect(space.defaultPrevented).toBe(true);
    editor.commands.insertContent('继续');
    expect(editor.getText()).toBe('正文继续');
    expect(editor.isActive('bold')).toBe(true);
    expect(editor.isActive('underline')).toBe(false);
    expect(editor.isActive('strike')).toBe(false);
  });
});
