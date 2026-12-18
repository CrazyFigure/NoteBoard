/* global document, window, performance, Blob */
import { invoke } from '@tauri-apps/api/core';
import MarkdownIt from 'markdown-it';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import '../../src/styles/globals.css';
import { exportMarkdownPdf } from '../../src/features/export/markdownPdfExport';

const md = new MarkdownIt();
const source = document.createElement('div');
source.className = 'ProseMirror';
document.body.append(source);
const editor = { view: { dom: source } };
const paragraph = '测试文档分页、中文字体和文字搜索。NoteBoard PDF export test 123456789. '.repeat(5);
const size = (text) => new Blob([text]).size;

async function sample(name) {
  let markdown = paragraph.repeat(Math.ceil((Number(name) || 50) * 1024 / size(paragraph)));
  markdown = markdown.match(new RegExp('.{1,' + paragraph.length + '}', 'g')).join('\n\n');
  document.documentElement.dataset.theme = name === 'mixed' ? 'mo-ye' : 'chen-guang';
  let bytes = 0;
  if (name === 'mixed') {
    markdown = '> 引用\n\n- [x] 任务\n\n| A | B |\n|---|---|\n|测试|' + 'wide'.repeat(100)
      + '|\n\n~~~js\n' + 'const line = 42;\n'.repeat(180) + '~~~\n';
  }
  source.innerHTML = md.render('BEGINMARK\n\n' + markdown);
  if (name === 'mixed') {
    source.style.fontFamily = 'Georgia, serif';
    source.insertAdjacentHTML('beforeend', katex.renderToString('x^2 + y^2 = z^2'));
    // 覆盖与 PlantUML 相同的静态 SVG 输出结构，以及信息图、思维导图的打印适配。
    source.insertAdjacentHTML('beforeend', `
      <div class="nb-diagram-container"><div class="nb-diagram-inline-svg">
        <svg width="1600" height="400" viewBox="0 0 1600 400"><text x="100" y="200" font-size="48">PlantUML</text></svg>
      </div></div>
      <div class="nb-infographic-container"><div style="height:900px;overflow:auto">Infographic</div></div>
      <div class="nb-md-mindmap-container"><div class="nb-md-mindmap-viewport" style="width:1400px;height:300px">
        <div class="nb-mindmap-transform" style="transform:translate(0px,0px) scale(1)">Mindmap</div>
      </div></div>`);
    const mermaid = (await import('mermaid')).default;
    mermaid.initialize({ startOnLoad: false });
    const { svg } = await mermaid.render('sampleGraph', 'graph LR; A-->B;');
    source.insertAdjacentHTML('beforeend', '<div class="nb-diagram-inline-svg">' + svg + '</div>');
  } else source.style.fontFamily = '';
  if (name === 'images') {
    for (const width of [4096, 8192]) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = width / 2;
      canvas.style.width = '600px';
      const ctx = canvas.getContext('2d');
      const grad = ctx.createLinearGradient(0, 0, width, width / 2);
      grad.addColorStop(0, 'red');
      grad.addColorStop(1, 'blue');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, width / 2);
      source.append(canvas);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.95));
      bytes += blob.size;
      const url = URL.createObjectURL(blob);
      source.insertAdjacentHTML('beforeend', ('<img width="600" src="' + url + '">').repeat(4));
    }
  }
  source.insertAdjacentHTML('beforeend', '<p>ENDMARK</p>');
  const start = performance.now();
  const defaultPath = window.output + '/' + name + '.pdf';
  await exportMarkdownPdf(editor, { defaultPath });
  const total = performance.now() - start;
  const prepare = window.printStart - start;
  const native = total - prepare;
  if (document.querySelector('#nb-pdf-root')) throw Error('打印容器未清理');
  for (const img of source.querySelectorAll('img')) URL.revokeObjectURL(img.src);
  await fetch('/', { method: 'POST', body: JSON.stringify({ name, md: size(markdown), bytes, prepare, native, total, paragraphs: markdown.split(paragraph).length - 1 }) });
}

try {
  for (const name of window.samples) await sample(name);
  await invoke('finish', { error: '' });
} catch (e) {
  await invoke('finish', { error: String(e) });
}
