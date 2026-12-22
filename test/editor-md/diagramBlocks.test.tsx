import React, { act } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRoot, type Root } from 'react-dom/client';
import { Editor } from '@tiptap/core';
import { EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/Tooltip', () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/core/ipc/commands', () => ({}));

const { mermaidRenderMock } = vi.hoisted(() => ({
  mermaidRenderMock: vi.fn(async () => ({
    svg: '<svg width="100%" viewBox="0 0 240 120" style="max-width: 240px;"><rect width="240" height="120" /></svg>',
  })),
}));

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: mermaidRenderMock,
  },
}));

import { CodeBlockView } from '@/features/editor-md/codeBlockView';
import { MermaidBlock } from '@/features/editor-md/mermaidExtension';
import { PlantUmlBlock } from '@/features/plantuml/plantumlExtension';
import { InfographicBlock } from '@/features/editor-md/infographicExtension';
import { MathInline, MathBlock } from '@/features/editor-md/katexExtensions';
import { RawHtmlBlock } from '@/features/editor-md/markdownPreserveExtensions';
import { SelectionHighlight } from '@/features/editor-md/selectionHighlight';
import { CollapsedBlockSelection } from '@/features/editor-md/collapsedBlockSelection';
import { requestBlockEditFocus } from '@/features/editor-md/blockEditFocus';
import {
  BlockHeightResizeHandle,
  stopAtomBlockControlEvent,
} from '@/features/editor-md/BlockHeightResizeHandle';
import { DiagramFullscreenModal } from '@/features/editor-md/DiagramFullscreenModal';
import { DiagramSplitEditor } from '@/features/diagram-preview/DiagramSplitEditor';
import { InfographicSplitEditor } from '@/features/infographic/InfographicSplitEditor';
import { usePreviewPanZoom } from '@/features/diagram-preview/usePreviewPanZoom';
import { useDocumentStore } from '@/stores/documentStore';

/** 装配被测真实节点视图与选区扩展（避开 SearchAndReplace 在 Vitest CJS/ESM 下的 DecorationGroup 实例冲突） */
function createTestExtensions() {
  return [
    StarterKit.configure({ codeBlock: false }),
    CodeBlockView,
    MermaidBlock,
    PlantUmlBlock,
    InfographicBlock,
    MathInline,
    MathBlock,
    RawHtmlBlock,
    SelectionHighlight,
    CollapsedBlockSelection,
  ];
}

if (typeof Range !== 'undefined') {
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  }
  if (!Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () =>
      ({
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        width: 0,
        height: 0,
        x: 0,
        y: 0,
        toJSON: () => {},
      }) as DOMRect;
  }
}

describe('图表源码选区、块级调高与全屏/分屏预览缩放', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    mermaidRenderMock.mockClear();
    useDocumentStore.setState({ documents: new Map() });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    useDocumentStore.setState({ documents: new Map() });
  });

  it('样式表恢复输入框可选性，并覆盖 ProseMirror-hideselection 与 nb-sel-block 透明抑制', () => {
    const globalsCss = readFileSync(resolve('src', 'styles', 'globals.css'), 'utf8');
    const canvasCss = readFileSync(resolve('src', 'styles', 'canvasEditors.css'), 'utf8');

    expect(globalsCss).toContain('textarea,\ninput:not([type="checkbox"])');
    expect(globalsCss).toContain('.ProseMirror.ProseMirror-hideselection textarea');
    expect(globalsCss).toContain('.ProseMirror.ProseMirror-hideselection textarea::selection');
    expect(globalsCss).toContain('.ProseMirror:not(.ProseMirror-hideselection) .nb-sel-block textarea::selection');
    expect(globalsCss).toContain('.ProseMirror.ProseMirror-hideselection textarea::-moz-selection');
    expect(globalsCss).toContain('caret-color: var(--cm-cursor');
    expect(globalsCss).toContain('.nb-block-resize-handle');
    expect(globalsCss).toContain('.nb-diagram-inline-svg.is-resized');

    const previewSvgRule = canvasCss.match(/\.nb-diagram-preview-svg svg\s*\{[^}]+\}/)?.[0] ?? '';
    expect(previewSvgRule).not.toContain('max-width: 100%');
  });

  it('stopAtomBlockControlEvent 放行源码框、调高手柄及按钮内部子元素，拦截普通容器点击', () => {
    const wrapper = document.createElement('div');
    const textarea = document.createElement('textarea');
    const handle = document.createElement('div');
    handle.setAttribute('data-nb-block-resize-handle', '');
    const button = document.createElement('button');
    const svgIcon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    button.appendChild(svgIcon);
    const plainBox = document.createElement('div');
    wrapper.append(textarea, handle, button, plainBox);

    expect(stopAtomBlockControlEvent({ event: new MouseEvent('mousedown', { bubbles: true }) })).toBe(false);

    const textareaMouseDown = new MouseEvent('mousedown', { bubbles: true });
    Object.defineProperty(textareaMouseDown, 'target', { value: textarea });
    expect(stopAtomBlockControlEvent({ event: textareaMouseDown })).toBe(true);

    const handlePointerDown = new MouseEvent('pointerdown', { bubbles: true });
    Object.defineProperty(handlePointerDown, 'target', { value: handle });
    expect(stopAtomBlockControlEvent({ event: handlePointerDown })).toBe(true);

    const iconClick = new MouseEvent('mousedown', { bubbles: true });
    Object.defineProperty(iconClick, 'target', { value: svgIcon });
    expect(stopAtomBlockControlEvent({ event: iconClick })).toBe(true);

    const plainMouseDown = new MouseEvent('mousedown', { bubbles: true });
    Object.defineProperty(plainMouseDown, 'target', { value: plainBox });
    expect(stopAtomBlockControlEvent({ event: plainMouseDown })).toBe(false);
  });

  it('Mermaid / PlantUML / Infographic / MathBlock 编辑态均具备 contentEditable=false 且支持正常选中源码', async () => {
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );

    const editor = new Editor({
      extensions: createTestExtensions(),
      content: '',
    });

    await act(async () => {
      root.render(<EditorContent editor={editor} />);
    });

    try {
      // 插入新建 Mermaid 块并消费编辑聚焦标记
      requestBlockEditFocus('mermaidBlock');
      await act(async () => {
        editor.commands.insertContent({
          type: 'mermaidBlock',
          attrs: { code: 'graph TD\n  A[开始] --> B[结束]' },
        });
      });

      const mermaidTextarea = host.querySelector<HTMLTextAreaElement>('textarea[data-nb-markdown-block-source]');
      expect(mermaidTextarea).not.toBeNull();
      const wrapper = mermaidTextarea!.closest('[data-node-view-wrapper]');
      expect(wrapper?.getAttribute('contenteditable')).toBe('false');

      // 模拟全选与部分文本选中（即使 ProseMirror 当前处于 NodeSelection）
      mermaidTextarea!.select();
      expect(mermaidTextarea!.selectionStart).toBe(0);
      expect(mermaidTextarea!.selectionEnd).toBe(mermaidTextarea!.value.length);

      // 点击「取消」回到展示态后检查 PlantUML / Infographic / MathBlock 进入编辑态也有 contentEditable=false
      const cancelBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === '取消')!;
      await act(async () => cancelBtn.click());

      // 插入 Infographic、PlantUML 与 MathBlock，进入编辑态验证 contentEditable=false
      await act(async () => {
        editor.commands.setContent({
          type: 'doc',
          content: [
            { type: 'plantumlBlock', attrs: { code: '@startuml\nA -> B\n@enduml' } },
            { type: 'infographicBlock', attrs: { code: 'infographic list-row-simple-horizontal\ndata\n  title 示例' } },
            { type: 'mathBlock', attrs: { latex: 'E = mc^2' } },
          ],
        });
      });

      const editButtons = Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-label="编辑图表源码"], button[aria-label="编辑信息图源码"]'));
      expect(editButtons.length).toBeGreaterThanOrEqual(2);
      for (const btn of editButtons) {
        await act(async () => btn.click());
      }

      // 图表源码框在下一帧聚焦，先完成这一步再双击公式，避免延迟聚焦触发公式失焦提交。
      await act(async () => {
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      });

      const mathWrapper = Array.from(host.querySelectorAll('span'))
        .find((el) => el.textContent === 'E = mc^2')
        ?.closest('[data-node-view-wrapper]');
      expect(mathWrapper).not.toBeNull();
      await act(async () => {
        mathWrapper!.dispatchEvent(new MouseEvent('dblclick', { button: 0, bubbles: true, cancelable: true }));
      });

      const wrappers = Array.from(host.querySelectorAll('textarea')).map((ta) =>
        ta.closest('[data-node-view-wrapper]')?.getAttribute('contenteditable'),
      );
      expect(wrappers).toHaveLength(3);
      expect(wrappers.every((val) => val === 'false')).toBe(true);
    } finally {
      editor.destroy();
    }
  });

  it('BlockHeightResizeHandle 支持拖拽调高、区间钳制与双击恢复默认，且 HTML 块双击手柄不误入编辑', async () => {
    function ResizeHarness() {
      const targetRef = React.useRef<HTMLDivElement>(null);
      const [height, setHeight] = React.useState<number | null>(null);
      return (
        <div>
          <div ref={targetRef} data-testid="target" style={{ height: height ?? undefined }}>
            内容区
          </div>
          <BlockHeightResizeHandle
            targetRef={targetRef}
            height={height}
            onHeightChange={setHeight}
            minHeight={100}
            maxHeight={400}
            label="调整测试块高度"
          />
          <span data-testid="height-val">{height === null ? 'auto' : String(height)}</span>
        </div>
      );
    }

    await act(async () => {
      root.render(<ResizeHarness />);
    });

    const target = host.querySelector<HTMLDivElement>('[data-testid="target"]')!;
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      bottom: 180,
      left: 0,
      right: 400,
      width: 400,
      height: 180,
      x: 0,
      y: 0,
      toJSON: () => {},
    } as DOMRect);

    const handle = host.querySelector<HTMLDivElement>('[data-nb-block-resize-handle]')!;
    const readVal = () => host.querySelector('[data-testid="height-val"]')?.textContent;
    expect(readVal()).toBe('auto');

    // 向下拖动 120px -> 180 + 120 = 300
    await act(async () => {
      handle.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientY: 180, bubbles: true, cancelable: true }));
    });
    await act(async () => {
      handle.dispatchEvent(new MouseEvent('pointermove', { button: 0, clientY: 300, bubbles: true, cancelable: true }));
    });
    expect(readVal()).toBe('300');

    // 超出最大值钳制到 400
    await act(async () => {
      handle.dispatchEvent(new MouseEvent('pointermove', { button: 0, clientY: 900, bubbles: true, cancelable: true }));
      handle.dispatchEvent(new MouseEvent('pointerup', { button: 0, clientY: 900, bubbles: true, cancelable: true }));
    });
    expect(readVal()).toBe('400');

    // 双击恢复自适应 null
    await act(async () => {
      handle.dispatchEvent(new MouseEvent('dblclick', { button: 0, bubbles: true, cancelable: true }));
    });
    expect(readVal()).toBe('auto');

    // 验证 CodeBlockView 与 RawHtmlBlock 均渲染调高手柄，且 HTML 块双击手柄不进入编辑态
    const htmlEditor = new Editor({
      extensions: createTestExtensions(),
      content: {
        type: 'doc',
        content: [
          { type: 'codeBlock', attrs: { language: 'ts' }, content: [{ type: 'text', text: 'const x = 1;' }] },
          { type: 'rawHtmlBlock', attrs: { raw: '<p>Hello</p>' } },
        ],
      },
    });
    try {
      await act(async () => {
        root.render(<EditorContent editor={htmlEditor} />);
      });
      const codeHandle = host.querySelector<HTMLDivElement>('[data-nb-block-resize-handle][aria-label="调整代码块高度"]');
      expect(codeHandle).not.toBeNull();
      const htmlHandle = host.querySelector<HTMLDivElement>('.nb-raw-html [data-nb-block-resize-handle]')!;
      expect(htmlHandle).not.toBeNull();
      await act(async () => {
        htmlHandle.dispatchEvent(new MouseEvent('mousedown', { button: 0, detail: 2, bubbles: true, cancelable: true }));
      });
      expect(host.querySelector('.nb-raw-html.is-editing')).toBeNull();
    } finally {
      htmlEditor.destroy();
    }
  });

  it('DiagramFullscreenModal 初始自动按视口自适应缩放，手动调整后保持，双击或复位恢复适配', async () => {
    let observedCallback: ResizeObserverCallback | null = null;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: ResizeObserverCallback) {
          observedCallback = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    // jsdom 的 rAF 不保证在测试时间窗内推进；使用 0ms 定时器模拟帧调度并包入 act 避免警告
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) =>
      window.setTimeout(() => cb(performance.now()), 0),
    );
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));

    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1048);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(856);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(100);

    await act(async () => {
      root.render(
        <DiagramFullscreenModal
          title="全屏预览测试"
          exportSource={null}
          exportFileName="test"
          maxInitialZoom={2.5}
          onClose={() => {}}
        >
          <div>图表内容</div>
        </DiagramFullscreenModal>,
      );
    });

    // 小图 200x100 在 ~952x744 可用空间中放大到上限 250%
    expect(document.body.textContent).toContain('250%');

    // 点击缩小按钮后退出自动适配，保持手动缩放（250% / 1.2 ≈ 208%）
    const zoomOutBtn = document.body.querySelector<HTMLButtonElement>('button[aria-label="缩小"]')!;
    await act(async () => {
      zoomOutBtn.click();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(document.body.textContent).toContain('208%');
    expect(document.body.textContent).not.toContain('250%');

    // ResizeObserver 再次触发时，已退出适配则不覆盖用户缩放
    await act(async () => {
      observedCallback?.([], {} as ResizeObserver);
    });
    expect(document.body.textContent).toContain('208%');

    // 点击复位视图重新回到最佳适配 250%
    const resetBtn = document.body.querySelector<HTMLButtonElement>('button[aria-label="复位视图"]')!;
    await act(async () => {
      resetBtn.click();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(document.body.textContent).toContain('250%');
  });

  it('usePreviewPanZoom 乘法缩放与 DiagramSplitEditor / InfographicSplitEditor 自动适配视口', async () => {
    const onUserTransform = vi.fn();
    function PanZoomHarness() {
      const { zoom, canvasProps } = usePreviewPanZoom({ onUserTransform });
      return (
        <div data-testid="panzoom" {...canvasProps}>
          {Math.round(zoom * 100)}%
        </div>
      );
    }

    await act(async () => {
      root.render(<PanZoomHarness />);
    });
    const panBox = host.querySelector<HTMLDivElement>('[data-testid="panzoom"]')!;
    expect(panBox.textContent).toBe('100%');

    await act(async () => {
      panBox.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(onUserTransform).toHaveBeenCalledTimes(1);
    expect(panBox.textContent).toBe('110%');

    await act(async () => {
      panBox.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(panBox.textContent).toBe('100%');

    // 测试 DiagramSplitEditor 自动适配缩放
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(856);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(656);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(240);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(120);

    const mmdKey = 'C:\\test\\flow.mmd';
    useDocumentStore.getState().upsertFromPayload({
      key: mmdKey,
      displayName: 'flow.mmd',
      dirPath: 'C:\\test',
      kind: 'code',
      language: 'mermaid',
      content: 'graph TD; A-->B',
      encoding: 'utf8',
      eol: 'lf',
      size: 15,
      mtime: 0,
      readonly: false,
    });

    await act(async () => {
      root.render(<DiagramSplitEditor docKey={mmdKey} />);
    });
    // 等待异步 mermaid.render 完成
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(host.textContent).toContain('200%');

    // 测试 InfographicSplitEditor 自动适配缩放（基准宽 760，视口 1656 -> maxFitScale 1.6）
    const igKey = 'C:\\test\\kpi.infographic';
    useDocumentStore.getState().upsertFromPayload({
      key: igKey,
      displayName: 'kpi.infographic',
      dirPath: 'C:\\test',
      kind: 'code',
      language: 'infographic',
      content: 'infographic metric-cards\ndata\n  items\n    - label 用户数\n      value 100',
      encoding: 'utf8',
      eol: 'lf',
      size: 64,
      mtime: 0,
      readonly: false,
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1656);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(1256);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(760);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(320);

    await act(async () => {
      root.render(<InfographicSplitEditor docKey={igKey} />);
    });
    expect(host.textContent).toContain('160%');
  });

  it('Mermaid 块切换编辑与预览保持高度一致，双向拖拽调高和双击复位均同步', async () => {
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );

    const editor = new Editor({
      extensions: createTestExtensions(),
      content: {
        type: 'doc',
        content: [{ type: 'mermaidBlock', attrs: { code: 'graph TD\n  A[开始] --> B[结束]' } }],
      },
    });

    await act(async () => {
      root.render(<EditorContent editor={editor} />);
    });

    try {
      const readPreviewBody = () => host.querySelector<HTMLDivElement>('.nb-diagram-container > div:nth-child(2)')!;
      const previewBody = readPreviewBody();
      vi.spyOn(previewBody, 'getBoundingClientRect').mockReturnValue({
        top: 0,
        bottom: 420,
        left: 0,
        right: 600,
        width: 600,
        height: 420,
        x: 0,
        y: 0,
        toJSON: () => {},
      } as DOMRect);

      // 未手动调高时点击编辑，源码框按当前预览实测高度 420px 承接
      const editBtn = host.querySelector<HTMLButtonElement>('button[aria-label="编辑图表源码"]')!;
      await act(async () => editBtn.click());
      const ta1 = host.querySelector<HTMLTextAreaElement>('textarea[data-nb-markdown-block-source]')!;
      expect(ta1.style.height).toBe('420px');

      // 取消回到预览，预览区仍保持自适应（空内联高度）
      const cancelBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === '取消')!;
      await act(async () => cancelBtn.click());
      expect(readPreviewBody().style.height).toBe('');

      // 预览态拖拽底部手柄拉高到 520px，再进入编辑态应保持 520px
      vi.spyOn(readPreviewBody(), 'getBoundingClientRect').mockReturnValue({
        top: 0,
        bottom: 420,
        left: 0,
        right: 600,
        width: 600,
        height: 420,
        x: 0,
        y: 0,
        toJSON: () => {},
      } as DOMRect);
      const previewHandle = host.querySelector<HTMLDivElement>('[data-nb-block-resize-handle]')!;
      await act(async () => {
        previewHandle.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientY: 420, bubbles: true, cancelable: true }));
      });
      await act(async () => {
        previewHandle.dispatchEvent(new MouseEvent('pointermove', { button: 0, clientY: 520, bubbles: true, cancelable: true }));
        previewHandle.dispatchEvent(new MouseEvent('pointerup', { button: 0, clientY: 520, bubbles: true, cancelable: true }));
      });
      expect(readPreviewBody().style.height).toBe('520px');

      await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="编辑图表源码"]')!.click());
      expect(host.querySelector<HTMLTextAreaElement>('textarea[data-nb-markdown-block-source]')!.style.height).toBe('520px');

      // 编辑态继续拖拽底部手柄到 600px，点击完成后预览区保持 600px
      const editHandle = host.querySelector<HTMLDivElement>('[data-nb-block-resize-handle]')!;
      await act(async () => {
        editHandle.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientY: 520, bubbles: true, cancelable: true }));
      });
      await act(async () => {
        editHandle.dispatchEvent(new MouseEvent('pointermove', { button: 0, clientY: 600, bubbles: true, cancelable: true }));
        editHandle.dispatchEvent(new MouseEvent('pointerup', { button: 0, clientY: 600, bubbles: true, cancelable: true }));
      });
      expect(host.querySelector<HTMLTextAreaElement>('textarea[data-nb-markdown-block-source]')!.style.height).toBe('600px');

      const doneBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === '完成')!;
      await act(async () => doneBtn.click());
      expect(readPreviewBody().style.height).toBe('600px');

      // 再次进入编辑态双击手柄复位，双方均恢复自适应
      await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="编辑图表源码"]')!.click());
      await act(async () => {
        host.querySelector<HTMLDivElement>('[data-nb-block-resize-handle]')!.dispatchEvent(
          new MouseEvent('dblclick', { button: 0, bubbles: true, cancelable: true }),
        );
      });
      expect(host.querySelector<HTMLTextAreaElement>('textarea[data-nb-markdown-block-source]')!.style.height).toBe('');
      await act(async () => Array.from(host.querySelectorAll('button')).find((b) => b.textContent === '完成')!.click());
      expect(readPreviewBody().style.height).toBe('');
    } finally {
      editor.destroy();
    }
  });

  it('RawHtmlBlock 预览与编辑切换保持高度一致，拖动编辑态手柄不触发失焦提交', async () => {
    const editor = new Editor({
      extensions: createTestExtensions(),
      content: {
        type: 'doc',
        content: [{ type: 'rawHtmlBlock', attrs: { raw: '<p>Hello</p>' } }],
      },
    });

    await act(async () => {
      root.render(<EditorContent editor={editor} />);
    });

    try {
      const renderBox = host.querySelector<HTMLDivElement>('.nb-raw-html .nb-md-html-render')!;
      vi.spyOn(renderBox, 'getBoundingClientRect').mockReturnValue({
        top: 0,
        bottom: 180,
        left: 0,
        right: 600,
        width: 600,
        height: 180,
        x: 0,
        y: 0,
        toJSON: () => {},
      } as DOMRect);

      // 预览态拖拽调高到 260px
      const previewHandle = host.querySelector<HTMLDivElement>('.nb-raw-html [data-nb-block-resize-handle]')!;
      await act(async () => {
        previewHandle.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientY: 180, bubbles: true, cancelable: true }));
      });
      await act(async () => {
        previewHandle.dispatchEvent(new MouseEvent('pointermove', { button: 0, clientY: 260, bubbles: true, cancelable: true }));
        previewHandle.dispatchEvent(new MouseEvent('pointerup', { button: 0, clientY: 260, bubbles: true, cancelable: true }));
      });
      expect(host.querySelector<HTMLDivElement>('.nb-raw-html .nb-md-html-render')!.style.height).toBe('260px');

      // 进入编辑态：沿用 260px，且存在可拖动的编辑态手柄
      const editBtn = host.querySelector<HTMLButtonElement>('button[aria-label="编辑 HTML 源码"]')!;
      await act(async () => editBtn.click());
      const ta = host.querySelector<HTMLTextAreaElement>('textarea.nb-raw-html-textarea')!;
      expect(ta.style.height).toBe('260px');

      const editHandle = host.querySelector<HTMLDivElement>('.nb-raw-html.is-editing [data-nb-block-resize-handle]')!;
      expect(editHandle).not.toBeNull();
      const handleMouseDown = new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true });
      await act(async () => {
        editHandle.dispatchEvent(handleMouseDown);
      });
      expect(handleMouseDown.defaultPrevented).toBe(true);

      await act(async () => {
        editHandle.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientY: 260, bubbles: true, cancelable: true }));
      });
      await act(async () => {
        editHandle.dispatchEvent(new MouseEvent('pointermove', { button: 0, clientY: 320, bubbles: true, cancelable: true }));
        editHandle.dispatchEvent(new MouseEvent('pointerup', { button: 0, clientY: 320, bubbles: true, cancelable: true }));
      });
      expect(host.querySelector('.nb-raw-html.is-editing')).not.toBeNull();
      expect(ta.style.height).toBe('320px');

      const doneBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === '完成')!;
      await act(async () => doneBtn.click());
      expect(host.querySelector<HTMLDivElement>('.nb-raw-html .nb-md-html-render')!.style.height).toBe('320px');
    } finally {
      editor.destroy();
    }
  });
});
