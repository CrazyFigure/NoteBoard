// NoteBoard Mermaid 图表扩展
// 自研节点 + 懒加载 + securityLevel: strict + 全局串行渲染队列 + 陈旧守卫 + 视口门控
// 详见 docs/09-开发路线图.md 8.5
//
// 设计：
// 1. 自研 mermaidBlock 节点
// 2. import('mermaid') 懒加载
// 3. securityLevel: 'strict', startOnLoad: false
// 4. 全局串行渲染队列（避免并发污染）
// 5. 陈旧守卫：渲染完成后检查内容是否已变
// 6. Skeleton 占位
// 7. 主题切换时重渲染

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { ReactNodeViewRenderer, NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { observe } from './viewportActivation';
import { scheduleTask, cancelTask } from './viewportWorkScheduler';
import { useEditorActive } from '../../core/editor/EditorActivityContext';
import { Tooltip } from '../../components/Tooltip';
import { Maximize2, Edit2, AlertCircle } from 'lucide-react';
import { ChartExportMenu } from '../export/ChartExportMenu';
import { DiagramFullscreenModal } from './DiagramFullscreenModal';
import { buildExportFileName, type ChartImageSource } from '../export/chartExport';
import { MermaidBlockCore } from './mermaidCore';
import { consumeBlockEditFocus } from './blockEditFocus';
import { prepareDisplaySvg } from '../diagram-preview/svgDisplay';
import { BlockHeightResizeHandle, stopAtomBlockControlEvent, useSyncedBlockHeight } from './BlockHeightResizeHandle';

/** 🔴 S14：任务身份 = editor 实例（文档）+ 节点位置——不同节点互不覆盖 */
const editorTaskIds = new WeakMap<object, number>();
let nextEditorTaskId = 0;
function editorTaskId(editor: object): number {
  let id = editorTaskIds.get(editor);
  if (id === undefined) {
    id = (nextEditorTaskId += 1);
    editorTaskIds.set(editor, id);
  }
  return id;
}

// ── 全局串行渲染队列 ──

type RenderTask = {
  id: number;
  code: string;
  theme: 'default' | 'dark' | 'forest';
  resolve: (svg: string) => void;
  reject: (error: Error) => void;
};

const renderQueue: RenderTask[] = [];
let isProcessing = false;
let nextId = 0;

/** Mermaid 模块延迟加载 */
let mermaidModule: typeof import('mermaid') | null = null;
let mermaidLoading: Promise<typeof import('mermaid')> | null = null;

async function loadMermaid(): Promise<typeof import('mermaid')> {
  if (mermaidModule) return mermaidModule;
  if (mermaidLoading) return mermaidLoading;

  mermaidLoading = import('mermaid').then((mod) => {
    mermaidModule = mod;
    // 初始化
    mod.default.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'default',
    });
    return mod;
  });
  return mermaidLoading;
}

/** 处理队列中的下一个任务 */
async function processQueue(): Promise<void> {
  if (isProcessing) return;
  const task = renderQueue.shift();
  if (!task) return;

  isProcessing = true;

  try {
    const mermaid = await loadMermaid();

    // 设置主题
    if (task.theme === 'dark') {
      mermaid.default.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'dark' });
    } else if (task.theme === 'forest') {
      mermaid.default.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'forest' });
    } else {
      mermaid.default.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'default' });
    }

    // 渲染
    const renderId = `mermaid-${task.id}`;
    const { svg } = await mermaid.default.render(renderId, task.code);
    task.resolve(svg);
  } catch (e) {
    task.reject(e instanceof Error ? e : new Error(String(e)));
  } finally {
    isProcessing = false;
    // 继续处理下一个
    if (renderQueue.length > 0) {
      processQueue();
    }
  }
}

/**
 * 提交 Mermaid 渲染任务到串行队列
 */
function enqueueRender(code: string, theme: 'default' | 'dark' | 'forest'): Promise<string> {
  return new Promise((resolve, reject) => {
    const task: RenderTask = {
      id: nextId++,
      code,
      theme,
      resolve,
      reject,
    };
    renderQueue.push(task);
    processQueue();
  });
}

// ── 获取当前主题 ──

function getCurrentMermaidTheme(): 'default' | 'dark' | 'forest' {
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  return isDark ? 'dark' : 'default';
}

// ── React NodeView ──

function MermaidComponent({ node, updateAttributes, selected, editor, getPos }: NodeViewProps) {
  const active = useEditorActive();
  // 保留已渲染图形；重新激活且正文/主题未变时不重复运行 Mermaid。
  const renderedSignatureRef = useRef<string | null>(null);
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editValue, setEditValue] = useState('');
  const [inViewport, setInViewport] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const {
    customHeight,
    editHeight,
    editMinHeight,
    textareaResize,
    handleHeightChange,
    syncHeightBeforeEdit,
  } = useSyncedBlockHeight({ minHeight: 120, maxHeight: 1600, defaultEditMinHeight: 140 });
  // 关闭回调保持稳定引用，避免弹窗内 Esc 监听反复重绑
  const closeFullscreen = useCallback(() => setFullscreen(false), []);
  const containerRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const renderTokenRef = useRef<number>(0);

  // 进入编辑时聚焦源码框：否则焦点仍在编辑器且整块处于节点选中，首次按键会把整个图表替换掉
  useEffect(() => {
    if (!editing) return;
    const frame = requestAnimationFrame(() => textareaRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [editing]);

  const code = node.attrs.code || '';

  // 手动输入 ```mermaid 回车新建图表块时自动进入源码编辑态，方便直接书写图表语法
  useEffect(() => {
    if (!editor.isEditable || !consumeBlockEditFocus('mermaidBlock')) return;
    setEditValue(code);
    setEditing(true);
    // 仅在节点首次挂载时消费一次性聚焦标记
  }, []);

  // 进入编辑态前先同步预览区实测高度，确保切换瞬间不发生高度跳变
  const openEditor = useCallback(() => {
    syncHeightBeforeEdit(bodyRef.current);
    setEditValue(code);
    setEditing(true);
  }, [code, syncHeightBeforeEdit]);

  const doRender = useCallback(async (currentCode: string) => {
    if (!currentCode.trim()) {
      setSvg(null);
      setError(null);
      return;
    }

    const theme = getCurrentMermaidTheme();
    const signature = `${theme}:${currentCode}`;
    if (renderedSignatureRef.current === signature) return;
    const token = ++renderTokenRef.current;
    setLoading(true);
    setError(null);

    try {
      const result = await enqueueRender(currentCode, theme);
      // 陈旧守卫：检查内容是否已变
      if (token !== renderTokenRef.current) return;
      setSvg(result);
      renderedSignatureRef.current = signature;
    } catch (e) {
      if (token !== renderTokenRef.current) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (token === renderTokenRef.current) {
        setLoading(false);
      }
    }
  }, []);

  // 视口门控
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const unobserve = observe(el, () => {
      setInViewport(true);
    }, { once: true });

    return unobserve;
  }, []);

  // 只在视口内时渲染
  useEffect(() => {
    if (!active || !inViewport || !code) return;
    const identity = `mermaid:${editorTaskId(editor)}:${getPos()}`;
    scheduleTask(identity, () => doRender(code));
    // 切走时取消尚未执行的展示任务；正文/保存链不受影响。
    return () => cancelTask(identity);
  }, [active, inViewport, code, doRender, editor, getPos]);

  // 主题切换时重渲染
  useEffect(() => {
    if (!active || !inViewport || !code) return;
    const identity = `mermaid:${editorTaskId(editor)}:${getPos()}`;
    const observer = new MutationObserver(() => {
      scheduleTask(identity, () => doRender(code));
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => { observer.disconnect(); cancelTask(identity); };
  }, [active, inViewport, code, doRender, editor, getPos]);

  // 归一化 SVG 根标签尺寸，避免 Mermaid 默认 width="100%" 在 flex 容器内缩成 300x150 小图
  const displaySvg = useMemo(() => (svg ? prepareDisplaySvg(svg) : null), [svg]);
  const isResized = customHeight !== null;
  const innerTargetHeight = isResized ? Math.max(48, customHeight - 32) : null;
  const svgAspect =
    displaySvg?.width && displaySvg?.height ? displaySvg.width / displaySvg.height : null;
  const resizedSvgWidth =
    innerTargetHeight && svgAspect ? Math.round(innerTargetHeight * svgAspect) : undefined;

  // 导出来源：渲染出 SVG 后复制/导出才可用
  const exportSource: ChartImageSource | null = svg ? { kind: 'svg', svg } : null;
  const exportFileName = buildExportFileName('', 'mermaid');

  if (editing) {
    return (
      <NodeViewWrapper as="div" style={{ display: 'block', margin: '12px 0' }} contentEditable={false}>
        <div
          style={{
            border: '1px solid var(--editor-accent, #3b82f6)',
            borderRadius: 'var(--radius-md, 8px)',
            background: 'var(--editor-surface, #ffffff)',
            overflow: 'hidden',
            boxShadow: '0 4px 12px rgba(0, 0, 0, 0.08)',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '4px 10px',
              minHeight: 32,
              background: 'var(--editor-bg, #f8fafc)',
              borderBottom: '1px solid var(--editor-border, #e2e8f0)',
              fontSize: 12,
              fontWeight: 500,
              color: 'var(--editor-text-muted, #64748b)',
            }}
          >
            <span>编辑 Mermaid 图表源码</span>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                onClick={() => {
                  updateAttributes({ code: editValue });
                  setEditing(false);
                }}
                style={{
                  padding: '3px 10px',
                  borderRadius: 4,
                  background: 'var(--editor-accent, #3b82f6)',
                  color: '#ffffff',
                  border: 'none',
                  fontSize: 12,
                  cursor: 'pointer',
                  fontWeight: 500,
                }}
              >
                完成
              </button>
              <button
                type="button"
                onClick={() => setEditing(false)}
                style={{
                  padding: '3px 8px',
                  borderRadius: 4,
                  background: 'transparent',
                  color: 'var(--editor-text-muted, #64748b)',
                  border: '1px solid var(--control-border, #e2e8f0)',
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                取消
              </button>
            </div>
          </div>
          <textarea
            ref={textareaRef}
            data-nb-markdown-block-source=""
            spellCheck={false}
            value={editValue}
            onChange={(e) => setEditValue(e.target.value)}
            placeholder="输入 Mermaid 语法，例如:&#10;graph TD&#10;    A[开始] --> B[结束]"
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setEditing(false);
              }
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                updateAttributes({ code: editValue });
                setEditing(false);
              }
            }}
            style={{
              display: 'block',
              width: '100%',
              height: editHeight,
              minHeight: editMinHeight,
              padding: '10px 14px',
              fontFamily: 'var(--mono-font-family, monospace)',
              fontSize: 'var(--mono-font-size, 13px)',
              border: 'none',
              background: 'transparent',
              color: 'var(--editor-text, #1e293b)',
              resize: textareaResize,
              boxSizing: 'border-box',
              outline: 'none',
              lineHeight: 1.5,
              userSelect: 'text',
            }}
          />
          <BlockHeightResizeHandle
            targetRef={textareaRef}
            height={customHeight}
            onHeightChange={handleHeightChange}
            minHeight={120}
            maxHeight={1600}
            label="调整 Mermaid 图表高度"
          />
        </div>
      </NodeViewWrapper>
    );
  }

  return (
    <NodeViewWrapper as="div" style={{ display: 'block', margin: '12px 0' }} selected={selected}>
      <div
        ref={containerRef}
        className="nb-diagram-container"
        // 异步绘图离开调度队列后仍未生成 SVG，导出需等待真实结果。
        data-nb-render-pending={loading || (code.trim() && !svg && !error) ? '' : undefined}
        style={{
          position: 'relative',
          minHeight: 60,
          border: '1px solid var(--editor-border, #e2e8f0)',
          borderRadius: 'var(--radius-md, 8px)',
          background: 'var(--editor-surface, #ffffff)',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
        }}
        contentEditable={false}
      >
        {/* 顶部轻量浮动操作栏 */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '4px 10px',
            minHeight: 32,
            borderBottom: '1px solid var(--editor-border, #e2e8f0)',
            background: 'var(--editor-bg, #f8fafc)',
            fontSize: 11,
            color: 'var(--editor-text-muted, #64748b)',
            userSelect: 'none',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontWeight: 600, color: 'var(--editor-accent, #3b82f6)' }}>Mermaid</span>
            {loading && <span>渲染中</span>}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {/* 编辑图表源码 */}
            <Tooltip content="编辑图表源码" side="top" sideOffset={4}>
              <button
                type="button"
                className="nb-diagram-action-btn"
                onClick={openEditor}
                aria-label="编辑图表源码"
              >
                <Edit2 size={12} />
                <span>编辑</span>
              </button>
            </Tooltip>
            <ChartExportMenu
              action="copy"
              variant="ghost"
              source={exportSource}
              fileName={exportFileName}
            />
            <ChartExportMenu
              action="download"
              variant="ghost"
              source={exportSource}
              fileName={exportFileName}
            />
            {svg && (
              <Tooltip content="全屏放大查看" side="top" sideOffset={4}>
                <button
                  type="button"
                  className="nb-diagram-action-btn"
                  onClick={() => setFullscreen(true)}
                  aria-label="全屏放大查看"
                >
                  <Maximize2 size={12} />
                </button>
              </Tooltip>
            )}
          </div>
        </div>

        {/* 内容展示区 */}
        <div
          ref={bodyRef}
          onDoubleClick={openEditor}
          style={{
            padding: '16px',
            display: 'flex',
            alignItems: isResized ? undefined : 'center',
            justifyContent: isResized ? undefined : 'center',
            overflow: 'auto',
            cursor: 'pointer',
            minHeight: 80,
            height: isResized ? customHeight : undefined,
          }}
        >
          {!inViewport && code && (
            <div style={{ color: 'var(--editor-text-muted, #64748b)', fontSize: 13 }}>
              <span>📊 Mermaid 图表（滚动到视口时渲染）</span>
            </div>
          )}

          {inViewport && loading && !svg && (
            <div style={{ color: 'var(--editor-text-muted, #64748b)', fontSize: 13 }}>
              <span>渲染中</span>
            </div>
          )}

          {error && (
            <div style={{ fontSize: 12, color: '#ef4444', textAlign: 'center', width: '100%' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, marginBottom: 8 }}>
                <AlertCircle size={15} />
                <span>{error}</span>
              </div>
              <pre
                style={{
                  padding: 8,
                  background: 'var(--editor-bg, #f1f5f9)',
                  borderRadius: 4,
                  overflow: 'auto',
                  fontSize: 11,
                  color: 'var(--editor-text-muted, #64748b)',
                  textAlign: 'left',
                }}
              >
                {code}
              </pre>
            </div>
          )}

          {displaySvg && (
            <div
              className={isResized ? 'nb-diagram-inline-svg is-resized' : 'nb-diagram-inline-svg'}
              style={
                isResized
                  ? {
                      width: resizedSvgWidth ?? '100%',
                      height: innerTargetHeight!,
                    }
                  : {
                      width: displaySvg.width ? Math.round(displaySvg.width) : '100%',
                      maxWidth: '100%',
                    }
              }
              dangerouslySetInnerHTML={{ __html: displaySvg.svg }}
            />
          )}

          {!code && (
            <span style={{ color: 'var(--editor-text-muted, #64748b)', fontStyle: 'italic', fontSize: 13 }}>
              空 Mermaid 图表（双击或点击编辑输入内容）
            </span>
          )}
        </div>

        <BlockHeightResizeHandle
          targetRef={bodyRef}
          height={customHeight}
          onHeightChange={handleHeightChange}
          minHeight={120}
          maxHeight={1600}
          label="调整 Mermaid 图表高度"
        />
      </div>

      {/* 全屏模态弹窗：支持拖动平移、Ctrl+滚轮缩放 */}
      {fullscreen && displaySvg && (
        <DiagramFullscreenModal
          title="Mermaid 图表预览"
          exportSource={exportSource}
          exportFileName={exportFileName}
          onClose={closeFullscreen}
        >
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: 'var(--editor-surface, #ffffff)',
              padding: 24,
              borderRadius: 8,
              boxShadow: '0 20px 40px rgba(0,0,0,0.2)',
            }}
            dangerouslySetInnerHTML={{ __html: displaySvg.svg }}
          />
        </DiagramFullscreenModal>
      )}
    </NodeViewWrapper>
  );
}

// ── TipTap 节点定义 ──

/** Mermaid 块节点 */
export const MermaidBlock = MermaidBlockCore.extend({
  addNodeView() {
    return ReactNodeViewRenderer(MermaidComponent, { stopEvent: stopAtomBlockControlEvent });
  },
  addCommands() {
    return {
      insertMermaid:
        (code: string) =>
        ({ commands }: { commands: { insertContent: (content: unknown) => boolean } }) => {
          return commands.insertContent({
            type: 'mermaidBlock',
            attrs: { code },
          });
        },
    } as never;
  }
});

/** 清除 Mermaid 模块（主题切换时重置初始化） */
export function resetMermaid(): void {
  mermaidModule = null;
  mermaidLoading = null;
  renderQueue.length = 0;
  isProcessing = false;
}
