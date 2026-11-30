// 验证 Markdown 块级快捷输入（段首、段内续行、多语言围栏、图表块、公式块、移动端软键盘与输入法）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Editor } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import { buildCoreExtensions } from '../../src/features/editor-md/extensions/core';
import { buildExtensions } from '../../src/features/editor-md/extensions';
import { EnterKeyBehavior } from '../../src/features/editor-md/enterKeyBehavior';
import { MarkdownBlockInput } from '../../src/features/editor-md/markdownBlockInput';
import { consumeBlockEditFocus } from '../../src/features/editor-md/blockEditFocus';
import { parseMarkdown, serializeMarkdown } from '../../src/features/editor-md/serialize';

describe('Markdown 块级快捷输入与多端适配', () => {
  let editor: Editor;

  beforeEach(() => {
    editor = new Editor({
      element: document.createElement('div'),
      extensions: [
        ...buildCoreExtensions(),
        EnterKeyBehavior.configure({ markdownDocument: true }),
        MarkdownBlockInput,
      ],
      editorProps: { handleScrollToSelection: () => true },
    });
  });

  afterEach(() => {
    editor.destroy();
    // 清理未消费的一次性聚焦标记，避免影响其他用例
    consumeBlockEditFocus('mathBlock');
    consumeBlockEditFocus('mermaidBlock');
    consumeBlockEditFocus('infographicBlock');
  });

  /** 逐字符走真实 handleTextInput 链路，命中插件时不重复插入触发字符 */
  function inputText(text: string): void {
    for (const ch of text) {
      const { from, to } = editor.state.selection;
      const deflt = () => editor.state.tr.insertText(ch, from, to);
      const handled = editor.view.someProp('handleTextInput', (fn) => fn(editor.view, from, to, ch, deflt));
      if (!handled) {
        editor.view.dispatch(deflt());
      }
    }
  }

  /** 模拟物理键盘按下 Enter */
  function pressEnter(): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    editor.view.dom.dispatchEvent(event);
    return event;
  }

  /** 模拟移动端软键盘直接派发 beforeinput 换行（跳过 keydown Enter） */
  function dispatchMobileBeforeInput(inputType: 'insertParagraph' | 'insertLineBreak'): InputEvent {
    const event = new InputEvent('beforeinput', {
      bubbles: true,
      cancelable: true,
      inputType,
    });
    editor.view.dom.dispatchEvent(event);
    return event;
  }

  it('完整装配点已注册 MarkdownBlockInput 扩展', () => {
    expect(buildExtensions('block-input-check').some((ext) => ext.name === 'nbMarkdownBlockInput')).toBe(true);
  });

  it('手打 ```json + Enter 立即识别为代码块，输入内容后切源码不带反斜杠转义', () => {
    inputText('```json');
    const event = pressEnter();
    expect(event.defaultPrevented).toBe(true);
    expect(editor.state.selection.$from.parent.type.name).toBe('codeBlock');
    expect(editor.state.selection.$from.parent.attrs.language).toBe('json');

    inputText('{}');
    expect(serializeMarkdown(editor)).toBe('```json\n{}\n```');
  });

  it.each([
    ['无语言围栏', '```', null, null, '```\ncode\n```'],
    ['移动端自动首字母大写 Json', '```Json', 'json', null, '```json\ncode\n```'],
    ['大写 TypeScript', '```TypeScript', 'typescript', null, '```typescript\ncode\n```'],
    ['含符号语言 c++', '```c++', 'c++', null, '```c++\ncode\n```'],
    ['含符号语言 c#', '```c#', 'c#', null, '```c#\ncode\n```'],
    ['含数字语言 python3', '```python3', 'python3', null, '```python3\ncode\n```'],
    ['含连字符语言 objective-c', '```objective-c', 'objective-c', null, '```objective-c\ncode\n```'],
    ['波浪线围栏 ~~~py', '~~~py', 'py', '~~~', '~~~py\ncode\n~~~'],
    ['四反引号围栏 ````md', '````md', 'md', '````', '````md\ncode\n````'],
  ])('代码块回车识别：%s', (_name, input, expectedLang, expectedFence, expectedMarkdown) => {
    inputText(input);
    pressEnter();
    const block = editor.state.selection.$from.parent;
    expect(block.type.name).toBe('codeBlock');
    expect(block.attrs.language).toBe(expectedLang);
    expect(block.attrs.sourceFence).toBe(expectedFence);
    inputText('code');
    expect(serializeMarkdown(editor)).toBe(expectedMarkdown);
  });

  it('输入法整段提交带空格的围栏 ``` json 后按回车可识别语言', () => {
    editor.view.dispatch(editor.state.tr.insertText('``` json'));
    pressEnter();
    const block = editor.state.selection.$from.parent;
    expect(block.type.name).toBe('codeBlock');
    expect(block.attrs.language).toBe('json');
    inputText('{}');
    expect(serializeMarkdown(editor)).toBe('```json\n{}\n```');
  });

  it('手打 ```json + 空格同样立即识别为代码块', () => {
    inputText('```json ');
    expect(editor.state.selection.$from.parent.type.name).toBe('codeBlock');
    expect(editor.state.selection.$from.parent.attrs.language).toBe('json');
    inputText('{}');
    expect(serializeMarkdown(editor)).toBe('```json\n{}\n```');
  });

  it('```mermaid / ```infographic / ```mindmap 回车直接生成对应可视化图表块', () => {
    // 1. mermaid
    inputText('```mermaid');
    pressEnter();
    expect(editor.state.doc.firstChild?.type.name).toBe('mermaidBlock');
    expect(consumeBlockEditFocus('mermaidBlock')).toBe(true);

    // 2. infographic（不区分大小写）
    parseMarkdown(editor, '');
    editor.commands.setTextSelection(1);
    inputText('```Infographic');
    pressEnter();
    expect(editor.state.doc.firstChild?.type.name).toBe('infographicBlock');
    expect(consumeBlockEditFocus('infographicBlock')).toBe(true);

    // 3. mindmap（生成默认初始导图结构）
    parseMarkdown(editor, '');
    editor.commands.setTextSelection(1);
    inputText('```mindmap');
    pressEnter();
    const mindmap = editor.state.doc.firstChild;
    expect(mindmap?.type.name).toBe('mindmapBlock');
    expect(String(mindmap?.attrs.code ?? '')).toContain('"root"');
  });

  it('手动输入 $$ + Enter 自动生成块级数学公式并请求自动聚焦编辑态', () => {
    inputText('$$');
    const event = pressEnter();
    expect(event.defaultPrevented).toBe(true);
    expect(editor.state.doc.firstChild?.type.name).toBe('mathBlock');
    expect(consumeBlockEditFocus('mathBlock')).toBe(true);
  });

  it('正文单次 Enter 续行后，所有块级快捷语法都能正确拆段识别且支持一步撤销', () => {
    // 1. 续行代码块 + 一步撤销
    inputText('第一行');
    pressEnter();
    inputText('```json');
    editor.view.dispatch(closeHistory(editor.state.tr));
    const beforeFence = editor.state.doc;
    pressEnter();
    expect(editor.state.doc.child(0).textContent).toBe('第一行');
    expect(editor.state.doc.child(1).type.name).toBe('codeBlock');
    expect(editor.state.doc.child(1).attrs.language).toBe('json');
    expect(editor.commands.undo()).toBe(true);
    expect(editor.state.doc.eq(beforeFence)).toBe(true);

    // 2. 续行标题
    parseMarkdown(editor, '正文');
    editor.commands.setTextSelection(3);
    pressEnter();
    inputText('## 标题');
    expect(editor.state.doc.child(0).textContent).toBe('正文');
    expect(editor.state.doc.child(1).type.name).toBe('heading');
    expect(editor.state.doc.child(1).attrs.level).toBe(2);
    expect(editor.state.doc.child(1).textContent).toBe('标题');

    // 3. 续行无序列表
    parseMarkdown(editor, '正文');
    editor.commands.setTextSelection(3);
    pressEnter();
    inputText('- 列表项');
    expect(editor.state.doc.child(0).textContent).toBe('正文');
    expect(editor.state.doc.child(1).type.name).toBe('bulletList');
    expect(editor.state.doc.child(1).textContent).toBe('列表项');

    // 4. 续行有序列表
    parseMarkdown(editor, '正文');
    editor.commands.setTextSelection(3);
    pressEnter();
    inputText('3. 第三项');
    expect(editor.state.doc.child(0).textContent).toBe('正文');
    expect(editor.state.doc.child(1).type.name).toBe('orderedList');
    expect(editor.state.doc.child(1).attrs.start).toBe(3);
    expect(editor.state.doc.child(1).textContent).toBe('第三项');

    // 5. 续行任务列表（连续键入 - [ ] 自动升级为任务列表，不残留无序列表圆点）
    parseMarkdown(editor, '正文');
    editor.commands.setTextSelection(3);
    pressEnter();
    inputText('- [ ] 待办事项');
    expect(editor.state.doc.child(0).textContent).toBe('正文');
    expect(editor.state.doc.child(1).type.name).toBe('taskList');
    expect(editor.state.doc.child(1).textContent).toBe('待办事项');

    // 6. 续行引用块
    parseMarkdown(editor, '正文');
    editor.commands.setTextSelection(3);
    pressEnter();
    inputText('> 引用正文');
    expect(editor.state.doc.child(0).textContent).toBe('正文');
    expect(editor.state.doc.child(1).type.name).toBe('blockquote');
    expect(editor.state.doc.child(1).textContent).toBe('引用正文');

    // 7. 续行分隔线（---）
    parseMarkdown(editor, '正文');
    editor.commands.setTextSelection(3);
    pressEnter();
    inputText('---');
    expect(editor.state.doc.child(0).textContent).toBe('正文');
    expect(editor.state.doc.child(1).type.name).toBe('horizontalRule');

    // 8. 续行块级数学公式（$$ + Enter）
    parseMarkdown(editor, '正文');
    editor.commands.setTextSelection(3);
    pressEnter();
    inputText('$$');
    pressEnter();
    expect(editor.state.doc.child(0).textContent).toBe('正文');
    expect(editor.state.doc.child(1).type.name).toBe('mathBlock');
  });

  it('容器（引用块、折叠块）内与列表项续行均能识别代码块', () => {
    // 1. 引用块内续行输入 ```ts + Enter
    parseMarkdown(editor, '> 说明');
    editor.commands.setTextSelection(4);
    pressEnter();
    inputText('```ts');
    pressEnter();
    const quote = editor.state.doc.firstChild!;
    expect(quote.type.name).toBe('blockquote');
    expect(quote.child(0).textContent).toBe('说明');
    expect(quote.child(1).type.name).toBe('codeBlock');
    expect(quote.child(1).attrs.language).toBe('ts');

    // 2. 列表项内 Shift+Enter 或续行换行后输入 ```js + Enter
    parseMarkdown(editor, '- 第一项');
    let itemEnd = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === '第一项') itemEnd = pos + node.text.length;
    });
    editor.commands.setTextSelection(itemEnd);
    editor.view.dispatch(editor.state.tr.insertText('\n'));
    inputText('```js');
    pressEnter();
    const listItem = editor.state.doc.firstChild!.firstChild!;
    expect(listItem.child(0).textContent).toBe('第一项');
    expect(listItem.child(1).type.name).toBe('codeBlock');
    expect(listItem.child(1).attrs.language).toBe('js');
  });

  it('适配移动端软键盘（beforeinput 换行 / handleTextInput 换行 / macOS 智能破折号）与输入法 compositionend', () => {
    // 1. Android / iOS 软键盘 beforeinput(insertParagraph)
    inputText('```Json');
    const mobileEvent = dispatchMobileBeforeInput('insertParagraph');
    expect(mobileEvent.defaultPrevented).toBe(true);
    expect(editor.state.selection.$from.parent.type.name).toBe('codeBlock');
    expect(editor.state.selection.$from.parent.attrs.language).toBe('json');

    // 2. 软键盘直接向 handleTextInput 注入 '\n'
    parseMarkdown(editor, '');
    editor.commands.setTextSelection(1);
    inputText('$$');
    const { from, to } = editor.state.selection;
    const deflt = () => editor.state.tr.insertText('\n', from, to);
    const handled = editor.view.someProp('handleTextInput', (fn) => fn(editor.view, from, to, '\n', deflt));
    expect(handled).toBe(true);
    expect(editor.state.doc.firstChild?.type.name).toBe('mathBlock');

    // 3. macOS / iOS 智能破折号 —- 触发分隔线
    parseMarkdown(editor, '');
    editor.commands.setTextSelection(1);
    editor.view.dispatch(editor.state.tr.insertText('—'));
    inputText('-');
    expect(editor.state.doc.firstChild?.type.name).toBe('horizontalRule');

    // 4. 输入法 compositionend 一次性提交完整触发文本（如 ```py + 空格）
    vi.useFakeTimers();
    try {
      parseMarkdown(editor, '');
      editor.commands.setTextSelection(1);
      editor.view.dispatch(editor.state.tr.insertText('```py '));
      editor.view.dom.dispatchEvent(new Event('compositionend', { bubbles: true }));
      vi.runAllTimers();
      expect(editor.state.selection.$from.parent.type.name).toBe('codeBlock');
      expect(editor.state.selection.$from.parent.attrs.language).toBe('py');
    } finally {
      vi.useRealTimers();
    }
  });

  it('表格单元格内不触发块级快捷转换，行内代码内也不误触发', () => {
    parseMarkdown(editor, '| 列 |\n| --- |\n| 格 |');
    let cellPos = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === '格') cellPos = pos;
    });
    editor.commands.setTextSelection({ from: cellPos, to: cellPos + 1 });
    editor.view.dispatch(editor.state.tr.deleteSelection());
    inputText('```json');
    pressEnter();
    // 表格单元格内仍保持普通段落与硬换行，不会被破坏成代码块
    expect(editor.state.doc.firstChild?.type.name).toBe('table');
    let hasCodeBlock = false;
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'codeBlock') hasCodeBlock = true;
    });
    expect(hasCodeBlock).toBe(false);
  });
});
