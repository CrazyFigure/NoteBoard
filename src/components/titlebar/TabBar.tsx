// NoteBoard TabBar
// tab 栏 + dnd-kit 排序 + 横向滚动 + 右键上下文操作菜单
// 详见 docs/07-UI布局与交互规范.md §3

import { useRef, useState, useEffect, useLayoutEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragMoveEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  horizontalListSortingStrategy,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  X,
  Plus,
  Home,
  Save,
  SaveAll,
  File,
  FileCode,
  AlertTriangle,
  Unlink,
  ExternalLink,
  Copy,
  FolderOpen,
  ChevronLeft,
  ChevronRight,
  Trash2,
  GitCompare,
  Archive,
  Star,
  FolderSync,
  History,
  Clock,
} from 'lucide-react';
import { Tooltip } from '../Tooltip';
import { useViewportClamp } from '../useViewportClamp';
import { on, off } from '../../core/emitter';
import { useLayoutStore } from '../../stores/layoutStore';
import { useTitleBarButtons } from '../../stores/settingsStore';
import { useWindowStore, type Tab } from '../../stores/windowStore';
import { useDocumentStore } from '../../stores/documentStore';
import { useExplorerStore } from '../../features/explorer/explorerStore';
import { useFavoritesStore } from '../../features/favorites/favoritesStore';
import { useRecentFilesStore } from '../../features/recent/recentFilesStore';
import { findFavoriteByPath } from '../../features/favorites/favoritesUtils';
import { moveToNewWindow } from '../../features/window/windowManager';
import { openVersionHistory } from '../../features/versionHistory/versionHistoryStore';
import { saveDocument, saveAs } from '../../features/editor-code/orchestration/saveDocument';
import {
  newMarkdown,
  newMindmap,
  newDrawio,
  newBitable,
  newBoard,
  newMermaid,
  newPlantUml,
  newInfographic,
  newJson,
  newSql,
  newText,
  newTextDiff,
  openFileDialog,
  openFolderDialog,
  openStagingArea,
  openSyncFolder,
} from '../../features/welcome/welcomeActions';
import * as ipc from '../../core/ipc/commands';
import { getExplorerFileIcon } from '../../features/explorer/fileIcons';
import { checkOpenDocumentStillExists } from '../../features/external/missingFileGuard';
import { useSyncStore } from '../../stores/syncStore';
import { IS_WEB, IS_NATIVE_MOBILE } from '../../core/platform';
import { formatShortcut } from '../../core/shortcuts';
import { dragTab } from '../../features/window/tabDrag';
import { TabDropOverlay } from '../../features/window/TabDropOverlay';
import { useArrivingTabKey, useNativeDraggedTabKey } from '../../features/window/tabDragFeedback';
import { getCreateFormat, type CreateFormatId } from '../../features/welcome/createFormats';
import { CodeBadge } from '../CodeBadge';
import { useCreateFormats } from '../../features/welcome/useCreateFormats';

// ── 类型图标映射 ──

function getTabIcon(tab: Tab) {
  const iconProps = { size: 14, style: { flexShrink: 0 } };

  // 外部变更图标
  if (tab.externalStatus === 'modified' || tab.externalStatus === 'renamed') {
    return <AlertTriangle {...iconProps} color="var(--warning-600)" />;
  }
  if (tab.isDetached) {
    return <Unlink {...iconProps} color="var(--error-500)" />;
  }

  // 文本对比工具 tab：双栏对比语义图标（与「+」菜单/欢迎卡片一致）
  if (tab.toolKind === 'textdiff') {
    return <GitCompare {...iconProps} color="#10b981" />;
  }

  // 统一调用优雅文件格式图标体系
  const targetPathOrName = tab.path || tab.displayName;
  return getExplorerFileIcon(targetPathOrName, { size: 14 });
}

// ── 单个 Tab ──

interface TabItemProps {
  tab: Tab;
  isActive: boolean;
  onActivate: () => void;
  onClose: () => void;
  /** 原生拖动源淡出；新接收标签只播放一次入场动画。 */
  nativeDragging: boolean;
  arriving: boolean;
}

function TabItem({ tab, isActive, onActivate, onClose, nativeDragging, arriving }: TabItemProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: tab.key });

  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
  // 记录同一标签内的中键按压，松开时复用安全关闭流程，兼容不派发 auxclick 的 WebView。
  const middlePressedRef = useRef(false);
  // 右键菜单按点击坐标展开，窄窗口靠右的标签会越出窗口，展开后平移回窗口内
  const menuClamp = useViewportClamp<HTMLDivElement>(Boolean(menuPos), menuPos);
  const menuRef = menuClamp.ref;
  // 极窄模式：标签更窄、内边距更小，一屏多放几个标签
  const compactMode = useLayoutStore((s) => s.compactMode);
  const { tabs, requestCloseOther, requestCloseLeft, requestCloseRight, requestCloseAll } = useWindowStore();

  // 计算当前标签页索引与各方向关闭操作可用状态
  const currentIndex = tabs.findIndex((t) => t.key === tab.key);
  const hasLeft = currentIndex > 0;
  const hasRight = currentIndex >= 0 && currentIndex < tabs.length - 1;
  const hasOther = tabs.length > 1;

  const favoritesData = useFavoritesStore((s) => s.data);
  const isFavorited = Boolean(tab.path && findFavoriteByPath(favoritesData.roots, tab.path));

  // 右键菜单打开时的外部点击关闭监听与全局活跃菜单状态同步
  useEffect(() => {
    if (!menuPos) return;
    // 增加全局活跃菜单计数，使标题栏拖拽空白区知晓当前有菜单浮层处于激活状态
    useLayoutStore.getState().incrementActiveMenu();

    // 点击菜单外部时自动关闭右键菜单
    const handleDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuPos(null);
      }
    };
    // 收到标题栏通知时主动关闭菜单
    const handleCloseEvent = () => {
      setMenuPos(null);
    };

    document.addEventListener('mousedown', handleDown);
    on('close-titlebar-menus', handleCloseEvent);

    return () => {
      // 菜单关闭后减少全局活跃菜单计数
      useLayoutStore.getState().decrementActiveMenu();
      document.removeEventListener('mousedown', handleDown);
      off('close-titlebar-menus', handleCloseEvent);
    };
  }, [menuPos]);

  // 激活标签比普通标签多出的高度：原本到主行底边的空隙 + 向下延伸量
  const activeBottomPad = getTabTopSpace(compactMode) + ACTIVE_TAB_EXTEND;

  // 单个 Tab 的外观样式（采用现代圆角卡片设计，短标题自动紧凑缩短，长标题受限截断）
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition: transition ?? 'opacity 120ms ease',
    opacity: isDragging || nativeDragging ? 0.4 : 1,
    animation: arriving && !isDragging ? 'nb-tab-arrive 200ms ease-out' : undefined,
    display: 'flex',
    alignItems: 'center',
    gap: compactMode ? 4 : 6,
    // 短标题自动紧凑自适应，长标题限制在 200px（极窄模式 132px）并在末端以省略号截断
    minWidth: compactMode ? 56 : 80,
    maxWidth: compactMode ? 132 : 200,
    width: 'max-content',
    flex: '0 0 auto',
    // 激活标签拉伸到滚动容器底部（即标题栏底边），其余标签保持固定高度
    height: isActive ? undefined : getTabHeight(compactMode),
    alignSelf: isActive ? 'stretch' : undefined,
    // 激活标签底部内边距等于向下延伸量，文字与图标仍停在原来的位置
    padding: compactMode
      ? `0 4px ${isActive ? activeBottomPad : 0}px 7px`
      : `0 6px ${isActive ? activeBottomPad : 0}px 10px`,
    // 左右留出间距，防止边缘遮挡（相邻 Tab 间缝隙为 4px）
    margin: `0 ${TAB_MARGIN_X}px`,
    // 激活标签只留上方圆角，底部由外翻圆弧接到编辑区
    borderRadius: isActive ? `${ACTIVE_TAB_FOOT}px ${ACTIVE_TAB_FOOT}px 0 0` : 6,
    background: isActive
      ? 'var(--tab-active-bg)'
      : 'var(--tab-inactive-bg)',
    color: isActive
      ? 'var(--editor-text)'
      : 'var(--editor-text-secondary)',
    // 独立清晰的卡片边界线，确保左右与四周边界一目了然
    border: '1px solid var(--tab-border)',
    // 激活标签去掉底边，与下方编辑区之间不留分隔线；顶部改用 2px 强调色线标识
    borderBottom: isActive ? 'none' : '1px solid var(--tab-border)',
    boxShadow: isActive
      ? 'inset 0 2px 0 var(--tab-active-indicator)'
      : 'none',
    cursor: 'pointer',
    flexShrink: 0,
    userSelect: 'none',
    position: 'relative',
    // 外翻圆弧会压到相邻标签的边缘，激活标签需绘制在上层
    zIndex: isActive ? 1 : undefined,
    boxSizing: 'border-box',
    fontFamily: 'var(--ui-font-family, inherit)',
    fontSize: 'var(--ui-font-size, 13px)',
    fontWeight: isActive ? 500 : 400,
  };

  // 关闭按钮样式（位于 Tab 最右侧）
  const closeBtnStyle: React.CSSProperties = {
    display: isActive ? 'flex' : 'none',
    alignItems: 'center',
    justifyContent: 'center',
    width: 18,
    height: 18,
    borderRadius: 4,
    border: 'none',
    background: 'transparent',
    cursor: 'pointer',
    flexShrink: 0,
    marginLeft: 'auto',
    color: 'inherit',
    transition: 'background var(--transition-fast)',
  };

  return (
    <>
      <Tooltip content={tab.path ?? tab.displayName} disabled={Boolean(menuPos)} side="bottom" sideOffset={6}>
        <div
          ref={setNodeRef}
          className={isActive ? 'nb-window-tab is-active' : 'nb-window-tab'}
          style={style}
          {...attributes}
          {...listeners}
          data-tab-key={tab.key}
          data-tab-arriving={arriving || undefined}
          onClick={(e) => {
            // 中键只走关闭流程；主键及键盘触发的点击才激活标签。
            if (e.button === 0) onActivate();
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setMenuPos({ x: e.clientX, y: e.clientY });
          }}
          onMouseDown={(e) => {
            if (e.button === 1) {
              // 中键按下即阻止默认滚动或粘贴；左键拖动与右键菜单保持原行为。
              e.preventDefault();
              e.stopPropagation();
              middlePressedRef.current = true;
            }
          }}
          onMouseUp={(e) => {
            if (e.button === 1) {
              e.preventDefault();
              e.stopPropagation();
              const shouldClose = middlePressedRef.current;
              middlePressedRef.current = false;
              if (shouldClose) onClose();
            }
          }}
          onAuxClick={(e) => {
            // 关闭已在松开中键时处理；此处仅抑制默认行为，避免重复触发未保存确认。
            if (e.button === 1) {
              e.preventDefault();
              e.stopPropagation();
            }
          }}
          role="tab"
          aria-selected={isActive}
          onMouseEnter={(e) => {
            if (!isActive) {
              e.currentTarget.style.background = 'var(--tab-hover-bg)';
              e.currentTarget.style.color = 'var(--editor-text)';
            }
            const closeBtn = e.currentTarget.querySelector('.tab-close') as HTMLElement;
            if (closeBtn) {
              closeBtn.style.display = 'flex';
            }
          }}
          onMouseLeave={(e) => {
            // 移出标签取消本次中键点击，避免在其他标签上松开时误关。
            middlePressedRef.current = false;
            if (!isActive) {
              e.currentTarget.style.background = 'var(--tab-inactive-bg)';
              e.currentTarget.style.color = 'var(--editor-text-secondary)';
              const closeBtn = e.currentTarget.querySelector('.tab-close') as HTMLElement;
              if (closeBtn) {
                closeBtn.style.display = 'none';
              }
            }
          }}
        >
          {/* 未保存圆点 */}
          {tab.isDirty && (
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: 'var(--tab-dirty-dot)',
                flexShrink: 0,
              }}
            />
          )}

          {/* 类型图标 */}
          {getTabIcon(tab)}

          {/* 文件名（自适应占满中间区域，超出以省略号展示） */}
          <span
            style={{
              flex: 1,
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              fontStyle: tab.isPreview ? 'italic' : 'normal',
            }}
          >
            {tab.displayName}
          </span>

          {/* 关闭按钮（固定靠在 Tab 最右侧） */}
          <button
            className="tab-close"
            onPointerDown={(event) => event.stopPropagation()}
            style={closeBtnStyle}
            onClick={(e) => {
              e.stopPropagation();
              // 中键统一交给标签的松开事件，避免额外的 click 重复发起关闭。
              if (e.button === 0) onClose();
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.background = 'var(--toolbar-hover)';
              e.currentTarget.style.transform = 'scale(1.1)';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = 'transparent';
              e.currentTarget.style.transform = 'scale(1)';
            }}
            onMouseDown={(e) => {
              e.currentTarget.style.background = 'var(--toolbar-active)';
              e.currentTarget.style.transform = 'scale(0.9)';
            }}
            onMouseUp={(e) => {
              e.currentTarget.style.background = 'var(--toolbar-hover)';
              e.currentTarget.style.transform = 'scale(1.1)';
            }}
            aria-label={`关闭 ${tab.displayName}`}
          >
            <X size={12} />
          </button>
        </div>
      </Tooltip>

      {/* 所有文档共用的 Tab 右键菜单挂到 body，避免受标签滚动容器层叠上下文限制而被编辑器工具栏遮挡。 */}
      {menuPos && createPortal(
        <div
          ref={menuRef}
          style={{
            position: 'fixed',
            top: menuPos.y,
            left: menuPos.x,
            zIndex: 9999,
            background: 'var(--editor-surface)',
            border: '1px solid var(--editor-border)',
            borderRadius: 'var(--radius-sm)',
            boxShadow: 'var(--shadow-md)',
            padding: '4px',
            minWidth: 150,
            ...menuClamp.style,
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {/* 关闭当前标签页 */}
          <button
            type="button"
            style={getMenuItemStyle(false)}
            onClick={() => {
              setMenuPos(null);
              onClose();
            }}
            onMouseEnter={handleMenuItemMouseEnter}
            onMouseLeave={handleMenuItemMouseLeave}
            onMouseDown={handleMenuItemMouseDown}
            onMouseUp={handleMenuItemMouseUp}
          >
            <X size={13} />
            <span>关闭标签页</span>
          </button>

          {/* 关闭左侧 */}
          <button
            type="button"
            disabled={!hasLeft}
            style={getMenuItemStyle(!hasLeft)}
            onClick={() => {
              if (!hasLeft) return;
              setMenuPos(null);
              requestCloseLeft(tab.key);
            }}
            onMouseEnter={handleMenuItemMouseEnter}
            onMouseLeave={handleMenuItemMouseLeave}
            onMouseDown={handleMenuItemMouseDown}
            onMouseUp={handleMenuItemMouseUp}
          >
            <ChevronLeft size={13} />
            <span>关闭左侧</span>
          </button>

          {/* 关闭右侧 */}
          <button
            type="button"
            disabled={!hasRight}
            style={getMenuItemStyle(!hasRight)}
            onClick={() => {
              if (!hasRight) return;
              setMenuPos(null);
              requestCloseRight(tab.key);
            }}
            onMouseEnter={handleMenuItemMouseEnter}
            onMouseLeave={handleMenuItemMouseLeave}
            onMouseDown={handleMenuItemMouseDown}
            onMouseUp={handleMenuItemMouseUp}
          >
            <ChevronRight size={13} />
            <span>关闭右侧</span>
          </button>

          {/* 关闭其他 */}
          <button
            type="button"
            disabled={!hasOther}
            style={getMenuItemStyle(!hasOther)}
            onClick={() => {
              if (!hasOther) return;
              setMenuPos(null);
              requestCloseOther(tab.key);
            }}
            onMouseEnter={handleMenuItemMouseEnter}
            onMouseLeave={handleMenuItemMouseLeave}
            onMouseDown={handleMenuItemMouseDown}
            onMouseUp={handleMenuItemMouseUp}
          >
            <X size={13} />
            <span>关闭其他</span>
          </button>

          {/* 关闭全部 */}
          <button
            type="button"
            style={getMenuItemStyle(false)}
            onClick={() => {
              setMenuPos(null);
              requestCloseAll();
            }}
            onMouseEnter={handleMenuItemMouseEnter}
            onMouseLeave={handleMenuItemMouseLeave}
            onMouseDown={handleMenuItemMouseDown}
            onMouseUp={handleMenuItemMouseUp}
          >
            <Trash2 size={13} />
            <span>关闭全部</span>
          </button>

          {/* 桌面所有标签均通过统一迁移入口打开独立窗口。 */}
          {!IS_WEB && !IS_NATIVE_MOBILE && (
            <>
              <div style={{ height: 1, background: 'var(--editor-border)', margin: '4px 0' }} />

              {/* 在独立新窗口中打开 */}
              <button
                type="button"
                style={getMenuItemStyle(false)}
                onClick={() => {
                  setMenuPos(null);
                  moveToNewWindow(tab.key);
                }}
                onMouseEnter={handleMenuItemMouseEnter}
                onMouseLeave={handleMenuItemMouseLeave}
                onMouseDown={handleMenuItemMouseDown}
                onMouseUp={handleMenuItemMouseUp}
              >
                <ExternalLink size={13} />
                <span>在独立新窗口中打开</span>
              </button>
            </>
          )}

          {tab.path && (
            <>
              {/* 加入收藏夹 / 编辑收藏 */}
              <button
                type="button"
                style={getMenuItemStyle(false)}
                onClick={() => {
                  setMenuPos(null);
                  useFavoritesStore.getState().openAddModal({
                    key: tab.key,
                    displayName: tab.displayName,
                    path: tab.path ?? undefined,
                  });
                }}
                onMouseEnter={handleMenuItemMouseEnter}
                onMouseLeave={handleMenuItemMouseLeave}
                onMouseDown={handleMenuItemMouseDown}
                onMouseUp={handleMenuItemMouseUp}
              >
                <Star
                  size={13}
                  color="#f97316"
                  style={{ fill: isFavorited ? '#f97316' : 'none' }}
                />
                <span>{isFavorited ? '编辑收藏' : '加入收藏夹'}</span>
              </button>

              {/* 查看历史记录（图片与只读查看格式不记录） */}
              {tab.kind !== 'image' && tab.kind !== 'preview' && tab.kind !== 'unsupported' && (
                <button
                  type="button"
                  style={getMenuItemStyle(false)}
                  onClick={() => {
                    setMenuPos(null);
                    openVersionHistory(tab.key);
                  }}
                  onMouseEnter={handleMenuItemMouseEnter}
                  onMouseLeave={handleMenuItemMouseLeave}
                  onMouseDown={handleMenuItemMouseDown}
                  onMouseUp={handleMenuItemMouseUp}
                >
                  <History size={13} />
                  <span>历史记录</span>
                </button>
              )}

              {/* 复制文件名 */}
              <button
                type="button"
                style={getMenuItemStyle(false)}
                onClick={() => {
                  setMenuPos(null);
                  navigator.clipboard.writeText(tab.displayName);
                }}
                onMouseEnter={handleMenuItemMouseEnter}
                onMouseLeave={handleMenuItemMouseLeave}
                onMouseDown={handleMenuItemMouseDown}
                onMouseUp={handleMenuItemMouseUp}
              >
                <Copy size={13} />
                <span>复制文件名</span>
              </button>

              {/* 复制文件完整路径 */}
              <button
                type="button"
                style={getMenuItemStyle(false)}
                onClick={() => {
                  setMenuPos(null);
                  if (tab.path) navigator.clipboard.writeText(tab.path);
                }}
                onMouseEnter={handleMenuItemMouseEnter}
                onMouseLeave={handleMenuItemMouseLeave}
                onMouseDown={handleMenuItemMouseDown}
                onMouseUp={handleMenuItemMouseUp}
              >
                <Copy size={13} />
                <span>复制文件完整路径</span>
              </button>

              {/* 在文件管理器中定位 */}
              <button
                type="button"
                style={getMenuItemStyle(false)}
                onClick={() => {
                  setMenuPos(null);
                  if (tab.path) ipc.revealInExplorer(tab.path);
                }}
                onMouseEnter={handleMenuItemMouseEnter}
                onMouseLeave={handleMenuItemMouseLeave}
                onMouseDown={handleMenuItemMouseDown}
                onMouseUp={handleMenuItemMouseUp}
              >
                <FolderOpen size={13} />
                <span>在文件管理器中定位</span>
              </button>
            </>
          )}
        </div>,
        document.body,
      )}
    </>
  );
}

// 菜单项里的扩展名徽标保持中性灰、快捷键徽标使用浅主题色并靠右对齐；名称右侧多留 8px，加上 gap 后与徽标至少隔开 16px
const MENU_BADGE_LABEL_STYLE: React.CSSProperties = { marginRight: 8 };
const MENU_BADGE_STYLE: React.CSSProperties = { marginLeft: 'auto' };

// 菜单项基础样式生成函数（支持禁用态）
function getMenuItemStyle(disabled = false): React.CSSProperties {
  return {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    width: '100%',
    padding: '6px 10px',
    background: 'transparent',
    border: 'none',
    borderRadius: 4,
    textAlign: 'left',
    // 菜单项始终单行：靠近窗口右缘时菜单宽度受限也不折行，越界部分由视口收回逻辑平移
    whiteSpace: 'nowrap',
    cursor: disabled ? 'not-allowed' : 'pointer',
    fontFamily: 'var(--ui-font-family, inherit)',
    fontSize: 'calc(var(--ui-font-size, 13px) - 1px)',
    color: disabled ? 'var(--editor-text-muted)' : 'var(--editor-text)',
    opacity: disabled ? 0.45 : 1,
    transition: 'all var(--transition-fast)',
  };
}

// 菜单项鼠标悬停高亮
function handleMenuItemMouseEnter(e: React.MouseEvent<HTMLButtonElement>) {
  if (!e.currentTarget.disabled) {
    e.currentTarget.style.background = 'var(--toolbar-hover)';
  }
}

// 菜单项鼠标移出还原
function handleMenuItemMouseLeave(e: React.MouseEvent<HTMLButtonElement>) {
  e.currentTarget.style.background = 'transparent';
  e.currentTarget.style.transform = 'scale(1)';
}

// 菜单项鼠标按下按压反馈
function handleMenuItemMouseDown(e: React.MouseEvent<HTMLButtonElement>) {
  if (!e.currentTarget.disabled) {
    e.currentTarget.style.background = 'var(--toolbar-active)';
    e.currentTarget.style.transform = 'scale(0.98)';
  }
}

// 菜单项鼠标松开还原
function handleMenuItemMouseUp(e: React.MouseEvent<HTMLButtonElement>) {
  if (!e.currentTarget.disabled) {
    e.currentTarget.style.background = 'var(--toolbar-hover)';
    e.currentTarget.style.transform = 'scale(1)';
  }
}

// 「+」菜单各新建格式对应的动作
const CREATE_FORMAT_ACTIONS: Record<CreateFormatId, () => void> = {
  markdown: newMarkdown,
  text: newText,
  bitable: newBitable,
  board: newBoard,
  mindmap: newMindmap,
  textdiff: newTextDiff,
  drawio: newDrawio,
  infographic: newInfographic,
  mermaid: newMermaid,
  plantuml: newPlantUml,
  json: newJson,
  sql: newSql,
};

// ── 自绘横向滚动条 ──

// 滚动条轨道距 Tab 栏左右两端的内缩（与滚动容器 padding 对齐）
const TAB_SCROLLBAR_INSET = 4;
// 标题栏主行下方的留白高度（由 TitleBar 渲染为可拖动空白条）：与 Tab 下方 4px 空隙合计 8px，横向滚动条居中显示在其中。
// 与顶部拖动条呼应，仅桌面端提供；网页端无顶部拖动条，Tab 上下空隙本就对称
export const TITLEBAR_BOTTOM_GAP = IS_WEB ? 0 : 4;
// Tab（含边框 28px）在 36px 主行内垂直居中，下方到主行底边的空隙
const TAB_BOTTOM_SPACE = 4;
// 滚动条命中区向下越过标题栏底边的距离，便于抓取
const TAB_SCROLLBAR_HIT_OVERFLOW = 2;
// 滑块最小宽度，标签很多时仍能稳定命中拖动
const TAB_SCROLLBAR_MIN_THUMB = 24;

// ── 激活标签外翻造型 ──

// 标题栏主行高度（与 TitleBar 主行一致），标签在其中垂直居中
const TAB_ROW_HEIGHT = 36;
// 激活标签越过主行底边继续向下延伸：盖住下方留白与标题栏 1px 底边框，与编辑区连成一体
const ACTIVE_TAB_EXTEND = TITLEBAR_BOTTOM_GAP + 1;
// 激活标签底部外翻圆弧半径（与 globals.css 中 .nb-window-tab.is-active 伪元素尺寸一致）
const ACTIVE_TAB_FOOT = 8;
// 标签左右外边距
const TAB_MARGIN_X = 2;

/** 标签高度（含边框）：极窄模式更矮 */
function getTabHeight(compact: boolean): number {
  return compact ? 26 : 28;
}

/** 标签顶边到主行顶边的空隙（同时也是原本到主行底边的空隙） */
function getTabTopSpace(compact: boolean): number {
  return (TAB_ROW_HEIGHT - getTabHeight(compact)) / 2;
}

type TabScrollbarState = {
  visible: boolean;
  thumbLeft: number;
  thumbWidth: number;
};

type TabScrollbarDragState = {
  pointerId: number;
  originX: number;
  originScrollLeft: number;
  maxScrollLeft: number;
  maxThumbTravel: number;
};

const HIDDEN_TAB_SCROLLBAR: TabScrollbarState = { visible: false, thumbLeft: 0, thumbWidth: 0 };

// ── TabBar ──

export function TabBar() {
  const { tabs, activeKey, activateTab, requestCloseTab, reorderTabs } = useWindowStore();
  // 极窄模式隐藏保存与回到主界面按钮（Ctrl+S 与状态栏仍可保存），只保留新建
  const compactMode = useLayoutStore((s) => s.compactMode);
  const showHomeButton = useTitleBarButtons().home;
  const scrollRef = useRef<HTMLDivElement>(null);
  const nativeDraggedKey = useNativeDraggedTabKey();
  const arrivingKey = useArrivingTabKey();
  // 窗口内沿用原有排序反馈；越出标签栏后只交接一次系统拖放。
  const nativeDragStartedRef = useRef(false);
  // 自绘滚动条：几何状态、悬停/拖动态与拖动起点
  const [scrollbar, setScrollbar] = useState<TabScrollbarState>(HIDDEN_TAB_SCROLLBAR);
  const [scrollbarHovered, setScrollbarHovered] = useState(false);
  const [scrollbarDragging, setScrollbarDragging] = useState(false);
  const scrollbarDragRef = useRef<TabScrollbarDragState | null>(null);
  // 保存弹出菜单状态及引用
  const [saveMenuPos, setSaveMenuPos] = useState<{ x: number; y: number } | null>(null);
  const saveMenuRef = useRef<HTMLDivElement>(null);
  const saveBtnRef = useRef<HTMLButtonElement>(null);

  const [newMenuPos, setNewMenuPos] = useState<{ x: number; y: number } | null>(null);
  // 设置了同步文件夹时「+」菜单显示「打开同步文件夹」
  const syncRoot = useSyncStore((s) => s.config?.sync.rootDir?.trim() || null);
  // 新建格式布局：与主页共用设置，决定直接展示与收进「更多」的格式及顺序
  const createFormats = useCreateFormats();
  const [showMoreSubMenu, setShowMoreSubMenu] = useState(false);
  const [flipSubMenuLeft, setFlipSubMenuLeft] = useState(false);
  const subMenuTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const moreItemRef = useRef<HTMLDivElement>(null);
  // 新建菜单及其子菜单在窄窗口里可能越出底部或两侧，展开后平移回窗口内
  const newMenuClamp = useViewportClamp<HTMLDivElement>(Boolean(newMenuPos), newMenuPos);
  const newMenuRef = newMenuClamp.ref;
  const moreSubMenuClamp = useViewportClamp<HTMLDivElement>(showMoreSubMenu, flipSubMenuLeft);
  // 新建按钮引用，用于菜单点击外部区域判断
  const newBtnRef = useRef<HTMLButtonElement>(null);

  const handleOpenSubMenu = () => {
    if (subMenuTimerRef.current) {
      clearTimeout(subMenuTimerRef.current);
      subMenuTimerRef.current = null;
    }
    if (moreItemRef.current) {
      const rect = moreItemRef.current.getBoundingClientRect();
      const spaceRight = window.innerWidth - rect.right;
      // 若右侧剩余空间小于 185px，自动向左展开
      setFlipSubMenuLeft(spaceRight < 185);
    }
    setShowMoreSubMenu(true);
  };

  const handleCloseSubMenuDelayed = () => {
    if (subMenuTimerRef.current) clearTimeout(subMenuTimerRef.current);
    subMenuTimerRef.current = setTimeout(() => {
      setShowMoreSubMenu(false);
    }, 180);
  };

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );

  // 新建菜单与保存菜单打开时的外部点击关闭监听与全局活跃菜单状态同步
  useEffect(() => {
    if (!newMenuPos && !saveMenuPos) return;
    // 增加全局活跃菜单计数，通知标题栏拖拽空白区临时解除 drag-region
    useLayoutStore.getState().incrementActiveMenu();

    const handleDown = (e: MouseEvent) => {
      const target = e.target as Node;
      // 点击菜单及加号按钮外部时关闭新建菜单
      if (
        newMenuPos &&
        newMenuRef.current &&
        !newMenuRef.current.contains(target) &&
        !newBtnRef.current?.contains(target)
      ) {
        setNewMenuPos(null);
        setShowMoreSubMenu(false);
      }
      // 点击菜单及保存按钮外部时关闭保存菜单
      if (
        saveMenuPos &&
        saveMenuRef.current &&
        !saveMenuRef.current.contains(target) &&
        !saveBtnRef.current?.contains(target)
      ) {
        setSaveMenuPos(null);
      }
    };

    // 收到标题栏通知时主动关闭新建与保存菜单
    const handleCloseEvent = () => {
      setNewMenuPos(null);
      setSaveMenuPos(null);
      setShowMoreSubMenu(false);
    };

    document.addEventListener('mousedown', handleDown);
    on('close-titlebar-menus', handleCloseEvent);

    return () => {
      // 菜单关闭后减少全局活跃菜单计数
      useLayoutStore.getState().decrementActiveMenu();
      document.removeEventListener('mousedown', handleDown);
      off('close-titlebar-menus', handleCloseEvent);
    };
  }, [newMenuPos, saveMenuPos]);

  const handleDragEnd = (e: DragEndEvent) => {
    if (nativeDragStartedRef.current) return;
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const fromIndex = tabs.findIndex((t) => t.key === active.id);
    const toIndex = tabs.findIndex((t) => t.key === over.id);
    if (fromIndex < 0 || toIndex < 0) return;
    reorderTabs(fromIndex, toIndex);
  };

  /** 越界时接管桌面鼠标手势；网页、移动端与触摸拖动维持原有排序。 */
  const handleDragMove = (event: DragMoveEvent) => {
    if (IS_WEB || IS_NATIVE_MOBILE || nativeDragStartedRef.current) return;
    const pointer = event.activatorEvent as PointerEvent;
    if (pointer.pointerType !== 'mouse') return;
    const bar = scrollRef.current?.getBoundingClientRect();
    if (!bar) return;
    const x = pointer.clientX + event.delta.x;
    const y = pointer.clientY + event.delta.y;
    // 8px 容差避免正常水平排序中的细微抖动意外拆窗。
    if (y >= bar.top - 8 && y <= bar.bottom + 8 && x >= -8 && x <= window.innerWidth + 8) return;
    nativeDragStartedRef.current = true;
    void dragTab(String(event.active.id)).finally(() => { nativeDragStartedRef.current = false; });
    // 原生拖放接管后结束 DOM 排序传感器，避免松手时重复排序或残留拖动外观。
    document.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: pointer.pointerId }));
  };

  // 滚轮横滚
  const handleWheel = (e: React.WheelEvent) => {
    if (scrollRef.current) {
      scrollRef.current.scrollLeft += e.deltaY;
    }
  };

  // 按滚动容器的可视比例重算滑块宽度与位置；内容未溢出时隐藏滚动条
  const updateScrollbar = useCallback(() => {
    const el = scrollRef.current;
    const maxScrollLeft = el ? Math.max(0, el.scrollWidth - el.clientWidth) : 0;
    if (!el || maxScrollLeft <= 1) {
      setScrollbar((cur) => (cur.visible ? HIDDEN_TAB_SCROLLBAR : cur));
      return;
    }
    const trackWidth = Math.max(1, el.clientWidth - TAB_SCROLLBAR_INSET * 2);
    const thumbWidth = Math.min(
      trackWidth,
      Math.max(TAB_SCROLLBAR_MIN_THUMB, Math.round((trackWidth * el.clientWidth) / el.scrollWidth)),
    );
    const maxThumbTravel = Math.max(1, trackWidth - thumbWidth);
    const thumbLeft = Math.round((el.scrollLeft / maxScrollLeft) * maxThumbTravel);
    setScrollbar((cur) => (
      cur.visible && cur.thumbLeft === thumbLeft && cur.thumbWidth === thumbWidth
        ? cur
        : { visible: true, thumbLeft, thumbWidth }
    ));
  }, []);

  // 标签增删、改名及切换激活（字重变化）都可能改变溢出量。
  useLayoutEffect(() => {
    updateScrollbar();
  }, [tabs, activeKey, updateScrollbar]);

  // 仅标签顺序或激活项变化时重新定位，避免脏状态等更新打断用户手动横向浏览。
  const tabOrder = JSON.stringify(tabs.map((tab) => tab.key));
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    /** 布局完成后以最小横向位移展示激活标签，不改变编辑器焦点或页面纵向位置。 */
    const syncViewport = () => {
      // 逐项比较路径键，兼容文件名中的引号、反斜杠等 CSS 选择器特殊字符。
      const activeTab = Array.from(el.querySelectorAll<HTMLElement>('[data-tab-key]'))
        .find((tab) => tab.dataset.tabKey === activeKey);
      // 隐藏容器尚无可视宽度，等待尺寸观察回调后再计算，避免写入错误的滚动位置。
      if (activeTab && el.clientWidth > 0) {
        const viewportLeft = el.getBoundingClientRect().left + el.clientLeft;
        const viewportRight = viewportLeft + el.clientWidth;
        const tabRect = activeTab.getBoundingClientRect();
        // 极窄窗口装不下单个标签时优先展示文件名起点；其余情况只修正被裁切的一侧。
        const delta = tabRect.width > el.clientWidth || tabRect.left < viewportLeft
          ? tabRect.left - viewportLeft
          : Math.max(0, tabRect.right - viewportRight);
        if (delta !== 0) {
          const maxScrollLeft = Math.max(0, el.scrollWidth - el.clientWidth);
          el.scrollLeft = Math.min(maxScrollLeft, Math.max(0, el.scrollLeft + delta));
        }
      }
      // 自动定位后立即同步自绘滑块，不依赖各端 scroll 事件的派发时机。
      updateScrollbar();
    };

    syncViewport();
    // 桌面缩放、分屏与触屏设备横竖屏切换后，重新按容器实际宽度定位。
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', syncViewport);
      return () => window.removeEventListener('resize', syncViewport);
    }
    const observer = new ResizeObserver(syncViewport);
    observer.observe(el);
    return () => observer.disconnect();
  }, [activeKey, tabOrder, updateScrollbar]);

  // 滚动条隐藏时 pointerleave 不会触发，需手动复位悬停态，避免下次出现时仍是高亮
  useEffect(() => {
    if (!scrollbar.visible) setScrollbarHovered(false);
  }, [scrollbar.visible]);

  // 按下轨道：先把滑块中心移到指针处，再进入拖动，细滑块也无需精确命中
  const startScrollbarDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = scrollRef.current;
    if (e.button !== 0 || !el || !scrollbar.visible) return;
    e.preventDefault();
    const maxScrollLeft = Math.max(0, el.scrollWidth - el.clientWidth);
    const maxThumbTravel = Math.max(1, e.currentTarget.clientWidth - scrollbar.thumbWidth);
    const trackRect = e.currentTarget.getBoundingClientRect();
    const nextThumbLeft = Math.min(
      maxThumbTravel,
      Math.max(0, e.clientX - trackRect.left - scrollbar.thumbWidth / 2),
    );
    el.scrollLeft = (nextThumbLeft / maxThumbTravel) * maxScrollLeft;
    scrollbarDragRef.current = {
      pointerId: e.pointerId,
      originX: e.clientX,
      originScrollLeft: el.scrollLeft,
      maxScrollLeft,
      maxThumbTravel,
    };
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setScrollbarDragging(true);
    updateScrollbar();
  };

  // 拖动中：指针位移按「滑块可移动距离 → 可滚动距离」比例换算
  const moveScrollbarDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = scrollbarDragRef.current;
    const el = scrollRef.current;
    if (!drag || drag.pointerId !== e.pointerId || !el) return;
    const delta = ((e.clientX - drag.originX) / drag.maxThumbTravel) * drag.maxScrollLeft;
    el.scrollLeft = Math.min(drag.maxScrollLeft, Math.max(0, drag.originScrollLeft + delta));
    updateScrollbar();
  };

  const finishScrollbarDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = scrollbarDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    scrollbarDragRef.current = null;
    setScrollbarDragging(false);
  };

  // 滑块配色跟随主题：静止时取次要文字色的淡化版，悬停/拖动时切到主题强调色
  const scrollbarActive = scrollbarHovered || scrollbarDragging;
  const scrollbarThumbColor = scrollbarDragging
    ? 'color-mix(in srgb, var(--accent-strong) 85%, transparent)'
    : scrollbarHovered
      ? 'color-mix(in srgb, var(--accent-strong) 60%, transparent)'
      : 'color-mix(in srgb, var(--editor-text-secondary) 30%, transparent)';

  // Tab 栏横向滚动容器（隐藏原生滚动条，改用下方自绘细滑块）
  // 容器向下延伸到标题栏底边，激活标签才能伸出主行、与编辑区相连；普通标签靠顶部内边距停在原位
  const containerStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'flex-start',
    height: `calc(100% + ${ACTIVE_TAB_EXTEND}px)`,
    overflowX: 'auto',
    overflowY: 'hidden',
    scrollbarWidth: 'none',
    flex: '0 1 auto',
    minWidth: 0,
    // 左右内边距只给激活标签的外翻圆弧留位（扣除标签自身外边距），避免首尾标签激活时圆弧被裁切
    padding: `${getTabTopSpace(compactMode)}px ${ACTIVE_TAB_FOOT - TAB_MARGIN_X}px 0`,
    boxSizing: 'border-box',
    // 盖住标题栏下方留白与底边框；自绘滚动条在 DOM 中位于其后，同层级下仍显示在最上层
    position: 'relative',
    zIndex: 1,
  };

  // 渲染单个新建格式菜单项（首层与二级菜单同样式）
  const renderCreateMenuItem = (id: CreateFormatId) => {
    const meta = getCreateFormat(id);
    const Icon = meta.menuIcon ?? meta.icon;
    return (
      <button
        key={id}
        type="button"
        style={getMenuItemStyle(false)}
        onClick={() => {
          setNewMenuPos(null);
          setShowMoreSubMenu(false);
          CREATE_FORMAT_ACTIONS[id]();
        }}
        onMouseEnter={handleMenuItemMouseEnter}
        onMouseLeave={handleMenuItemMouseLeave}
        onMouseDown={handleMenuItemMouseDown}
        onMouseUp={handleMenuItemMouseUp}
      >
        <Icon size={13} color={meta.color} />
        <span style={meta.ext ? MENU_BADGE_LABEL_STYLE : undefined}>{meta.name}</span>
        {/* 扩展名以中性色行内代码徽标靠右展示，与主页卡片一致 */}
        {meta.ext && <CodeBadge style={MENU_BADGE_STYLE}>{meta.ext}</CodeBadge>}
      </button>
    );
  };

  // 新建标签页按钮样式
  const newBtnStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 24,
    height: 24,
    borderRadius: 6,
    border: '1px solid transparent',
    background: 'transparent',
    color: 'var(--editor-text-secondary)',
    cursor: 'pointer',
    flexShrink: 0,
    // 相邻按钮间缝隙 6px
    margin: '0 3px',
    transition: 'background var(--transition-fast), border-color var(--transition-fast), color var(--transition-fast)',
  };

  // 点击激活或重复点击 Tab：激活并平滑定位资源管理器至该文件
  const handleActivateTab = (tabKey: string) => {
    const isCurrentActive = useWindowStore.getState().activeKey === tabKey;
    activateTab(tabKey);
    // 每次点击标签都检查运行期间的外部删除；缺失时由全局处置框接管。
    checkOpenDocumentStillExists(tabKey, true).catch(() => {});
    if (isCurrentActive && !tabKey.startsWith('untitled:')) {
      const doc = useDocumentStore.getState().documents.get(tabKey);
      if (doc?.key) {
        useExplorerStore.getState().setRevealed(doc.key, true);
      }
    }
  };

  return (
    // 极窄模式按钮更少，不再预留常规模式的右侧宽度，标签栏随拖拽区按需收缩
    <div style={{ display: 'flex', alignItems: 'center', height: '100%', minWidth: 0, flex: '0 1 auto', maxWidth: compactMode ? undefined : 'calc(100vw - 210px)' }}>
      {!IS_WEB && !IS_NATIVE_MOBILE && <TabDropOverlay />}
      {/* 滚动外壳：不随内容滚动，为自绘滚动条提供定位基准 */}
      <div style={{ position: 'relative', display: 'flex', height: '100%', minWidth: 0, flex: '0 1 auto' }}>
        <div
          ref={scrollRef}
          className="scrollbar-none"
          style={containerStyle}
          onWheel={handleWheel}
          onScroll={updateScrollbar}
          role="tablist"
        >
          <DndContext sensors={sensors} onDragStart={() => { nativeDragStartedRef.current = false; }}
            onDragMove={handleDragMove} onDragEnd={handleDragEnd}>
            <SortableContext
              items={tabs.map((t) => t.key)}
              strategy={horizontalListSortingStrategy}
            >
              {tabs.map((tab) => (
                <TabItem
                  key={tab.key}
                  tab={tab}
                  isActive={tab.key === activeKey}
                  nativeDragging={tab.key === nativeDraggedKey}
                  arriving={tab.key === arrivingKey}
                  onActivate={() => handleActivateTab(tab.key)}
                  onClose={() => requestCloseTab(tab.key)}
                />
              ))}
            </SortableContext>
          </DndContext>
        </div>

        {/* 自绘横向滚动条：只占用 Tab 下方与标题栏底边之间的空隙（含主行下方留白条），不挤占 Tab 及其激活指示线 */}
        {scrollbar.visible && (
          <div
            aria-hidden="true"
            style={{
              position: 'absolute',
              left: TAB_SCROLLBAR_INSET,
              right: TAB_SCROLLBAR_INSET,
              // 命中区从 Tab 底边起，向下越过标题栏底边 2px 以便抓取；底部内边距抵消越界部分，可见滑块仍居中于空隙内
              bottom: -(TITLEBAR_BOTTOM_GAP + TAB_SCROLLBAR_HIT_OVERFLOW),
              height: TAB_BOTTOM_SPACE + TITLEBAR_BOTTOM_GAP + TAB_SCROLLBAR_HIT_OVERFLOW,
              paddingBottom: TAB_SCROLLBAR_HIT_OVERFLOW,
              display: 'flex',
              alignItems: 'center',
              cursor: 'pointer',
              zIndex: 1,
              touchAction: 'none',
            }}
            onPointerEnter={() => setScrollbarHovered(true)}
            onPointerLeave={() => setScrollbarHovered(false)}
            onPointerDown={startScrollbarDrag}
            onPointerMove={moveScrollbarDrag}
            onPointerUp={finishScrollbarDrag}
            onPointerCancel={finishScrollbarDrag}
          >
            <div
              style={{
                width: scrollbar.thumbWidth,
                height: scrollbarActive ? 3 : 2,
                borderRadius: 999,
                background: scrollbarThumbColor,
                transform: `translateX(${scrollbar.thumbLeft}px)`,
                transition: 'height 120ms ease, background-color 120ms ease',
                willChange: 'transform',
              }}
            />
          </div>
        )}
      </div>

      {!compactMode && (<>
      {/* 保存与另存为快捷按钮 */}
      <Tooltip content="保存与另存为" side="bottom" sideOffset={6} disabled={Boolean(saveMenuPos)}>
        <button
          ref={saveBtnRef}
          type="button"
          style={newBtnStyle}
          onClick={(e) => {
            e.stopPropagation();
            setNewMenuPos(null);
            setShowMoreSubMenu(false);
            // 单击保存按钮切换弹出/关闭菜单
            if (saveMenuPos) {
              setSaveMenuPos(null);
            } else {
              const rect = e.currentTarget.getBoundingClientRect();
              const menuWidth = 160;
              const x = Math.min(rect.left, window.innerWidth - menuWidth - 8);
              setSaveMenuPos({ x, y: rect.bottom + 4 });
            }
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setNewMenuPos(null);
            setShowMoreSubMenu(false);
            // 右键保存按钮弹出菜单
            setSaveMenuPos({ x: e.clientX, y: e.clientY });
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.background = 'var(--toolbar-hover)';
            e.currentTarget.style.borderColor = 'var(--tab-border)';
            e.currentTarget.style.color = 'var(--editor-accent)';
            e.currentTarget.style.transform = 'scale(1.08)';
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.background = 'transparent';
            e.currentTarget.style.borderColor = 'transparent';
            e.currentTarget.style.color = 'var(--editor-text-secondary)';
            e.currentTarget.style.transform = 'scale(1)';
          }}
          onMouseDown={(e) => {
            e.currentTarget.style.background = 'var(--toolbar-active)';
            e.currentTarget.style.transform = 'scale(0.92)';
          }}
          onMouseUp={(e) => {
            e.currentTarget.style.background = 'var(--toolbar-hover)';
            e.currentTarget.style.transform = 'scale(1.08)';
          }}
          aria-label="保存与另存为"
        >
          <Save size={15} />
        </button>
      </Tooltip>

      {/* 回到主界面 Home 按钮（可在设置「全局 → 标题栏按钮」中隐藏） */}
      {showHomeButton && <Tooltip content="回到主界面" side="bottom" sideOffset={6}>
        <button
          type="button"
          style={newBtnStyle}
          onClick={() => {
            setSaveMenuPos(null);
            setNewMenuPos(null);
            setShowMoreSubMenu(false);
            // 切换回到主界面 (将 activeKey 置为 null，保留已打开 tabs)
            useWindowStore.setState({ activeKey: null });
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.background = 'var(--toolbar-hover)';
            e.currentTarget.style.borderColor = 'var(--tab-border)';
            e.currentTarget.style.color = 'var(--editor-accent)';
            e.currentTarget.style.transform = 'scale(1.08)';
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.background = 'transparent';
            e.currentTarget.style.borderColor = 'transparent';
            e.currentTarget.style.color = 'var(--editor-text-secondary)';
            e.currentTarget.style.transform = 'scale(1)';
          }}
          onMouseDown={(e) => {
            e.currentTarget.style.background = 'var(--toolbar-active)';
            e.currentTarget.style.transform = 'scale(0.92)';
          }}
          onMouseUp={(e) => {
            e.currentTarget.style.background = 'var(--toolbar-hover)';
            e.currentTarget.style.transform = 'scale(1.08)';
          }}
          aria-label="回到主界面"
        >
          <Home size={15} />
        </button>
      </Tooltip>}

      </>)}

      {/* 新建标签按钮（+） */}
      <Tooltip content="新建或打开" side="bottom" sideOffset={6} disabled={Boolean(newMenuPos)}>
        <button
          ref={newBtnRef}
          type="button"
          style={newBtnStyle}
          onClick={(e) => {
            e.stopPropagation();
            setSaveMenuPos(null);
            // 单击加号按钮切换弹出/关闭菜单
            if (newMenuPos) {
              setNewMenuPos(null);
            } else {
              const rect = e.currentTarget.getBoundingClientRect();
              const menuWidth = 180;
              const x = Math.min(rect.left, window.innerWidth - menuWidth - 8);
              setNewMenuPos({ x, y: rect.bottom + 4 });
            }
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setSaveMenuPos(null);
            // 右键加号按钮弹出菜单
            setNewMenuPos({ x: e.clientX, y: e.clientY });
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.background = 'var(--toolbar-hover)';
            e.currentTarget.style.borderColor = 'var(--tab-border)';
            e.currentTarget.style.color = 'var(--editor-text)';
            e.currentTarget.style.transform = 'scale(1.08)';
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.background = 'transparent';
            e.currentTarget.style.borderColor = 'transparent';
            e.currentTarget.style.color = 'var(--editor-text-secondary)';
            e.currentTarget.style.transform = 'scale(1)';
          }}
          onMouseDown={(e) => {
            e.currentTarget.style.background = 'var(--toolbar-active)';
            e.currentTarget.style.transform = 'scale(0.92)';
          }}
          onMouseUp={(e) => {
            e.currentTarget.style.background = 'var(--toolbar-hover)';
            e.currentTarget.style.transform = 'scale(1.08)';
          }}
          aria-label="新建或打开"
        >
          <Plus size={16} />
        </button>
      </Tooltip>

      {/* 新建弹出菜单 */}
      {newMenuPos && (
        <div
          ref={newMenuRef}
          style={{
            position: 'fixed',
            top: newMenuPos.y,
            left: newMenuPos.x,
            zIndex: 9999,
            background: 'var(--editor-surface)',
            border: '1px solid var(--editor-border)',
            borderRadius: 'var(--radius-sm)',
            boxShadow: 'var(--shadow-md)',
            padding: '4px',
            minWidth: 175,
            ...newMenuClamp.style,
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {/* 直接展示的新建格式（顺序与主页共用设置「全局 → 新建入口」） */}
          {createFormats.primary.map(renderCreateMenuItem)}

          {createFormats.primary.length > 0 && createFormats.more.length > 0 && (
            <div style={{ height: 1, background: 'var(--editor-border)', margin: '4px 0' }} />
          )}

          {/* 更多格式新建（带二级菜单，防抖无缝悬停与自适应向左展开；没有收进更多的格式时不渲染） */}
          {createFormats.more.length > 0 && (
          <div
            ref={moreItemRef}
            style={{ position: 'relative' }}
            onMouseEnter={handleOpenSubMenu}
            onMouseLeave={handleCloseSubMenuDelayed}
          >
            <button
              type="button"
              style={{
                ...getMenuItemStyle(false),
                justifyContent: 'space-between',
              }}
              onClick={() => setShowMoreSubMenu((prev) => !prev)}
              onMouseEnter={handleMenuItemMouseEnter}
              onMouseLeave={handleMenuItemMouseLeave}
              onMouseDown={handleMenuItemMouseDown}
              onMouseUp={handleMenuItemMouseUp}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <FileCode size={13} color="var(--editor-accent)" />
                <span>更多新建格式</span>
              </div>
              <ChevronRight size={13} color="var(--editor-text-muted)" />
            </button>

            {/* 二级菜单 */}
            {showMoreSubMenu && (
              <div
                ref={moreSubMenuClamp.ref}
                onMouseEnter={handleOpenSubMenu}
                onMouseLeave={handleCloseSubMenuDelayed}
                style={{
                  ...moreSubMenuClamp.style,
                  position: 'absolute',
                  top: -4,
                  ...(flipSubMenuLeft
                    ? { right: 'calc(100% - 2px)', left: 'auto' }
                    : { left: 'calc(100% - 2px)', right: 'auto' }),
                  zIndex: 10000,
                  background: 'var(--editor-surface)',
                  border: '1px solid var(--editor-border)',
                  borderRadius: 'var(--radius-sm)',
                  boxShadow: 'var(--shadow-md)',
                  padding: '4px',
                  minWidth: 175,
                }}
              >
                {createFormats.more.map(renderCreateMenuItem)}
              </div>
            )}
          </div>
          )}

          <div style={{ height: 1, background: 'var(--editor-border)', margin: '4px 0' }} />

          {/* 打开文件 */}
          <button
            type="button"
            style={getMenuItemStyle(false)}
            onClick={() => {
              setNewMenuPos(null);
              setShowMoreSubMenu(false);
              openFileDialog();
            }}
            onMouseEnter={handleMenuItemMouseEnter}
            onMouseLeave={handleMenuItemMouseLeave}
            onMouseDown={handleMenuItemMouseDown}
            onMouseUp={handleMenuItemMouseUp}
          >
            <File size={13} color="#3b82f6" />
            <span style={MENU_BADGE_LABEL_STYLE}>打开文件</span>
            <CodeBadge tone="accent" style={MENU_BADGE_STYLE}>{formatShortcut('Ctrl+O')}</CodeBadge>
          </button>

          {/* 打开文件夹 */}
          <button
            type="button"
            style={getMenuItemStyle(false)}
            onClick={() => {
              setNewMenuPos(null);
              setShowMoreSubMenu(false);
              openFolderDialog();
            }}
            onMouseEnter={handleMenuItemMouseEnter}
            onMouseLeave={handleMenuItemMouseLeave}
            onMouseDown={handleMenuItemMouseDown}
            onMouseUp={handleMenuItemMouseUp}
          >
            <FolderOpen size={13} color="#eab308" />
            <span style={MENU_BADGE_LABEL_STYLE}>打开文件夹</span>
            <CodeBadge tone="accent" style={MENU_BADGE_STYLE}>{formatShortcut('Ctrl+Shift+O')}</CodeBadge>
          </button>

          {/* 收藏夹：打开收藏夹管理弹窗 */}
          <button
            type="button"
            style={getMenuItemStyle(false)}
            onClick={() => {
              setNewMenuPos(null);
              setShowMoreSubMenu(false);
              useFavoritesStore.getState().openFavoritesModal();
            }}
            onMouseEnter={handleMenuItemMouseEnter}
            onMouseLeave={handleMenuItemMouseLeave}
            onMouseDown={handleMenuItemMouseDown}
            onMouseUp={handleMenuItemMouseUp}
          >
            <Star size={13} color="#f97316" fill="#f97316" />
            <span>打开收藏夹</span>
          </button>

          {/* 打开暂存区：紧随打开文件夹，载入设置中固定的暂存目录。 */}
          <button
            type="button"
            style={getMenuItemStyle(false)}
            onClick={() => {
              setNewMenuPos(null);
              setShowMoreSubMenu(false);
              openStagingArea();
            }}
            onMouseEnter={handleMenuItemMouseEnter}
            onMouseLeave={handleMenuItemMouseLeave}
            onMouseDown={handleMenuItemMouseDown}
            onMouseUp={handleMenuItemMouseUp}
          >
            <Archive size={13} color="#8b5cf6" />
            <span>打开暂存区</span>
          </button>

          {/* 打开同步文件夹：仅在设置了多端同步文件夹时显示 */}
          {syncRoot && (
            <button
              type="button"
              style={getMenuItemStyle(false)}
              onClick={() => {
                setNewMenuPos(null);
                setShowMoreSubMenu(false);
                void openSyncFolder();
              }}
              onMouseEnter={handleMenuItemMouseEnter}
              onMouseLeave={handleMenuItemMouseLeave}
              onMouseDown={handleMenuItemMouseDown}
              onMouseUp={handleMenuItemMouseUp}
            >
              <FolderSync size={13} color="#0ea5e9" />
              <span>打开同步文件夹</span>
            </button>
          )}

          {/* 最近打开：固定位于加号菜单最底部 */}
          <button
            type="button"
            style={getMenuItemStyle(false)}
            onClick={() => {
              setNewMenuPos(null);
              setShowMoreSubMenu(false);
              useRecentFilesStore.getState().openRecentModal();
            }}
            onMouseEnter={handleMenuItemMouseEnter}
            onMouseLeave={handleMenuItemMouseLeave}
            onMouseDown={handleMenuItemMouseDown}
            onMouseUp={handleMenuItemMouseUp}
          >
            <Clock size={13} color="#10b981" />
            <span>最近打开</span>
          </button>
        </div>
      )}

      {/* 保存弹出菜单 */}
      {saveMenuPos && (
        <div
          ref={saveMenuRef}
          style={{
            position: 'fixed',
            top: saveMenuPos.y,
            left: saveMenuPos.x,
            zIndex: 9999,
            background: 'var(--editor-surface)',
            border: '1px solid var(--editor-border)',
            borderRadius: 'var(--radius-sm)',
            boxShadow: 'var(--shadow-md)',
            padding: '4px',
            minWidth: 160,
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {/* 保存当前文件 */}
          <button
            type="button"
            disabled={!activeKey}
            style={getMenuItemStyle(!activeKey)}
            onClick={() => {
              setSaveMenuPos(null);
              if (activeKey) {
                saveDocument(activeKey);
              }
            }}
            onMouseEnter={handleMenuItemMouseEnter}
            onMouseLeave={handleMenuItemMouseLeave}
            onMouseDown={handleMenuItemMouseDown}
            onMouseUp={handleMenuItemMouseUp}
          >
            <Save size={13} color={activeKey ? 'var(--editor-accent)' : undefined} />
            <span style={MENU_BADGE_LABEL_STYLE}>保存</span>
            <CodeBadge tone={activeKey ? 'accent' : undefined} style={MENU_BADGE_STYLE}>{formatShortcut('Ctrl+S')}</CodeBadge>
          </button>

          {/* 另存为 */}
          <button
            type="button"
            disabled={!activeKey}
            style={getMenuItemStyle(!activeKey)}
            onClick={() => {
              setSaveMenuPos(null);
              if (activeKey) {
                saveAs(activeKey, '');
              }
            }}
            onMouseEnter={handleMenuItemMouseEnter}
            onMouseLeave={handleMenuItemMouseLeave}
            onMouseDown={handleMenuItemMouseDown}
            onMouseUp={handleMenuItemMouseUp}
          >
            <SaveAll size={13} color={activeKey ? '#06b6d4' : undefined} />
            <span style={MENU_BADGE_LABEL_STYLE}>另存为</span>
            <CodeBadge tone={activeKey ? 'accent' : undefined} style={MENU_BADGE_STYLE}>{formatShortcut('Ctrl+Shift+S')}</CodeBadge>
          </button>
        </div>
      )}
    </div>
  );
}
