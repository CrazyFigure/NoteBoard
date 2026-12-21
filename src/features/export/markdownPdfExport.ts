// NoteBoard Markdown 文档导出 PDF
//
// 设计要点：
// 1. 不另起渲染管线：直接克隆可视化编辑器已渲染的正文 DOM（含公式、图表、代码高亮），
//    挂到 body 下的独立打印容器，配合仅在导出期间生效的 @media print 样式隐藏应用界面。
// 2. 桌面三端（Windows WebView2 / macOS WKWebView / Linux WebKitGTK）均走 Rust print_window_to_pdf，
//    选好路径后直接写盘；网页端回退到 window.print()，由用户在浏览器打印预览中另存为 PDF。
// 3. 公式与图表平时只在进入视口时渲染，导出前先强制激活全部离屏块并等待渲染静止，
//    否则 PDF 里会残留未渲染的占位。
// 4. 暗色主题导出时改用亮色主题变量：纸张页边距固定为白色，深色正文铺在白纸上观感很差。

import { isolatePrintSvgResources } from './printSvg';
import { PAGE_HEIGHT, pairCanvases, prepareBitmaps } from './printBitmaps';
import type { Editor } from '@tiptap/core';
import { isTauri } from '@tauri-apps/api/core';
import { save } from '@tauri-apps/plugin-dialog';
import * as ipc from '../../core/ipc/commands';
import { TARGET_PLATFORM } from '../../core/platform';
import { THEMES } from '../../core/theme/themes';
import type { ThemeId } from '../../core/ipc/types';
import type { ExportedFile } from '../../stores/exportResultStore';
import { activateWithin } from '../editor-md/viewportActivation';
import { hasPending } from '../editor-md/viewportWorkScheduler';

/** 打印容器与样式节点 ID */
const PRINT_ROOT_ID = 'nb-pdf-root';
const PRINT_STYLE_ID = 'nb-pdf-print-style';
/** 导出期间挂在 <html> 上的标记类，打印样式只在此期间生效 */
const EXPORTING_CLASS = 'nb-pdf-exporting';
/** 暗色主题导出时借用的亮色主题 */
const LIGHT_THEME_ID: ThemeId = 'chen-guang';

/** 等待离屏块渲染的上限与判定静止的时长 */
const RENDER_SETTLE_TIMEOUT_MS = 8000;
const RENDER_QUIET_MS = 300;
/** 调度队列只负责发起任务，懒加载模块和异步绘图要等实际节点替换占位。 */
const PENDING_BLOCKS = '[data-nb-render-pending], .nb-md-mindmap-placeholder';
/** 字体加载等待上限 */
const FONT_READY_TIMEOUT_MS = 3000;

/** 屏幕上隐藏的打印容器宽度：A4 去掉左右页边距后的近似宽度，供图表等按宽度布局 */
const SCREEN_LAYOUT_WIDTH = 688;
/** 单页 A4 内嵌思维导图安全最大高度（px），避免整张导图被分页截断 */
const PRINT_MINDMAP_MAX_HEIGHT = 880;

const PRINT_STYLE_TEXT = `
#${PRINT_ROOT_ID} {
  position: fixed;
  left: 0;
  visibility: hidden;
  top: 0;
  width: ${SCREEN_LAYOUT_WIDTH}px;
  pointer-events: none;
  color: var(--editor-text);
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}
#${PRINT_ROOT_ID} ::-webkit-scrollbar {
  display: none !important;
}
#${PRINT_ROOT_ID} .ProseMirror {
  max-width: none !important;
  margin: 0 !important;
  padding: 0 !important;
  min-height: 0 !important;
}
#${PRINT_ROOT_ID} .ProseMirror-selectednode { outline: none !important; }
#${PRINT_ROOT_ID} .nb-diagram-container {
  overflow: visible !important;
  height: auto !important;
}
#${PRINT_ROOT_ID} .nb-diagram-container > div {
  height: auto !important;
  max-height: none !important;
  min-height: 0 !important;
  overflow: visible !important;
  display: flex !important;
  align-items: center !important;
  justify-content: center !important;
}
#${PRINT_ROOT_ID} .nb-diagram-inline-svg,
#${PRINT_ROOT_ID} .nb-diagram-inline-svg.is-resized {
  display: block !important;
  width: 100% !important;
  max-width: 100% !important;
  height: auto !important;
  margin: 0 !important;
  flex-shrink: 1 !important;
}
#${PRINT_ROOT_ID} .nb-diagram-inline-svg svg,
#${PRINT_ROOT_ID} .nb-diagram-inline-svg.is-resized svg {
  display: block !important;
  margin: 0 auto !important;
  width: auto !important;
  height: auto !important;
  max-width: 100% !important;
  max-height: 240mm !important;
}
#${PRINT_ROOT_ID} .nb-infographic-container {
  overflow: visible !important;
  height: auto !important;
}
#${PRINT_ROOT_ID} .nb-infographic-container > div {
  height: auto !important;
  max-height: none !important;
  min-height: 0 !important;
  overflow: visible !important;
}
#${PRINT_ROOT_ID} pre {
  height: auto !important;
  max-height: none !important;
  overflow: visible !important;
  white-space: pre-wrap !important;
  overflow-wrap: anywhere !important;
  word-break: break-word !important;
}
#${PRINT_ROOT_ID} .nb-md-html-render,
#${PRINT_ROOT_ID} .nb-md-raw-block {
  height: auto !important;
  max-height: none !important;
  overflow: visible !important;
}
#${PRINT_ROOT_ID} .tableWrapper {
  overflow: visible !important;
  margin-left: 0 !important;
  margin-right: 0 !important;
  padding: 0 !important;
}
#${PRINT_ROOT_ID} .tableWrapper table {
  max-width: 100% !important;
}
#${PRINT_ROOT_ID} .katex-display {
  overflow: visible !important;
}
#${PRINT_ROOT_ID} :is(th, td) { overflow-wrap: anywhere; }
#${PRINT_ROOT_ID} :is(img, canvas) {
  object-fit: contain;
  max-height: 267mm !important;
  max-width: 100% !important;
  height: auto !important;
}
#${PRINT_ROOT_ID} pre:not(.nb-pdf-long),
#${PRINT_ROOT_ID} :is(img, canvas),
#${PRINT_ROOT_ID} tr,
#${PRINT_ROOT_ID} .nb-diagram-container,
#${PRINT_ROOT_ID} .nb-infographic-container,
#${PRINT_ROOT_ID} .nb-md-mindmap-container {
  page-break-inside: avoid;
  break-inside: avoid;
}
#${PRINT_ROOT_ID} h1, #${PRINT_ROOT_ID} h2, #${PRINT_ROOT_ID} h3,
#${PRINT_ROOT_ID} h4, #${PRINT_ROOT_ID} h5, #${PRINT_ROOT_ID} h6 {
  page-break-after: avoid;
  break-after: avoid;
}
@media print {
  @page {
    size: A4 portrait;
    margin: 15mm 14mm;
  }
  html.${EXPORTING_CLASS},
  html.${EXPORTING_CLASS} body {
    /* 页边距区域的底色取自 color-scheme 而非 body 背景，暗色主题下必须改回 light 才是白纸 */
    color-scheme: light !important;
    height: auto !important;
    min-height: 0 !important;
    overflow: visible !important;
    background: #ffffff !important;
  }
  html.${EXPORTING_CLASS} body > *:not(#${PRINT_ROOT_ID}) { display: none !important; }
  html.${EXPORTING_CLASS} #${PRINT_ROOT_ID} {
    position: static;
    visibility: visible;
    left: auto;
    top: auto;
    width: auto;
  }
}
`;

/** 导出参数 */
export interface MarkdownPdfExportOptions {
  /** 另存为对话框的默认路径或文件名（不含扩展名时自动补 .pdf） */
  defaultPath: string;
}

/** 判定当前运行环境是否走原生直接写盘导出 PDF（Windows / macOS / Linux 桌面端均支持） */
export function supportsDirectPdfExport(tauriRuntime = isTauri(), platform = TARGET_PLATFORM): boolean {
  return tauriRuntime && (platform === 'windows' || platform === 'macos' || platform === 'linux');
}

// 多个标签页的工具栏可能同时存在，但整个窗口只能拥有一份打印 DOM。
let printing = false;

/**
 * 把 Markdown 可视化编辑器的正文导出为 PDF
 * @returns 直出成功时返回导出文件信息；用户取消另存为，或网页端回退到浏览器打印框
 *   （浏览器无法感知用户在打印框内是保存还是取消）时返回 null
 */
export async function exportMarkdownPdf(editor: Editor, options: MarkdownPdfExportOptions): Promise<ExportedFile | null> {
  if (printing) throw new Error('已有 PDF 导出任务正在进行');
  printing = true;
  try {
    return await runExport(editor, options);
  } finally {
    printing = false;
  }
}

/** 选定目标后再准备资源，取消不触发离屏渲染。 */
async function runExport(editor: Editor, options: MarkdownPdfExportOptions): Promise<ExportedFile | null> {
  const direct = supportsDirectPdfExport();

  // 1. 直出模式先选保存路径，用户取消则不做任何渲染准备
  let targetPath: string | null = null;
  const defaultPath = /\.pdf$/i.test(options.defaultPath) ? options.defaultPath : `${options.defaultPath}.pdf`;
  if (direct) {
    targetPath = await save({
      defaultPath,
      filters: [{ name: 'PDF 文档 (*.pdf)', extensions: ['pdf'] }],
    });
    if (!targetPath) return null;
  }

  // 2. 强制渲染全部离屏公式与图表，等待 DOM 静止后再克隆
  const source = editor.view.dom as HTMLElement;
  const activated = await activateWithin(source);
  if (activated || hasPending() || source.querySelector(PENDING_BLOCKS) || source.querySelector('.nb-diagram-container, .nb-infographic-container, .nb-md-mindmap-container, .katex')) {
    await waitForRenderSettled(source);
  }

  // 3. 挂载打印容器
  const { root, pairs } = mountPrintRoot(source);
  const urls = new Set<string>();
  try {
    const imagePixels = await prepareBitmaps(root, pairs, urls, SCREEN_LAYOUT_WIDTH);
    await waitForPrintAssets();
    // 超过单页的代码块允许自然分页，避免整块反复移到下一页。
    for (const pre of root.querySelectorAll('pre')) {
      if (pre.offsetHeight > PAGE_HEIGHT) pre.classList.add('nb-pdf-long');
    }

    // 4. 输出 PDF
    if (direct && targetPath) {
      await ipc.printWindowToPdf(targetPath, imagePixels);
      return {
        path: targetPath,
        fileName: targetPath.split(/[\\/]/).pop() || defaultPath,
      };
    }

    // 浏览器打印对话框以 document.title 作为「另存为 PDF」默认文件名，这里传入去扩展名的文档标题
    const suggestedTitle = (defaultPath.split(/[\\/]/).pop() || defaultPath).replace(/\.pdf$/i, '');
    await printWithDialog(suggestedTitle);
    // 浏览器无法告知用户在打印框内是保存还是取消，不返回导出文件以免误弹「已导出 PDF」成功提示
    return null;
  } finally {
    unmountPrintRoot(root);
    urls.forEach((url) => URL.revokeObjectURL(url));
  }
}

/** 根据标签页信息生成默认导出路径：已保存文件放在原文件旁，未命名文档只给文件名 */
export function defaultPdfPath(displayName: string, path: string | null): string {
  const base = (path ?? displayName).replace(/\.(md|markdown|mdx|txt)$/i, '');
  return `${base || '未命名'}.pdf`;
}

// ── 渲染就绪等待 ──

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function nextFrame(): Promise<void> {
  // 最小化窗口可能暂停动画帧，不能让导出一直等待恢复窗口。
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 500);
    requestAnimationFrame(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/**
 * 等待离屏块渲染完成：视口任务队列清空，且正文 DOM 在一段时间内不再变化
 * 图表渲染是异步的（Mermaid 等），只看任务队列不够，需要配合 DOM 静止判定
 */
async function waitForRenderSettled(target: HTMLElement): Promise<void> {
  const start = performance.now();
  let lastMutation = start;
  const observer = new MutationObserver(() => {
    lastMutation = performance.now();
  });
  observer.observe(target, { subtree: true, childList: true, attributes: true, characterData: true });
  try {
    while (performance.now() - start < RENDER_SETTLE_TIMEOUT_MS) {
      await delay(100);
      if (hasPending() || performance.now() - lastMutation < RENDER_QUIET_MS) continue;
      if (!target.querySelector(PENDING_BLOCKS)) return;
      // 首帧复制时 React 的观察器可能刚刚注册，补激活新挂载的离屏节点。
      await activateWithin(target);
    }
    if (hasPending() || target.querySelector(PENDING_BLOCKS)) throw new Error('PDF 图表渲染超时，请稍后重试');
  } finally {
    observer.disconnect();
  }
}

/** 图片就绪后等待字体与最终布局。 */
async function waitForPrintAssets(): Promise<void> {
  try {
    // 字体加载加超时上限，避免损坏或迟滞的字体请求无限卡住导出
    if (document.fonts?.ready) {
      await Promise.race([document.fonts.ready, delay(FONT_READY_TIMEOUT_MS)]);
    }
  } catch {
    // 字体加载失败不阻断导出，使用回退字体
  }
  // 再等两帧，确保新挂载的容器完成布局与绘制
  await nextFrame();
  await nextFrame();
}

// ── 打印容器 ──

/** 克隆正文并清理编辑态控件，挂载到 body 下 */
function mountPrintRoot(source: HTMLElement) {
  ensurePrintStyle();

  const root = document.createElement('div');
  root.id = PRINT_ROOT_ID;
  root.setAttribute('aria-hidden', 'true');
  applyPrintPalette(root);

  const clone = source.cloneNode(true) as HTMLElement;
  const pairs = pairCanvases(source, clone);
  syncLiveState(source, clone);
  cleanupClone(clone);
  isolatePrintSvgResources(clone);
  root.appendChild(clone);

  document.body.appendChild(root);
  document.documentElement.classList.add(EXPORTING_CLASS);
  return { root, pairs };
}

function unmountPrintRoot(root: HTMLElement): void {
  document.documentElement.classList.remove(EXPORTING_CLASS);
  root.remove();
}

function ensurePrintStyle(): void {
  if (document.getElementById(PRINT_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = PRINT_STYLE_ID;
  style.textContent = PRINT_STYLE_TEXT;
  document.head.appendChild(style);
}

/**
 * 同步 cloneNode 带不过去的运行时状态
 * - 复选框：TipTap 任务列表用 checked 属性（property）而非 attribute 记录勾选
 * - 思维导图：按源视口和当前变换适配纸张
 */
function syncLiveState(source: HTMLElement, clone: HTMLElement): void {
  const sourceInputs = source.querySelectorAll('input');
  const cloneInputs = clone.querySelectorAll('input');
  sourceInputs.forEach((input, index) => {
    const target = cloneInputs[index];
    if (!target) return;
    if (input.checked) {
      target.setAttribute('checked', '');
    } else {
      target.removeAttribute('checked');
    }
  });

  // 桌面宽屏下渲染的内嵌思维导图按 A4 打印宽度与单页高度等比缩放，避免左右裁切或内容偏出
  fitMindmapsForPrint(source, clone);
}

/** 清除可滚动/调高块的内联高度与滚动限制，使打印布局自适应展开内容 */
function clearOverflowAndHeight(el: HTMLElement, clearMinHeight = false): void {
  el.style.removeProperty('height');
  el.style.removeProperty('max-height');
  if (clearMinHeight) el.style.removeProperty('min-height');
  el.style.removeProperty('overflow');
  el.style.removeProperty('overflow-x');
  el.style.removeProperty('overflow-y');
}

/**
 * 将桌面宽屏下缩放/平移好的内嵌思维导图按打印纸宽与单页高度等比适配：
 * 缩放比例同步作用于 .nb-mindmap-transform 的平移/缩放与视口高度，保持内容居中完整。
 */
function fitMindmapsForPrint(source: HTMLElement, clone: HTMLElement): void {
  const sourceViewports = source.querySelectorAll<HTMLElement>('.nb-md-mindmap-viewport');
  const cloneViewports = clone.querySelectorAll<HTMLElement>('.nb-md-mindmap-viewport');
  const targetW = SCREEN_LAYOUT_WIDTH - 2;

  sourceViewports.forEach((sourceVp, index) => {
    const cloneVp = cloneViewports[index];
    if (!cloneVp) return;
    const sourceW = sourceVp.clientWidth;
    const sourceH = sourceVp.clientHeight;
    if (sourceW <= 0 || sourceH <= 0) return;

    const ratio = Math.min(1, targetW / sourceW, PRINT_MINDMAP_MAX_HEIGHT / sourceH);
    if (ratio >= 1) return;

    const transformLayer = cloneVp.querySelector<HTMLElement>('.nb-mindmap-transform');
    if (transformLayer) {
      const rawTransform = transformLayer.style.transform;
      const match =
        /translate3d\(\s*([^,]+?)px\s*,\s*([^,]+?)px\s*,\s*[^)]+\)\s*scale\(\s*([^)]+)\)/i.exec(rawTransform) ??
        /translate\(\s*([^,]+?)px\s*,\s*([^,]+?)px\s*\)\s*scale\(\s*([^)]+)\)/i.exec(rawTransform);
      if (match) {
        const x = Number(match[1]);
        const y = Number(match[2]);
        const s = Number(match[3]);
        if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(s) && s > 0) {
          const offsetX = (targetW - sourceW * ratio) / 2;
          const nextX = Math.round((x * ratio + offsetX) * 100) / 100;
          const nextY = Math.round(y * ratio * 100) / 100;
          const nextScale = Math.round(s * ratio * 10000) / 10000;
          transformLayer.style.transform = `translate3d(${nextX}px, ${nextY}px, 0) scale(${nextScale})`;
        }
      }
    }

    cloneVp.style.height = `${Math.max(120, Math.round(sourceH * ratio))}px`;
  });
}

/**
 * 去掉屏幕端手动拉高、横向溢出的内联尺寸样式，并补全 SVG 固有宽高属性，
 * 让图表、信息图、代码块、HTML 块在 PDF 中自动适配页面尺寸且不出现滚动条。
 */
function adaptResizableBlocksForPrint(clone: HTMLElement): void {
  const positivePixelRe = /^\d+(?:\.\d+)?$/;

  clone.querySelectorAll<HTMLElement>('.nb-diagram-container').forEach((container) => {
    Array.from(container.children).forEach((child) => {
      if (!(child instanceof HTMLElement)) return;
      clearOverflowAndHeight(child, true);
      child.style.alignItems = 'center';
      child.style.justifyContent = 'center';
    });

    container.querySelectorAll<HTMLElement>('.nb-diagram-inline-svg').forEach((svgWrap) => {
      svgWrap.classList.remove('is-resized');
      svgWrap.style.removeProperty('width');
      svgWrap.style.removeProperty('height');
      svgWrap.style.removeProperty('max-width');
      svgWrap.style.removeProperty('margin');

      svgWrap.querySelectorAll<SVGElement>(':scope > svg').forEach((svgEl) => {
        svgEl.style.removeProperty('width');
        svgEl.style.removeProperty('height');
        svgEl.style.removeProperty('max-width');
        svgEl.style.removeProperty('max-height');

        const wAttr = (svgEl.getAttribute('width') ?? '').trim();
        const hAttr = (svgEl.getAttribute('height') ?? '').trim();
        if (!positivePixelRe.test(wAttr) || !positivePixelRe.test(hAttr) || Number(wAttr) <= 0 || Number(hAttr) <= 0) {
          const vbParts = (svgEl.getAttribute('viewBox') ?? '')
            .trim()
            .split(/[\s,]+/)
            .filter(Boolean);
          if (vbParts.length === 4) {
            const vbW = Number(vbParts[2]);
            const vbH = Number(vbParts[3]);
            if (Number.isFinite(vbW) && Number.isFinite(vbH) && vbW > 0 && vbH > 0) {
              svgEl.setAttribute('width', String(Math.round(vbW * 1000) / 1000));
              svgEl.setAttribute('height', String(Math.round(vbH * 1000) / 1000));
            }
          }
        }
      });
    });
  });

  clone.querySelectorAll<HTMLElement>('.nb-infographic-container').forEach((container) => {
    Array.from(container.children).forEach((child) => {
      if (!(child instanceof HTMLElement)) return;
      clearOverflowAndHeight(child, true);
      Array.from(child.children).forEach((inner) => {
        if (inner instanceof HTMLElement) inner.style.removeProperty('margin');
      });
    });
  });

  clone.querySelectorAll<HTMLElement>('pre, .nb-md-html-render, .nb-md-raw-block').forEach((el) => {
    clearOverflowAndHeight(el, false);
  });
}

/** 去掉编辑态专属的按钮、拖拽柄、选区装饰等，使 PDF 只保留正文内容 */
function cleanupClone(clone: HTMLElement): void {
  clone.removeAttribute('contenteditable');
  clone.removeAttribute('tabindex');
  clone.classList.remove('ProseMirror-focused');

  // 图表块顶部是纯操作条（标题 + 编辑/复制/导出按钮），整条移除
  clone.querySelectorAll('.nb-diagram-container, .nb-infographic-container, .nb-md-mindmap-container').forEach((container) => {
    const header = container.firstElementChild;
    if (header && (header.classList.contains('nb-md-mindmap-topbar') || header.querySelector('button'))) {
      header.remove();
    }
  });

  clone
    .querySelectorAll(
      'button, .nb-raw-html-toolbar, .nb-block-drag-handle, .nb-block-drop-indicator, .ProseMirror-gapcursor, input[type="file"], .nb-mindmap-history-bar, .nb-md-mindmap-resize-handle, .nb-block-resize-handle, [data-minimap], .nb-mindmap-node-toolbar, .nb-node-add-btn, .nb-mindmap-resize-handle',
    )
    .forEach((el) => el.remove());
  // 代码块头部只保留语言名称，去掉语言选择的下拉箭头
  clone.querySelectorAll('.nb-code-block-header svg').forEach((el) => el.remove());

  clone.querySelectorAll('[contenteditable]').forEach((el) => el.removeAttribute('contenteditable'));
  clone.querySelectorAll('.ProseMirror-selectednode').forEach((el) => el.classList.remove('ProseMirror-selectednode'));

  // 清理手动调高与滚动限制，使导出 PDF 时各类块级内容按页面宽度自适应
  adaptResizableBlocksForPrint(clone);

  // 避免长文档中的所有图片在挂载时同时解码，后续按批次激活。
  clone.querySelectorAll('img').forEach((img) => img.setAttribute('loading', 'lazy'));
}

/**
 * 暗色主题下在打印容器上覆盖亮色主题变量
 * 主题变量挂在 :root[data-theme] 上，无法按子树切换；这里从样式表中取出基础 :root
 * 与亮色主题的变量声明，写到容器内联样式上，让派生变量（color-mix 等）按亮色重新求值。
 * 用户自定义排版变量写在 <html> 内联样式上，需跳过以免被默认值覆盖。
 */
function applyPrintPalette(root: HTMLElement): void {
  const currentTheme = document.documentElement.dataset.theme as ThemeId | undefined;
  // 自定义颜色与排版都在根节点内联。打印仅保留排版，恢复基础主题的纸面配色。
  if (!currentTheme) return;
  const dark = THEMES[currentTheme]?.scheme === 'dark';
  if (!dark && !document.documentElement.style.getPropertyValue('--accent-strong')) return;
  const lightSelector = `:root[data-theme="${dark ? LIGHT_THEME_ID : currentTheme}"]`;
  const inlineRootStyle = document.documentElement.style;
  const base: Array<[string, string]> = [];
  const light: Array<[string, string]> = [];

  const collect = (rule: CSSStyleRule, into: Array<[string, string]>) => {
    for (let i = 0; i < rule.style.length; i += 1) {
      const prop = rule.style[i];
      if (!prop.startsWith('--') && prop !== 'color-scheme') continue;
      if (into === base && inlineRootStyle.getPropertyValue(prop)) continue;
      into.push([prop, rule.style.getPropertyValue(prop)]);
    }
  };

  const visit = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSStyleRule) {
        const selectors = rule.selectorText.split(',').map((s) => s.trim());
        if (selectors.includes(':root')) collect(rule, base);
        if (selectors.includes(lightSelector)) collect(rule, light);
      } else if ('cssRules' in rule) {
        visit((rule as CSSGroupingRule).cssRules);
      }
    }
  };

  for (const sheet of Array.from(document.styleSheets)) {
    try {
      visit(sheet.cssRules);
    } catch {
      // 跨域样式表不可读，跳过
    }
  }

  // 先基础变量后亮色主题变量，后写入的覆盖先写入的
  for (const [prop, value] of [...base, ...light]) {
    root.style.setProperty(prop, value);
  }
}

// ── 系统打印回退 ──

/** 唤起系统/浏览器打印对话框，期间临时同步文档标题以提供更干净的默认 PDF 文件名 */
function printWithDialog(suggestedTitle?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let done = false;
    let seenPrintMedia = false;
    const mediaQuery = typeof window.matchMedia === 'function' ? window.matchMedia('print') : null;
    const previousTitle = document.title;
    const titleChanged = Boolean(suggestedTitle) && suggestedTitle !== previousTitle;
    let timer: ReturnType<typeof setTimeout> | null = null;

    if (titleChanged && suggestedTitle) {
      document.title = suggestedTitle;
    }

    const cleanup = () => {
      window.removeEventListener('afterprint', finish);
      mediaQuery?.removeEventListener?.('change', onMediaChange);
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (titleChanged) {
        document.title = previousTitle;
      }
    };

    const finish = () => {
      if (done) return;
      done = true;
      cleanup();
      resolve();
    };

    const fail = (error: unknown) => {
      if (done) return;
      done = true;
      cleanup();
      reject(error);
    };

    // 部分 WebKit 环境不会触发 afterprint，但 print 媒体查询在退出打印时会切回 false
    const onMediaChange = (event: MediaQueryListEvent) => {
      if (event.matches) {
        seenPrintMedia = true;
      } else if (seenPrintMedia) {
        finish();
      }
    };

    window.addEventListener('afterprint', finish);
    mediaQuery?.addEventListener?.('change', onMediaChange);
    // 多数浏览器 print() 会阻塞到对话框关闭；不阻塞且不触发 afterprint 的环境给足时间再清理
    timer = setTimeout(finish, 60_000);

    try {
      // Tauri macOS 等环境下 window.print() 会被覆写为异步 IPC，必须捕获拒绝结果以免白等 60 秒后误判完成
      const result = window.print() as unknown;
      if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(result).catch(fail);
      }
    } catch (error) {
      fail(error);
    }
  });
}
