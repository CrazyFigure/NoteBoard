// NoteBoard 思维导图主编辑器 (Mindmap Editor)
// 双模切换 (导图模式 ⇄ 大纲模式) + XMind 导入导出 + 文件级统一撤销/重做
// 详见 docs/09-开发路线图.md

import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  ListTree,
  Network,
  Undo2,
  Redo2,
} from 'lucide-react';
import type {
  MindNode,
  MindmapLayout,
  MindmapEdgeStyle,
  MindmapImageFit,
  MindmapTextAlign,
} from './mindmapTypes';
import {
  parseMindmapDocument,
  parseMindmapDocumentMeta,
  serializeMindmapDocument,
  toggleBalancedSides,
  DEFAULT_MINDMAP_LAYOUT,
  DEFAULT_MINDMAP_THEME,
} from './mindmapConverter';
import { getMindmapTheme } from './mindmapTheme';
import { type MindmapImageFormat } from './mindmapImageExport';
import { clampNodeMaxWidth, FALLBACK_FONT_FAMILY } from './mindmapTextMeasure';
import {
  clearNodeWidths,
  exportMindmapAsImage,
  exportMindmapAsMarkdown,
  exportMindmapAsXmind,
  hasCustomNodeWidth,
  readMindmapImportFile,
} from './mindmapActions';
import { MindmapCanvasToolbar } from './MindmapCanvasToolbar';
import { useSettingsStore } from '../../stores/settingsStore';
import { OutlinerEditor } from './OutlinerEditor';
import { MindmapRenderer, type MindmapRendererHandle, type MindmapSelectionInfo } from './MindmapRenderer';
import { createInitialMindmapView } from './mindmapView';
import { getSessionGeneration } from '../session/documentSession';
import { Tooltip } from '../../components/Tooltip';
import { useDocumentStore } from '../../stores/documentStore';
import { useWindowStore } from '../../stores/windowStore';
import { showToast } from '../../stores/toastStore';
import { buildExportFileName } from '../export/chartExport';
import {
  initializeDocumentHistory,
  registerDocumentHistoryAdapter,
  recordDocumentChange,
  undoDocumentHistory,
  redoDocumentHistory,
  useDocumentHistory,
  markDocumentHistoryModeBoundary,
} from '../history/documentHistory';
// 🔴 S12：回收接入——能力注册表（flush/canSuspend/视图捕获）与挂载恢复
import {
  registerEditorCapabilities,
  getDocumentRevision,
  bumpDocumentRevision,
} from '../../core/editor/editorRegistry';
import { scheduleAutoSave, submitCapturedContent } from '../session/documentSession';
import { takeViewState } from '../session/editorSuspension';
import { perfMarkEditorInstanceReady } from '../../core/perf/editorReadyMark';
import { ReadingModeButton } from '../reading/ReadingModeButton';
import { ReadingModeOverlay } from '../reading/ReadingModeOverlay';
import { requestReadingMode, useIsReading, useWindowFullscreen } from '../reading/readingMode';
import { IS_MOBILE_UI } from '../../core/platform';
import type { EditorCapabilities } from '../../core/editor/editorTypes';
import {
  createMindmapSearchCapabilities,
  EMPTY_MINDMAP_SEARCH_HIGHLIGHT,
  type MindmapSearchHighlight,
} from './mindmapSearch';

interface MindmapEditorProps {
  docKey: string;
}

type ViewMode = 'outliner' | 'mindmap';

/** TipTap 无关的实例代际序号：同 docKey 重挂载递增（注册表删除保护） */
let nextMindmapInstanceId = 0;

export function MindmapEditor({ docKey }: MindmapEditorProps) {
  const doc = useDocumentStore((s) => s.documents.get(docKey));
  const setContent = useDocumentStore((s) => s.setContent);
  const setDirty = useDocumentStore((s) => s.setDirty);
  const setTabDirty = useWindowStore((s) => s.setTabDirty);

  const [viewMode, setViewMode] = useState<ViewMode>('mindmap');
  const [zoom, setZoom] = useState<number>(1);
  const [rootNode, setRootNode] = useState<MindNode>(() => {
    return parseMindmapDocument(doc?.content ?? '');
  });
  // 自动折叠仅作用于显示副本；保存/暂存仍读取 rootNode，打开本身不产生文件修改。
  const [autoCollapse, setAutoCollapse] = useState(true);
  const autoCollapseRef = useRef(autoCollapse);
  autoCollapseRef.current = autoCollapse;
  const initializedDocKeyRef = useRef(docKey);
  const displayedRoot = useMemo(() => autoCollapse ? createInitialMindmapView(rootNode) : rootNode, [rootNode, autoCollapse]);
  const displayedRootRef = useRef(displayedRoot);
  displayedRootRef.current = displayedRoot;
  // 文档级外观：布局 + 配色主题（持久化在文档 JSON 元信息中）
  const [layout, setLayout] = useState<MindmapLayout>(
    () => parseMindmapDocumentMeta(doc?.content ?? '').layout ?? DEFAULT_MINDMAP_LAYOUT,
  );
  const [themeId, setThemeId] = useState<string>(
    () => parseMindmapDocumentMeta(doc?.content ?? '').theme ?? DEFAULT_MINDMAP_THEME,
  );
  // 文档显式选择的连线样式；undefined 时跟随配色主题
  const [edgeStyle, setEdgeStyle] = useState<MindmapEdgeStyle | undefined>(
    () => parseMindmapDocumentMeta(doc?.content ?? '').edgeStyle,
  );
  // 双向导图是否开启平衡分布（默认 false，允许自由拖放到任意一侧）
  const [balancedSides, setBalancedSides] = useState<boolean>(
    () => Boolean(parseMindmapDocumentMeta(doc?.content ?? '').balanced),
  );
  const theme = getMindmapTheme(themeId);
  const resolvedEdgeStyle = edgeStyle ?? theme.edgeStyle;
  // 节点最大宽度设置：未手动拉伸的节点随设置实时重新排版
  const maxNodeWidth = clampNodeMaxWidth(
    useSettingsStore((s) => s.settings.editor.mindmapNodeMaxWidth),
  );
  // 节点未单独设置时的标题对齐与图片显示方式（设置项）
  const defaultTextAlign: MindmapTextAlign =
    useSettingsStore((s) => s.settings.editor.mindmapTextAlign) === 'center' ? 'center' : 'left';
  const defaultImageFit: MindmapImageFit =
    useSettingsStore((s) => s.settings.editor.mindmapImageFit) === 'fill' ? 'fill' : 'original';
  const rootElRef = useRef<HTMLDivElement>(null);
  // 沉浸阅读：隐藏顶部工具栏与撤销栏，画布独占屏幕
  const isReading = useIsReading(docKey);
  const exitReading = useCallback(() => requestReadingMode(false), []);
  const readingFullscreen = useWindowFullscreen(isReading);
  // 进入/退出阅读或阅读内切换全屏后画布尺寸变化（外壳隐藏与系统全屏动画），稍后把内容移回画面中央；首次挂载不触发，保留恢复的视图
  // 按前后值比较而非「是否首次」标记：StrictMode 重放 effect 时标记已置位，会误判为切换并在挂载后跳动一次
  const prevReadingViewRef = useRef({ isReading, readingFullscreen });
  useEffect(() => {
    const prev = prevReadingViewRef.current;
    if (prev.isReading === isReading && prev.readingFullscreen === readingFullscreen) return;
    prevReadingViewRef.current = { isReading, readingFullscreen };
    const timer = setTimeout(() => rendererRef.current?.centerContent(), 360);
    return () => clearTimeout(timer);
  }, [isReading, readingFullscreen]);
  // 导出默认文件名：已保存的文档用文件名，未保存的新文档统一叫「思维导图」
  const exportBaseName = docKey.startsWith('untitled:')
    ? '思维导图'
    : buildExportFileName(doc?.displayName, '思维导图');
  // 撤销 / 重做可用状态（画布左下角按钮）
  const { canUndo, canRedo } = useDocumentHistory(docKey);
  // 画布命令句柄与当前选中节点（顶部「概要 / 外框 / 联系线」按钮使用）
  const rendererRef = useRef<MindmapRendererHandle>(null);
  const [selection, setSelection] = useState<MindmapSelectionInfo>({ nodeIds: [], includesRoot: false });
  // 🔴 S12：最新状态引用（capabilities flush/captureViewState 同步读取，不依赖渲染闭包）
  const rootNodeRef = useRef<MindNode>(rootNode);
  rootNodeRef.current = rootNode;
  const viewModeRef = useRef<ViewMode>(viewMode);
  viewModeRef.current = viewMode;
  const zoomRef = useRef<number>(zoom);
  zoomRef.current = zoom;
  const layoutRef = useRef<MindmapLayout>(layout);
  layoutRef.current = layout;
  const themeIdRef = useRef<string>(themeId);
  themeIdRef.current = themeId;
  const edgeStyleRef = useRef<MindmapEdgeStyle | undefined>(edgeStyle);
  edgeStyleRef.current = edgeStyle;
  const balancedSidesRef = useRef<boolean>(balancedSides);
  balancedSidesRef.current = balancedSides;
  // 全局搜索栏的匹配高亮（导图与大纲两种视图共用）
  const [searchHighlight, setSearchHighlight] = useState<MindmapSearchHighlight>(EMPTY_MINDMAP_SEARCH_HIGHLIGHT);
  // 搜索替换提交新树走与手动编辑相同的落盘/历史链路（函数在下方定义，经 ref 读取最新版本）
  const handleRootChangeRef = useRef<(newRoot: MindNode) => void>(() => {});

  // 注册统一文档历史快照应用器
  useEffect(() => {
    const initialContent = doc?.content ?? '';
    initializeDocumentHistory(docKey, initialContent, 'mindmap');

    const unregister = registerDocumentHistoryAdapter(docKey, {
      applyEntry: (entry, navigation) => {
        const parsed = parseMindmapDocument(entry.content);
        rootNodeRef.current = parsed;
        displayedRootRef.current = parsed;
        setRootNode(parsed);
        // 撤销/重做属于显式导航，应准确还原历史中的展开状态。
        setAutoCollapse(false);
        autoCollapseRef.current = false;
        // 布局与配色随内容一起回滚，避免外观状态与文档不一致
        const meta = parseMindmapDocumentMeta(entry.content);
        layoutRef.current = meta.layout;
        themeIdRef.current = meta.theme;
        edgeStyleRef.current = meta.edgeStyle;
        balancedSidesRef.current = Boolean(meta.balanced);
        setLayout(meta.layout);
        setThemeId(meta.theme);
        setEdgeStyle(meta.edgeStyle);
        setBalancedSides(Boolean(meta.balanced));
        setContent(docKey, entry.content);
        // 外部磁盘重载由调用方对齐基线并清脏，不触发标脏或自动保存
        if (!navigation.externalReload) {
          setDirty(docKey, true);
          setTabDirty(docKey, true);
          scheduleAutoSave(docKey);
        }
      },
    });

    // 🔴 S12：重挂载（回收后）恢复查看模式与缩放（一次性消费）
    const restored = takeViewState(docKey) as
      | { kind: 'mindmap'; viewMode: ViewMode; zoom: number; autoCollapse?: boolean }
      | null;
    if (restored?.kind === 'mindmap') {
      setViewMode(restored.viewMode);
      setZoom(restored.zoom);
      setAutoCollapse(restored.autoCollapse ?? true);
    }

    return unregister;
  }, [docKey]);

  // 🔴 S12：注册能力对象（回收调度/保存/暂存统一走 core 注册表）
  useEffect(() => {
    const instanceId = `mindmap-${(nextMindmapInstanceId += 1)}`;
    const capabilities: EditorCapabilities = {
      docKey,
      instanceId,
      getRevision: () => getDocumentRevision(docKey),
      flush: async () => {
        // 内容权威已在 store（handleRootChange 同步 setContent）；序列化 rootNode 兜底对齐
        const content = serializeMindmapDocument(rootNodeRef.current, {
          layout: layoutRef.current,
          theme: themeIdRef.current,
          edgeStyle: edgeStyleRef.current,
          balanced: layoutRef.current === 'balanced' && balancedSidesRef.current,
        });
        submitCapturedContent(docKey, { instanceId, revision: getDocumentRevision(docKey), content });
        return { docKey, instanceId, revision: getDocumentRevision(docKey), content };
      },
      focus: () => {
        // 思维导图无独立键盘焦点入口，焦点由画布/大纲自身接管
      },
      getSelectedText: () => '',
      // 🔴 S12：每次交互同步提交 store（内容不依赖实例存活）——可回收；
      //    统一历史在 documentHistory（按 docKey，重挂载不清）
      canSuspend: () => true,
      captureViewState: () => ({
        kind: 'mindmap' as const,
        viewMode: viewModeRef.current,
        zoom: zoomRef.current,
        autoCollapse: autoCollapseRef.current,
      }),
      // 节点标题文本搜索替换（Ctrl+F / Ctrl+H 打开全局搜索栏）
      search: createMindmapSearchCapabilities({
        getRoot: () => displayedRootRef.current,
        commitRoot: (newRoot) => {
          // 同步更新引用：同一次搜索操作内紧随的匹配计算需读到新树
          rootNodeRef.current = newRoot;
          handleRootChangeRef.current(newRoot);
        },
        onHighlight: setSearchHighlight,
      }),
    };
    // 🔴 N10.2：思维导图实例就绪终点（能力注册完成；requestId 与打开请求对齐）
    perfMarkEditorInstanceReady(docKey, instanceId);
    return registerEditorCapabilities(capabilities);
  }, [docKey]);

  // 当外部文档切换或重新加载时同步状态（含布局与配色元信息）
  useEffect(() => {
    // 首次正文已在 useState 中读取，不能二次解析并覆盖刚恢复的显示状态。
    if (initializedDocKeyRef.current === docKey) return;
    initializedDocKeyRef.current = docKey;
    if (doc?.content != null) {
      const parsed = parseMindmapDocument(doc.content);
      setRootNode(parsed);
      setAutoCollapse(true);
      const meta = parseMindmapDocumentMeta(doc.content);
      setLayout(meta.layout);
      setThemeId(meta.theme);
      setEdgeStyle(meta.edgeStyle);
      setBalancedSides(Boolean(meta.balanced));
    }
  }, [docKey]);

  // 统一的文档落盘：序列化节点树 + 外观元信息，同步 store / 脏标记 / 历史
  const persistDocument = useCallback(
    (
      newRoot: MindNode,
      nextLayout: MindmapLayout,
      nextTheme: string,
      nextEdgeStyle: MindmapEdgeStyle | undefined,
      nextBalanced: boolean,
    ) => {
      // 🔴 S12：真实修改推进内容版本（会话屏障校验用）
      bumpDocumentRevision(docKey);
      const serialized = serializeMindmapDocument(newRoot, {
        layout: nextLayout,
        theme: nextTheme,
        edgeStyle: nextEdgeStyle,
        balanced: nextLayout === 'balanced' && nextBalanced,
      });
      setContent(docKey, serialized);
      setDirty(docKey, true);
      setTabDirty(docKey, true);
      // auto 策略下停止编辑达到自动保存间隔后写盘
      scheduleAutoSave(docKey);
      recordDocumentChange(docKey, serialized, {
        mode: 'mindmap',
        startsNewGroup: true,
      });
    },
    [docKey, setContent, setDirty, setTabDirty],
  );

  // 节点树更新时同步到 DocumentStore、脏标记并记录文件级历史
  const handleRootChange = useCallback(
    (newRoot: MindNode) => {
      // 用户实际修改或展开后，把当前显示状态提交为正文；首次自动折叠本身不走这里。
      setAutoCollapse(false);
      autoCollapseRef.current = false;
      rootNodeRef.current = newRoot;
      displayedRootRef.current = newRoot;
      setRootNode(newRoot);
      persistDocument(
        newRoot,
        layoutRef.current,
        themeIdRef.current,
        edgeStyleRef.current,
        balancedSidesRef.current,
      );
    },
    [persistDocument],
  );
  handleRootChangeRef.current = handleRootChange;

  // 切换布局 / 配色主题 / 连线样式 / 平衡开关并即时持久化（edgeStyle 传 null 表示改回跟随主题）
  const handleStyleChange = useCallback(
    (next: {
      layout?: MindmapLayout;
      theme?: string;
      edgeStyle?: MindmapEdgeStyle | null;
      balanced?: boolean;
    }) => {
      const nextLayout = next.layout ?? layoutRef.current;
      const nextTheme = next.theme ?? themeIdRef.current;
      const nextEdgeStyle =
        next.edgeStyle === undefined ? edgeStyleRef.current : next.edgeStyle ?? undefined;
      const nextBalanced =
        nextLayout === 'balanced' ? (next.balanced ?? balancedSidesRef.current) : false;
      // 仅在切换「平衡导图」开关时平滑整理当前节点树，避免切换瞬间节点位置乱跳
      const baseRoot = displayedRootRef.current;
      const nextRoot =
        next.balanced !== undefined && nextLayout === 'balanced'
          ? toggleBalancedSides(baseRoot, nextBalanced)
          : baseRoot;
      setLayout(nextLayout);
      setThemeId(nextTheme);
      setEdgeStyle(nextEdgeStyle);
      setBalancedSides(nextBalanced);
      setAutoCollapse(false);
      setRootNode(nextRoot);
      autoCollapseRef.current = false;
      rootNodeRef.current = nextRoot;
      displayedRootRef.current = nextRoot;
      persistDocument(nextRoot, nextLayout, nextTheme, nextEdgeStyle, nextBalanced);
    },
    [persistDocument],
  );

  // 重置整个文档的节点宽度为设置值（一个撤销步）
  const hasCustomWidths = hasCustomNodeWidth(rootNode);
  const handleResetAllWidths = () => {
    if (!hasCustomNodeWidth(rootNodeRef.current)) return;
    handleRootChange(clearNodeWidths(displayedRootRef.current));
    showToast('已重置全部节点宽度', 'success');
  };

  // 切换查看模式（不记录新历史节点）
  const handleSwitchViewMode = (mode: ViewMode) => {
    setViewMode(mode);
    markDocumentHistoryModeBoundary(docKey);
  };

  // 全局撤销/重做快捷键 (Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // 避免在普通文本框输入时拦截默认行为（除非在非输入区域或大纲整树操作）
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        if (e.shiftKey) {
          e.preventDefault();
          redoDocumentHistory(docKey);
        } else {
          e.preventDefault();
          undoDocumentHistory(docKey);
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redoDocumentHistory(docKey);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [docKey]);

  // 导出为 .xmind 文件（弹系统另存为对话框）
  const handleExportXmind = () => exportMindmapAsXmind(rootNode, exportBaseName);

  // 导出为 Markdown 大纲（弹系统另存为对话框）
  const handleExportMarkdown = () => exportMindmapAsMarkdown(rootNode, exportBaseName);

  // 导出为 PNG / JPG 图片：按当前布局与配色独立排版绘制，内容自动居中
  const handleExportImage = (format: MindmapImageFormat) => {
    const fontFamily =
      (rootElRef.current && window.getComputedStyle(rootElRef.current).fontFamily) ||
      FALLBACK_FONT_FAMILY;
    return exportMindmapAsImage({
      root: rootNodeRef.current,
      displayedRoot: displayedRootRef.current,
      layout,
      balancedSides,
      theme,
      edgeStyle: resolvedEdgeStyle,
      maxNodeWidth,
      defaultTextAlign,
      defaultImageFit,
      fontFamily,
      format,
      baseName: exportBaseName,
    });
  };

  // 导入 .xmind 或 Markdown 大纲文件（替换当前导图，可撤销）
  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = ''; // 重置 file input，允许重复导入同一文件
    const generation = getSessionGeneration(docKey);
    const result = await readMindmapImportFile(file);
    if (!result) return;
    // 对话框期间关闭或重开同一路径时，旧导入结果不得回写新会话
    if (!useDocumentStore.getState().hasDocument(docKey) || getSessionGeneration(docKey) !== generation) return;
    handleRootChange(result.root);
    setAutoCollapse(true);
    showToast(result.isXmind ? '成功导入 XMind 思维导图' : '成功导入 Markdown 大纲');
  };

  return (
    <div
      ref={rootElRef}
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--editor-bg, #ffffff)',
        overflow: 'hidden',
      }}
    >
      {/* 顶部工具栏：模式切换 + 导入导出 + 缩放 */}
      <MindmapCanvasToolbar
        hidden={isReading}
        showCanvasControls={viewMode === 'mindmap'}
        leftSlot={
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              background: 'var(--editor-bg, #ffffff)',
              borderRadius: 6,
              padding: 2,
              border: '1px solid var(--editor-border, #e2e8f0)',
              boxShadow: '0 1px 2px rgba(0, 0, 0, 0.03)',
            }}
          >
            {/* 导图模式：以图形化思维导图查看与编辑 */}
            <Tooltip content="以思维导图形式查看与编辑" side="bottom" sideOffset={4}>
              <button
                type="button"
                className="nb-editor-pill-btn"
                data-active={viewMode === 'mindmap'}
                onClick={() => handleSwitchViewMode('mindmap')}
              >
                <Network size={14} />
                <span>导图<span className="nb-mindmap-mode-suffix">模式</span></span>
              </button>
            </Tooltip>
            {/* 大纲模式：以层级列表快速编辑 */}
            <Tooltip content="以层级大纲形式快速编辑" side="bottom" sideOffset={4}>
              <button
                type="button"
                className="nb-editor-pill-btn"
                data-active={viewMode === 'outliner'}
                onClick={() => handleSwitchViewMode('outliner')}
              >
                <ListTree size={14} />
                <span>大纲<span className="nb-mindmap-mode-suffix">模式</span></span>
              </button>
            </Tooltip>
          </div>
        }
        zoom={zoom}
        onZoomChange={setZoom}
        onResetZoom={() => setZoom(1)}
        hasCustomWidths={hasCustomWidths}
        onResetAllWidths={handleResetAllWidths}
        selection={selection}
        onAddSummary={() => rendererRef.current?.addSummary()}
        onAddBoundary={() => rendererRef.current?.addBoundary()}
        onStartConnect={() => rendererRef.current?.startConnect()}
        layout={layout}
        balancedSides={balancedSides}
        themeId={themeId}
        edgeStyle={edgeStyle}
        onStyleChange={handleStyleChange}
        onImportFile={handleImportFile}
        onExportXmind={() => void handleExportXmind()}
        onExportMarkdown={() => void handleExportMarkdown()}
        onExportImage={(format) => void handleExportImage(format)}
        extraActions={!IS_MOBILE_UI ? <ReadingModeButton docKey={docKey} className="nb-editor-icon-btn" /> : undefined}
      />

      {/* 主视图区域 */}
      <div style={{ flex: 1, overflow: 'hidden', position: 'relative' }}>
        {viewMode === 'mindmap' ? (
          <MindmapRenderer
            ref={rendererRef}
            onSelectionChange={setSelection}
            root={displayedRoot}
            onChange={handleRootChange}
            zoom={zoom}
            onZoomChange={setZoom}
            layout={layout}
            balancedSides={balancedSides}
            theme={theme}
            edgeStyle={resolvedEdgeStyle}
            maxNodeWidth={maxNodeWidth}
            defaultTextAlign={defaultTextAlign}
            defaultImageFit={defaultImageFit}
            searchHighlight={searchHighlight}
            docKey={docKey}
          />
        ) : (
          <OutlinerEditor
            root={displayedRoot}
            onChange={handleRootChange}
            searchHighlight={searchHighlight}
            docKey={docKey}
          />
        )}

        {/* 沉浸阅读：退出按钮 */}
        {isReading && <ReadingModeOverlay onExit={exitReading} />}

        {/* 导图模式左下角：撤销 / 重做 */}
        {viewMode === 'mindmap' && !isReading && (
          <div className="nb-mindmap-history-bar">
            <Tooltip content="撤销" shortcut="Ctrl+Z" side="top" sideOffset={6}>
              <button
                type="button"
                className="nb-mindmap-history-btn"
                aria-label="撤销"
                disabled={!canUndo}
                onClick={() => undoDocumentHistory(docKey)}
              >
                <Undo2 size={15} />
              </button>
            </Tooltip>
            <Tooltip content="重做" shortcut="Ctrl+Y" side="top" sideOffset={6}>
              <button
                type="button"
                className="nb-mindmap-history-btn"
                aria-label="重做"
                disabled={!canRedo}
                onClick={() => redoDocumentHistory(docKey)}
              >
                <Redo2 size={15} />
              </button>
            </Tooltip>
          </div>
        )}
      </div>
    </div>
  );
}
