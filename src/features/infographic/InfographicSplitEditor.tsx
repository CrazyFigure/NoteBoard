// NoteBoard 信息图独立文件编辑器（.infographic / .ig）
// 左侧声明式源码（YAML / JSON）+ 右侧实时渲染预览 + 模板填充 + 缩放平移 + SVG/PNG 复制导出
// 与 Markdown 内嵌 ```infographic 块共用同一套解析器与渲染器，源码可双向复用
// 信息图只对外产出图片（SVG / PNG），不再提供源码复制与源码导出
// 详见 docs/09-开发路线图.md

import { useCodeMenu } from '../editor-code/useCodeMenu';
import { trackCodeSelection } from '../session/cursorSelection';
import React, { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'react';
import { EditorView, keymap, lineNumbers, highlightActiveLineGutter } from '@codemirror/view';
import { EditorState, Compartment } from '@codemirror/state';
import type { ViewUpdate } from '@codemirror/view';
import { defaultKeymap, historyKeymap, history } from '@codemirror/commands';
import { createIndentationExtension } from '../editor-code/indentation';
import {
  Columns,
  Code2,
  Eye,
  AlertCircle,
  Sparkles,
  ChevronDown,
} from 'lucide-react';
import { useDocumentStore } from '../../stores/documentStore';
// 🔴 S12：回收能力注册与视图状态恢复
import { takeReadingViewState } from '../session/editorSuspension';
import { restoreSplitReadingPosition } from '../reading/restoreTextPosition';
import { registerEditorCapabilities } from '../../core/editor/editorRegistry';
import { createSplitEditorCapabilities } from '../diagram-preview/splitEditorCapabilities';
import { useSplitPaneLayout } from '../diagram-preview/useSplitPaneLayout';
import { usePreviewPanZoom } from '../diagram-preview/usePreviewPanZoom';
import { SplitZoomControl } from '../diagram-preview/SplitZoomControl';
import { useWindowStore } from '../../stores/windowStore';
import { scheduleAutoSave } from '../session/documentSession';
import { parseInfographicCode } from './infographicParser';
import { InfographicRenderer } from './infographicRenderer';
import { INFOGRAPHIC_TEMPLATES } from './infographicTemplates';
import { InfographicTemplateIcon } from './infographicTemplateIcon';
import { loadLanguageExtension } from '../editor-code/languages';
import { ChartExportMenu } from '../export/ChartExportMenu';
import { Tooltip } from '../../components/Tooltip';
import { buildExportFileName, type ChartImageSource } from '../export/chartExport';
import { codeMirrorSearchSupport } from '../search/searchController';
import { tripleClickLineSelection } from '../editor-code/tripleClickLine';
import { createColumnEditExtension } from '../editor-code/columnEdit';
import { ReadingModeOverlay } from '../reading/ReadingModeOverlay';
import { requestReadingMode, useIsReading } from '../reading/readingMode';
import { computeViewportFitScale } from '../diagram-preview/svgDisplay';

interface InfographicSplitEditorProps {
  docKey: string;
}

type LayoutMode = 'split' | 'code' | 'preview';

/** 预览画布基准宽度：信息图为流式布局，固定基准宽再整体缩放，避免随分栏宽度抖动重排 */
const CANVAS_BASE_WIDTH = 760;

const SPLIT_MIN_ZOOM = 0.15;
const SPLIT_MAX_ZOOM = 8;
const SPLIT_BUTTON_ZOOM_FACTOR = 1.2;
const INFOGRAPHIC_MAX_FIT_ZOOM = 1.6;

export function InfographicSplitEditor({ docKey }: InfographicSplitEditorProps) {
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

  const [source, setSource] = useState<string>(doc?.content ?? '');
  // 用户未手动调整视图前自动适配预览画布大小；切换分屏或内容变化时同步重算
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

  /** 将信息图画布居中并按视口宽高自动适配缩放 */
  const fitPreview = useCallback(() => {
    const vp = previewViewportRef.current;
    const content = previewContentRef.current;
    if (!vp || !content) return;
    const nextZoom = computeViewportFitScale({
      contentWidth: content.offsetWidth,
      contentHeight: content.offsetHeight,
      viewportWidth: vp.clientWidth,
      viewportHeight: vp.clientHeight,
      paddingX: hideSplit ? 6 : 28,
      paddingY: hideSplit ? 8 : 28,
      minScale: SPLIT_MIN_ZOOM,
      maxFitScale: INFOGRAPHIC_MAX_FIT_ZOOM,
    });
    setZoom(nextZoom);
    setPan({ x: 0, y: 0 });
  }, [hideSplit, setPan, setZoom]);

  const handleResetView = useCallback(() => {
    autoFitRef.current = true;
    fitPreview();
  }, [fitPreview]);

  const [showTemplateMenu, setShowTemplateMenu] = useState(false);
  const templateMenuRef = useRef<HTMLDivElement>(null);

  const editorContainerRef = useRef<HTMLDivElement>(null);
  const editorViewRef = useRef<EditorView | null>(null);
  const codeMenu = useCodeMenu(editorViewRef, paneMode !== 'preview');

  // 🔴 S12：布局/预览状态 ref 镜像（回收捕获读取最新值）+ 能力注册 + 重挂载恢复
  const extraStateRef = useRef({ layoutMode: 'split' as LayoutMode, zoom: 1, pan: { x: 0, y: 0 } });
  useEffect(() => {
    extraStateRef.current = { layoutMode, zoom, pan };
  }, [layoutMode, zoom, pan]);

  useEffect(() => {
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
      // 切换到无恢复状态的其他信息图文件时，重新开启视口自适应缩放
      autoFitRef.current = true;
    }
    const instanceId = `ig-${docKey}`;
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
  const languageCompartmentRef = useRef<Compartment>(new Compartment());

  // 预览画布根节点：信息图是纯 DOM 渲染，复制/导出时抓取这里的实时快照。
  // 用 state 而非 ref 保存，节点挂载/卸载能触发重渲染，按钮禁用态才跟得上。
  const [previewEl, setPreviewEl] = useState<HTMLDivElement | null>(null);

  // 解析结果随源码同步推导：解析器为纯内存轻量计算，无需防抖
  const { data, error } = useMemo(() => parseInfographicCode(source), [source]);

  // 只在预览可见且渲染成功时才允许复制/导出
  const exportReady = paneMode !== 'code' && !error && !!data && !!previewEl;
  const exportSource: ChartImageSource | null = exportReady
    ? { kind: 'element', element: previewEl }
    : null;
  const exportFileName = buildExportFileName(doc?.displayName, 'infographic');

  // 初始化 CodeMirror 6 源码编辑器（仅在切换文档时重建）
  useEffect(() => {
    if (!editorContainerRef.current) return;
    if (editorViewRef.current) {
      editorViewRef.current.destroy();
    }

    const initialContent = doc?.content ?? '';
    setSource(initialContent);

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
        // 信息图源码与普通文本文档共用缩进宽度、制表符偏好和 Tab 按键规则。
        createIndentationExtension(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        // Ctrl+F 搜索高亮与查询状态（界面由统一悬浮搜索栏提供）
        codeMirrorSearchSupport,
        languageCompartmentRef.current.of([]),
        EditorView.updateListener.of((update: ViewUpdate) => {
          trackCodeSelection(docKey, update);
          if (update.docChanged) {
            const newText = update.state.doc.toString();
            setSource(newText);
            setContent(docKey, newText);
            setDirty(docKey, true);
            setTabDirty(docKey, true);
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

    // 语法高亮为动态包，加载完成后再注入，避免阻塞首屏
    void loadLanguageExtension('infographic').then((ext) => {
      if (!editorViewRef.current) return;
      editorViewRef.current.dispatch({
        effects: languageCompartmentRef.current.reconfigure(ext),
      });
    });

    return () => {
      view.destroy();
      editorViewRef.current = null;
    };
    // 编辑器内容由自身驱动写回 store，此处仅依赖 docKey，避免输入时被外部重建导致失焦
  }, [docKey]);

  // 切换布局或分栏比例后通知 CodeMirror 重新测量尺寸
  useEffect(() => {
    if (paneMode !== 'preview' && editorViewRef.current) {
      editorViewRef.current.requestMeasure();
    }
  }, [paneMode, splitRatio, stacked]);

  // 信息图内容挂载或视口尺寸变化时同步自动适配缩放比例
  useLayoutEffect(() => {
    if (paneMode === 'code' || !data) return;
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
  }, [paneMode, data, fitPreview]);

  // 点击外部关闭模板下拉
  useEffect(() => {
    if (!showTemplateMenu) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (templateMenuRef.current && !templateMenuRef.current.contains(e.target as unknown as globalThis.Node)) {
        setShowTemplateMenu(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [showTemplateMenu]);

  /** 用模板内容整体替换编辑器源码 */
  const applyTemplate = useCallback(
    (code: string) => {
      const view = editorViewRef.current;
      if (!view) return;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: code },
        selection: { anchor: code.length },
      });
      setSource(code);
      setContent(docKey, code);
      setDirty(docKey, true);
      setTabDirty(docKey, true);
      setShowTemplateMenu(false);
      // 仅在源码可见时聚焦编辑器，防止竖屏预览下切模板意外弹出系统软键盘
      if (paneMode !== 'preview') {
        view.focus();
      }
    },
    [docKey, paneMode, setContent, setDirty, setTabDirty],
  );

  // 布局切换按钮统一样式
  const layoutButton = (mode: LayoutMode, icon: React.ReactNode, label: string, title: string) => (
    <Tooltip content={title} side="bottom" sideOffset={4}>
      <button
        type="button"
        onClick={() => selectLayoutMode(mode)}
        aria-label={title}
        className="nb-ig-layout-btn"
        data-active={paneMode === mode ? 'true' : 'false'}
      >
        {icon}
        <span>{label}</span>
      </button>
    </Tooltip>
  );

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
      <style>{`
        .nb-ig-layout-btn {
          display: flex;
          align-items: center;
          gap: 4px;
          padding: 3px 8px;
          border: none;
          border-radius: 4px;
          cursor: pointer;
          font-size: 11px;
          font-weight: 400;
          background: transparent;
          color: var(--editor-text-muted, #64748b);
          transition: background 120ms ease, color 120ms ease;
        }
        .nb-ig-layout-btn:hover { background: var(--toolbar-hover, rgba(59,130,246,0.12)); }
        .nb-ig-layout-btn[data-active='true'] {
          background: var(--toolbar-active, rgba(59, 130, 246, 0.12));
          color: var(--editor-accent, #3b82f6);
          font-weight: 600;
        }
        .nb-ig-icon-btn {
          display: flex;
          align-items: center;
          gap: 4px;
          padding: 4px 8px;
          border: 1px solid var(--editor-border, #e2e8f0);
          border-radius: 5px;
          background: var(--editor-bg, #ffffff);
          color: var(--editor-text, #1e293b);
          cursor: pointer;
          font-size: 12px;
          transition: background 120ms ease, border-color 120ms ease;
        }
        .nb-ig-icon-btn:hover { background: var(--toolbar-hover, rgba(59,130,246,0.12)); border-color: var(--editor-border-focus, #93c5fd); }
        .nb-ig-primary-btn {
          display: flex;
          align-items: center;
          gap: 4px;
          padding: 4px 10px;
          border: none;
          border-radius: 5px;
          background: var(--editor-accent, #3b82f6);
          color: #ffffff;
          cursor: pointer;
          font-size: 12px;
          font-weight: 500;
          transition: opacity 120ms ease;
        }
        .nb-ig-primary-btn:hover { opacity: 0.88; }
        .nb-ig-tmpl-item {
          display: flex;
          align-items: center;
          gap: 8px;
          width: 100%;
          padding: 6px 10px;
          border: none;
          border-radius: 4px;
          background: transparent;
          color: var(--editor-text, #1e293b);
          cursor: pointer;
          font-size: 12px;
          text-align: left;
          transition: background 120ms ease;
        }
        .nb-ig-tmpl-item:hover { background: var(--toolbar-hover, rgba(59,130,246,0.12)); }
      `}</style>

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
        <div style={{ display: 'flex', alignItems: 'center', gap: compactToolbar ? 4 : 12 }}>
          <div className="nb-editor-topbar-title" style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
            <Sparkles size={16} color="#14b8a6" />
            <span>信息图 (.infographic)</span>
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
            {!hideSplit && layoutButton('split', <Columns size={13} />, '分屏', '双栏分屏')}
            {layoutButton('preview', <Eye size={13} />, '预览', '仅预览')}
            {layoutButton('code', <Code2 size={13} />, '源码', '仅源码')}
          </div>

          {/* 预设模板填充 */}
          <div ref={templateMenuRef} style={{ position: 'relative' }}>
            <Tooltip content="从预设模板填充源码" side="bottom" sideOffset={4}>
              <button
                type="button"
                className="nb-ig-icon-btn"
                onClick={() => setShowTemplateMenu((prev) => !prev)}
                aria-label="从预设模板填充源码"
                style={compactToolbar ? { padding: '0 6px', height: 28, fontSize: 11 } : undefined}
              >
                <Sparkles size={13} />
                {/* 窄屏顶部栏保留图标与下拉箭头，避免挤压缩放与导出按钮换行 */}
                {!compactToolbar && <span>模板</span>}
                <ChevronDown size={12} />
              </button>
            </Tooltip>

            {showTemplateMenu && (
              <div
                style={{
                  position: 'absolute',
                  top: 'calc(100% + 6px)',
                  left: 0,
                  zIndex: 10000,
                  minWidth: 210,
                  maxWidth: 'calc(100vw - 24px)',
                  maxHeight: '60dvh',
                  overflowY: 'auto',
                  padding: 4,
                  background: 'var(--editor-surface, #ffffff)',
                  border: '1px solid var(--editor-border, #e2e8f0)',
                  borderRadius: 6,
                  boxShadow: 'var(--shadow-md, 0 8px 24px rgba(0,0,0,0.12))',
                }}
              >
                {INFOGRAPHIC_TEMPLATES.map((tmpl) => (
                  <Tooltip key={tmpl.id} content={tmpl.description} side="right" sideOffset={6}>
                    <button
                      type="button"
                      className="nb-ig-tmpl-item"
                      onClick={() => applyTemplate(tmpl.code)}
                      aria-label={tmpl.label}
                    >
                      {/* 彩色形象图标容器：与 Markdown 内嵌块模板下拉保持统一视觉 */}
                      <div
                        style={{
                          width: 24,
                          height: 24,
                          borderRadius: 5,
                          background: tmpl.iconBg,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0,
                        }}
                      >
                        <InfographicTemplateIcon iconName={tmpl.iconName} color={tmpl.iconColor} size={14} />
                      </div>
                      {/* 纯中文模板名称（无多余英文后缀） */}
                      <span
                        style={{
                          flex: 1,
                          minWidth: 0,
                          fontWeight: 600,
                          fontSize: 12,
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {tmpl.label}
                      </span>
                    </button>
                  </Tooltip>
                ))}
              </div>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: compactToolbar ? 4 : 8 }}>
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
              buttonClassName="nb-ig-icon-btn"
            />
          )}

          <ChartExportMenu
            action="copy"
            variant="outline"
            compact={compactToolbar}
            label={compactToolbar ? '复制' : '复制图片'}
            source={exportSource}
            fileName={exportFileName}
          />

          <ChartExportMenu
            action="download"
            variant="primary"
            label={compactToolbar ? '导出' : '导出图片'}
            source={exportSource}
            fileName={exportFileName}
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
        {/* 左侧源码编辑区 */}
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
        {/* 分栏可拖拽分隔条 */}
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

        {/* 右侧实时渲染预览区 */}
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
          {error && (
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
              <span>{error}</span>
            </div>
          )}

          {data ? (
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
              <div ref={setPreviewEl} style={{ width: hideSplit ? 480 : CANVAS_BASE_WIDTH, padding: hideSplit ? 6 : compactToolbar ? 12 : 16 }}>
                <InfographicRenderer data={data} />
              </div>
            </div>
          ) : (
            <div style={{ margin: 'auto', color: 'var(--editor-text-muted, #94a3b8)', fontSize: 13, textAlign: 'center', userSelect: 'none' }}>
              {error ? '信息图源码有误，请修正后查看' : '在左侧编写信息图源码即可实时预览'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
