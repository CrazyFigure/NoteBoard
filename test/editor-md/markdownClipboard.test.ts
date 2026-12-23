// 通过真实剪贴板事件验证复制与剪切，覆盖 Markdown 语法、局部选区、表格与撤销。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Editor } from '@tiptap/core';
import { CellSelection } from '@tiptap/pm/tables';
import { buildExtensions } from '@/features/editor-md/extensions';
import { buildCoreExtensions } from '@/features/editor-md/extensions/core';
import { AlternateCopyShortcut, MarkdownClipboard, getAlternateCopyFormat, getDefaultCopyFormat } from '@/features/editor-md/markdownClipboard';
import { MARKDOWN_CLIPBOARD_TYPE } from '@/features/editor-md/markdownClipboardData';
import { useSettingsStore } from '@/stores/settingsStore';
import { TableClipboard } from '@/features/editor-md/tableClipboard';
import { parseMarkdown, serializeMarkdown } from '@/features/editor-md/serialize';

const editors: Editor[] = [];

/** 挂载真实文档规则与剪贴板插件，省去依赖 React 与浏览器布局的界面装饰插件。 */
function createEditor(source: string, markdownClipboard = true): Editor {
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: [...buildCoreExtensions(), TableClipboard, ...(markdownClipboard ? [MarkdownClipboard] : [])],
    content: '',
    editorProps: { handleScrollToSelection: () => true },
  });
  editors.push(editor);
  expect(parseMarkdown(editor, source)).toBe(true);
  editor.commands.selectAll();
  return editor;
}

/** 模拟浏览器提供的剪贴板，保留事件是否拦截和所有 MIME 数据，检查 HTML 不会抢占 Markdown。 */
function copySelection(editor: Editor, type: 'copy' | 'cut' = 'copy') {
  const data = new Map<string, string>();
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    value: {
      clearData: () => data.clear(),
      setData: (mime: string, text: string) => data.set(mime, text),
    },
  });
  editor.view.dom.dispatchEvent(event);
  return { data, event, text: data.get('text/plain') };
}

/** 使用编辑器实际的 paste 事件入口，保留剪贴板来源类型。 */
function pasteSelection(editor: Editor, data: Map<string, string>): void {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { getData: (mime: string) => data.get(mime) ?? '' } });
  editor.view.dom.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
}

/** 按正文定位局部文本，避免将 Markdown 标记长度误当成可视化文档位置。 */
function selectText(editor: Editor, text: string): void {
  let from = -1;
  editor.state.doc.descendants((node, pos) => {
    if (from < 0 && node.isText && node.text?.includes(text)) from = pos + node.text.indexOf(text);
  });
  expect(from).toBeGreaterThanOrEqual(0);
  editor.commands.setTextSelection({ from, to: from + text.length });
}

afterEach(() => editors.splice(0).forEach((editor) => editor.destroy()));

describe('Markdown 文档剪贴板', () => {
  it('完整装配点按文档选项启用，不影响默认嵌入式编辑器', () => {
    expect(buildExtensions('', { markdownClipboard: true }).some((extension) => extension.name === 'markdownClipboard')).toBe(true);
    expect(buildExtensions().some((extension) => extension.name === 'markdownClipboard')).toBe(false);
  });
  it.each([
    ['标题与行内格式', '## 标题\n\n**粗体**和*斜体*、~~删除~~、`代码`'],
    ['嵌套列表与引用', '- 第一项\n    - 子项\n- 第二项\n\n> 引用'],
    ['任务与编号', '- [x] 完成\n- [ ] 待办\n\n7. 第七项\n8. 第八项'],
    ['链接与图片', '[说明](https://example.com/a)\n\n![图片](images/a.png)'],
    ['代码与公式', '```ts\nconst s = "&amp;";\n```\n\n$x + y$\n\n$$\nx^2\n$$'],
    ['表格混合正文', '## 表格\n\n| A | B |\n| --- | --- |\n| **甲** | 001 |\n\n后文'],
    ['Markdown 字面量与路径', '\\# 普通正文\n\nC:\\Users\\notes\\a.md'],
    ['原样 HTML 与双链', '<div class="custom">原文</div>\n\n[[笔记|别名]]'],
  ])('复制%s保留 Markdown，且不修改文档', (_name, source) => {
    const editor = createEditor(source);
    const before = editor.state.doc;
    const { text, data, event } = copySelection(editor);
    expect(text).toBe(source);
    expect([...data.keys()]).toEqual(['text/plain', MARKDOWN_CLIPBOARD_TYPE]);
    expect(event.defaultPrevented).toBe(true);
    expect(editor.state.doc).toBe(before);
  });

  it.each([
    '复制示例。 [https://example.test/recipe-editor](https://example.test/recipe-editor)',
    '[**显示文字**](<https://example.test/a(b)> "链接标题") 和 **粗体**  \n续行',
    '# 标题\n\n1. 第一项\n2. 第二项\n\n> 引用',
    '保留反斜杠 \\路径\n\n`[字面](https://example.test)` 和 [[双链]]',
  ])('带格式复制后直接粘贴回可视化编辑器：%s', (source) => {
    const copied = copySelection(createEditor(source));
    const destination = createEditor('');
    pasteSelection(destination, copied.data);
    expect(serializeMarkdown(destination)).toBe(copied.text);
  });

  it('复制粘贴旧版空段和正文中的空格时不生成实体', () => {
    const source = '前&nbsp;后\n\n<div align="center">\n\n&nbsp;\n\n</div>\n\n结尾';
    const copied = copySelection(createEditor(source));
    expect(copied.text).toBe('前\u00a0后\n\n<div align="center">\n\n</div>\n\n结尾');
    const destination = createEditor('');
    pasteSelection(destination, copied.data);
    expect(serializeMarkdown(destination)).toBe(copied.text);
  });

  it('只有纯文本类型时也能把显式链接粘成同一条链接', () => {
    const text = '地址：[https://example.test/path](https://example.test/path)';
    const destination = createEditor('前文');
    destination.commands.setTextSelection(3);
    pasteSelection(destination, new Map([['text/plain', text]]));
    expect(destination.view.dom.querySelectorAll('a')).toHaveLength(1);
    expect(destination.view.dom.querySelector('a')?.textContent).toBe('https://example.test/path');
    expect(serializeMarkdown(destination)).toBe(`前文${text}`);
  });

  it('复制的 Markdown 表格粘到另一个表格时按单元格插入', () => {
    const table = '| A | B |\n| --- | --- |\n| **甲** | 001 |';
    const copied = copySelection(createEditor(table));
    const destination = createEditor('| 原列 |\n| --- |\n| 原值 |');
    selectText(destination, '原列');
    pasteSelection(destination, copied.data);
    expect(destination.view.dom.querySelector('table')?.textContent).toBe('AB甲001');
    expect(destination.view.dom.querySelector('td strong')?.textContent).toBe('甲');
  });

  it('只复制局部粗体文字，不携带选区外正文和文件末尾换行', () => {
    const editor = createEditor('前文**局部粗体文字**后文\n');
    selectText(editor, '粗体');
    expect(copySelection(editor).text).toBe('**粗体**');
  });

  it('标题中段局部复制只保留文字与行内格式，整行选中才保留标题级别', () => {
    const editor = createEditor('### 标题的**一部分**');
    selectText(editor, '一部分');
    expect(copySelection(editor).text).toBe('**一部分**');
    selectText(editor, '标题的');
    expect(copySelection(editor).text).toBe('标题的');
    const heading = editor.state.doc.firstChild!;
    editor.commands.setTextSelection({ from: 1, to: 1 + heading.content.size });
    expect(copySelection(editor).text).toBe('### 标题的**一部分**');
  });

  it('列表项中段局部复制只保留文字，整项选中才保留列表编号与标记', () => {
    const editor = createEditor('7. 第七项\n8. 第八项文字\n9. 第九项');
    selectText(editor, '第八');
    expect(copySelection(editor).text).toBe('第八');
    selectText(editor, '第八项文字');
    expect(copySelection(editor).text).toBe('8. 第八项文字');
  });

  it('折叠块内局部或跨段复制不携带折叠块外框，全选/整块选中才保留折叠块', () => {
    const source = '<details>\n<summary>折叠标题</summary>\n\n第一段**重点**内容\n\n第二段正文\n\n</details>\n\n外部段落';
    const editor = createEditor(source);

    // 1. 段内局部选中：只保留行内格式，不带 <details>
    selectText(editor, '重点');
    expect(copySelection(editor).text).toBe('**重点**');

    // 2. 折叠块内整行单段选中：未选中折叠标题与外框，只复制段落内容
    selectText(editor, '第二段正文');
    expect(copySelection(editor).text).toBe('第二段正文');

    // 3. 折叠块内跨两段选中：剥离未选中的折叠块外框
    let p1From = -1;
    let p2To = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text?.includes('第一段')) p1From = pos;
      if (node.isText && node.text?.includes('第二段正文')) p2To = pos + node.text.length;
    });
    editor.commands.setTextSelection({ from: p1From, to: p2To });
    expect(copySelection(editor).text).toBe('第一段**重点**内容\n\n第二段正文');

    // 4. 从折叠块内向外部段落跨出：未选中折叠块开头，不带出 <details>
    let outerTo = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === '外部段落') outerTo = pos + node.text.length;
    });
    editor.commands.setTextSelection({ from: p2To - 2, to: outerTo });
    expect(copySelection(editor).text).toBe('正文\n\n外部段落');

    // 5. 全选整篇文档仍完整保留折叠块
    editor.commands.selectAll();
    expect(copySelection(editor).text).toBe(source);
  });

  it('高亮块、提示块、引用、居中段落、单元格与代码块内局部复制只复制正文与行内格式', () => {
    const calloutEditor = createEditor('<div class="nb-callout" data-color="blue" data-icon="info">\n\n前文**高亮块**后文\n\n</div>');
    selectText(calloutEditor, '高亮块');
    expect(copySelection(calloutEditor).text).toBe('**高亮块**');

    const alertEditor = createEditor('> [!NOTE]\n> 前文**提示**后文');
    selectText(alertEditor, '提示');
    expect(copySelection(alertEditor).text).toBe('**提示**');

    const quoteEditor = createEditor('> 前文**引用**后文');
    selectText(quoteEditor, '引用');
    expect(copySelection(quoteEditor).text).toBe('**引用**');

    const alignEditor = createEditor('<div align="center">\n\n前文**居中**后文\n\n</div>');
    selectText(alignEditor, '居中');
    expect(copySelection(alignEditor).text).toBe('**居中**');

    const tableEditor = createEditor('| 列一 | 列二 |\n| --- | --- |\n| 前文**单元格**后文 | 乙 |');
    selectText(tableEditor, '单元格');
    expect(copySelection(tableEditor).text).toBe('**单元格**');

    const codeEditor = createEditor('```ts\nconst answer = 42;\n```');
    selectText(codeEditor, 'answer = 42');
    const codeCopied = copySelection(codeEditor);
    expect(codeCopied.text).toBe('answer = 42');
    // 代码原文不附带内部 Markdown 标记，避免代码内的 # 或 ** 粘回正文后被误解析为格式
    expect([...codeCopied.data.keys()]).toEqual(['text/plain']);
  });

  it('行内代码内部选区复制与剪切只输出纯代码文字，跨出正文或整篇全选才保留反引号', () => {
    const editor = createEditor('前文 `12312312312` 后文');

    // 1. 选满行内代码文字复制：不带反引号，不标 Markdown 来源
    selectText(editor, '12312312312');
    const fullInline = copySelection(editor);
    expect(fullInline.text).toBe('12312312312');
    expect([...fullInline.data.keys()]).toEqual(['text/plain']);

    // 2. 选中行内代码局部文字复制：不带反引号
    selectText(editor, '2312');
    expect(copySelection(editor).text).toBe('2312');

    // 3. 剪切行内代码文字同样去掉反引号，且可撤销恢复
    const beforeCut = editor.state.doc;
    selectText(editor, '12312312312');
    const cutResult = copySelection(editor, 'cut');
    expect(cutResult.text).toBe('12312312312');
    expect([...cutResult.data.keys()]).toEqual(['text/plain']);
    expect(editor.commands.undo()).toBe(true);
    expect(editor.state.doc.eq(beforeCut)).toBe(true);

    // 4. 跨出行内代码包含外侧正文时保留反引号
    let start = -1;
    let end = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text?.includes('前文')) start = pos;
      if (node.isText && node.text?.includes('后文')) end = pos + node.text.length;
    });
    editor.commands.setTextSelection({ from: start, to: end });
    expect(copySelection(editor).text).toBe('前文 `12312312312` 后文');

    // 5. 仅含单个行内代码的段落：拖选内部文字去掉反引号，全选整篇保留反引号
    const soloEditor = createEditor('`a_b*c\\d`');
    selectText(soloEditor, 'a_b*c\\d');
    expect(copySelection(soloEditor).text).toBe('a_b*c\\d');
    soloEditor.commands.selectAll();
    expect(copySelection(soloEditor).text).toBe('`a_b*c\\d`');

    // 6. 嵌套粗体/高亮的行内代码及列表项内的行内代码均直接输出纯代码文字
    const nestedEditor = createEditor('- **`npm run build`**');
    selectText(nestedEditor, 'npm run build');
    expect(copySelection(nestedEditor).text).toBe('npm run build');

    // 7. 复制含 Markdown 语法的行内代码粘回普通正文不会被误解析为标题或粗体
    const syntaxCodeEditor = createEditor('`# 不是标题`');
    selectText(syntaxCodeEditor, '# 不是标题');
    const copiedCode = copySelection(syntaxCodeEditor);
    const target = createEditor('');
    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: { getData: (mime: string) => copiedCode.data.get(mime) ?? '' },
    });
    target.view.dom.dispatchEvent(pasteEvent);
    expect(target.state.doc.firstChild?.type.name).toBe('paragraph');
    expect(target.state.doc.textContent).toBe('# 不是标题');
  });

  it('折叠块内跨多个列表项选中时剥离折叠块但保留列表与起始编号', () => {
    const editor = createEditor('<details>\n<summary>清单</summary>\n\n1. 第一项\n2. 第二项\n3. 第三项\n\n</details>');
    let from = -1;
    let to = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === '第二项') from = pos;
      if (node.isText && node.text === '第三项') to = pos + node.text.length;
    });
    editor.commands.setTextSelection({ from, to });
    expect(copySelection(editor).text).toBe('2. 第二项\n3. 第三项');
  });

  it('从标题中间起选跨到下一段时，首段不带出标题前缀', () => {
    const editor = createEditor('### 第一节标题\n\n下一段正文');
    let from = -1;
    let to = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text?.includes('标题')) from = pos + node.text.indexOf('标题');
      if (node.isText && node.text === '下一段正文') to = pos + 3;
    });
    editor.commands.setTextSelection({ from, to });
    expect(copySelection(editor).text).toBe('标题\n\n下一段');
  });

  it('复制列表子项保留列表与嵌套关系，且不带入未选中的正文', () => {
    const editor = createEditor('- 父项\n    - **子项**\n- 下一项');
    selectText(editor, '子项');
    const text = copySelection(editor).text!;
    expect(text).toContain('**子项**');
    expect(text).not.toContain('父项');
    expect(text).not.toContain('下一项');
    expect(text).toMatch(/- /);
  });

  it('矩形单元格选区补回 Markdown 表格，保留单元格格式和前导零', () => {
    const editor = createEditor('| H1 | H2 |\n| --- | --- |\n| **A1** | 001 |\n| A2 | B2 |');
    const cells = new Map<string, number>();
    editor.state.doc.descendants((node, pos) => {
      if (node.type.spec.tableRole === 'cell') cells.set(node.textContent, pos);
    });
    editor.view.dispatch(editor.state.tr.setSelection(new CellSelection(
      editor.state.doc.resolve(cells.get('A1')!), editor.state.doc.resolve(cells.get('B2')!),
    )));
    const text = copySelection(editor).text!;
    expect(text).toContain('**A1**');
    expect(text).toContain('001');
    expect(text).toMatch(/\|\s*-{3,}/);
    expect(text).not.toContain('\t');
    expect(text).not.toContain('H1');
    expect(text).toBe('| **A1** | 001 |\n| --- | --- |\n| A2 | B2 |');
    // 重新解析后仍只有所选的两行；首行带原有格式，源文档未被提升为表头。
    const pasted = createEditor(text);
    expect(pasted.state.doc.firstChild?.childCount).toBe(2);
    expect(pasted.state.doc.firstChild?.firstChild?.firstChild?.textContent).toBe('A1');
    expect(serializeMarkdown(editor)).toBe('| H1 | H2 |\n| --- | --- |\n| **A1** | 001 |\n| A2 | B2 |');
  });

  it.each([
    ['单行', 'A2', 'B2', '| A2 | B2 |\n| --- | --- |'],
    ['单格', 'A2', 'A2', '| A2 |\n| --- |'],
    ['单列', 'A1', 'A2', '| A1 |\n| --- |\n| A2 |'],
    ['反向矩形', 'B2', 'A1', '| A1 | B1 |\n| --- | --- |\n| A2 | B2 |'],
    ['包含原表头', 'H1', 'B1', '| H1 | H2 |\n| --- | --- |\n| A1 | B1 |'],
  ])('%s单元格复制不增加空行，剪切可撤销', (_name, anchor, head, expected) => {
    const source = '| H1 | H2 | H3 |\n| --- | --- | --- |\n| A1 | B1 | C1 |\n| A2 | B2 | C2 |';
    const editor = createEditor(source);
    const before = editor.state.doc;
    const cells = new Map<string, number>();
    before.descendants((node, pos) => {
      if (['cell', 'header_cell'].includes(node.type.spec.tableRole ?? '')) cells.set(node.textContent, pos);
    });
    editor.view.dispatch(editor.state.tr.setSelection(new CellSelection(
      before.resolve(cells.get(anchor)!), before.resolve(cells.get(head)!),
    )));
    expect(copySelection(editor).text).toBe(expected);
    expect(editor.state.doc).toBe(before);
    expect(copySelection(editor, 'cut').text).toBe(expected);
    expect(editor.commands.undo()).toBe(true);
    expect(editor.state.doc.eq(before)).toBe(true);
  });

  it('真实选中的空白表头不会被删除', () => {
    const source = '|  |  |\n| --- | --- |\n| 甲 | 乙 |';
    expect(copySelection(createEditor(source)).text).toBe(source);
  });

  it('剪切同样写入 Markdown，只删除选区，且可撤销恢复', () => {
    const editor = createEditor('前文**选中文字**后文');
    const before = editor.state.doc;
    selectText(editor, '选中文字');
    const { text, data } = copySelection(editor, 'cut');
    expect(text).toBe('**选中文字**');
    expect([...data.keys()]).toEqual(['text/plain', MARKDOWN_CLIPBOARD_TYPE]);
    expect(serializeMarkdown(editor)).toBe('前文后文');
    expect(editor.commands.undo()).toBe(true);
    expect(editor.state.doc.eq(before)).toBe(true);
  });

  it('空选区不覆盖剪贴板，只读模式仍可复制且不能剪切', () => {
    const editor = createEditor('**正文**');
    editor.commands.setTextSelection(1);
    expect(copySelection(editor).event.defaultPrevented).toBe(false);
    expect(copySelection(editor, 'cut').data.size).toBe(0);
    editor.commands.selectAll();
    editor.setEditable(false);
    expect(copySelection(editor).text).toBe('**正文**');
    expect(copySelection(editor, 'cut').data.size).toBe(0);
    expect(serializeMarkdown(editor)).toBe('**正文**');
  });

  it('嵌入式编辑器未启用时保持原有富文本剪贴板', () => {
    const editor = createEditor('**正文**', false);
    const { text, data } = copySelection(editor);
    expect(text).toBe('正文');
    expect(data.get('text/html')).toContain('<strong>正文</strong>');
  });
});

/** 在编辑区按下 Ctrl+Shift+C（测试环境按 Windows 修饰键） */
function pressAlternateCopy(editor: Editor): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true });
  editor.view.dom.dispatchEvent(event);
  return event;
}

describe('复制格式设置与另一种格式复制', () => {
  const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  /** 替换系统剪贴板写入，记录快捷键写入的文本 */
  function mockClipboard() {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    return writeText;
  }
  /** 带上快捷键扩展的编辑器 */
  function createShortcutEditor(source: string, markdownClipboard = true): Editor {
    const editor = new Editor({
      element: document.createElement('div'),
      extensions: [...buildCoreExtensions(), TableClipboard, ...(markdownClipboard ? [MarkdownClipboard] : []), AlternateCopyShortcut],
      content: '',
    });
    editors.push(editor);
    expect(parseMarkdown(editor, source)).toBe(true);
    editor.commands.selectAll();
    return editor;
  }
  const setCopyFormat = (copyFormat: 'markdown' | 'plain') => {
    const state = useSettingsStore.getState();
    useSettingsStore.setState({ settings: { ...state.settings, editor: { ...state.settings.editor, copyFormat } } });
  };

  afterEach(() => {
    setCopyFormat('markdown');
    if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
    else Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('默认带格式，设置为纯文本后 Ctrl+C 去掉语法，剪切仍保留格式', () => {
    const editor = createEditor('## 标题\n\n**粗体**');
    expect(getDefaultCopyFormat()).toBe('markdown');
    expect(copySelection(editor).text).toBe('## 标题\n\n**粗体**');
    setCopyFormat('plain');
    expect(copySelection(editor).text).toBe('标题\n\n粗体');
    expect(copySelection(editor, 'cut').text).toBe('## 标题\n\n**粗体**');
  });

  it('Ctrl+Shift+C 复制为与设置相反的格式，显式带格式复制保留行内代码反引号', async () => {
    const writeText = mockClipboard();
    const editor = createShortcutEditor('**粗体**');
    expect(pressAlternateCopy(editor).defaultPrevented).toBe(true);
    setCopyFormat('plain');
    pressAlternateCopy(editor);
    await Promise.resolve();
    expect(writeText.mock.calls).toEqual([['粗体'], ['**粗体**']]);

    // 默认设为纯文本时，显式使用 Ctrl+Shift+C「带格式复制」单个行内代码仍保留反引号
    const codeEditor = createShortcutEditor('前文 `12345` 后文');
    selectText(codeEditor, '12345');
    pressAlternateCopy(codeEditor);
    await Promise.resolve();
    expect(writeText.mock.calls.at(-1)).toEqual(['`12345`']);
  });

  it('只读模式可用，空选区不写剪贴板', async () => {
    const writeText = mockClipboard();
    const editor = createShortcutEditor('**粗体**');
    editor.setEditable(false);
    pressAlternateCopy(editor);
    editor.commands.setTextSelection(1);
    pressAlternateCopy(editor);
    await Promise.resolve();
    expect(writeText.mock.calls).toEqual([['粗体']]);
  });

  it('嵌入式编辑器不受设置影响，始终纯文本复制', () => {
    const writeText = mockClipboard();
    setCopyFormat('plain');
    const editor = createShortcutEditor('**粗体**', false);
    expect(getAlternateCopyFormat(editor)).toBe('plain');
    pressAlternateCopy(editor);
    expect(writeText).toHaveBeenCalledWith('粗体');
  });
});
