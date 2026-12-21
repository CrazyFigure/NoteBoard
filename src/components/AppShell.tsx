// NoteBoard AppShell
// 三栏布局：资源管理器 | 编辑区 | 大纲
// 详见 docs/07-UI布局与交互规范.md §1

import { useEffect, useLayoutEffect, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Group, Panel, Separator, useGroupRef } from 'react-resizable-panels';
import type { PanelSize } from 'react-resizable-panels';
import { TitleBar } from './titlebar/TitleBar';
import { StatusBar } from './statusbar/StatusBar';
import { WelcomeScreen } from './WelcomeScreen';
import { ToastContainer } from './Toast';
import { PromptDialogHost } from './PromptDialogHost';
import { ExportResultDialogHost } from './ExportResultDialogHost';
import { FolderTransferDialogHost } from '../features/noteTransfer/FolderTransferDialog';
import { WikiLinkDialogHost } from '../features/wikilink/WikiLinkDialogHost';
import { LinkGraphHost } from '../features/wikilink/LinkGraphHost';
import { RailToggle } from './rail/RailToggle';
import { FileDropOverlay } from './FileDropOverlay';
import { EditorStack } from './shell/EditorStack';
import { CompactModeNotice } from './shell/CompactModeNotice';
import { useCloseGuardHandlers, useMarkdownEditorRegistry, useRestoredTabLoader } from './shell/shellHooks';
import { useWindowStore } from '../stores/windowStore';
import {
  useLayoutStore,
  EXPLORER_MIN,
  EXPLORER_MAX,
  OUTLINE_MIN,
  OUTLINE_MAX,
} from '../stores/layoutStore';
// 🔴 S05：全部编辑器按类型懒加载（EditorStack → EditorHost + editorLoaders），壳不再静态导入任何编辑器
import { OutlinePanel } from '../features/outline/OutlinePanel';
import { UnsavedGuardDialog } from '../features/editor-code/UnsavedGuardDialog';
import { Explorer } from '../features/explorer/Explorer';
import { SearchReplaceBar } from '../features/search/SearchReplaceBar';
import { EditorToolbar } from '../features/toolbar/EditorToolbar';
import { useSharedReadonly } from '../features/account/sharedReadonly';
import { useSearchStore } from '../stores/searchStore';
// 🔴 S03：快捷键与工具栏统一走 core 能力注册表，不再从编辑器组件导入实例 getter
import { getEditorCapabilities } from '../core/editor/editorRegistry';
import { registerShortcut } from '../core/shortcuts';
import { emit } from '../core/emitter';
import { saveDocument } from '../features/editor-code/orchestration/saveDocument';
import {
  openFileDialog,
  openFolderDialog,
  openStagingArea,
  openSyncFolder,
  newMarkdown,
  newMindmap,
  newTextDiff,
  newDrawio,
  newBitable,
  newBoard,
  newMermaid,
  newPlantUml,
  newInfographic,
  newJson,
  newSql,
  newText,
} from '../features/welcome/welcomeActions';
import { useFavoritesStore } from '../features/favorites/favoritesStore';
import { useRecentFilesStore } from '../features/recent/recentFilesStore';
import { MissingFileDialog } from '../features/external/MissingFileDialog';
import { ExternalChangeDialog } from '../features/external/ExternalChangeDialog';
import { checkActiveDocumentStillExists } from '../features/external/missingFileGuard';
import { isDocumentReading, requestReadingMode, supportsReadingMode, useWindowFullscreen } from '../features/reading/readingMode';
import { useWindowTitleSync } from '../features/window/windowTitle';
import { USES_MAC_TRAFFIC_LIGHTS } from '../core/platform';
import { setTrafficLightsHidden } from '../core/ipc/commands';
// 历史记录：挂载点只订阅开关，查看界面按需懒加载
import { HistoryHost } from '../features/versionHistory/HistoryHost';
import { openVersionHistory, useVersionHistoryStore } from '../features/versionHistory/versionHistoryStore';

// ── 分隔条样式 ──

function ResizeHandle() {
  return (
    <Separator
      style={{
        width: 4,
        height: '100%',
        background: 'var(--editor-border)',
        cursor: 'col-resize',
        transition: 'background var(--transition-fast)',
        flexShrink: 0,
      }}
      onMouseEnter={(e: React.MouseEvent<HTMLDivElement>) => {
        e.currentTarget.style.background = 'var(--editor-border-focus)';
      }}
      onMouseLeave={(e: React.MouseEvent<HTMLDivElement>) => {
        e.currentTarget.style.background = 'var(--editor-border)';
      }}
    />
  );
}

// ── AppShell ──

export function AppShell(_props: { children?: React.ReactNode }) {
  const tabs = useWindowStore((s) => s.tabs);
  const activeKey = useWindowStore((s) => s.activeKey);
  // 🔴 迁移保护中的文档：阻断编辑输入（pointerEvents），避免迁移期间新修改无法同步到目标
  const transferringKeys = useWindowStore((s) => s.transferringKeys);
  // 菜单计数、拖入高亮等局部状态不能使整组保活编辑器和侧栏跟着重绘。
  const {
    explorerVisible,
    explorerWidth,
    outlineVisible,
    outlineWidth,
    statusBarVisible,
    boardPresentationMode,
    readingMode,
    compactMode,
    toggleExplorer,
    toggleOutline,
  } = useLayoutStore(useShallow((s) => ({
    explorerVisible: s.explorerVisible, explorerWidth: s.explorerWidth,
    outlineVisible: s.outlineVisible, outlineWidth: s.outlineWidth, statusBarVisible: s.statusBarVisible,
    boardPresentationMode: s.boardPresentationMode, readingMode: s.readingMode, compactMode: s.compactMode,
    toggleExplorer: s.toggleExplorer, toggleOutline: s.toggleOutline,
  })));

  // Markdown 内核登记（大纲数据源）：桌面/移动外壳共用
  const { activeEditor, getMarkdownEditorReadyHandler } = useMarkdownEditorRegistry(tabs, activeKey);

  const explorerWidthRef = useRef<number>(explorerWidth);
  const outlineWidthRef = useRef<number>(outlineWidth);

  // 统一关闭拦截状态与操作（桌面/移动外壳共用）
  const {
    dirtyPendingTabs,
    handleSaveAndClose,
    handleDiscardAndClose,
    handleStashAndClose,
    handleCancelClose,
  } = useCloseGuardHandlers(tabs);

  // 右把手仅 Markdown 显示（不变式 I-17）
  const activeTab = tabs.find((t) => t.key === activeKey);
  // 同步当前激活文件名到系统窗口标题（任务栏标签、预览窗口与浏览器标签页）
  useWindowTitleSync(activeTab?.displayName ?? null);
  const showOutline = activeTab?.kind === 'markdown';
  // 仅活动画板可以接管应用外壳；切到其他格式时立即恢复常规布局
  const isBoardPresentationMode = boardPresentationMode && activeTab?.kind === 'board';
  // 沉浸阅读同样接管外壳：隐藏标题栏、侧栏、操作栏与状态栏
  const isReadingMode = readingMode && supportsReadingMode(activeTab);
  const isShellHidden = isBoardPresentationMode || isReadingMode;
  // 网页只读共享：隐藏格式操作栏，避免通过工具栏命令改动无法保存的正文
  const sharedReadonlyActive = useSharedReadonly(activeTab?.key ?? '');
  // 极窄模式只保留编辑区：侧栏与大纲按渲染条件隐藏，不改写各自的可见性记忆
  const showSidePanels = !isShellHidden && !compactMode;
  // 当前实际挂载的侧栏面板
  const hasExplorerPanel = showSidePanels && explorerVisible;
  const hasOutlinePanel = showSidePanels && outlineVisible && showOutline;
  const groupRef = useGroupRef();
  const groupElRef = useRef<HTMLDivElement | null>(null);

  // 面板组合变化（开关大纲/资源管理器、Markdown 与其他格式互切）时，库会套用该组合上次缓存的百分比布局
  // 或基于过期 store 宽度的 defaultSize，导致另一侧栏宽度跳变；这里按变化前的像素宽度恢复侧栏，差额全交给编辑区。
  useLayoutEffect(() => {
    // 快照须在库重新注册布局之前读取：重新注册时 onLayoutChanged 会把跳变后的宽度写进 ref
    const explorerPx = Math.max(EXPLORER_MIN, Math.min(EXPLORER_MAX, explorerWidthRef.current));
    const outlinePx = Math.max(OUTLINE_MIN, Math.min(OUTLINE_MAX, outlineWidthRef.current));
    const expectedIds = [
      ...(hasExplorerPanel ? ['nb-explorer'] : []),
      'nb-editor',
      ...(hasOutlinePanel ? ['nb-outline'] : []),
    ];
    let cancelled = false;
    let rafId = 0;

    const restore = (allowRetry: boolean) => {
      if (cancelled) return;
      const group = groupRef.current;
      const groupEl = groupElRef.current;
      if (!group || !groupEl) return;
      const current = group.getLayout();
      const ready =
        Object.keys(current).length === expectedIds.length && expectedIds.every((id) => id in current);
      // 新面板组合尚未注册完成时，下一帧再试一次
      if (!ready) {
        if (allowRetry) rafId = requestAnimationFrame(() => restore(false));
        return;
      }
      // 库的百分比以各面板宽度之和为基数（不含分隔条）
      let panelsPx = 0;
      groupEl.querySelectorAll<HTMLElement>(':scope > [data-panel]').forEach((el) => {
        panelsPx += el.offsetWidth;
      });
      if (panelsPx <= 0) return;

      const explorerPct = hasExplorerPanel ? (explorerPx / panelsPx) * 100 : 0;
      const outlinePct = hasOutlinePanel ? (outlinePx / panelsPx) * 100 : 0;
      const pctById: Record<string, number> = {
        'nb-explorer': explorerPct,
        'nb-editor': 100 - explorerPct - outlinePct,
        'nb-outline': outlinePct,
      };
      // ⚠️ 库校验布局时用 Object.values 按顺序对应面板，必须按左→右的面板顺序构造
      const next: Record<string, number> = {};
      for (const id of expectedIds) next[id] = pctById[id];
      // 与当前布局相差不足 1px 时不改动，避免无意义的重排
      const changed = expectedIds.some(
        (id) => (Math.abs((current[id] ?? 0) - next[id]) / 100) * panelsPx > 1,
      );
      // setLayout 内部会按 min/max 约束校验，窗口过窄时自动收敛
      if (changed) group.setLayout(next);
    };

    // 子 Panel 注册触发的 Group 重新注册在本次提交内同步完成，微任务里已是新组合的布局，且早于绘制
    queueMicrotask(() => restore(true));
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
  }, [hasExplorerPanel, hasOutlinePanel, groupRef]);

  // 极窄模式标记写到根节点：各格式自带工具栏经全局样式统一切换为图标按钮、自动换行
  useEffect(() => {
    const root = document.documentElement;
    if (compactMode) root.dataset.compact = 'true';
    else delete root.dataset.compact;
  }, [compactMode]);

  // 切换或关闭标签时退出沉浸阅读，避免窗口停留在全屏且外壳不可见
  useEffect(() => {
    if (useLayoutStore.getState().readingMode) requestReadingMode(false);
  }, [activeKey]);

  // macOS 红绿灯叠加在页面上：窗口大小的阅读没有系统全屏代为隐藏，由这里隐藏；
  // 挂载时也同步一次，页面进程重载后不会残留隐藏状态；全屏切换后重新应用，防止系统恢复按钮
  const readingFullscreen = useWindowFullscreen(isReadingMode && USES_MAC_TRAFFIC_LIGHTS);
  useEffect(() => {
    if (!USES_MAC_TRAFFIC_LIGHTS) return;
    void setTrafficLightsHidden(isReadingMode).catch((error) => console.warn('切换红绿灯显示失败:', error));
  }, [isReadingMode, readingFullscreen]);

  // 历史记录查看属于当前文档：切换或关闭标签时退出
  useEffect(() => {
    const history = useVersionHistoryStore.getState();
    if (history.open && history.docKey !== activeKey) history.close();
  }, [activeKey]);

  // 🔴 S05：已移除 AppShell 的全局 Drawio 空闲预热（E 节 8：取消无意图的全编辑器空闲
  //    预热；.drawio 首次打开时由编辑器自身按需加载，远程资源耗时单独统计）

  // 🔴 S10：激活会话恢复的轻量标签时按需加载正文
  useRestoredTabLoader(activeKey);

  // Ctrl+S 快捷键注册
  useEffect(() => {
    const unregCtrlS = registerShortcut({
      key: 'Ctrl+S',
      action: () => {
        const cur = useWindowStore.getState().activeKey;
        if (cur) {
          saveDocument(cur);
        }
      },
      scope: 'global',
      description: '保存当前文档',
    });

    // Ctrl+F 查找
    const unregCtrlF = registerShortcut({
      key: 'Ctrl+F',
      action: () => {
        const currentTab = useWindowStore.getState().activeTab();
        if (!currentTab) return;
        // 选中文本经能力注册表按当前模式获取（code / markdown visual / markdown source）
        const capabilities = getEditorCapabilities(currentTab.key);
        // 画板/思维导图/表格等无文本搜索能力的编辑器不打开搜索栏（打开也永远 0 匹配）
        if (!capabilities?.search) return;
        const selected = capabilities.getSelectedText();
        const searchStore = useSearchStore.getState();
        searchStore.openSearch(selected.trim() ? selected : undefined, 'search');
      },
      scope: 'global',
      description: '查找文本',
    });

    // Ctrl+H / Ctrl+R 替换（Mac 上 Cmd+H 被系统「隐藏应用」占用，Cmd+R 作为主要入口）
    const openReplace = () => {
      const currentTab = useWindowStore.getState().activeTab();
      if (!currentTab) return;
      const capabilities = getEditorCapabilities(currentTab.key);
      // 画板/思维导图/表格等无文本搜索能力的编辑器不打开搜索栏（打开也永远 0 匹配）
      if (!capabilities?.search) return;
      const selected = capabilities.getSelectedText();
      const searchStore = useSearchStore.getState();
      searchStore.openSearch(selected.trim() ? selected : undefined, 'replace');
    };
    const unregCtrlH = registerShortcut({
      key: 'Ctrl+H',
      action: openReplace,
      scope: 'global',
      description: '替换文本',
    });
    const unregCtrlR = registerShortcut({
      key: 'Ctrl+R',
      action: openReplace,
      scope: 'global',
      description: '替换文本',
    });

    // Ctrl+W 关闭当前标签页
    const unregCtrlW = registerShortcut({
      key: 'Ctrl+W',
      action: () => {
        const curKey = useWindowStore.getState().activeKey;
        if (curKey) {
          useWindowStore.getState().requestCloseTab(curKey);
        }
      },
      scope: 'global',
      description: '关闭当前标签页',
    });

    // Ctrl+/ 切换 Markdown 可视化 / 源码模式：全局只注册一次，按活动标签分发
    // （非 Markdown 标签没有该事件的监听者，按下无副作用）
    const unregToggleMdMode = registerShortcut({
      key: 'Ctrl+/',
      action: () => {
        const curKey = useWindowStore.getState().activeKey;
        if (curKey) {
          emit('toggle-md-view-mode', { key: curKey });
        }
      },
      scope: 'global',
      description: '切换 Markdown 可视化 / 源码模式',
    });

    // ── JSON 快捷操作（支持 .json / .txt / 源码模式等） ──

    // 1. JSON 展开 / 格式化 (Shift+Alt+F / Ctrl+Alt+L)
    const handleExpandAction = () => {
      const currentTab = useWindowStore.getState().activeTab();
      if (!currentTab) return;
      // code 与 markdown 源码模式均通过能力注册表分发；能力内部按当前模式判断可用性
      // 沉浸阅读只读：不改写正文
      if (isDocumentReading(currentTab.key)) return;
      getEditorCapabilities(currentTab.key)?.codeOps?.expandJson();
    };

    const unregExpandShiftAltF = registerShortcut({
      key: 'Shift+Alt+F',
      action: handleExpandAction,
      scope: 'global',
      description: 'JSON 展开 / 格式化',
    });

    const unregExpandCtrlAltL = registerShortcut({
      key: 'Ctrl+Alt+L',
      action: handleExpandAction,
      scope: 'global',
      description: 'JSON 展开 / 格式化 (JetBrains)',
    });

    // 2. JSON 压缩 (Shift+Alt+M / Ctrl+Alt+M)
    const handleMinifyAction = () => {
      const currentTab = useWindowStore.getState().activeTab();
      if (!currentTab) return;
      // 沉浸阅读只读：不改写正文
      if (isDocumentReading(currentTab.key)) return;
      getEditorCapabilities(currentTab.key)?.codeOps?.minifyJson();
    };

    const unregMinifyShiftAltM = registerShortcut({
      key: 'Shift+Alt+M',
      action: handleMinifyAction,
      scope: 'global',
      description: 'JSON 压缩为单行',
    });

    const unregMinifyCtrlAltM = registerShortcut({
      key: 'Ctrl+Alt+M',
      action: handleMinifyAction,
      scope: 'global',
      description: 'JSON 压缩为单行',
    });

    // 3. JSON 格式校验 (Shift+Alt+V / Ctrl+Alt+V)
    const handleValidateAction = () => {
      const currentTab = useWindowStore.getState().activeTab();
      if (!currentTab) return;
      getEditorCapabilities(currentTab.key)?.codeOps?.validateJson();
    };

    const unregValidateShiftAltV = registerShortcut({
      key: 'Shift+Alt+V',
      action: handleValidateAction,
      scope: 'global',
      description: 'JSON 格式校验',
    });

    const unregValidateCtrlAltV = registerShortcut({
      key: 'Ctrl+Alt+V',
      action: handleValidateAction,
      scope: 'global',
      description: 'JSON 格式校验',
    });

    // Ctrl+Alt+Z 查看当前文档的历史记录
    const unregHistory = registerShortcut({
      key: 'Ctrl+Alt+Z',
      action: () => {
        const history = useVersionHistoryStore.getState();
        if (history.open) history.close();
        else openVersionHistory();
      },
      scope: 'global',
      description: '历史记录',
    });

    return () => {
      unregHistory();
      unregCtrlS();
      unregCtrlF();
      unregCtrlH();
      unregCtrlR();
      unregCtrlW();
      unregToggleMdMode();
      unregExpandShiftAltF();
      unregExpandCtrlAltL();
      unregMinifyShiftAltM();
      unregMinifyCtrlAltM();
      unregValidateShiftAltV();
      unregValidateCtrlAltV();
    };
  // 所有 action 都在触发时读取 store 中的活动标签，无需随文件切换反复注销和注册。
  }, []);

  // 组件卸载时将 ref 中的宽度写回 store（持久化）
  useEffect(() => {
    return () => {
      // 卸载时同步最终宽度到 store
      const finalExplorerW = explorerWidthRef.current;
      const finalOutlineW = outlineWidthRef.current;
      const store = useLayoutStore.getState();
      if (Math.abs(finalExplorerW - store.explorerWidth) > 1) {
        store.setExplorerWidth(finalExplorerW);
      }
      if (Math.abs(finalOutlineW - store.outlineWidth) > 1) {
        store.setOutlineWidth(finalOutlineW);
      }
    };
  }, []);

  const handleStyle: React.CSSProperties = {
    width: '100%',
    height: '100%',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    background: 'var(--editor-bg)',
  };

  return (
    <div style={handleStyle}>
      {/* 标题栏 */}
      {!isShellHidden && <TitleBar key="app-titlebar" />}

      {/* 主区域 */}
      <div
        key="app-main"
        className="nb-paper-workspace"
        style={{ flex: 1, display: 'flex', overflow: 'hidden', position: 'relative' }}
      >
        {/* 历史记录查看界面（覆盖编辑区与侧栏，编辑器保持挂载） */}
        {!isShellHidden && <HistoryHost />}
        <Group
          id="nb-layout"
          groupRef={groupRef}
          elementRef={groupElRef}
          orientation="horizontal"
          style={{ width: '100%', height: '100%' }}
          onLayoutChanged={(layout) => {
            // layout 是 Map<panelId, percentage>
            // ⚠️ 不能在此调用 setExplorerWidth/setOutlineWidth，
            // 否则会触发 Group 重渲染 → 再次 onLayoutChanged → 无限循环 → 白屏。
            // 宽度持久化通过 onResize 回调 + 组件卸载时写入 store。
            if (explorerVisible) {
              const pct = layout['nb-explorer'];
              if (typeof pct === 'number') {
                explorerWidthRef.current = (pct / 100) * window.innerWidth;
              }
            }
            if (outlineVisible && showOutline) {
              const pct = layout['nb-outline'];
              if (typeof pct === 'number') {
                outlineWidthRef.current = (pct / 100) * window.innerWidth;
              }
            }
          }}
        >
          {/* 资源管理器 */}
          {showSidePanels && explorerVisible && (
            <>
              <Panel
                id="nb-explorer"
                defaultSize={explorerWidth}
                minSize={EXPLORER_MIN}
                maxSize={EXPLORER_MAX}
                onResize={(size: PanelSize) => {
                  explorerWidthRef.current = size.inPixels;
                }}
                style={{
                  background: 'var(--nb-side-bg, var(--explorer-bg))',
                  borderRight: '1px solid var(--explorer-border)',
                  overflow: 'hidden',
                }}
              >
                <Explorer />
              </Panel>
              <ResizeHandle />
            </>
          )}

          {/* 编辑区 */}
          <Panel
            key="nb-editor-panel"
            id="nb-editor"
            minSize="30%"
          >
            <div
              className="nb-paper-panel"
              onFocusCapture={() => {
                checkActiveDocumentStillExists().catch(() => {});
              }}
              onPointerDownCapture={() => {
                checkActiveDocumentStillExists().catch(() => {});
              }}
              style={{
                position: 'relative',
                width: '100%',
                height: '100%',
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
                background: 'var(--editor-bg)',
              }}
            >
              {/* 左折叠把手 */}
              {showSidePanels && (
                <RailToggle
                  side="left"
                  visible={explorerVisible}
                  onToggle={toggleExplorer}
                  ariaLabel="展开/收起资源管理器"
                />
              )}

              {/* 编辑器内容 */}
              <div
                style={{
                  flex: 1,
                  overflow: 'hidden',
                  position: 'relative',
                  display: 'flex',
                  flexDirection: 'column',
                }}
              >
                {/* 顶部操作栏（针对 Markdown 与代码/纯文本格式，支持多级菜单与收起/悬浮恢复） */}
                {!isShellHidden && tabs.length > 0 && activeTab && !sharedReadonlyActive && (
                  <EditorToolbar
                    activeTab={activeTab}
                    activeEditor={activeEditor}
                  />
                )}

                {/* 极窄模式下适配受限的格式给出提示 */}
                {compactMode && !isShellHidden && activeTab && <CompactModeNotice tab={activeTab} />}

                {/* 🔴 N08：Home 与编辑器容器并存——显示 Home（无活动标签）不销毁 */}
                {/* 已打开文档的会话/实例；不可回收类型（Markdown/Board 等）的实例保持挂载。 */}
                {/* display:none 不卸载 React 组件，编辑器内核与撤销历史完整保留。 */}
                {tabs.length === 0 || !activeTab ? (
                  <WelcomeScreen
                    onOpenFile={openFileDialog}
                    onOpenFolder={openFolderDialog}
                    onOpenStaging={openStagingArea}
                    onOpenSyncFolder={openSyncFolder}
                    onOpenFavorites={() => useFavoritesStore.getState().openFavoritesModal()}
                    onOpenRecent={() => useRecentFilesStore.getState().openRecentModal()}
                    onNewMarkdown={newMarkdown}
                    onNewText={newText}
                    onNewBoard={newBoard}
                    onNewMindmap={newMindmap}
                    onTextDiff={newTextDiff}
                    onNewDrawio={newDrawio}
                    onNewBitable={newBitable}
                    onNewMermaid={newMermaid}
                    onNewPlantUml={newPlantUml}
                    onNewInfographic={newInfographic}
                    onNewJson={newJson}
                    onNewSql={newSql}
                  />
                ) : null}
                <EditorStack
                  tabs={tabs}
                  activeKey={activeKey}
                  transferringKeys={transferringKeys}
                  hasActiveTab={!!activeTab}
                  getMarkdownEditorReadyHandler={getMarkdownEditorReadyHandler}
                />

                {/* 右折叠把手（仅 Markdown） */}
                {showSidePanels && tabs.length > 0 && (
                  <RailToggle
                    side="right"
                    visible={outlineVisible}
                    onToggle={toggleOutline}
                    show={showOutline}
                    ariaLabel="展开/收起大纲"
                  />
                )}

                {/* 自研现代搜索与替换栏 */}
                {!isBoardPresentationMode && <SearchReplaceBar />}
              </div>
            </div>
          </Panel>

          {/* 大纲 */}
          {showSidePanels && outlineVisible && showOutline && (
            <>
              <ResizeHandle />
              <Panel
                id="nb-outline"
                defaultSize={outlineWidth}
                minSize={OUTLINE_MIN}
                maxSize={OUTLINE_MAX}
                onResize={(size: PanelSize) => {
                  outlineWidthRef.current = size.inPixels;
                }}
                style={{
                  background: 'var(--nb-side-bg, var(--outline-bg))',
                  borderLeft: '1px solid var(--editor-border)',
                  overflow: 'hidden',
                }}
              >
                <OutlinePanel editor={activeEditor} docKey={activeKey} />
              </Panel>
            </>
          )}
        </Group>
      </div>

      {/* 状态栏 */}
      {!isShellHidden && statusBarVisible && <StatusBar key="app-statusbar" />}
      <UnsavedGuardDialog
        dirtyTabs={dirtyPendingTabs}
        visible={dirtyPendingTabs.length > 0}
        onSave={handleSaveAndClose}
        onStash={handleStashAndClose}
        onDiscard={handleDiscardAndClose}
        onCancel={handleCancelClose}
      />

      {/* 仅处理应用运行期间原文件被删除的活动标签；重启恢复缺失文件会直接跳过。 */}
      <MissingFileDialog />
      <ExternalChangeDialog />

      {/* 全局 Toast 提示 */}
      <ToastContainer />

      {/* 全局输入弹窗（替代原生 prompt） */}
      <PromptDialogHost />

      {/* 全局导出结果弹窗 */}
      <ExportResultDialogHost />
      <FolderTransferDialogHost />

      {/* 双向链接插入 / 编辑弹窗 */}
      <WikiLinkDialogHost />

      {/* 全屏关系图谱 */}
      <LinkGraphHost />

      {/* 全局文件拖拽释放提示 */}
      {!isShellHidden && <FileDropOverlay />}
    </div>
  );
}
