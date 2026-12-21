// NoteBoard layoutStore
// 面板可见性与宽度（每窗口一份，Rust 落盘）
// 详见 docs/05-ADR/ADR-010-状态管理与跨窗口同步.md §2
// 详见 docs/07-UI布局与交互规范.md §1.1

import { create } from 'zustand';

// 面板宽度约束
const EXPLORER_MIN = 180;
const EXPLORER_MAX = 480;
const EXPLORER_DEFAULT = 260;

const OUTLINE_MIN = 200;
const OUTLINE_MAX = 480;
// 默认大纲宽度设置为最小宽度 OUTLINE_MIN
const OUTLINE_DEFAULT = OUTLINE_MIN;

interface LayoutStore {
  explorerVisible: boolean;
  explorerWidth: number;
  outlineVisible: boolean;
  outlineWidth: number;
  statusBarVisible: boolean;
  settingsModalVisible: boolean;
  /** 文件缺少查看器或字体入口指定打开设置的位置，不持久化。 */
  settingsTarget: 'appearance' | 'plugins' | 'fonts' | 'history' | 'localSearch' | `plugin:${string}` | null;
  /** 编辑器顶部操作栏是否可见 */
  editorToolbarVisible: boolean;
  /** 画板是否处于纯净全屏演示模式；仅为当前窗口临时 UI 状态，不参与布局持久化 */
  boardPresentationMode: boolean;
  /** 当前活动文档是否处于沉浸阅读模式；仅为当前窗口临时 UI 状态，不参与布局持久化 */
  readingMode: boolean;
  /** 当前窗口是否处于极窄模式；每个窗口独立，仅为临时 UI 状态，不参与布局持久化 */
  compactMode: boolean;
  /** 极窄模式下当前窗口是否置顶；退出极窄模式时自动取消 */
  windowPinned: boolean;
  /** 极窄模式下当前窗口是否开启自动贴边 */
  edgeDockEnabled: boolean;
  /** 自动贴边当前吸附的屏幕边（未吸附为 null）；吸附期间窗口保持置顶以便鼠标碰边唤出 */
  dockedEdge: 'left' | 'right' | 'top' | null;
  /** 是否正在向窗口内拖拽文件 */
  isDraggingFile: boolean;
  /** 当前处于打开状态的标题栏/Tab 菜单数量（>0 表示有菜单浮层激活） */
  activeMenuCount: number;

  // ── 操作 ──
  /** 增加当前活跃菜单计数 */
  incrementActiveMenu: () => void;
  /** 减少当前活跃菜单计数（底限为 0） */
  decrementActiveMenu: () => void;
  toggleExplorer: () => void;
  toggleOutline: () => void;
  toggleSettingsModal: () => void;
  toggleEditorToolbar: () => void;
  setExplorerVisible: (visible: boolean) => void;
  setOutlineVisible: (visible: boolean) => void;
  setExplorerWidth: (width: number) => void;
  setOutlineWidth: (width: number) => void;
  setStatusBarVisible: (visible: boolean) => void;
  setSettingsModalVisible: (visible: boolean) => void;
  setEditorToolbarVisible: (visible: boolean) => void;
  setBoardPresentationMode: (enabled: boolean) => void;
  setReadingMode: (enabled: boolean) => void;
  setCompactMode: (enabled: boolean) => void;
  setWindowPinned: (pinned: boolean) => void;
  setEdgeDockEnabled: (enabled: boolean) => void;
  setDockedEdge: (edge: LayoutStore['dockedEdge']) => void;
  setIsDraggingFile: (dragging: boolean) => void;

  // ── 持久化 ──
  toLayout: () => {
    explorerVisible: boolean;
    explorerWidth: number;
    outlineVisible: boolean;
    outlineWidth: number;
    editorToolbarVisible?: boolean;
  };
  restoreFrom: (layout: {
    explorerVisible: boolean;
    explorerWidth: number;
    outlineVisible: boolean;
    outlineWidth: number;
    editorToolbarVisible?: boolean;
  }) => void;
}

/** 钳制到约束范围 */
function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export const useLayoutStore = create<LayoutStore>((set, get) => ({
  explorerVisible: true,
  explorerWidth: EXPLORER_DEFAULT,
  outlineVisible: true,
  outlineWidth: OUTLINE_DEFAULT,
  statusBarVisible: true,
  settingsModalVisible: false,
  settingsTarget: null,
  editorToolbarVisible: true,
  boardPresentationMode: false,
  readingMode: false,
  compactMode: false,
  windowPinned: false,
  edgeDockEnabled: false,
  dockedEdge: null,
  isDraggingFile: false,
  activeMenuCount: 0,

  // 增加活跃菜单计数
  incrementActiveMenu: () => set((s) => ({ activeMenuCount: s.activeMenuCount + 1 })),
  // 减少活跃菜单计数（底限为 0）
  decrementActiveMenu: () => set((s) => ({ activeMenuCount: Math.max(0, s.activeMenuCount - 1) })),
  toggleExplorer: () => set((s) => ({ explorerVisible: !s.explorerVisible })),
  toggleOutline: () => set((s) => ({ outlineVisible: !s.outlineVisible })),
  toggleSettingsModal: () => set((s) => ({ settingsModalVisible: !s.settingsModalVisible })),
  toggleEditorToolbar: () => set((s) => ({ editorToolbarVisible: !s.editorToolbarVisible })),
  setExplorerVisible: (visible) => set({ explorerVisible: visible }),
  setOutlineVisible: (visible) => set({ outlineVisible: visible }),
  setExplorerWidth: (width) =>
    set({ explorerWidth: clamp(width, EXPLORER_MIN, EXPLORER_MAX) }),
  setOutlineWidth: (width) =>
    set({ outlineWidth: clamp(width, OUTLINE_MIN, OUTLINE_MAX) }),
  setStatusBarVisible: (visible) => set({ statusBarVisible: visible }),
  setSettingsModalVisible: (visible) => set({ settingsModalVisible: visible }),
  setEditorToolbarVisible: (visible) => set({ editorToolbarVisible: visible }),
  setBoardPresentationMode: (enabled) => set({ boardPresentationMode: enabled }),
  setReadingMode: (enabled) => set({ readingMode: enabled }),
  setCompactMode: (enabled) => set({ compactMode: enabled }),
  setWindowPinned: (pinned) => set({ windowPinned: pinned }),
  setEdgeDockEnabled: (enabled) => set({ edgeDockEnabled: enabled }),
  setDockedEdge: (edge) => set({ dockedEdge: edge }),
  setIsDraggingFile: (dragging) => set({ isDraggingFile: dragging }),

  toLayout: () => {
    const s = get();
    return {
      explorerVisible: s.explorerVisible,
      explorerWidth: s.explorerWidth,
      outlineVisible: s.outlineVisible,
      outlineWidth: s.outlineWidth,
      editorToolbarVisible: s.editorToolbarVisible,
    };
  },

  restoreFrom: (layout) => {
    set({
      explorerVisible: layout.explorerVisible,
      explorerWidth: clamp(layout.explorerWidth, EXPLORER_MIN, EXPLORER_MAX),
      outlineVisible: layout.outlineVisible,
      outlineWidth: clamp(layout.outlineWidth, OUTLINE_MIN, OUTLINE_MAX),
      editorToolbarVisible: layout.editorToolbarVisible ?? true,
      // 演示模式不能跨窗口恢复，避免启动后意外隐藏应用外壳
      boardPresentationMode: false,
      readingMode: false,
    });
  },
}));

export { EXPLORER_MIN, EXPLORER_MAX, OUTLINE_MIN, OUTLINE_MAX };
