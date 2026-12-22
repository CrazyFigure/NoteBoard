// NoteBoard 图表双栏编辑器 (Mermaid / PlantUML / UML)
// 左侧代码编辑 + 右侧实时渲染预览 + 缩放平移 + SVG/PNG 复制与导出
// 详见 docs/09-开发路线图.md

import { useCodeMenu } from '../editor-code/useCodeMenu';
import { trackCodeSelection } from '../session/cursorSelection';
import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react';
import '../../styles/canvasEditors.css';
import { EditorView, keymap, lineNumbers, highlightActiveLineGutter } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import type { ViewUpdate } from '@codemirror/view';
import { defaultKeymap, historyKeymap, history } from '@codemirror/commands';
import {
  Columns,
  Code2,
  Eye,
  AlertCircle,
  FileCode,
} from 'lucide-react';
import { useDocumentStore } from '../../stores/documentStore';
// 🔴 S12：回收能力注册与视图状态恢复
import { takeReadingViewState } from '../session/editorSuspension';
import { restoreSplitReadingPosition } from '../reading/restoreTextPosition';
import { registerEditorCapabilities } from '../../core/editor/editorRegistry';
import { createSplitEditorCapabilities } from './splitEditorCapabilities';
import { useSplitPaneLayout } from './useSplitPaneLayout';
import { usePreviewPanZoom } from './usePreviewPanZoom';
import { SplitZoomControl } from './SplitZoomControl';
import { useWindowStore } from '../../stores/windowStore';
import { scheduleAutoSave } from '../session/documentSession';
import { renderPlantUmlToSvg } from '../plantuml/plantumlEncoder';
import { extFromPath } from '../../core/docKind';
import { ChartExportMenu } from '../export/ChartExportMenu';
import { buildExportFileName, type ChartImageSource } from '../export/chartExport';
import { Tooltip } from '../../components/Tooltip';
import { codeMirrorSearchSupport } from '../search/searchController';
import { tripleClickLineSelection } from '../editor-code/tripleClickLine';
import { createColumnEditExtension } from '../editor-code/columnEdit';
import { createIndentationExtension } from '../editor-code/indentation';
import { ReadingModeOverlay } from '../reading/ReadingModeOverlay';
import { requestReadingMode, useIsReading } from '../reading/readingMode';
import { computeViewportFitScale, prepareDisplaySvg } from './svgDisplay';

interface DiagramSplitEditorProps {
  docKey: string;
}

type LayoutMode = 'split' | 'code' | 'preview';

const SPLIT_MIN_ZOOM = 0.15;
const SPLIT_MAX_ZOOM = 8;
const SPLIT_BUTTON_ZOOM_FACTOR = 1.2;
const SPLIT_MAX_FIT_ZOOM = 2.0;

/** Mermaid 模块延迟加载 */
let mermaidModule: typeof import('mermaid') | null = null;
async function loadMermaid(): Promise<typeof import('mermaid')> {
  if (mermaidModule) return mermaidModule;
  const mod = await import('mermaid');
  mermaidModule = mod;
  mod.default.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'default',
  });
  return mod;
}

export function DiagramSplitEditor({ docKey }: DiagramSplitEditorProps) {
  const doc = useDocumentStore((s) => s.documents.get(docKey));
  const setContent = useDocumentStore((s) => s.setContent);
  const setDirty = useDocumentStore((s) => s.setDirty);
  const setTabDirty = useWindowStore((s) => s.setTabDirty);

  const [layoutMode, setLayoutMode] = useState<LayoutMode>('split');
  // 沉浸阅读只显示预览，工具栏与源码栏隐藏（不改动用户选择的布局）
  const isReading = useIsReading(docKey);
  const exitReading = useCallback(() => requestReadingMode(false), []);
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const {
    hideSplit,
    stacked,
    paneMode,
    compactToolbar,
    splitRatio,
    isResizing,
    selectLayoutMode,
    revealSource,
    resizerProps,
  } = useSplitPaneLayout(splitContainerRef, layoutMode, setLayoutMode, isReading);

  const [svgContent, setSvgContent] = useState<string>('');
  const [renderError, setRenderError] = useState<string | null>(null);
  const [isRendering, setIsRendering] = useState(false);
  // 用户未手动调整视图前自动适配预览画布大小；切换分屏或图表变更时同步重算
  const autoFitRef = useRef(true);
  const previewViewportRef = useRef<HTMLDivElement>(null);
  const previewContentRef = useRef<HTMLDivElement>(null);
  const markUserTransform = useCallback(() => {
    autoFitRef.current = false;
  }, []);
  const {
    zoom,
    setZoom,
    pan,
    setPan,
    isDragging,
    canvasProps,
  } = usePreviewPanZoom({
    minZoom: SPLIT_MIN_ZOOM,
    maxZoom: SPLIT_MAX_ZOOM,
    onUserTransform: markUserTransform,
  });

  const editorContainerRef = useRef<HTMLDivElement>(null);
  const editorViewRef = useRef<EditorView | null>(null);
  const codeMenu = useCodeMenu(editorViewRef, paneMode !== 'preview');
  const renderTokenRef = useRef(0);

  // 归一化展示 SVG 的像素尺寸，确保独立 .mermaid / .puml 编辑器按真实宽高计算视口自适应缩放
  const displaySvg = useMemo(() => (svgContent ? prepareDisplaySvg(svgContent) : null), [svgContent]);

  /** 将预览图表居中并自动适配进当前可见画布区域 */
  const fitPreview = useCallback(() => {
    const vp = previewViewportRef.current;
    const content = previewContentRef.current;
    if (!vp || !content) return;
    const nextZoom = computeViewportFitScale({
      contentWidth: content.offsetWidth,
      contentHeight: content.offsetHeight,
      viewportWidth: vp.clientWidth,
      viewportHeight: vp.clientHeight,
      paddingX: 28,
      paddingY: 28,
      minScale: SPLIT_MIN_ZOOM,
      maxFitScale: SPLIT_MAX_FIT_ZOOM,
    });
    setZoom(nextZoom);
    setPan({ x: 0, y: 0 });
  }, [setPan, setZoom]);

  const handleResetView = useCallback(() => {
    autoFitRef.current = true;
    fitPreview();
  }, [fitPreview]);

  // 🔴 S12：布局/预览状态 ref 镜像（回收捕获读取最新值）+ 能力注册 + 重挂载恢复
  const extraStateRef = useRef({ layoutMode: 'split' as LayoutMode, zoom: 1, pan: { x: 0, y: 0 } });
  useEffect(() => {
    extraStateRef.current = { layoutMode, zoom, pan };
  }, [layoutMode, zoom, pan]);

  useEffect(() => {
    // 重挂载恢复回收前保存的视图状态（布局模式/预览变换；一次性消费）
    const restored = takeReadingViewState(docKey) as {
      kind: 'split-diagram';
      layoutMode: LayoutMode;
      zoom: number;
      pan: { x: number; y: number };
    } | null;
    if (restored?.kind === 'split-diagram') {
      autoFitRef.current = false;
      setLayoutMode(restored.layoutMode);
      setZoom(restored.zoom);
      setPan(restored.pan);
    } else {
      // 切换到无恢复状态的其他图表文件时，重新开启视口自适应缩放
      autoFitRef.current = true;
    }
    const instanceId = `diag-${docKey}`;
    const dispose = registerEditorCapabilities(
      createSplitEditorCapabilities({
        docKey,
        instanceId,
        getEditorView: () => editorViewRef.current,
        captureExtra: () => extraStateRef.current,
        revealSource,
      }),
    );
    return dispose;
  }, [docKey, revealSource, setPan, setZoom]);

  // 判断图表类型（Mermaid 或 PlantUML，优先依据 language 和 displayName）
  const diagramType = useMemo<'mermaid' | 'plantuml'>(() => {
    if (doc?.language === 'mermaid') return 'mermaid';
    if (doc?.language === 'plantuml') return 'plantuml';
    const target = doc?.displayName || doc?.key || docKey;
    const ext = extFromPath(target);
    if (ext === 'mmd' || ext === 'mermaid') return 'mermaid';
    return 'plantuml';
  }, [doc?.language, doc?.displayName, doc?.key, docKey]);

  // 渲染图表
  const renderDiagram = useCallback(
    async (code: string) => {
      const trimmed = code.trim();
      if (!trimmed) {
        setSvgContent('');
        setRenderError(null);
        return;
      }

      const token = ++renderTokenRef.current;
      setIsRendering(true);
      setRenderError(null);

      try {
        if (diagramType === 'mermaid') {
          const mermaid = await loadMermaid();
          const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
          mermaid.default.initialize({
            startOnLoad: false,
            securityLevel: 'strict',
            theme: isDark ? 'dark' : 'default',
          });
          const renderId = `diag-render-${Date.now()}`;
          const { svg } = await mermaid.default.render(renderId, trimmed);
          if (token === renderTokenRef.current) {
            setSvgContent(svg);
          }
        } else {
          // PlantUML
          const result = await renderPlantUmlToSvg(trimmed);
          if (token === renderTokenRef.current) {
            if (result.error && !result.svg) {
              setRenderError(result.error);
              setSvgContent('');
            } else {
              setSvgContent(result.svg);
              if (result.error) setRenderError(result.error);
            }
          }
        }
      } catch (err) {
        if (token === renderTokenRef.current) {
          setRenderError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (token === renderTokenRef.current) {
          setIsRendering(false);
        }
      }
    },
    [diagramType],
  );

  // 初始化 CodeMirror 6 编辑器
  useEffect(() => {
    if (!editorContainerRef.current) return;
    if (editorViewRef.current) {
      editorViewRef.current.destroy();
    }

    const initialContent = doc?.content ?? '';

    const state = EditorState.create({
      doc: initialContent,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        // 三击选行不带换行符，避免行号高亮跳到下一行
        tripleClickLineSelection,
        // 与普通文本文档共用列编辑模式
        createColumnEditExtension(),
        history(),
        // 图表源码也采用设置中的缩进，并阻止 Tab 遍历预览和工具栏控件。
        createIndentationExtension(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        // Ctrl+F 搜索高亮与查询状态（界面由统一悬浮搜索栏提供）
        codeMirrorSearchSupport,
        EditorView.updateListener.of((update: ViewUpdate) => {
          trackCodeSelection(docKey, update);
          if (update.docChanged) {
            const newText = update.state.doc.toString();
            setContent(docKey, newText);
            setDirty(docKey, true);
            setTabDirty(docKey, true);
            renderDiagram(newText);
            // auto 策略下停止编辑达到自动保存间隔后写盘
            scheduleAutoSave(docKey);
          }
        }),
        EditorView.theme({
          '&': {
            height: '100%',
            fontSize: 'var(--mono-font-size, 13px)',
            fontFamily: 'var(--mono-font-family, monospace)',
            background: 'var(--cm-background, var(--editor-bg, #ffffff))',
            color: 'var(--cm-text, var(--editor-text, #1e293b))',
          },
          '.cm-content': {
            padding: '12px 0',
            caretColor: 'var(--cm-cursor, var(--editor-accent, #3b82f6))',
          },
          '.cm-gutters': {
            background: 'var(--cm-gutter-background, var(--editor-surface, #f8fafc))',
            color: 'var(--cm-gutter-text, var(--editor-text-muted, #94a3b8))',
            borderRight: '1px solid var(--editor-border, #e2e8f0)',
          },
          '&.cm-focused': {
            outline: 'none',
          },
        }),
      ],
    });

    const view = new EditorView({
      state,
      parent: editorContainerRef.current,
    });

    editorViewRef.current = view;
    restoreSplitReadingPosition(docKey, view);
    renderDiagram(initialContent);

    return () => {
      view.destroy();
      editorViewRef.current = null;
    };
  }, [docKey]);

  // 当 layoutMode 或 splitRatio 改变时，通知 CodeMirror 立即重新测量布局尺寸
  useEffect(() => {
    if (paneMode !== 'preview' && editorViewRef.current) {
      editorViewRef.current.requestMeasure();
    }
  }, [paneMode, splitRatio, stacked]);

  // 预览区出现图表或视口尺寸变化（拖动分栏条、切换分屏/预览）时自动重算最佳适配缩放
  useLayoutEffect(() => {
    if (paneMode === 'code' || !displaySvg?.svg) return;
    if (autoFitRef.current) fitPreview();
    const vp = previewViewportRef.current;
    const content = previewContentRef.current;
    if (typeof ResizeObserver === 'undefined' || (!vp && !content)) return;
    const observer = new ResizeObserver(() => {
      if (autoFitRef.current) fitPreview();
    });
    if (vp) observer.observe(vp);
    if (content) observer.observe(content);
    return () => observer.disconnect();
  }, [paneMode, displaySvg?.svg, fitPreview]);

  // 导出来源：只有渲染出 SVG 后复制/导出才可用
  const exportSource: ChartImageSource | null = svgContent ? { kind: 'svg', svg: svgContent } : null;
  const exportFileName = buildExportFileName(doc?.displayName, diagramType);

  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--editor-bg, #ffffff)',
        overflow: 'hidden',
      }}
    >
      {/* 顶部工具栏 */}
      <div
        className="nb-editor-topbar"
        style={{
          height: 38,
          minHeight: 38,
          display: isReading ? 'none' : 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: compactToolbar ? '0 8px' : '0 12px',
          borderBottom: '1px solid var(--editor-border, #e2e8f0)',
          background: 'var(--editor-surface, #f8fafc)',
          userSelect: 'none',
          fontSize: 12,
          color: 'var(--editor-text, #1e293b)',
        }}
      >
        {/* 左侧：格式标识与布局切换 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: compactToolbar ? 6 : 12 }}>
          <div className="nb-editor-topbar-title" style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
            <FileCode size={16} color="var(--editor-accent, #3b82f6)" />
            <span>{diagramType === 'mermaid' ? 'Mermaid 图表' : 'PlantUML / UML'}</span>
            {isRendering && <span style={{ fontSize: 11, color: 'var(--editor-text-muted)', fontWeight: 400 }}>渲染中</span>}
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              background: 'var(--editor-bg, #ffffff)',
              borderRadius: 6,
              padding: 2,
              border: '1px solid var(--editor-border, #e2e8f0)',
            }}
          >
            {/* 双栏分屏（移动端竖屏隐藏） */}
            {!hideSplit && (
              <Tooltip content="双栏分屏" side="bottom" sideOffset={4}>
                <button
                  type="button"
                  className="nb-editor-pill-btn"
                  data-active={paneMode === 'split'}
                  onClick={() => selectLayoutMode('split')}
                  aria-label="双栏分屏"
                  style={{ padding: '3px 8px', fontSize: 11 }}
                >
                  <Columns size={13} />
                  <span>分屏</span>
                </button>
              </Tooltip>
            )}
            {/* 仅预览 */}
            <Tooltip content="仅预览" side="bottom" sideOffset={4}>
              <button
                type="button"
                className="nb-editor-pill-btn"
                data-active={paneMode === 'preview'}
                onClick={() => selectLayoutMode('preview')}
                aria-label="仅预览"
                style={{ padding: '3px 8px', fontSize: 11 }}
              >
                <Eye size={13} />
                <span>预览</span>
              </button>
            </Tooltip>
            {/* 仅源码 */}
            <Tooltip content="仅源码" side="bottom" sideOffset={4}>
              <button
                type="button"
                className="nb-editor-pill-btn"
                data-active={paneMode === 'code'}
                onClick={() => selectLayoutMode('code')}
                aria-label="仅源码"
                style={{ padding: '3px 8px', fontSize: 11 }}
              >
                <Code2 size={13} />
                <span>源码</span>
              </button>
            </Tooltip>
          </div>
        </div>

        {/* 右侧：缩放控制与导出 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: compactToolbar ? 6 : 8 }}>
          {paneMode !== 'code' && (
            <SplitZoomControl
              zoom={zoom}
              compact={compactToolbar}
              onZoomOut={() => {
                autoFitRef.current = false;
                setZoom((z) => Math.max(SPLIT_MIN_ZOOM, z / SPLIT_BUTTON_ZOOM_FACTOR));
              }}
              onZoomIn={() => {
                autoFitRef.current = false;
                setZoom((z) => Math.min(SPLIT_MAX_ZOOM, z * SPLIT_BUTTON_ZOOM_FACTOR));
              }}
              onReset={handleResetView}
            />
          )}

          <ChartExportMenu
            action="copy"
            variant="outline"
            compact={compactToolbar}
            source={exportSource}
            fileName={exportFileName}
            label="复制"
          />

          <ChartExportMenu
            action="download"
            variant="primary"
            source={exportSource}
            fileName={exportFileName}
            label="导出"
          />
        </div>
      </div>

      {/* 主编辑与预览区域 */}
      <div
        ref={splitContainerRef}
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: stacked ? 'column' : 'row',
          overflow: 'hidden',
          position: 'relative',
          userSelect: isResizing ? 'none' : 'auto',
        }}
      >
        {/* 沉浸阅读：退出按钮 */}
        {isReading && <ReadingModeOverlay onExit={exitReading} />}
        {/* 左侧代码编辑区（常驻 DOM，切换模式不销毁） */}
        <div
          ref={editorContainerRef}
          {...codeMenu.handlers}
          style={{
            display: paneMode === 'preview' ? 'none' : 'block',
            width: paneMode === 'split' && !stacked ? `calc(${splitRatio * 100}% - 4px)` : '100%',
            height: paneMode === 'split' && stacked ? `calc(${splitRatio * 100}% - 4px)` : '100%',
            overflow: 'hidden',
            flexShrink: 0,
          }}
        />

        {codeMenu.menu}
        {/* 分栏可拖拽分隔条 (Sash) */}
        {paneMode === 'split' && (
          <Tooltip content="拖拽调节分栏比例，双击居中复位 (50%)" side="top" sideOffset={6}>
            <div
              className="nb-html-split-sash"
              data-resizing={isResizing}
              data-stacked={stacked}
              {...resizerProps}
              aria-label="拖拽调节分栏比例，双击居中复位 (50%)"
              style={{
                width: stacked ? '100%' : 8,
                height: stacked ? 8 : '100%',
                cursor: stacked ? 'row-resize' : 'col-resize',
                background: isResizing ? 'var(--editor-accent, #3b82f6)' : 'transparent',
                position: 'relative',
                flexShrink: 0,
                zIndex: 10,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                touchAction: 'none',
                transition: 'background 0.15s ease',
              }}
            >
              <div
                style={{
                  width: stacked ? '100%' : 1,
                  height: stacked ? 1 : '100%',
                  background: 'var(--editor-border, #e2e8f0)',
                }}
              />
            </div>
          </Tooltip>
        )}

        {/* 右侧实时渲染预览区（常驻 DOM） */}
        <div
          ref={previewViewportRef}
          onDoubleClick={handleResetView}
          style={{
            display: paneMode === 'code' ? 'none' : 'flex',
            width: paneMode === 'split' && !stacked ? `calc(${(1 - splitRatio) * 100}% - 4px)` : '100%',
            height: paneMode === 'split' && stacked ? `calc(${(1 - splitRatio) * 100}% - 4px)` : '100%',
            overflow: 'hidden',
            position: 'relative',
            background: 'var(--editor-bg, #ffffff)',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: isDragging ? 'grabbing' : 'grab',
            touchAction: 'none',
            flexShrink: 0,
          }}
          {...canvasProps}
        >
          {/* 错误提示条 */}
          {renderError && (
            <div
              style={{
                position: 'absolute',
                top: 12,
                left: 12,
                right: 12,
                zIndex: 20,
                padding: '8px 14px',
                background: 'rgba(239, 68, 68, 0.12)',
                border: '1px solid #ef4444',
                borderRadius: 6,
                color: '#dc2626',
                fontSize: 12,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <AlertCircle size={16} style={{ flexShrink: 0 }} />
              <span>{renderError}</span>
            </div>
          )}

          {/* 图表画布 */}
          {displaySvg ? (
            <div
              ref={previewContentRef}
              style={{
                flexShrink: 0,
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                transformOrigin: 'center center',
                transition: isDragging ? 'none' : 'transform 0.08s ease-out',
                userSelect: 'none',
              }}
            >
              <div
                className="nb-diagram-preview-svg"
                style={{
                  display: 'inline-flex',
                  padding: compactToolbar ? 12 : 24,
                  background: 'var(--editor-surface, #ffffff)',
                  borderRadius: 8,
                  boxShadow: '0 4px 20px rgba(0,0,0,0.06)',
                }}
                dangerouslySetInnerHTML={{ __html: displaySvg.svg }}
              />
            </div>
          ) : (
            <div style={{ margin: 'auto', color: 'var(--editor-text-muted, #94a3b8)', fontSize: 13, textAlign: 'center', userSelect: 'none' }}>
              {renderError ? '图表语法有误，请修正代码' : '输入图表代码即可在右侧实时预览'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
