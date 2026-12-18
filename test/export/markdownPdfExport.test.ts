// NoteBoard Markdown 导出 PDF 单元测试
// 覆盖 Windows / macOS / Linux 原生直出路径、取消与失败清理，以及网页端打印框的标题同步、不误报与快速失败

import type { Editor } from '@tiptap/core';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

/** 构造最小可用的编辑器 DOM 桩对象 */
function createFakeEditor(html = '<p>测试正文</p>'): Editor {
  const dom = document.createElement('div');
  dom.className = 'ProseMirror';
  dom.innerHTML = html;
  document.body.appendChild(dom);
  return { view: { dom } } as unknown as Editor;
}

/** 构造可模拟异步加载完成的最小字体环境 */
function stubDocumentFonts(ready: Promise<unknown>): void {
  Object.defineProperty(document, 'fonts', {
    value: { ready },
    configurable: true,
  });
}

describe('markdownPdfExport 平台判定与路径推导', () => {
  afterEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  test('supportsDirectPdfExport：Windows / macOS / Linux 桌面端走直出，网页与移动端回退打印对话框', async () => {
    const { supportsDirectPdfExport } = await import('../../src/features/export/markdownPdfExport');

    expect(supportsDirectPdfExport(true, 'windows')).toBe(true);
    expect(supportsDirectPdfExport(true, 'macos')).toBe(true);
    expect(supportsDirectPdfExport(true, 'linux')).toBe(true);
    expect(supportsDirectPdfExport(true, 'android')).toBe(false);
    expect(supportsDirectPdfExport(false, 'macos')).toBe(false);
    expect(supportsDirectPdfExport(false, 'linux')).toBe(false);
    expect(supportsDirectPdfExport(false, 'web')).toBe(false);
  });

  test('defaultPdfPath 正确保留 macOS / Linux 目录并替换扩展名', async () => {
    const { defaultPdfPath } = await import('../../src/features/export/markdownPdfExport');

    expect(defaultPdfPath('计划.md', '/Users/demo/Notes/计划.md')).toBe('/Users/demo/Notes/计划.pdf');
    expect(defaultPdfPath('周报.md', '/home/demo/notes/周报.md')).toBe('/home/demo/notes/周报.pdf');
    expect(defaultPdfPath('笔记.markdown', null)).toBe('笔记.pdf');
    expect(defaultPdfPath('', null)).toBe('未命名.pdf');
  });
});

describe('exportMarkdownPdf 桌面直出与网页端打印容错', () => {
  const invoke = vi.fn();

  beforeEach(() => {
    vi.resetModules();
    invoke.mockReset();
    document.body.innerHTML = '';
    document.documentElement.className = '';
    document.title = 'NoteBoard';
    stubDocumentFonts(Promise.resolve());
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(performance.now());
      return 1;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    document.body.innerHTML = '';
    document.documentElement.className = '';
    document.title = 'NoteBoard';
  });

  test.each([
    ['darwin', '/Users/demo/Desktop/文档.pdf', '/Users/demo/文档.pdf'],
    ['linux', '/home/demo/Documents/文档.pdf', '/home/demo/文档.pdf'],
  ])('%s 桌面端走原生 print_window_to_pdf 直出，不调用 window.print()', async (platform, target, defaultPath) => {
    vi.stubGlobal('__NB_TARGET_PLATFORM__', platform);
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    vi.stubGlobal('isTauri', true);
    const printSpy = vi.fn();
    vi.stubGlobal('print', printSpy);

    invoke.mockImplementation(async (command: string) => {
      if (command === 'plugin:dialog|save') return target;
      if (command === 'print_window_to_pdf') {
        // 导出期间打印容器与标记类必须已经就位
        expect(document.getElementById('nb-pdf-root')).not.toBeNull();
        expect(document.documentElement.classList.contains('nb-pdf-exporting')).toBe(true);
        return;
      }
      throw new Error(`意外命令：${command}`);
    });

    const { exportMarkdownPdf } = await import('../../src/features/export/markdownPdfExport');
    const editor = createFakeEditor('<h1>标题</h1><p>正文</p>');

    const result = await exportMarkdownPdf(editor, { defaultPath });

    expect(result).toEqual({ path: target, fileName: '文档.pdf' });
    expect(printSpy).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith('print_window_to_pdf', { path: target, imagePixels: 0 }, undefined);
    // 导出完成后必须卸载打印容器并清理标记类
    expect(document.getElementById('nb-pdf-root')).toBeNull();
    expect(document.documentElement.classList.contains('nb-pdf-exporting')).toBe(false);
  });

  test('macOS 用户取消另存为对话框时立即返回 null，不触发渲染与打印', async () => {
    vi.stubGlobal('__NB_TARGET_PLATFORM__', 'macos');
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    vi.stubGlobal('isTauri', true);
    invoke.mockResolvedValueOnce(null);

    const { exportMarkdownPdf } = await import('../../src/features/export/markdownPdfExport');
    const editor = createFakeEditor();

    await expect(exportMarkdownPdf(editor, { defaultPath: '文档.pdf' })).resolves.toBeNull();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(document.getElementById('nb-pdf-root')).toBeNull();
  });

  test('原生导出失败时抛出错误并清理打印容器', async () => {
    vi.stubGlobal('__NB_TARGET_PLATFORM__', 'macos');
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    vi.stubGlobal('isTauri', true);

    invoke.mockImplementation(async (command: string) => {
      if (command === 'plugin:dialog|save') return '/Users/demo/fail.pdf';
      if (command === 'print_window_to_pdf') throw new Error('写入 PDF 失败，请确认目标位置可写');
      throw new Error(`意外命令：${command}`);
    });

    const { exportMarkdownPdf } = await import('../../src/features/export/markdownPdfExport');
    const editor = createFakeEditor();

    await expect(exportMarkdownPdf(editor, { defaultPath: 'fail.pdf' })).rejects.toThrow(
      '写入 PDF 失败，请确认目标位置可写',
    );
    expect(document.getElementById('nb-pdf-root')).toBeNull();
    expect(document.documentElement.classList.contains('nb-pdf-exporting')).toBe(false);
  });

  test('回退路径中 window.print() 返回被拒 Promise 时立即失败并恢复标题与容器，不再死等 60 秒', async () => {
    vi.stubGlobal('__NB_TARGET_PLATFORM__', 'web');
    vi.stubGlobal('isTauri', false);
    vi.stubGlobal('matchMedia', vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })));
    document.title = 'note.md - NoteBoard';

    const denied = new Error('webview.print not allowed');
    vi.stubGlobal('print', vi.fn(() => Promise.reject(denied)));

    const { exportMarkdownPdf } = await import('../../src/features/export/markdownPdfExport');
    const editor = createFakeEditor();

    const start = performance.now();
    await expect(exportMarkdownPdf(editor, { defaultPath: 'note.pdf' })).rejects.toThrow(
      'webview.print not allowed',
    );
    // 必须快速失败，绝不能等到 60 秒兜底超时
    expect(performance.now() - start).toBeLessThan(5000);
    expect(document.title).toBe('note.md - NoteBoard');
    expect(document.getElementById('nb-pdf-root')).toBeNull();
    expect(document.documentElement.classList.contains('nb-pdf-exporting')).toBe(false);
  });

  test('网页端打印期间临时设置文档标题与 @page A4 样式，afterprint 后恢复并返回 null（不误报成功）', async () => {
    vi.stubGlobal('__NB_TARGET_PLATFORM__', 'web');
    vi.stubGlobal('isTauri', false);
    vi.stubGlobal('matchMedia', vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })));
    document.title = '会议纪要.md - NoteBoard';

    let titleDuringPrint = '';
    vi.stubGlobal(
      'print',
      vi.fn(() => {
        titleDuringPrint = document.title;
        setTimeout(() => window.dispatchEvent(new Event('afterprint')), 10);
      }),
    );

    const { exportMarkdownPdf } = await import('../../src/features/export/markdownPdfExport');
    const editor = createFakeEditor();

    const result = await exportMarkdownPdf(editor, { defaultPath: '/notes/会议纪要.pdf' });

    expect(titleDuringPrint).toBe('会议纪要');
    expect(document.title).toBe('会议纪要.md - NoteBoard');
    // 网页端交由浏览器打印对话框处理，返回 null 避免取消打印时误弹成功提示
    expect(result).toBeNull();
    const styleText = document.getElementById('nb-pdf-print-style')?.textContent ?? '';
    expect(styleText).toContain('@page');
    expect(styleText).toContain('size: A4 portrait');
    expect(document.getElementById('nb-pdf-root')).toBeNull();
    expect(document.documentElement.classList.contains('nb-pdf-exporting')).toBe(false);
  });

  test('网页端在不触发 afterprint 但 print 媒体查询切回 false 时同样立即结束并恢复标题', async () => {
    vi.stubGlobal('__NB_TARGET_PLATFORM__', 'web');
    vi.stubGlobal('isTauri', false);
    document.title = 'webkit-doc.md - NoteBoard';

    let mediaChangeListener: ((event: MediaQueryListEvent) => void) | null = null;
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
      matches: false,
      addEventListener: vi.fn((_event: string, listener: (event: MediaQueryListEvent) => void) => {
        if (query === 'print') mediaChangeListener = listener;
      }),
      removeEventListener: vi.fn(),
    })));
    vi.stubGlobal(
      'print',
      vi.fn(() => {
        setTimeout(() => {
          mediaChangeListener?.({ matches: true } as MediaQueryListEvent);
          mediaChangeListener?.({ matches: false } as MediaQueryListEvent);
        }, 10);
      }),
    );

    const { exportMarkdownPdf } = await import('../../src/features/export/markdownPdfExport');
    const editor = createFakeEditor();

    const result = await exportMarkdownPdf(editor, { defaultPath: 'webkit-doc.pdf' });

    expect(result).toBeNull();
    expect(document.title).toBe('webkit-doc.md - NoteBoard');
    expect(document.getElementById('nb-pdf-root')).toBeNull();
    expect(document.documentElement.classList.contains('nb-pdf-exporting')).toBe(false);
  });

  test('字体加载长期不就绪时命中超时上限并继续完成导出', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('__NB_TARGET_PLATFORM__', 'macos');
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    vi.stubGlobal('isTauri', true);
    // 模拟永不 resolve 的字体加载
    stubDocumentFonts(new Promise(() => {}));

    invoke.mockImplementation(async (command: string) => {
      if (command === 'plugin:dialog|save') return '/Users/demo/font-timeout.pdf';
      if (command === 'print_window_to_pdf') return;
      throw new Error(`意外命令：${command}`);
    });

    const { exportMarkdownPdf } = await import('../../src/features/export/markdownPdfExport');
    const editor = createFakeEditor();

    const exportPromise = exportMarkdownPdf(editor, { defaultPath: 'font-timeout.pdf' });
    await vi.advanceTimersByTimeAsync(4000);

    await expect(exportPromise).resolves.toEqual({
      path: '/Users/demo/font-timeout.pdf',
      fileName: 'font-timeout.pdf',
    });
    expect(document.getElementById('nb-pdf-root')).toBeNull();
  });

  test('懒加载超过静止窗口时等到流程图和导图挂载再克隆', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    vi.stubGlobal('isTauri', true);
    const editor = createFakeEditor('<div data-nb-render-pending></div><div class="nb-md-mindmap-placeholder"></div>');
    invoke.mockImplementation(async (command: string) => {
      if (command === 'plugin:dialog|save') return 'charts.pdf';
      expect(document.querySelector('#nb-pdf-root')?.textContent).toBe('完整图形');
    });
    const { exportMarkdownPdf } = await import('../../src/features/export/markdownPdfExport');
    const job = exportMarkdownPdf(editor, { defaultPath: 'charts.pdf' });
    await vi.advanceTimersByTimeAsync(1500);
    expect(invoke).toHaveBeenCalledTimes(1);
    editor.view.dom.firstElementChild!.remove();
    await vi.advanceTimersByTimeAsync(500);
    expect(invoke).toHaveBeenCalledTimes(1);
    editor.view.dom.textContent = '完整图形';
    await vi.advanceTimersByTimeAsync(600);
    await expect(job).resolves.toMatchObject({ path: 'charts.pdf' });
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  test('图表始终未完成时不写入占位内容，释放导出锁', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    vi.stubGlobal('isTauri', true);
    invoke.mockResolvedValueOnce('timeout.pdf').mockResolvedValueOnce(null);
    const editor = createFakeEditor('<span data-nb-render-pending>尚未渲染</span>');
    const { exportMarkdownPdf } = await import('../../src/features/export/markdownPdfExport');
    const start = () => exportMarkdownPdf(editor, { defaultPath: 'timeout.pdf' });
    const failed = expect(start()).rejects.toThrow('图表渲染超时');
    await vi.advanceTimersByTimeAsync(9000);
    await failed;
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(document.querySelector('#nb-pdf-root')).toBeNull();
    await expect(start()).resolves.toBeNull();
  });

  test('手动拉高的 Mermaid / PlantUML 图表导出 PDF 时清除固定高度与滚动条、恢复按页宽自适应', async () => {
    vi.stubGlobal('__NB_TARGET_PLATFORM__', 'windows');
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    vi.stubGlobal('isTauri', true);

    const editor = createFakeEditor(`
      <div class="nb-diagram-container">
        <div class="nb-diagram-topbar"><span>Mermaid</span><button type="button">编辑</button></div>
        <div class="nb-diagram-body" style="padding: 16px; display: flex; overflow: auto; min-height: 80px; height: 620px;">
          <div class="nb-diagram-inline-svg is-resized" style="width: 1300px; height: 588px; max-width: none; margin: auto;">
            <svg width="100%" viewBox="0 0 1300 650" style="max-width: 1300px; width: 100%; height: 100%;"><rect width="1300" height="650" /></svg>
          </div>
        </div>
        <div class="nb-block-resize-handle"></div>
      </div>
    `);

    invoke.mockImplementation(async (command: string) => {
      if (command === 'plugin:dialog|save') return 'C:\\demo\\diagram.pdf';
      if (command === 'print_window_to_pdf') {
        const printRoot = document.getElementById('nb-pdf-root')!;
        expect(printRoot).not.toBeNull();
        // 顶部操作栏与高度调整手柄已清理
        expect(printRoot.querySelector('.nb-diagram-topbar')).toBeNull();
        expect(printRoot.querySelector('.nb-block-resize-handle')).toBeNull();

        const body = printRoot.querySelector<HTMLElement>('.nb-diagram-body')!;
        expect(body.style.height).toBe('');
        expect(body.style.overflow).toBe('');
        expect(body.style.minHeight).toBe('');

        const wrap = printRoot.querySelector<HTMLElement>('.nb-diagram-inline-svg')!;
        expect(wrap.classList.contains('is-resized')).toBe(false);
        expect(wrap.style.width).toBe('');
        expect(wrap.style.height).toBe('');
        expect(wrap.style.maxWidth).toBe('');
        expect(wrap.style.margin).toBe('');

        const svgEl = wrap.querySelector('svg')!;
        expect(svgEl.getAttribute('width')).toBe('1300');
        expect(svgEl.getAttribute('height')).toBe('650');
        expect(svgEl.style.maxWidth).toBe('');
        expect(svgEl.style.width).toBe('');
        expect(svgEl.style.height).toBe('');

        const styleText = document.getElementById('nb-pdf-print-style')?.textContent ?? '';
        expect(styleText).toContain('::-webkit-scrollbar');
        expect(styleText).toContain('max-width: 100%');
        expect(styleText).toContain('max-height: 240mm');
        return;
      }
      throw new Error(`意外命令：${command}`);
    });

    const { exportMarkdownPdf } = await import('../../src/features/export/markdownPdfExport');
    const res = await exportMarkdownPdf(editor, { defaultPath: 'C:\\demo\\diagram.md' });
    expect(res).toEqual({ path: 'C:\\demo\\diagram.pdf', fileName: 'diagram.pdf' });
    // 原编辑器 DOM 的手动高度状态不受污染
    const liveWrap = editor.view.dom.querySelector<HTMLElement>('.nb-diagram-inline-svg');
    expect(liveWrap?.classList.contains('is-resized')).toBe(true);
    expect(liveWrap?.style.width).toBe('1300px');
  });

  test('Infographic、代码块（展开/折叠）、HTML 块与宽屏内嵌思维导图导出 PDF 均自适应且无滚动条', async () => {
    vi.stubGlobal('__NB_TARGET_PLATFORM__', 'windows');
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    vi.stubGlobal('isTauri', true);

    const editor = createFakeEditor(`
      <div class="nb-infographic-container">
        <div class="nb-ig-topbar"><span>Infographic</span><button type="button">编辑</button></div>
        <div class="nb-ig-body" style="height: 480px; min-height: 80px; overflow: auto;">
          <div style="width: 100%; margin: auto 0;"><svg viewBox="0 0 800 300"></svg></div>
        </div>
        <div class="nb-block-resize-handle"></div>
      </div>
      <div class="nb-code-block">
        <pre class="nb-code-open" style="height: 300px; overflow-x: auto; overflow-y: auto;"><code>const a = 1;</code></pre>
        <pre class="nb-code-folded" style="display: none; height: 220px; overflow: auto;"><code>const b = 2;</code></pre>
      </div>
      <div class="nb-raw-html">
        <div class="nb-md-html-render" style="height: 260px; overflow: auto;"><p>HTML内容</p></div>
        <span class="nb-raw-html-toolbar"><button type="button">HTML</button></span>
        <div class="nb-block-resize-handle is-overlay"></div>
      </div>
      <div class="nb-md-mindmap-container">
        <div class="nb-md-mindmap-topbar"><span>导图</span><button type="button">全屏</button></div>
        <div class="nb-md-mindmap-viewport" style="height: 450px;">
          <div class="nb-mindmap-transform" style="transform: translate3d(300px, 150px, 0) scale(1);"></div>
        </div>
        <div class="nb-md-mindmap-resize-handle"></div>
      </div>
    `);

    const sourceMindmapVp = editor.view.dom.querySelector<HTMLElement>('.nb-md-mindmap-viewport')!;
    Object.defineProperty(sourceMindmapVp, 'clientWidth', { value: 1029, configurable: true });
    Object.defineProperty(sourceMindmapVp, 'clientHeight', { value: 450, configurable: true });

    invoke.mockImplementation(async (command: string) => {
      if (command === 'plugin:dialog|save') return 'C:\\demo\\blocks.pdf';
      if (command === 'print_window_to_pdf') {
        const printRoot = document.getElementById('nb-pdf-root')!;

        // 1. Infographic 清高去滚动条及内层 margin
        const igBody = printRoot.querySelector<HTMLElement>('.nb-ig-body')!;
        expect(igBody.style.height).toBe('');
        expect(igBody.style.overflow).toBe('');
        expect((igBody.firstElementChild as HTMLElement).style.margin).toBe('');

        // 2. 代码块：展开态清高去滚动条，折叠态保留 display: none
        const openPre = printRoot.querySelector<HTMLElement>('pre.nb-code-open')!;
        expect(openPre.style.height).toBe('');
        expect(openPre.style.overflowX).toBe('');
        expect(openPre.style.overflowY).toBe('');
        const foldedPre = printRoot.querySelector<HTMLElement>('pre.nb-code-folded')!;
        expect(foldedPre.style.display).toBe('none');
        expect(foldedPre.style.height).toBe('');

        // 3. HTML 块：清高去滚动条且移除悬浮工具条与手柄
        const htmlRender = printRoot.querySelector<HTMLElement>('.nb-md-html-render')!;
        expect(htmlRender.style.height).toBe('');
        expect(htmlRender.style.overflow).toBe('');
        expect(printRoot.querySelector('.nb-raw-html-toolbar')).toBeNull();
        expect(printRoot.querySelector('.nb-block-resize-handle')).toBeNull();

        // 4. 宽屏内嵌思维导图按 686 / 1029 = 2/3 等比缩放
        const cloneVp = printRoot.querySelector<HTMLElement>('.nb-md-mindmap-viewport')!;
        expect(cloneVp.style.height).toBe('300px');
        const transformLayer = cloneVp.querySelector<HTMLElement>('.nb-mindmap-transform')!;
        const transform = transformLayer.style.transform;
        expect(transform).toContain('translate3d(200px, 100px, 0)');
        const scaleMatch = /scale\(([^)]+)\)/.exec(transform);
        expect(scaleMatch).not.toBeNull();
        expect(Number(scaleMatch![1])).toBeCloseTo(2 / 3, 3);
        return;
      }
      throw new Error(`意外命令：${command}`);
    });

    const { exportMarkdownPdf } = await import('../../src/features/export/markdownPdfExport');
    const res = await exportMarkdownPdf(editor, { defaultPath: 'C:\\demo\\blocks.md' });
    expect(res).toEqual({ path: 'C:\\demo\\blocks.pdf', fileName: 'blocks.pdf' });
  });
});

describe('PDF 位图与任务边界', () => {
  test('打印像素同时受宽度和单页高度约束，小图保持原尺寸', async () => {
    const { bitmapSize } = await import('../../src/features/export/printBitmaps');
    expect(bitmapSize(8192, 4096, 600, 300)).toEqual({ width: 1125, height: 563 });
    expect(bitmapSize(100, 50, 600, 300)).toEqual({ width: 100, height: 50 });
    expect(bitmapSize(1000, 20000, 600, 1000)).toEqual({ width: 94, height: 1875 });
  });

  test('同一窗口在选择路径时拒绝重复导出，取消后可重新选择', async () => {
    const invoke = vi.fn(async () => null);
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    vi.stubGlobal('isTauri', true);
    try {
      const { exportMarkdownPdf } = await import('../../src/features/export/markdownPdfExport');
      const editor = createFakeEditor();
      const start = () => exportMarkdownPdf(editor, { defaultPath: 'a.pdf' });
      const first = start();
      await expect(start()).rejects.toThrow('已有 PDF');
      await expect(first).resolves.toBeNull();
      await expect(start()).resolves.toBeNull();
      expect(invoke).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
      document.body.innerHTML = '';
    }
  });

  test('超过队列容量的离屏节点分批激活且一次性回调不重复', async () => {
    vi.resetModules();
    vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} });
    const root = document.createElement('div');
    document.body.append(root);
    try {
      const { observe, activateWithin } = await import('../../src/features/editor-md/viewportActivation');
      const callback = vi.fn();
      for (let i = 0; i < 300; i++) {
        const child = document.createElement('span');
        root.append(child);
        observe(child, callback, { once: true });
      }
      const result = activateWithin(root);
      expect(callback).toHaveBeenCalledTimes(32);
      expect(await result).toBe(300);
      expect(await activateWithin(root)).toBe(0);
      expect(callback).toHaveBeenCalledTimes(300);
    } finally {
      root.remove();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});

test('同一文档打印多张流程图时，箭头、渐变与符号指向各自副本，原图不变', async () => {
  const { isolatePrintSvgResources } = await import('../../src/features/export/printSvg');
  const svg = `<svg><defs><linearGradient id="paint"/><symbol id="icon"/></defs>
    <marker id="arrow"/><path marker-end="url(#arrow)" style="fill:url('#paint')"/>
    <use href="#icon"/><a href="https://example.com/#icon"></a></svg>`;
  const source = document.createElement('div');
  source.innerHTML = svg.repeat(2);
  const clone = source.cloneNode(true) as HTMLElement;
  isolatePrintSvgResources(clone);
  const ids = new Set<string>();
  for (const graph of clone.querySelectorAll('svg')) {
    const id = graph.querySelector('marker')!.id;
    ids.add(id);
    const path = graph.querySelector('path')!;
    expect(path.getAttribute('marker-end')).toBe('url(#' + id + ')');
    expect(path.getAttribute('style')).toContain('url(#' + graph.querySelector('linearGradient')!.id + ')');
    expect(graph.querySelector('use')!.getAttribute('href')).toBe('#' + graph.querySelector('symbol')!.id);
    expect(graph.querySelector('a')!.getAttribute('href')).toBe('https://example.com/#icon');
  }
  expect(ids.size).toBe(2);
  expect(source.querySelector('marker')!.id).toBe('arrow');
});
