/* global requestAnimationFrame */
// 从真实 Markdown 围栏进入 NoteBoard 的 TipTap 扩展和 React 节点视图，覆盖未滚动到的图表。
import { TooltipProvider } from '../../src/components/Tooltip';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { Editor } from '@tiptap/core';
import { EditorContent } from '@tiptap/react';
import { buildExtensions } from '../../src/features/editor-md/extensions';
import { createDefaultMindmapCode } from '../../src/features/editor-md/mindmapBlockDefault';
import { INFOGRAPHIC_TEMPLATES } from '../../src/features/infographic/infographicTemplates';
import { renderFencedCode } from '../../src/features/editor-md/markdownFence';

export async function mountCharts(host, paragraph, long) {
  const templates = long ? INFOGRAPHIC_TEMPLATES : INFOGRAPHIC_TEMPLATES.slice(0, 1);
  const parts = ['BEGINMARK'];
  const markers = [];
  for (const [i, template] of templates.entries()) {
    const title = 'InfoChart' + i;
    const map = 'MindRoot' + i;
    const flow = 'FlowStart' + i;
    markers.push(title, map, flow);
    const code = template.code.replace(/^title:.*$/m, 'title: ' + title);
    parts.push(paragraph.repeat(long ? 12 : 3),
      renderFencedCode('infographic', code),
      renderFencedCode('mermaid', 'flowchart LR\n A[' + flow + '] --> B{校验}\n B -->|成功| C[完成]\n B -->|失败| D[重试]\n D --> B'),
      renderFencedCode('mindmap', createDefaultMindmapCode(map)),
      '$$\nx^2 + y^2 = ' + (i + 1) + '\n$$');
  }
  parts.push('ENDMARK');
  const markdown = parts.join('\n\n');
  const editor = new Editor({
    extensions: buildExtensions('pdf-test.md', { markdownDocument: true, documentHistory: false }),
    content: markdown,
    contentType: 'markdown',
  });
  const root = createRoot(host);
  root.render(createElement(TooltipProvider, null, createElement(EditorContent, { editor })));
  // 只等待节点挂载，避免测试脚本提前激活离屏图表掩盖真实导出问题。
  for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
  return { markdown, editor, markers, dispose() { root.unmount(); editor.destroy(); } };
}
