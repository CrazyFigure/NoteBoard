// NoteBoard 多维表格网格视图 (Grid View)
// 支持表头指针拖拽换列、各字段格式专有排序、树形子任务展开收起、选区高亮与剪切/复制/粘贴/删除
// 剪贴板通过隐藏代理输入框接收原生 copy/cut/paste 事件，规避 navigator.clipboard 的读权限弹窗

import React, { useState, useRef, useEffect, useLayoutEffect, useMemo, useCallback } from 'react';
import {
  DATE_FORMAT_OPTIONS,
  TIME_FORMAT_OPTIONS,
  isDateTimeFieldType,
  type BitableColumn,
  type BitableRow,
  type BitableFieldType,
  type ColumnOptionAction,
  type LongTextDisplayMode,
  type SelectOptionColor,
  type SortRule,
} from './bitableTypes';
import { BitableCellEditor } from './BitableCellEditor';
import { SelectOptionsPanel, OptionBadge } from './BitableOptions';
import { DragGhost, FloatingPanel, getAnchorRect, type AnchorRect } from './BitableFloating';
import { BitableContextMenu } from './BitableContextMenu';
import { usePointerReorder } from './usePointerReorder';
import { useColumnResize } from './useColumnResize';
import { limitFrozenCount, useMobileViewportWidth } from './useMobileLayout';
import { findIndentParentId, useSubtaskCollapse } from './useSubtaskCollapse';
import { getFieldTypeMeta, FieldSelectButton } from './BitableFieldMeta';
import { SortRulesPanel } from './BitableSortPanel';
import { Tooltip } from '../../components/Tooltip';
import {
  calculateAutoFillValues,
  collectDescendantRowIds,
  createId,
  createRow,
  formatCellValue,
  groupFlatTreeRows,
  isInKeyboardScope,
  isSlotNoop,
  releaseScopedFocusOnPointerDown,
  parseClipboardMatrix,
  previewLongText,
  resolveDateTimeConfig,
  resolveLongTextConfig,
  slotToFinalPosition,
  slotToSpliceIndex,
  tileMatrix,
} from './bitableUtils';
import { showToast } from '../../stores/toastStore';
import {
  IndentIncrease,
  IndentDecrease,
  Maximize2,
  Tag,
  Tags,
  MoreHorizontal,
  Plus,
  Trash2,
  ArrowLeft,
  ArrowRight,
  Edit2,
  ChevronRight,
  ChevronDown,
  CornerDownRight,
  ArrowUp,
  ArrowDown,
  Eraser,
  MoveLeft,
  MoveRight,
  ArrowUpNarrowWide,
  ArrowDownWideNarrow,
  ArrowUpDown,
  CalendarClock,
  SlidersHorizontal,
  X,
  Check,
  Scissors,
  Clipboard,
  Copy,
  Pin,
  PinOff,
  Rows3,
  Columns3,
} from 'lucide-react';
import { formatShortcut } from '../../core/shortcuts';
import { useEditorActive } from '../../core/editor/EditorActivityContext';

export interface CellRange {
  startRowId: string;
  startColId: string;
  endRowId: string;
  endColId: string;
}

export type SelectionState =
  | { type: 'none' }
  | { type: 'range'; range: CellRange }
  | { type: 'row'; startRowId: string; endRowId?: string }
  | { type: 'col'; startColId: string; endColId?: string };

interface GridViewProps {
  columns: BitableColumn[];
  rows: BitableRow[];
  /** 多字段联合排序规则 */
  sortRules?: SortRule[];
  /** 表格视图分组依据列 ID：与看板视图共用视图配置中的 groupByColumnId */
  groupByColumnId?: string;
  /** 分组依据变化回调 */
  onUpdateGroupByColumnId?: (colId: string) => void;
  /** 多字段排序规则变化回调 */
  onUpdateSortRules?: (sortRules: SortRule[]) => void;
  /** 左侧固定（冻结）的列数：固定一个前缀，横向滚动时始终可见 */
  frozenColumnCount?: number;
  /** 冻结列数变化回调 */
  onUpdateFrozenColumnCount?: (count: number) => void;
  /** 区域粘贴：以 (rowId, colId) 为左上角写入二维文本矩阵，行数不足时由上层自动补建 */
  onPasteCells?: (rowId: string, colId: string, matrix: string[][]) => void;
  /** 批量更新单元格数据（单次事务合并撤销记录） */
  onBatchUpdateCells?: (
    updates: Array<{ rowId: string; colId: string; value: unknown }>,
    newRowsToAppend?: BitableRow[],
  ) => void;
  /** 列选项增删改排序：由上层在单次提交内同步列定义与所有关联行数据 */
  onManageColumnOption?: (colId: string, action: ColumnOptionAction) => void;
  onUpdateRow: (rowId: string, columnId: string, val: unknown) => void;
  onAddRow: () => void;
  onAddSubRow?: (parentRowId: string) => void;
  /** 子行升级为上一级 */
  onOutdentRow?: (rowId: string) => void;
  /** 行降级为上一同级行的子级 */
  onIndentRow?: (rowId: string) => void;
  /** 打开右侧记录详情侧边栏 */
  onOpenRecord?: (rowId: string) => void;
  onInsertRowAbove?: (rowId: string) => void;
  onInsertRowBelow?: (rowId: string) => void;
  onDeleteRow: (rowId: string) => void;
  onUpdateColumn: (colId: string, partial: Partial<BitableColumn>) => void;
  onAddColumn: (direction: 'left' | 'right', referenceColId?: string) => void;
  onDeleteColumn: (colId: string) => void;
  onClearColumn?: (colId: string) => void;
  onMoveColumn?: (colId: string, direction: 'left' | 'right') => void;
  onReorderColumns?: (fromIndex: number, toIndex: number) => void;
  /**
   * 拖拽行头换序：把 draggedRowId 对应的行（连同子树）插到 beforeRowId 之前
   * beforeRowId 为 null 表示追加到末尾；parentId 为被拖行的新父级。
   */
  onMoveRow?: (draggedRowId: string, beforeRowId: string | null, parentId?: string) => void;
}

/**
 * 一级字段类型清单
 * 日期与时间三个类型不再平铺在这里，而是收进「日期与时间」分组项下的二级菜单，
 * 避免类型列表越来越长、翻找困难。
 */
const ALL_FIELD_TYPES: BitableFieldType[] = [
  'text',
  'longText',
  'number',
  'select',
  'multiSelect',
  'checkbox',
  'rating',
  'progress',
  'link',
];

/** 「日期与时间」分组下的二级类型 */
const DATETIME_FIELD_TYPES: BitableFieldType[] = ['date', 'time', 'dateTime'];

/**
 * 切换字段类型时随列一起落库的补充字段
 * 集中成一处，保证「标签默认值 / 多行文本配置 / 日期时间格式」三条补全规则只写一遍，
 * 也避免新增类型时漏掉某一处导致「内存默认值与落盘数据不一致」。
 */
function buildFieldTypePatch(
  col: BitableColumn,
  nextType: BitableFieldType,
): Partial<BitableColumn> {
  return {
    type: nextType,
    options:
      (nextType === 'select' || nextType === 'multiSelect') && !col.options?.length
        ? [
            { id: 'opt_1', label: '选项 1', color: 'blue' },
            { id: 'opt_2', label: '选项 2', color: 'green' },
          ]
        : col.options,
    // 切为多行文本时补齐一份显式配置，避免只存在于内存中的默认值与落盘数据不一致
    longText: nextType === 'longText' ? resolveLongTextConfig(col) : col.longText,
    // 切为日期时间类时同理补齐格式配置，后续改格式才会基于已落盘的默认值
    dateTime: isDateTimeFieldType(nextType) ? resolveDateTimeConfig(col) : col.dateTime,
  };
}

/** 多行文本显示模式的菜单项 */
const DISPLAY_MODE_OPTIONS: Array<{ id: LongTextDisplayMode; label: string; hint: string }> = [
  { id: 'firstLine', label: '仅首行', hint: '只显示第一行，行高保持紧凑' },
  { id: 'full', label: '全显示', hint: '显示全部内容，行高随内容变高' },
];

interface FlatTreeRow {
  row: BitableRow;
  depth: number;
  hasChildren: boolean;
  isCollapsed: boolean;
  rowNumber: number;
}

/**
 * 可拖拽的行槽位：拖拽换序基于「可见数据行」序列计算
 * groupStart / groupEnd 为该行所属分组在序列中的区间 [groupStart, groupEnd)，
 * 用于把落点夹在本组内——跨组拖动等价于改写分组字段的值，不属于「换顺序」。
 */
interface RowSlot {
  /** 渲染实例键（同 GridItem.instanceKey）：多选分组下同一行会出现在多个分组里，不能只用行 ID 定位 */
  key: string;
  rowId: string;
  parentId?: string;
  groupStart: number;
  groupEnd: number;
}

/** 表格视图渲染项：分组标题行或普通数据行 */
type GridItem =
  | { type: 'group'; key: string; label: string; count: number; color?: SelectOptionColor }
  | {
      type: 'row';
      treeNode: FlatTreeRow;
      groupKey: string | null;
      /**
       * 渲染实例键：行首次出现用行 ID，多选分组下的重复出现再带上分组键。
       * 首次出现保持行 ID 的好处：行因改值换到别的分组时 React 只是挪动 DOM 而不是重挂载，
       * 单元格里打开着的选项面板不会因此被关掉（连续点选多个标签时尤其明显）。
       */
      instanceKey: string;
    };

// 表头 / 行头的选中与拖拽高亮色（半透明蓝色叠加层，透明度即高亮强度）
const HEADER_SELECTED_TINT = 'rgba(59, 130, 246, 0.12)';
const HEADER_DRAG_TINT = 'rgba(59, 130, 246, 0.16)';
const ROW_HEADER_SELECTED_TINT = 'rgba(59, 130, 246, 0.14)';

/**
 * 把半透明高亮色转换成「完全不透光」的背景值。
 *
 * 表头是纵向 sticky（top:0）、行头是横向 sticky（left:0），二者都压在滚动中的单元格之上。
 * 只要底色带透明通道，被盖住的行数据就会直接透出来（表现为「选中列头后，列头里透出行内的标签与文本」）。
 * 这里把半透明色作为最上层渐变、下面再垫一层不透明的 --editor-surface：
 * 既保留随主题自适应的高亮强度（浅色 / 暖色 / 深色三套主题通用），又保证绝不透光。
 * 注意不能再退回硬编码纯色（如 #e7effd），那样只有浅色主题对得上。
 */
function opaqueTint(tint: string, base = 'var(--editor-surface, #f8fafc)'): string {
  return `linear-gradient(${tint}, ${tint}), ${base}`;
}

export function BitableGridView({
  columns,
  rows,
  sortRules = [],
  groupByColumnId,
  onUpdateGroupByColumnId,
  onUpdateSortRules,
  frozenColumnCount = 0,
  onUpdateFrozenColumnCount,
  onPasteCells,
  onBatchUpdateCells,
  onManageColumnOption,
  onUpdateRow,
  onAddRow,
  onAddSubRow,
  onOutdentRow,
  onIndentRow,
  onOpenRecord,
  onInsertRowAbove,
  onInsertRowBelow,
  onDeleteRow,
  onUpdateColumn,
  onAddColumn,
  onDeleteColumn,
  onClearColumn,
  onMoveColumn,
  onReorderColumns,
  onMoveRow,
}: GridViewProps) {
  // 切到后台后立即阻止延迟聚焦和剪贴板交互，保留原选区供返回时继续编辑。
  const isEditorActive = useEditorActive();
  const isEditorActiveRef = useRef(isEditorActive);
  isEditorActiveRef.current = isEditorActive;
  // 当前打开列头菜单的列 ID（菜单改由 Portal 浮层渲染，需同时记录锚点与触发元素）
  const [columnMenu, setColumnMenu] = useState<{
    colId: string;
    anchor: AnchorRect;
    trigger: HTMLElement;
  } | null>(null);
  const [editingColNameId, setEditingColNameId] = useState<string | null>(null);
  const [colNameInput, setColNameInput] = useState('');

  // 「日期与时间」二级菜单：记录锚点（一级菜单项的位置）与触发元素
  // 该菜单是列头菜单派生的更上层浮层，FloatingPanel 的浮层栈会保证点它不会关掉列头菜单。
  const [datetimeSubmenu, setDatetimeSubmenu] = useState<{
    anchor: AnchorRect;
    trigger: HTMLElement;
  } | null>(null);
  const datetimeItemRef = useRef<HTMLButtonElement>(null);

  // 树形子任务展开/收起状态（初始默认行为由设置控制）
  const { isRowCollapsed, toggleCollapse, ensureExpanded } = useSubtaskCollapse();

  // 折叠的分组键集合：分组行本身可见，其下数据行被隐藏
  const [collapsedGroupKeys, setCollapsedGroupKeys] = useState<Set<string>>(new Set());

  // 多字段排序面板状态
  const [sortPanelOpen, setSortPanelOpen] = useState(false);
  const [sortPanelAnchor, setSortPanelAnchor] = useState<AnchorRect | null>(null);
  const [sortPanelTrigger, setSortPanelTrigger] = useState<HTMLElement | null>(null);
  const sortButtonRef = useRef<HTMLButtonElement>(null);

  // 选区系统状态 (选中单元格区域/整行/整列)
  const [selection, setSelection] = useState<SelectionState>({ type: 'none' });

  // 鼠标按住拖拽框选状态
  const isSelectingCellsRef = useRef(false);
  const dragStartCellRef = useRef<{ rowId: string; colId: string } | null>(null);

  // 单元格悬浮右键菜单状态与 DOM 引用
  const [cellContextMenu, setCellContextMenu] = useState<{
    x: number;
    y: number;
    targetRowId: string;
    targetColId: string;
  } | null>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);

  // 填充柄拖拽预测选区预览状态
  const [fillPreview, setFillPreview] = useState<{
    direction: 'forward' | 'backward';
    axis: 'row' | 'col';
    fromRow: number;
    toRow: number;
    fromCol: number;
    toCol: number;
  } | null>(null);

  const tbodyRef = useRef<HTMLTableSectionElement>(null);

  // 表头 DOM 节点表：用于测量列位置，支撑拖拽落点计算与浮层锚点
  const headerCellRefs = useRef<Map<string, HTMLTableCellElement>>(new Map());

  // 单选/多选中列表头的选项管理面板
  const [optionsEditor, setOptionsEditor] = useState<{
    colId: string;
    anchor: AnchorRect;
    trigger: HTMLElement;
  } | null>(null);

  // 隐藏剪贴板代理输入框：保持焦点以接收原生 copy/cut/paste 事件
  const clipboardProxyRef = useRef<HTMLTextAreaElement>(null);
  // 表格滚动容器：代理输入框持有焦点时用于手工转发滚动键
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  // 与甘特图共用指针拖动，固定列和普通列均支持触摸调宽。
  const startColumnResize = useColumnResize();

  // ── 固定列（冻结左侧若干列）──
  // 冻结列采用「前缀固定」语义：前 N 列被固定在左侧，横向滚动时保持可见。
  const frozenCount = Math.max(0, Math.min(frozenColumnCount, columns.length));
  // 竖屏手机上固定列过宽会占满屏幕、无法横向查看其余字段：渲染时按视口宽度减少实际固定的列（设置值不变）
  const viewportWidth = useMobileViewportWidth();
  const stickyCount = useMemo(
    () => limitFrozenCount(columns.map((col) => col.width || 160), frozenCount, 50, viewportWidth),
    [columns, frozenCount, viewportWidth],
  );
  // 冻结列配置浮层
  const [freezePanelOpen, setFreezePanelOpen] = useState(false);
  const [freezeAnchor, setFreezeAnchor] = useState<AnchorRect | null>(null);
  const [freezeTrigger, setFreezeTrigger] = useState<HTMLElement | null>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  /**
   * 各列左边缘相对滚动容器的偏移量
   * 用实测表头宽度而非声明宽度：表格在容器较宽时会被拉伸，声明宽度与实际渲染宽度不一致，
   * 直接拿声明宽度算 offset 会让 sticky 列互相错位。
   */
  const [colOffsets, setColOffsets] = useState<number[]>([]);

  useLayoutEffect(() => {
    const measure = () => {
      const offsets: number[] = [];
      let acc = 50; // 序号列固定宽度
      columns.forEach((col, idx) => {
        offsets[idx] = acc;
        const el = headerCellRefs.current.get(col.id);
        acc += el ? el.offsetWidth : col.width || 160;
      });
      setColOffsets((prev) =>
        prev.length === offsets.length && prev.every((v, i) => v === offsets[i]) ? prev : offsets,
      );
    };
    measure();
    // jsdom 无 ResizeObserver（单测环境），判空跳过，仅保留窗口 resize 兜底
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measure);
      if (tableRef.current) observer.observe(tableRef.current);
    }
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [columns]);

  /** 切换某列的固定状态：固定到该列（含其左侧所有列）/ 从该列起取消固定 */
  const toggleFreezeColumn = (colIdx: number) => {
    if (!onUpdateFrozenColumnCount) return;
    onUpdateFrozenColumnCount(colIdx < frozenCount ? colIdx : colIdx + 1);
  };

  /**
   * 关闭列头菜单，并连带收起由它派生的「日期与时间」二级菜单
   * 统一出口避免两处状态不同步：漏关子菜单会留下一个悬空的孤儿浮层。
   */
  const closeColumnMenu = useCallback(() => {
    setColumnMenu(null);
    setDatetimeSubmenu(null);
  }, []);

  /**
   * 打开「日期与时间」二级菜单
   * 锚点取一级菜单项的实测位置，使子菜单紧贴该项右侧延伸；右侧空间不足时
   * FloatingPanel 会自动翻到左侧，二者都不会被视口边缘裁掉。
   */
  const openDatetimeSubmenu = useCallback(() => {
    const el = datetimeItemRef.current;
    if (!el) return;
    const rect = getAnchorRect(el);
    if (rect) setDatetimeSubmenu({ anchor: rect, trigger: el });
  }, []);

  // 1. 构建树形扁平展示行列表 (计算层级深度 depth 与折叠状态)
  const flatTreeRows = useMemo(() => {
    const parentToChildren = new Map<string | undefined, BitableRow[]>();

    rows.forEach((row) => {
      const pid = row.parentId;
      const list = parentToChildren.get(pid) || [];
      list.push(row);
      parentToChildren.set(pid, list);
    });

    const result: FlatTreeRow[] = [];
    let counter = 0;

    function traverse(parentId: string | undefined, depth: number) {
      const children = parentToChildren.get(parentId) || [];
      for (const r of children) {
        counter++;
        const hasKids = (parentToChildren.get(r.id) || []).length > 0;
        const isCollapsed = isRowCollapsed(r.id);

        result.push({
          row: r,
          depth,
          hasChildren: hasKids,
          isCollapsed,
          rowNumber: counter,
        });

        // 未折叠时递归遍历子节点
        if (hasKids && !isCollapsed) {
          traverse(r.id, depth + 1);
        }
      }
    }

    traverse(undefined, 0);
    return result;
  }, [rows, isRowCollapsed]);

  // 添加或降级子任务前确保对应父行处于展开状态，避免子任务操作后立刻被默认收起隐藏
  const handleAddSubRowWithExpand = useCallback(
    (parentRowId: string) => {
      if (!onAddSubRow) return;
      ensureExpanded(parentRowId);
      onAddSubRow(parentRowId);
    },
    [onAddSubRow, ensureExpanded],
  );

  const handleIndentRowWithExpand = useCallback(
    (rowId: string) => {
      if (!onIndentRow) return;
      const targetParentId = findIndentParentId(rows, rowId);
      if (targetParentId) ensureExpanded(targetParentId);
      onIndentRow(rowId);
    },
    [onIndentRow, rows, ensureExpanded],
  );

  // 2. 按分组字段把扁平树行组织为「分组标题 + 数据行」列表
  const groupColumn = useMemo(
    () => columns.find((c) => c.id === groupByColumnId),
    [columns, groupByColumnId],
  );

  const gridItems = useMemo(() => {
    if (!groupByColumnId || !groupColumn) {
      return flatTreeRows.map<GridItem>((node) => ({
        type: 'row',
        treeNode: node,
        groupKey: null,
        instanceKey: node.row.id,
      }));
    }

    // 多选字段展开为「每个选项一组」：同一行选了几个标签就出现在几个分组下
    const groups = groupFlatTreeRows(flatTreeRows, groupColumn, { expandMultiSelect: true });
    const items: GridItem[] = [];
    let visibleCounter = 0;
    // 已渲染过的行 ID：再次出现时实例键改用「分组键 + 行 ID」，保证同一 tbody 内键唯一
    const renderedRowIds = new Set<string>();

    groups.forEach((group) => {
      items.push({
        type: 'group',
        key: group.meta.key,
        label: group.meta.label,
        count: group.rows.length,
        color: group.meta.color,
      });
      const collapsed = collapsedGroupKeys.has(group.meta.key);
      if (!collapsed) {
        group.rows.forEach((node) => {
          visibleCounter += 1;
          const rowId = node.row.id;
          const instanceKey = renderedRowIds.has(rowId) ? `${group.meta.key}::${rowId}` : rowId;
          renderedRowIds.add(rowId);
          items.push({
            type: 'row',
            treeNode: { ...node, rowNumber: visibleCounter },
            groupKey: group.meta.key,
            instanceKey,
          });
        });
      }
    });

    return items;
  }, [flatTreeRows, groupByColumnId, groupColumn, collapsedGroupKeys]);

  /**
   * 选区使用的行序列：与屏幕上的数据行一一对应（分组视图下即分组后的展示顺序，折叠组内的行不参与）。
   * 选区里存的是行实例键而不是行 ID：多选分组下同一行会出现多次，只有实例键能区分点的是哪一处；
   * 若沿用分组前的树序索引，点击位置和高亮位置就会错开（点上面、选中下面）。
   */
  const selectableRows = useMemo(
    () =>
      gridItems.flatMap((item) =>
        item.type === 'row' ? [{ ...item.treeNode, instanceKey: item.instanceKey }] : [],
      ),
    [gridItems],
  );

  /** 切换分组折叠/展开 */
  const toggleGroupCollapse = (key: string) => {
    setCollapsedGroupKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  // 是否处于分组视图：决定落点提示文案与跨组夹取行为
  const isGrouped = Boolean(groupByColumnId && groupColumn);

  // 行 DOM 节点表：用于测量行位置，支撑「拖拽行头换序」的落点计算
  const rowRefs = useRef<Map<string, HTMLTableRowElement>>(new Map());

  // 行 ID → 行数据：沿 parentId 链上溯即可判断落点是否落进自身子树
  const rowById = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);

  /**
   * 可见数据行槽位序列（排除分组标题行）
   * 两趟构造：先按分组划出连续区间，再把区间回填到每一行上。
   */
  const rowSlots = useMemo<RowSlot[]>(() => {
    const raw: Array<{ key: string; rowId: string; parentId?: string; groupKey: string | null }> = [];
    gridItems.forEach((item) => {
      if (item.type === 'group') return;
      raw.push({
        key: item.instanceKey,
        rowId: item.treeNode.row.id,
        parentId: item.treeNode.row.parentId,
        groupKey: item.groupKey,
      });
    });

    const ranges = new Map<string | null, { start: number; end: number }>();
    raw.forEach((slot, idx) => {
      const range = ranges.get(slot.groupKey);
      if (!range) ranges.set(slot.groupKey, { start: idx, end: idx + 1 });
      else range.end = idx + 1;
    });

    return raw.map((slot) => {
      const range = ranges.get(slot.groupKey)!;
      return {
        key: slot.key,
        rowId: slot.rowId,
        parentId: slot.parentId,
        groupStart: range.start,
        groupEnd: range.end,
      };
    });
  }, [gridItems]);

  /** 行实例键 → 槽位索引，供渲染层按行取用拖拽状态 */
  const rowSlotIndex = useMemo(
    () => new Map(rowSlots.map((slot, idx) => [slot.key, idx])),
    [rowSlots],
  );

  /**
   * 把拖拽槽位换算为落点描述；返回 null 表示该落点无效（不画指示线、不提交）
   *
   * 两个关键点：
   * 1) 落库时被拖行是「连整棵子树一起搬走」的，因此落点参照行必须跳过它自己的后代，
   *    否则「把父行拖到紧邻自己子树的后面」会被算成一次有效移动，实际顺序却毫无变化；
   * 2) 新父级不能是被拖行自身或它的后代，否则父行会被塞进自己的子树形成环。
   *
   * @param toIdx 「移除被拖行之后」的插入索引
   */
  const resolveRowDropTarget = useCallback(
    (fromIdx: number, toIdx: number) => {
      const dragged = rowSlots[fromIdx];
      if (!dragged) return null;
      const descendants = collectDescendantRowIds(rows, dragged.rowId);
      const rest = rowSlots.filter((_, i) => i !== fromIdx);

      // 跳过自身子树：这些行会跟着一起走，不能作为落点参照
      let cursor = toIdx;
      while (cursor < rest.length && descendants.has(rest[cursor].rowId)) cursor += 1;
      const before = rest[cursor] ?? null;

      const restWithoutSubtree = rest.filter((slot) => !descendants.has(slot.rowId));
      // 按槽位对象定位而不是按行 ID：多选分组下同一行可能在别的分组里也有槽位
      const insertIdx = before
        ? restWithoutSubtree.indexOf(before)
        : restWithoutSubtree.length;

      // 插入位置与子树原起点重合 → 顺序不变，按无效落点处理，避免产生空撤销记录
      if (insertIdx === fromIdx) return null;

      // 追加到末尾时沿用末行的父级，保证落点与视觉位置一致
      const parentId = before
        ? before.parentId
        : restWithoutSubtree[restWithoutSubtree.length - 1]?.parentId;
      if (parentId && (parentId === dragged.rowId || descendants.has(parentId))) return null;

      return { beforeRowId: before ? before.rowId : null, parentId, insertIdx };
    },
    [rowSlots, rows],
  );

  // 行实例键 -> 展示行序号的快速映射（与渲染层 data-cell-row-idx 同一套索引）
  const rowIdxMap = useMemo(() => {
    const map = new Map<string, number>();
    selectableRows.forEach((item, idx) => {
      map.set(item.instanceKey, idx);
    });
    return map;
  }, [selectableRows]);

  // 列 ID -> 列序号的快速映射
  const colIdxMap = useMemo(() => {
    const map = new Map<string, number>();
    columns.forEach((col, idx) => {
      map.set(col.id, idx);
    });
    return map;
  }, [columns]);

  // 规整化选区矩形范围 (minRowIdx, maxRowIdx, minColIdx, maxColIdx)
  const normalizedSelection = useMemo(() => {
    if (selection.type === 'range') {
      const sRowIdx = rowIdxMap.get(selection.range.startRowId) ?? -1;
      const sColIdx = colIdxMap.get(selection.range.startColId) ?? -1;
      const eRowIdx = rowIdxMap.get(selection.range.endRowId) ?? -1;
      const eColIdx = colIdxMap.get(selection.range.endColId) ?? -1;
      if (sRowIdx < 0 || sColIdx < 0 || eRowIdx < 0 || eColIdx < 0) return null;

      const minRowIdx = Math.min(sRowIdx, eRowIdx);
      const maxRowIdx = Math.max(sRowIdx, eRowIdx);
      const minColIdx = Math.min(sColIdx, eColIdx);
      const maxColIdx = Math.max(sColIdx, eColIdx);

      const selectedRowIds: string[] = [];
      for (let r = minRowIdx; r <= maxRowIdx; r += 1) {
        if (selectableRows[r]) selectedRowIds.push(selectableRows[r].row.id);
      }
      const selectedColIds: string[] = [];
      for (let c = minColIdx; c <= maxColIdx; c += 1) {
        if (columns[c]) selectedColIds.push(columns[c].id);
      }

      return {
        minRowIdx,
        maxRowIdx,
        minColIdx,
        maxColIdx,
        anchorRowIdx: sRowIdx,
        anchorColIdx: sColIdx,
        // 同一行可能在多个分组里都被框进来，批量操作前去重
        selectedRowIds: Array.from(new Set(selectedRowIds)),
        selectedColIds,
        isSingleCell: minRowIdx === maxRowIdx && minColIdx === maxColIdx,
      };
    }

    if (selection.type === 'row') {
      const sRowIdx = rowIdxMap.get(selection.startRowId) ?? -1;
      const eRowIdx = selection.endRowId ? (rowIdxMap.get(selection.endRowId) ?? sRowIdx) : sRowIdx;
      if (sRowIdx < 0) return null;

      const minRowIdx = Math.min(sRowIdx, eRowIdx);
      const maxRowIdx = Math.max(sRowIdx, eRowIdx);
      const minColIdx = 0;
      const maxColIdx = columns.length - 1;

      const selectedRowIds: string[] = [];
      for (let r = minRowIdx; r <= maxRowIdx; r += 1) {
        if (selectableRows[r]) selectedRowIds.push(selectableRows[r].row.id);
      }

      return {
        minRowIdx,
        maxRowIdx,
        minColIdx,
        maxColIdx,
        anchorRowIdx: sRowIdx,
        anchorColIdx: 0,
        selectedRowIds: Array.from(new Set(selectedRowIds)),
        selectedColIds: columns.map((c) => c.id),
        isSingleCell: false,
      };
    }

    if (selection.type === 'col') {
      const sColIdx = colIdxMap.get(selection.startColId) ?? -1;
      const eColIdx = selection.endColId ? (colIdxMap.get(selection.endColId) ?? sColIdx) : sColIdx;
      if (sColIdx < 0) return null;

      const minRowIdx = 0;
      const maxRowIdx = selectableRows.length - 1;
      const minColIdx = Math.min(sColIdx, eColIdx);
      const maxColIdx = Math.max(sColIdx, eColIdx);

      const selectedColIds: string[] = [];
      for (let c = minColIdx; c <= maxColIdx; c += 1) {
        if (columns[c]) selectedColIds.push(columns[c].id);
      }

      return {
        minRowIdx,
        maxRowIdx,
        minColIdx,
        maxColIdx,
        anchorRowIdx: 0,
        anchorColIdx: sColIdx,
        selectedRowIds: Array.from(new Set(selectableRows.map((n) => n.row.id))),
        selectedColIds,
        isSingleCell: false,
      };
    }

    return null;
  }, [selection, rowIdxMap, colIdxMap, selectableRows, columns]);

  // 单元格鼠标按下：开始框选或 Shift 扩展选区
  const handleCellMouseDown = (e: React.MouseEvent, rowId: string, colId: string) => {
    if (e.button !== 0) return; // 仅左键处理框选
    const target = e.target as HTMLElement;
    if (target.closest('[data-fill-handle], [data-no-drag], input, textarea, button')) {
      return;
    }

    if (e.shiftKey && selection.type === 'range') {
      e.preventDefault();
      setSelection({
        type: 'range',
        range: {
          startRowId: selection.range.startRowId,
          startColId: selection.range.startColId,
          endRowId: rowId,
          endColId: colId,
        },
      });
      return;
    }

    isSelectingCellsRef.current = true;
    dragStartCellRef.current = { rowId, colId };
    setSelection({
      type: 'range',
      range: {
        startRowId: rowId,
        startColId: colId,
        endRowId: rowId,
        endColId: colId,
      },
    });
  };

  // 单元格鼠标悬停：拖拽框选中实时扩展焦点
  const handleCellMouseEnter = (rowId: string, colId: string) => {
    if (!isSelectingCellsRef.current || !dragStartCellRef.current) return;
    setSelection({
      type: 'range',
      range: {
        startRowId: dragStartCellRef.current.rowId,
        startColId: dragStartCellRef.current.colId,
        endRowId: rowId,
        endColId: colId,
      },
    });
  };

  // 单元格右键上下文菜单
  const handleCellContextMenu = (e: React.MouseEvent, rowId: string, colId: string) => {
    e.preventDefault();
    e.stopPropagation();

    const rIdx = rowIdxMap.get(rowId) ?? -1;
    const cIdx = colIdxMap.get(colId) ?? -1;
    const isInsideSelection =
      normalizedSelection &&
      rIdx >= normalizedSelection.minRowIdx &&
      rIdx <= normalizedSelection.maxRowIdx &&
      cIdx >= normalizedSelection.minColIdx &&
      cIdx <= normalizedSelection.maxColIdx;

    if (!isInsideSelection) {
      setSelection({
        type: 'range',
        range: {
          startRowId: rowId,
          startColId: colId,
          endRowId: rowId,
          endColId: colId,
        },
      });
    }

    setCellContextMenu({
      x: e.clientX,
      y: e.clientY,
      // rowId 是行实例键，菜单操作需要真实行 ID
      targetRowId: selectableRows[rIdx]?.row.id ?? rowId,
      targetColId: colId,
    });
  };

  // 全局鼠标松开：结束矩形框选
  useEffect(() => {
    const handleGlobalMouseUp = () => {
      isSelectingCellsRef.current = false;
      dragStartCellRef.current = null;
    };
    window.addEventListener('mouseup', handleGlobalMouseUp);
    return () => window.removeEventListener('mouseup', handleGlobalMouseUp);
  }, []);

  // 右键菜单外部点击与 Escape 关闭
  useEffect(() => {
    if (!cellContextMenu) return;
    // 点击右键菜单外部区域时才关闭菜单；菜单内部点击交给菜单项的 onClick 触发并自行关闭
    const handleClickOutside = (e: MouseEvent) => {
      if (contextMenuRef.current && contextMenuRef.current.contains(e.target as Node)) {
        return;
      }
      setCellContextMenu(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCellContextMenu(null);
    };
    window.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [cellContextMenu]);

  // 3. 剪贴板读写：统一通过隐藏代理输入框接收原生 copy / cut / paste 事件
  // 直接调用 navigator.clipboard.readText() 会触发浏览器的「是否允许粘贴」权限弹窗，
  // 且在 WebView 受限环境下经常静默失败；改为监听原生剪贴板事件后无需任何授权。

  /** 将当前选区序列化为可粘贴的 TSV 纯文本 */
  const buildClipboardPayload = useCallback((): string | null => {
    if (!normalizedSelection) return null;

    if (selection.type === 'range') {
      const lines: string[] = [];
      for (let r = normalizedSelection.minRowIdx; r <= normalizedSelection.maxRowIdx; r += 1) {
        const rowNode = selectableRows[r];
        if (!rowNode) continue;
        const rowCells: string[] = [];
        for (let c = normalizedSelection.minColIdx; c <= normalizedSelection.maxColIdx; c += 1) {
          const col = columns[c];
          if (!col) continue;
          rowCells.push(formatCellValue(col, rowNode.row[col.id]));
        }
        lines.push(rowCells.join('\t'));
      }
      return lines.join('\n');
    }

    if (selection.type === 'row') {
      const lines: string[] = [];
      for (let r = normalizedSelection.minRowIdx; r <= normalizedSelection.maxRowIdx; r += 1) {
        const rowNode = selectableRows[r];
        if (!rowNode) continue;
        lines.push(columns.map((c) => formatCellValue(c, rowNode.row[c.id])).join('\t'));
      }
      return lines.join('\n');
    }

    if (selection.type === 'col') {
      const lines: string[] = [];
      for (let r = 0; r < selectableRows.length; r += 1) {
        const rowNode = selectableRows[r];
        const rowCells: string[] = [];
        for (let c = normalizedSelection.minColIdx; c <= normalizedSelection.maxColIdx; c += 1) {
          const col = columns[c];
          rowCells.push(formatCellValue(col, rowNode.row[col.id]));
        }
        lines.push(rowCells.join('\t'));
      }
      return lines.join('\n');
    }

    return null;
  }, [normalizedSelection, selection.type, selectableRows, columns]);

  /** 剪切：内容写入剪贴板后清空选区数据 */
  const clearSelectedRange = useCallback(() => {
    if (!normalizedSelection) return;

    if (selection.type === 'range') {
      const updates: Array<{ rowId: string; colId: string; value: unknown }> = [];
      for (let r = normalizedSelection.minRowIdx; r <= normalizedSelection.maxRowIdx; r += 1) {
        const rowNode = selectableRows[r];
        if (!rowNode) continue;
        for (let c = normalizedSelection.minColIdx; c <= normalizedSelection.maxColIdx; c += 1) {
          const col = columns[c];
          if (!col) continue;
          updates.push({ rowId: rowNode.row.id, colId: col.id, value: null });
        }
      }
      if (onBatchUpdateCells) {
        onBatchUpdateCells(updates);
      } else {
        updates.forEach((u) => onUpdateRow(u.rowId, u.colId, null));
      }
      showToast(normalizedSelection.isSingleCell ? '已清空单元格' : '已清空选区数据');
      return;
    }

    if (selection.type === 'row') {
      normalizedSelection.selectedRowIds.forEach((id) => onDeleteRow(id));
      setSelection({ type: 'none' });
      showToast('已删除选中行');
      return;
    }

    if (selection.type === 'col' && onClearColumn) {
      for (let c = normalizedSelection.minColIdx; c <= normalizedSelection.maxColIdx; c += 1) {
        const col = columns[c];
        if (col) onClearColumn(col.id);
      }
      showToast('已清空整列数据');
    }
  }, [
    normalizedSelection,
    selection.type,
    selectableRows,
    columns,
    onBatchUpdateCells,
    onUpdateRow,
    onDeleteRow,
    onClearColumn,
  ]);

  /** 粘贴：按选区类型把二维矩阵写入单元格 / 区域 / 整行 / 整列 */
  const applyPaste = useCallback(
    (text: string) => {
      const matrix = parseClipboardMatrix(text);
      if (!matrix.length || !normalizedSelection) {
        showToast('请先选中单元格后再粘贴');
        return;
      }

      const mRows = matrix.length;
      const mCols = matrix[0]?.length || 1;

      const selRows = normalizedSelection.maxRowIdx - normalizedSelection.minRowIdx + 1;
      const selCols = normalizedSelection.maxColIdx - normalizedSelection.minColIdx + 1;

      // 目标范围：如果是多选区域且大于粘贴矩阵，按 Excel 规则平铺/复制；如果是单格，按矩阵尺寸向右向下展开
      const targetRows = normalizedSelection.isSingleCell ? mRows : selRows;
      const targetCols = normalizedSelection.isSingleCell ? mCols : selCols;

      const finalMatrix = tileMatrix(matrix, targetRows, targetCols);

      const startRowIdx = normalizedSelection.minRowIdx;
      const startColIdx = normalizedSelection.minColIdx;

      const updates: Array<{ rowId: string; colId: string; value: unknown }> = [];
      const newRowsToAppend: BitableRow[] = [];

      finalMatrix.forEach((line, rOffset) => {
        const rIdx = startRowIdx + rOffset;
        let targetRowId: string;
        if (rIdx < selectableRows.length) {
          targetRowId = selectableRows[rIdx].row.id;
        } else {
          // 行数不足时新建行
          const anchorParentId = selectableRows[startRowIdx]?.row.parentId;
          const newRow = { ...createRow(columns), parentId: anchorParentId };
          newRowsToAppend.push(newRow);
          targetRowId = newRow.id;
        }

        line.forEach((val, cOffset) => {
          const cIdx = startColIdx + cOffset;
          if (cIdx >= columns.length) return;
          const col = columns[cIdx];
          updates.push({ rowId: targetRowId, colId: col.id, value: val });
        });
      });

      if (onBatchUpdateCells) {
        onBatchUpdateCells(updates, newRowsToAppend);
        showToast(updates.length > 1 ? '已粘贴区域数据' : '已粘贴数据');
      } else if (onPasteCells) {
        onPasteCells(selectableRows[startRowIdx].row.id, columns[startColIdx].id, matrix);
        showToast('已粘贴数据');
      } else {
        updates.forEach((u) => onUpdateRow(u.rowId, u.colId, u.value));
        showToast('已粘贴数据');
      }
    },
    [normalizedSelection, selectableRows, columns, onBatchUpdateCells, onPasteCells, onUpdateRow],
  );

  /** 智能自动补齐执行入口 */
  const applyAutoFill = useCallback(
    (
      range: {
        minRowIdx: number;
        maxRowIdx: number;
        minColIdx: number;
        maxColIdx: number;
      },
      preview: {
        direction: 'forward' | 'backward';
        axis: 'row' | 'col';
        fromRow: number;
        toRow: number;
        fromCol: number;
        toCol: number;
      },
    ) => {
      const updates: Array<{ rowId: string; colId: string; value: unknown }> = [];
      const newRowsToAppend: BitableRow[] = [];

      if (preview.axis === 'row') {
        const targetRowCount = preview.toRow - preview.fromRow + 1;
        if (targetRowCount <= 0) return;

        const targetRowIds: string[] = [];
        for (let r = preview.fromRow; r <= preview.toRow; r += 1) {
          if (r < selectableRows.length) {
            targetRowIds.push(selectableRows[r].row.id);
          } else {
            const anchorParentId = selectableRows[range.maxRowIdx]?.row.parentId;
            const newRow = { ...createRow(columns), parentId: anchorParentId };
            newRowsToAppend.push(newRow);
            targetRowIds.push(newRow.id);
          }
        }

        for (let c = range.minColIdx; c <= range.maxColIdx; c += 1) {
          const col = columns[c];
          if (!col) continue;

          const sourceValues: unknown[] = [];
          for (let r = range.minRowIdx; r <= range.maxRowIdx; r += 1) {
            sourceValues.push(selectableRows[r]?.row[col.id]);
          }

          const filledValues = calculateAutoFillValues(
            col,
            sourceValues,
            targetRowCount,
            preview.direction,
          );

          filledValues.forEach((val, idx) => {
            const rowId = targetRowIds[idx];
            if (rowId) {
              updates.push({ rowId, colId: col.id, value: val });
            }
          });
        }

        const newMinRow = Math.min(range.minRowIdx, preview.fromRow);
        const newMaxRow = Math.max(range.maxRowIdx, preview.toRow);
        // 选区存的是实例键；新建行首次出现时实例键即行 ID
        const newStartRowId = selectableRows[newMinRow]?.instanceKey || targetRowIds[0];
        const newEndRowId =
          newMaxRow < selectableRows.length
            ? selectableRows[newMaxRow].instanceKey
            : targetRowIds[targetRowIds.length - 1];

        if (onBatchUpdateCells) {
          onBatchUpdateCells(updates, newRowsToAppend);
        } else {
          updates.forEach((u) => onUpdateRow(u.rowId, u.colId, u.value));
        }

        if (newStartRowId && newEndRowId) {
          setSelection({
            type: 'range',
            range: {
              startRowId: newStartRowId,
              startColId: columns[range.minColIdx].id,
              endRowId: newEndEndId(newEndRowId),
              endColId: columns[range.maxColIdx].id,
            },
          });
        }
        showToast('已自动填充数据');
      } else {
        const targetColCount = preview.toCol - preview.fromCol + 1;
        if (targetColCount <= 0) return;

        for (let r = range.minRowIdx; r <= range.maxRowIdx; r += 1) {
          const rowNode = selectableRows[r];
          if (!rowNode) continue;

          const sourceValues: unknown[] = [];
          for (let c = range.minColIdx; c <= range.maxColIdx; c += 1) {
            const col = columns[c];
            if (col) sourceValues.push(rowNode.row[col.id]);
          }

          for (let c = preview.fromCol; c <= preview.toCol; c += 1) {
            const targetCol = columns[c];
            if (!targetCol) continue;

            const offset = preview.direction === 'forward' ? c - preview.fromCol : preview.toCol - c;
            const filled = calculateAutoFillValues(targetCol, sourceValues, targetColCount, preview.direction);
            const val = filled[offset];
            updates.push({ rowId: rowNode.row.id, colId: targetCol.id, value: val });
          }
        }

        if (onBatchUpdateCells) {
          onBatchUpdateCells(updates);
        } else {
          updates.forEach((u) => onUpdateRow(u.rowId, u.colId, u.value));
        }

        const newMinCol = Math.min(range.minColIdx, preview.fromCol);
        const newMaxCol = Math.max(range.maxColIdx, preview.toCol);
        setSelection({
          type: 'range',
          range: {
            startRowId: selectableRows[range.minRowIdx].instanceKey,
            startColId: columns[newMinCol].id,
            endRowId: selectableRows[range.maxRowIdx].instanceKey,
            endColId: columns[newMaxCol].id,
          },
        });
        showToast('已自动填充数据');
      }
    },
    [selectableRows, columns, onBatchUpdateCells, onUpdateRow],
  );

  function newEndEndId(id: string): string {
    return id;
  }

  // 拖拽填充柄启动
  const startFillDrag = (e: React.MouseEvent, range: NonNullable<typeof normalizedSelection>) => {
    e.preventDefault();
    e.stopPropagation();

    const startMaxRow = range.maxRowIdx;
    const startMinRow = range.minRowIdx;
    const startMaxCol = range.maxColIdx;
    const startMinCol = range.minColIdx;

    let currentPreview: {
      direction: 'forward' | 'backward';
      axis: 'row' | 'col';
      fromRow: number;
      toRow: number;
      fromCol: number;
      toCol: number;
    } | null = null;

    const onMouseMove = (ev: MouseEvent) => {
      const target = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
      const td = target?.closest('td[data-cell-row-idx]') as HTMLTableCellElement | null;
      let hoverRow = startMaxRow;
      let hoverCol = startMaxCol;

      if (td) {
        const rStr = td.getAttribute('data-cell-row-idx');
        const cStr = td.getAttribute('data-cell-col-idx');
        if (rStr !== null) hoverRow = parseInt(rStr, 10);
        if (cStr !== null) hoverCol = parseInt(cStr, 10);
      } else {
        const tbody = tbodyRef.current;
        if (tbody) {
          const tbodyRect = tbody.getBoundingClientRect();
          if (ev.clientY > tbodyRect.bottom) {
            const extraRows = Math.floor((ev.clientY - tbodyRect.bottom) / 38) + 1;
            hoverRow = selectableRows.length - 1 + extraRows;
          }
        }
      }

      const dDown = hoverRow - startMaxRow;
      const dUp = startMinRow - hoverRow;
      const dRight = hoverCol - startMaxCol;
      const dLeft = startMinCol - hoverCol;

      const maxDelta = Math.max(dDown, dUp, dRight, dLeft);

      if (maxDelta <= 0) {
        currentPreview = null;
        setFillPreview(null);
        return;
      }

      if (maxDelta === dDown) {
        currentPreview = {
          direction: 'forward',
          axis: 'row',
          fromRow: startMaxRow + 1,
          toRow: hoverRow,
          fromCol: startMinCol,
          toCol: startMaxCol,
        };
      } else if (maxDelta === dUp) {
        currentPreview = {
          direction: 'backward',
          axis: 'row',
          fromRow: hoverRow,
          toRow: startMinRow - 1,
          fromCol: startMinCol,
          toCol: startMaxCol,
        };
      } else if (maxDelta === dRight) {
        currentPreview = {
          direction: 'forward',
          axis: 'col',
          fromRow: startMinRow,
          toRow: startMaxRow,
          fromCol: startMaxCol + 1,
          toCol: Math.min(columns.length - 1, hoverCol),
        };
      } else {
        currentPreview = {
          direction: 'backward',
          axis: 'col',
          fromRow: startMinRow,
          toRow: startMaxRow,
          fromCol: Math.max(0, hoverCol),
          toCol: startMinCol - 1,
        };
      }

      setFillPreview(currentPreview);
    };

    const onMouseUp = () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      setFillPreview(null);

      if (!currentPreview) return;
      applyAutoFill(range, currentPreview);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };

  // 双击填充柄：快速向下补齐至相邻列非空末尾
  const handleDoubleClickFill = (
    e: React.MouseEvent,
    range: NonNullable<typeof normalizedSelection>,
  ) => {
    e.preventDefault();
    e.stopPropagation();

    if (range.maxRowIdx >= selectableRows.length - 1) {
      showToast('已到达表格末尾');
      return;
    }

    let targetLastRowIdx = -1;
    const checkColIdxs = [range.minColIdx - 1, range.maxColIdx + 1].filter(
      (c) => c >= 0 && c < columns.length,
    );

    for (const cIdx of checkColIdxs) {
      const col = columns[cIdx];
      let lastFilledRow = range.maxRowIdx;
      for (let r = range.maxRowIdx + 1; r < selectableRows.length; r += 1) {
        const v = selectableRows[r].row[col.id];
        if (v !== null && v !== undefined && v !== '') {
          lastFilledRow = r;
        } else {
          break;
        }
      }
      if (lastFilledRow > targetLastRowIdx) {
        targetLastRowIdx = lastFilledRow;
      }
    }

    if (targetLastRowIdx <= range.maxRowIdx) {
      targetLastRowIdx = selectableRows.length - 1;
    }

    if (targetLastRowIdx <= range.maxRowIdx) {
      showToast('下方无更多行可填充');
      return;
    }

    const preview = {
      direction: 'forward' as const,
      axis: 'row' as const,
      fromRow: range.maxRowIdx + 1,
      toRow: targetLastRowIdx,
      fromCol: range.minColIdx,
      toCol: range.maxColIdx,
    };

    applyAutoFill(range, preview);
  };

  /**
   * 保持焦点停留在隐藏代理输入框上，使表格始终能接收到原生剪贴板事件
   * 正在输入（单元格编辑框 / 列重命名框）时不抢占焦点
   */
  const focusClipboardProxy = useCallback(() => {
    window.setTimeout(() => {
      // 定时器执行前可能已切换标签，后台代理不得抢走其它文件的焦点。
      if (!isEditorActiveRef.current) return;
      const active = document.activeElement as HTMLElement | null;
      // 焦点停在隔离区面板上（如点了记录侧栏空白处）时不抢回焦点
      if (isInKeyboardScope(active)) return;
      if (active && active !== clipboardProxyRef.current && active !== document.body) {
        const tag = active.tagName.toLowerCase();
        if (tag === 'input' || tag === 'textarea' || tag === 'select' || active.isContentEditable) return;
      }
      const proxy = clipboardProxyRef.current;
      if (!proxy) return;
      proxy.value = '';
      proxy.focus({ preventScroll: true });
    }, 0);
  }, []);

  // 选区变化后把焦点交还代理输入框，保证 Ctrl+C / Ctrl+X / Ctrl+V 始终有落点
  useEffect(() => {
    if (!isEditorActive) return;
    focusClipboardProxy();
  }, [selection, isEditorActive, focusClipboardProxy]);

  // 3. 键盘快捷键监听（方向键导航与 Shift 扩展、Ctrl+A 全选、删除、清空、取消选区；复制/剪切/粘贴交由原生剪贴板事件处理）
  useEffect(() => {
    // 隐藏的保活表格不处理删除、层级调整、全选和方向键。
    if (!isEditorActive) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      // 代理自己消费方向键以滚动容器，仍需继续更新选区；其它已消费事件交给原处理者。
      if (e.isComposing || (e.defaultPrevented && e.target !== clipboardProxyRef.current)) return;
      // 避免在单元格编辑框与列重命名框内触发表格级快捷键
      const active = document.activeElement as HTMLElement | null;
      // 焦点或按键目标在记录详情侧栏、多行文本弹层等隔离区内时一律不处理（防止 Backspace 删掉背后选中的行）
      if (isInKeyboardScope(active) || isInKeyboardScope(e.target)) return;
      if (active && active !== clipboardProxyRef.current) {
        const tag = active.tagName.toLowerCase();
        if (tag === 'input' || tag === 'textarea' || tag === 'select' || active.isContentEditable) {
          return;
        }
      }

      // Escape 取消选区与右键菜单
      if (e.key === 'Escape') {
        setSelection({ type: 'none' });
        setCellContextMenu(null);
        return;
      }

      // Ctrl + A / Meta + A 全选表格
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        if (selectableRows.length > 0 && columns.length > 0) {
          e.preventDefault();
          setSelection({
            type: 'range',
            range: {
              startRowId: selectableRows[0].instanceKey,
              startColId: columns[0].id,
              endRowId: selectableRows[selectableRows.length - 1].instanceKey,
              endColId: columns[columns.length - 1].id,
            },
          });
        }
        return;
      }

      // 方向键移动焦点或按住 Shift 扩展选区
      if (
        (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
        normalizedSelection
      ) {
        e.preventDefault();
        const currentEndRowIdx =
          selection.type === 'range'
            ? (rowIdxMap.get(selection.range.endRowId) ?? normalizedSelection.maxRowIdx)
            : normalizedSelection.maxRowIdx;
        const currentEndColIdx =
          selection.type === 'range'
            ? (colIdxMap.get(selection.range.endColId) ?? normalizedSelection.maxColIdx)
            : normalizedSelection.maxColIdx;

        let dRow = 0;
        let dCol = 0;
        if (e.key === 'ArrowUp') dRow = -1;
        if (e.key === 'ArrowDown') dRow = 1;
        if (e.key === 'ArrowLeft') dCol = -1;
        if (e.key === 'ArrowRight') dCol = 1;

        const nextRowIdx = Math.max(0, Math.min(selectableRows.length - 1, currentEndRowIdx + dRow));
        const nextColIdx = Math.max(0, Math.min(columns.length - 1, currentEndColIdx + dCol));
        const nextRowId = selectableRows[nextRowIdx]?.instanceKey;
        const nextColId = columns[nextColIdx]?.id;

        if (nextRowId && nextColId) {
          if (e.shiftKey && selection.type === 'range') {
            setSelection({
              type: 'range',
              range: {
                startRowId: selection.range.startRowId,
                startColId: selection.range.startColId,
                endRowId: nextRowId,
                endColId: nextColId,
              },
            });
          } else {
            setSelection({
              type: 'range',
              range: {
                startRowId: nextRowId,
                startColId: nextColId,
                endRowId: nextRowId,
                endColId: nextColId,
              },
            });
          }
        }
        return;
      }

      // Delete / Backspace 删除或清空
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        clearSelectedRange();
        return;
      }

      // Tab / Shift+Tab 快速调整行层级：Shift+Tab 升级为上一级，Tab 降级为子任务
      if (e.key === 'Tab') {
        if (normalizedSelection && (selection.type === 'row' || selection.type === 'range')) {
          e.preventDefault();
          // 选区存的是实例键，按锚点索引取回真实行 ID
          const targetRowId = selectableRows[normalizedSelection.anchorRowIdx]?.row.id;
          if (!targetRowId) return;
          if (e.shiftKey) {
            if (onOutdentRow) onOutdentRow(targetRowId);
          } else if (onIndentRow) {
            handleIndentRowWithExpand(targetRowId);
          }
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    isEditorActive,
    normalizedSelection,
    selection,
    selectableRows,
    columns,
    rowIdxMap,
    colIdxMap,
    clearSelectedRange,
    onOutdentRow,
    onIndentRow,
    handleIndentRowWithExpand,
  ]);
  // 4. 拖拽调整列宽
  const handleResizeStart = (e: React.PointerEvent<HTMLDivElement>, col: BitableColumn) => {
    startColumnResize(e, {
      width: col.width || 160,
      onResize: (width) => onUpdateColumn(col.id, { width }),
    });
  };

  // 5. 表头指针拖拽换列排序
  // 落点采用「插入槽位」语义（见 usePointerReorder）：指示线画在哪一列边缘，列就落到那个位置，
  // 彻底消除「鼠标停在这里、列却落到隔壁一位」的错位。
  const { drag: colDrag, startDrag: startColDrag, getIndicator: getColIndicator, grabOffset } =
    usePointerReorder<BitableColumn>({
      items: columns,
      getElement: (col) => headerCellRefs.current.get(col.id),
      onReorder: (fromIdx, toIdx) => onReorderColumns?.(fromIdx, toIdx),
      disabled: editingColNameId !== null,
      // 未产生位移即视为点击：单选 / 多选中列表头直接打开选项管理面板
      onTap: (colIdx) => {
        const col = columns[colIdx];
        const th = col ? headerCellRefs.current.get(col.id) : null;
        if (!col || !th) return;
        if (col.type !== 'select' && col.type !== 'multiSelect') return;
        const anchor = getAnchorRect(th);
        if (!anchor) return;
        setOptionsEditor((prev) =>
          prev?.colId === col.id ? null : { colId: col.id, anchor, trigger: th },
        );
      },
    });

  // 6. 拖拽行头换序
  // 前置条件：视图未设置排序规则——一旦排序生效，行序由排序结果决定，手动顺序会被立刻覆盖。
  // 无分组时整表可换序；有分组时落点被夹在本组内，跨组拖拽不改变分组归属。
  const rowDragEnabled = Boolean(onMoveRow) && sortRules.length === 0;

  const {
    drag: rowDrag,
    startDrag: startRowDrag,
    grabOffset: rowGrabOffset,
    consumeDraggedFlag: consumeRowDraggedFlag,
  } = usePointerReorder<RowSlot>({
    items: rowSlots,
    getElement: (slot) => rowRefs.current.get(slot.key),
    axis: 'y',
    disabled: !rowDragEnabled,
    // 把落点夹在本组范围内，越界时贴到组边界
    clampSlot: (insertAt, fromIdx) => {
      const slot = rowSlots[fromIdx];
      if (!slot) return insertAt;
      return Math.max(slot.groupStart, Math.min(insertAt, slot.groupEnd));
    },
    isSlotValid: (insertAt, fromIdx) =>
      resolveRowDropTarget(fromIdx, slotToSpliceIndex(insertAt, fromIdx)) !== null,
    onReorder: (fromIdx, toIdx) => {
      const draggedId = rowSlots[fromIdx]?.rowId;
      const target = resolveRowDropTarget(fromIdx, toIdx);
      if (!draggedId || !target || !onMoveRow) return;
      onMoveRow(draggedId, target.beforeRowId, target.parentId);
    },
  });

  /**
   * 行落点指示线：返回值已按「顶边 / 底边」命名，避免与列拖拽的左右语义混淆
   * 分组视图下不使用 Hook 的通用实现：落点被夹到本组末尾时，通用实现会把
   * insertAt 当成「下一组首行的上边线」，指示线因此跑到下一组去。
   */
  const getRowIndicator = useCallback(
    (idx: number): 'top' | 'bottom' | null => {
      if (!rowDrag || !rowDrag.valid) return null;
      const { fromIdx, insertAt } = rowDrag;
      if (isSlotNoop(insertAt, fromIdx)) return null;
      if (insertAt === idx) return 'top';
      const slot = rowSlots[fromIdx];
      if (!slot) return null;
      // 组内末尾与全表末尾都落在「最后一行之下」，需在本行画底边线
      if (insertAt === slot.groupEnd && idx === slot.groupEnd - 1) return 'bottom';
      if (insertAt === rowSlots.length && idx === rowSlots.length - 1) return 'bottom';
      return null;
    },
    [rowDrag, rowSlots],
  );

  /** 行拖拽幽灵展示的主标题列：优先单行文本，其次多行文本，都没有则退回第一列 */
  const rowTitleCol = useMemo(
    () => columns.find((c) => c.type === 'text') || columns.find((c) => c.type === 'longText') || columns[0],
    [columns],
  );

  const resolveRowTitle = useCallback(
    (rowId: string) => {
      const row = rowById.get(rowId);
      if (!row || !rowTitleCol) return '未命名记录';
      const val = row[rowTitleCol.id];
      if (val === undefined || val === null || String(val).trim() === '') return '未命名记录';
      if (rowTitleCol.type === 'longText') {
        return previewLongText(String(val), resolveLongTextConfig(rowTitleCol)) || '未命名记录';
      }
      return String(val);
    },
    [rowById, rowTitleCol],
  );

  /**
   * 行落点的最终序号（从 1 起）
   * 以「剔除自身子树后的可见序列」为基准计数，分组视图下再折算为组内序号，
   * 与用户「在这一组里挪到第几位」的心理预期一致。
   */
  const rowDropPosition = useMemo(() => {
    if (!rowDrag) return 0;
    const target = resolveRowDropTarget(rowDrag.fromIdx, slotToSpliceIndex(rowDrag.insertAt, rowDrag.fromIdx));
    if (!target) return 0;
    const offset = rowSlots[rowDrag.fromIdx]?.groupStart ?? 0;
    return target.insertIdx - offset + 1;
  }, [rowDrag, rowSlots, resolveRowDropTarget]);

  /**
   * 是否存在「全显示」模式的多行文本列
   * 存在时行高必须交给内容决定：若继续锁死 38px，超出的内容会被裁掉，
   * 「全显示」就名不副实。其余列仍按固定行高垂直居中。
   */
  const hasFullLongTextColumn = useMemo(
    () =>
      columns.some(
        (c) => c.type === 'longText' && resolveLongTextConfig(c).displayMode === 'full',
      ),
    [columns],
  );

  /** 拖拽幽灵宽度与被拖列一致，视觉上等同于「整列被拎起来」 */
  const colDragWidth = useMemo(() => {
    if (!colDrag) return undefined;
    const col = columns[colDrag.fromIdx];
    return col ? headerCellRefs.current.get(col.id)?.getBoundingClientRect().width : undefined;
  }, [colDrag, columns]);


  // 仅绑定当前单选的单元格实例，兼容分组下同一条记录出现多次。
  const selectedCellEditorRef = useRef<{ startEditing: () => void }>(null);

  // 代理输入框承接选中后的空格编辑，并手工转发浏览器不再处理的滚动键。
  const handleProxyKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!isEditorActiveRef.current) return;
    // 只响应单格选中时的独立空格；编辑框、弹层、组合键与输入法不走此入口。
    if (
      e.key === ' ' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey &&
      !e.nativeEvent.isComposing && !e.defaultPrevented &&
      selection.type === 'range' && normalizedSelection?.isSingleCell
    ) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) selectedCellEditorRef.current?.startEditing();
      return;
    }
    const container = scrollContainerRef.current;
    if (!container) return;
    const lineHeight = 40;
    const page = container.clientHeight * 0.9;
    switch (e.key) {
      case 'ArrowUp':
        e.preventDefault();
        container.scrollTop -= lineHeight;
        break;
      case 'ArrowDown':
        e.preventDefault();
        container.scrollTop += lineHeight;
        break;
      case 'ArrowLeft':
        e.preventDefault();
        container.scrollLeft -= lineHeight;
        break;
      case 'ArrowRight':
        e.preventDefault();
        container.scrollLeft += lineHeight;
        break;
      case 'PageUp':
        e.preventDefault();
        container.scrollTop -= page;
        break;
      case 'PageDown':
        e.preventDefault();
        container.scrollTop += page;
        break;
      case 'Home':
        e.preventDefault();
        container.scrollTop = 0;
        break;
      case 'End':
        e.preventDefault();
        container.scrollTop = container.scrollHeight;
        break;
      default:
        break;
    }
  };

  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        background: 'var(--editor-bg, #ffffff)',
        // 拖拽换列 / 换行期间禁用文本选中，避免拖出蓝色选区
        userSelect: colDrag || rowDrag ? 'none' : undefined,
      }}
      // 点回表格时释放记录侧栏持有的焦点，键盘交还给表格
      onMouseDownCapture={releaseScopedFocusOnPointerDown}
      onClick={(e) => {
        // 点击空白处取消菜单并把焦点交还剪贴板代理
        closeColumnMenu();
        if (e.target === e.currentTarget) {
          setSelection({ type: 'none' });
        }
        focusClipboardProxy();
      }}
    >
      {/* 隐藏剪贴板代理输入框：承载原生 copy / cut / paste 事件，避免剪贴板读权限弹窗 */}
      <textarea
        ref={clipboardProxyRef}
        data-bitable-clipboard-proxy=""
        aria-hidden
        tabIndex={-1}
        onCopy={(e) => {
          if (!isEditorActiveRef.current) return;
          const payload = buildClipboardPayload();
          if (payload === null) return;
          e.clipboardData.setData('text/plain', payload);
          e.preventDefault();
          showToast(
            normalizedSelection?.isSingleCell
              ? '已复制单元格数据'
              : selection.type === 'row'
                ? '已复制整行数据'
                : selection.type === 'col'
                  ? '已复制整列数据'
                  : '已复制选区数据',
          );
        }}
        onCut={(e) => {
          if (!isEditorActiveRef.current) return;
          const payload = buildClipboardPayload();
          if (payload === null) return;
          e.clipboardData.setData('text/plain', payload);
          e.preventDefault();
          clearSelectedRange();
        }}
        onPaste={(e) => {
          if (!isEditorActiveRef.current) return;
          const text = e.clipboardData.getData('text/plain');
          e.preventDefault();
          applyPaste(text);
        }}
        onKeyDown={handleProxyKeyDown}
        onInput={(e) => {
          // 代理框只用于承载剪贴板事件，任何键入内容立即清空
          e.currentTarget.value = '';
        }}
        style={{
          position: 'fixed',
          top: 0,
          left: 0,
          width: 1,
          height: 1,
          padding: 0,
          border: 'none',
          outline: 'none',
          resize: 'none',
          opacity: 0,
          pointerEvents: 'none',
          zIndex: -1,
        }}
      />
      {/* 表格视图工具栏：分组依据 + 多字段排序入口（移动端不换行、可横向滚动） */}
      {onUpdateGroupByColumnId && (
        <div
          className="nb-bitable-subbar"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '4px 12px',
            borderBottom: '1px solid var(--editor-border, #e2e8f0)',
            background: 'var(--editor-surface, #f8fafc)',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <SlidersHorizontal size={13} color="var(--editor-text-muted, #64748b)" />
            <span style={{ fontSize: 12, color: 'var(--editor-text-muted, #64748b)' }}>分组依据</span>
            <FieldSelectButton
              columns={columns}
              value={groupByColumnId || null}
              placeholder="不分组"
              onChange={(colId) => onUpdateGroupByColumnId && onUpdateGroupByColumnId(colId || '')}
              width={150}
            />
            {groupByColumnId && (
              <button
                type="button"
                className="nb-bitable-btn-ghost"
                onClick={() => onUpdateGroupByColumnId && onUpdateGroupByColumnId('')}
                style={{
                  gap: 4,
                  padding: '2px 6px',
                  fontSize: 11,
                }}
              >
                <X size={11} />
                <span>清除分组</span>
              </button>
            )}
          </div>

          <div style={{ width: 1, height: 16, background: 'var(--editor-border, #e2e8f0)' }} />

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              ref={(el) => { if (el) sortButtonRef.current = el; }}
              className="nb-bitable-btn-secondary"
              onClick={(e) => {
                const rect = getAnchorRect(e.currentTarget);
                if (!rect) return;
                setSortPanelAnchor(rect);
                setSortPanelTrigger(e.currentTarget);
                setSortPanelOpen(true);
              }}
              style={{
                gap: 4,
                padding: '3px 8px',
                background: sortRules.length > 0 ? 'rgba(59, 130, 246, 0.08)' : undefined,
                color: sortRules.length > 0 ? 'var(--editor-accent, #3b82f6)' : undefined,
                borderColor: sortRules.length > 0 ? 'var(--editor-accent, #3b82f6)' : undefined,
              }}
            >
              <ArrowUpDown size={13} />
              <span>排序{sortRules.length > 0 ? ` ${sortRules.length}` : ''}</span>
            </button>
            {sortRules.length > 0 && (
              <button
                type="button"
                className="nb-bitable-btn-ghost"
                onClick={() => onUpdateSortRules && onUpdateSortRules([])}
                style={{
                  gap: 4,
                  padding: '2px 6px',
                  fontSize: 11,
                }}
              >
                <X size={11} />
                <span>清除排序</span>
              </button>
            )}
          </div>

          {/* 固定列：把左侧若干列钉在视口，横向滚动时不跟随移动 */}
          {onUpdateFrozenColumnCount && (
            <>
              <div style={{ width: 1, height: 16, background: 'var(--editor-border, #e2e8f0)' }} />
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Tooltip content="固定左侧列，横向滚动时始终可见" side="bottom" sideOffset={4}>
                  <button
                    type="button"
                    className="nb-bitable-btn-secondary"
                    onClick={(e) => {
                      if (freezePanelOpen) {
                        setFreezePanelOpen(false);
                        return;
                      }
                      const rect = getAnchorRect(e.currentTarget);
                      if (!rect) return;
                      setFreezeAnchor(rect);
                      setFreezeTrigger(e.currentTarget as HTMLElement);
                      setFreezePanelOpen(true);
                    }}
                    style={{
                      gap: 4,
                      padding: '3px 8px',
                      background: frozenCount > 0 ? 'rgba(59, 130, 246, 0.08)' : undefined,
                      color: frozenCount > 0 ? 'var(--editor-accent, #3b82f6)' : undefined,
                      borderColor: frozenCount > 0 ? 'var(--editor-accent, #3b82f6)' : undefined,
                    }}
                  >
                    <Pin size={13} />
                    <span>固定列{frozenCount > 0 ? ` ${frozenCount}` : ''}</span>
                  </button>
                </Tooltip>
                {frozenCount > 0 && (
                  <button
                    type="button"
                    className="nb-bitable-btn-ghost"
                    onClick={() => onUpdateFrozenColumnCount?.(0)}
                    style={{
                      gap: 4,
                      padding: '2px 6px',
                      fontSize: 11,
                    }}
                  >
                    <X size={11} />
                    <span>清除固定</span>
                  </button>
                )}

                {freezePanelOpen && freezeAnchor && freezeTrigger && (
                  <FloatingPanel
                    anchor={freezeAnchor}
                    trigger={freezeTrigger}
                    width={250}
                    gap={2}
                    onClose={() => setFreezePanelOpen(false)}
                  >
                    <div
                      style={{
                        fontSize: 12,
                        color: 'var(--editor-text-muted, #94a3b8)',
                        padding: '2px 6px 6px',
                        lineHeight: 1.6,
                      }}
                    >
                      固定的列会钉在表格左侧，横向滚动时始终可见。
                    </div>
                    {columns.map((col, idx) => {
                      const pinned = idx < frozenCount;
                      const meta = getFieldTypeMeta(col.type);
                      return (
                        <button
                          key={col.id}
                          type="button"
                          className="nb-bitable-menu-item"
                          onClick={() => toggleFreezeColumn(idx)}
                          style={{ justifyContent: 'space-between' }}
                        >
                          <span style={{ display: 'flex', alignItems: 'center', gap: 6, overflow: 'hidden' }}>
                            {meta.icon}
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {col.name}
                            </span>
                          </span>
                          {pinned ? (
                            <Pin size={13} color="var(--editor-accent, #3b82f6)" />
                          ) : (
                            <PinOff size={13} color="var(--editor-text-muted, #94a3b8)" />
                          )}
                        </button>
                      );
                    })}
                  </FloatingPanel>
                )}
              </div>
            </>
          )}

          {sortPanelOpen && sortPanelAnchor && sortPanelTrigger && onUpdateSortRules && (
            <FloatingPanel
              anchor={sortPanelAnchor}
              trigger={sortPanelTrigger}
              width={380}
              align="left"
              onClose={() => setSortPanelOpen(false)}
            >
              <SortRulesPanel
                columns={columns}
                sortRules={sortRules}
                onChange={onUpdateSortRules}
                onClose={() => setSortPanelOpen(false)}
              />
            </FloatingPanel>
          )}
        </div>
      )}

      {/* 表格主体滚动区：水平滚动仅发生在此区域内 */}
      <div
        ref={scrollContainerRef}
        style={{
          flex: 1,
          overflow: 'auto',
          display: 'flex',
          flexDirection: 'column',
        }}
        onClick={(e) => {
          // 点击滚动区空白处（非表格单元格）取消当前选区
          if (e.target === e.currentTarget) {
            setSelection({ type: 'none' });
            focusClipboardProxy();
          }
        }}
      >
        <table
          ref={tableRef}
          style={{
            borderCollapse: 'separate',
            borderSpacing: 0,
            width: 'max-content',
            minWidth: '100%',
          }}
        >
        {/* 表头 */}
        <thead>
          <tr style={{ background: 'var(--editor-surface, #f8fafc)', height: 36 }}>
            {/* 序号列头 */}
            <th
              style={{
                width: 50,
                minWidth: 50,
                maxWidth: 50,
                position: 'sticky',
                left: 0,
                top: 0,
                zIndex: 10,
                background: 'var(--editor-surface, #f8fafc)',
                borderBottom: '1px solid var(--editor-border, #e2e8f0)',
                borderRight: '1px solid var(--editor-border, #e2e8f0)',
                fontSize: 12,
                color: 'var(--editor-text-muted, #94a3b8)',
                textAlign: 'center',
                fontWeight: 500,
                userSelect: 'none',
              }}
            >
              #
            </th>

            {/* 各业务数据列头 (支持拖拽排序、列宽拖拽、列头菜单、专有格式排序) */}
            {columns.map((col, colIdx) => {
              const meta = getFieldTypeMeta(col.type);
              const isMenuOpen = columnMenu?.colId === col.id;
              const isColSelected =
                normalizedSelection !== null &&
                selection.type === 'col' &&
                colIdx >= normalizedSelection.minColIdx &&
                colIdx <= normalizedSelection.maxColIdx;
              const sortRuleForCol = sortRules.find((r) => r.columnId === col.id);
              const sortPriority = sortRuleForCol ? sortRules.findIndex((r) => r.columnId === col.id) + 1 : null;
              const isOptionField = col.type === 'select' || col.type === 'multiSelect';
              const isFrozen = colIdx < stickyCount;
              const isLastFrozen = isFrozen && colIdx === stickyCount - 1;
              // 表头底色必须完全不透明：表头纵向吸附，半透明底色会让滚过的行数据直接透出来。
              // 冻结列与非冻结列统一用 opaqueTint，顺带修掉原先冻结列硬编码浅色值在暖色/深色主题下失配的问题
              const headerBg =
                colDrag?.fromIdx === colIdx
                  ? opaqueTint(HEADER_DRAG_TINT)
                  : isColSelected
                    ? opaqueTint(HEADER_SELECTED_TINT)
                    : 'var(--editor-surface, #f8fafc)';

              // 落点指示线：槽位落在自身左侧时画左边缘线，落到末位时画最后一列右边缘线
              const indicatorSide = getColIndicator(colIdx);
              const dropIndicator =
                indicatorSide === 'left'
                  ? 'inset 3px 0 0 #3b82f6'
                  : indicatorSide === 'right'
                    ? 'inset -3px 0 0 #3b82f6'
                    : undefined;

              return (
                <th
                  key={col.id}
                  ref={(el) => {
                    if (el) headerCellRefs.current.set(col.id, el);
                    else headerCellRefs.current.delete(col.id);
                  }}
                  onMouseDown={(e) => startColDrag(e, colIdx)}
                  onClick={(e) => {
                    if (e.shiftKey && selection.type === 'col') {
                      setSelection({
                        type: 'col',
                        startColId: selection.startColId,
                        endColId: col.id,
                      });
                    } else {
                      setSelection({ type: 'col', startColId: col.id, endColId: col.id });
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!isColSelected) {
                      setSelection({ type: 'col', startColId: col.id, endColId: col.id });
                    }
                    setCellContextMenu({
                      x: e.clientX,
                      y: e.clientY,
                      targetRowId: flatTreeRows[0]?.row.id || '',
                      targetColId: col.id,
                    });
                  }}
                  style={{
                    width: col.width || 160,
                    minWidth: 90,
                    position: 'sticky',
                    top: 0,
                    // 冻结列同时吸附左边缘；层叠序高于普通表头，避免被滚动中的列盖住
                    left: isFrozen ? colOffsets[colIdx] : undefined,
                    zIndex: isFrozen ? 6 : 5,
                    background: headerBg,
                    borderBottom: '1px solid var(--editor-border, #e2e8f0)',
                    borderRight: isLastFrozen
                      ? '1px solid var(--editor-border, #cbd5e1)'
                      : '1px solid var(--editor-border, #e2e8f0)',
                    boxShadow: dropIndicator,
                    padding: '4px 8px',
                    textAlign: 'left',
                    fontWeight: 600,
                    fontSize: 12,
                    color: 'var(--editor-text, #1e293b)',
                    userSelect: 'none',
                    cursor: colDrag ? 'grabbing' : 'grab',
                    transition: 'background 0.15s ease',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', position: 'relative' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, overflow: 'hidden' }}>
                      {meta.icon}
                      {isFrozen && (
                        <Pin size={11} color="var(--editor-text-muted, #94a3b8)" style={{ flexShrink: 0 }} />
                      )}
                      {editingColNameId === col.id ? (
                        <input
                          type="text"
                          data-no-drag
                          value={colNameInput}
                          autoFocus
                          onChange={(e) => setColNameInput(e.target.value)}
                          onBlur={() => {
                            if (colNameInput.trim()) {
                              onUpdateColumn(col.id, { name: colNameInput.trim() });
                            }
                            setEditingColNameId(null);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              if (colNameInput.trim()) {
                                onUpdateColumn(col.id, { name: colNameInput.trim() });
                              }
                              setEditingColNameId(null);
                            } else if (e.key === 'Escape') {
                              setEditingColNameId(null);
                            }
                          }}
                          onClick={(e) => e.stopPropagation()}
                          style={{
                            width: '100%',
                            fontSize: 12,
                            padding: '1px 4px',
                            border: '1px solid var(--editor-accent, #3b82f6)',
                            borderRadius: 3,
                            outline: 'none',
                          }}
                        />
                      ) : (
                        <Tooltip content={isOptionField ? '单击编辑选项 · 拖拽换列 · 双击名称重命名' : '拖拽表头可换列 · 双击名称重命名'} disabled={Boolean(colDrag)} side="bottom" sideOffset={4}>
                          <span
                            onDoubleClick={(e) => {
                              e.stopPropagation();
                              setColNameInput(col.name);
                              setEditingColNameId(col.id);
                            }}
                            style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', cursor: 'pointer' }}
                          >
                            {col.name}
                          </span>
                        </Tooltip>
                      )}

                      {/* 排序状态指示图标：多字段时显示优先级角标 */}
                      {sortRuleForCol && (
                        <Tooltip content={`第 ${sortPriority} 排序字段 · ${sortRuleForCol.direction === 'asc' ? '升序' : '降序'}`} side="top" sideOffset={4}>
                          <span
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 2,
                              color: 'var(--editor-accent, #3b82f6)',
                              fontSize: 10,
                            }}
                          >
                            {sortRuleForCol.direction === 'asc' ? <ArrowUpNarrowWide size={13} /> : <ArrowDownWideNarrow size={13} />}
                            {sortRules.length > 1 && sortPriority}
                          </span>
                        </Tooltip>
                      )}
                    </div>

                    {/* 列操作菜单唤起按钮 */}
                    <Tooltip content="字段配置与操作" side="bottom" sideOffset={4}>
                      <button
                        type="button"
                        data-no-drag
                        className="nb-bitable-btn-ghost"
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (isMenuOpen) {
                            closeColumnMenu();
                            return;
                          }
                          const anchor = getAnchorRect(headerCellRefs.current.get(col.id));
                          if (anchor) {
                            setColumnMenu({
                              colId: col.id,
                              anchor,
                              trigger: e.currentTarget as HTMLElement,
                            });
                          }
                        }}
                        style={{
                          padding: '2px',
                          background: isMenuOpen ? 'var(--editor-bg, #f1f5f9)' : undefined,
                        }}
                        aria-label={`${col.name}字段配置与操作`}
                      >
                        <MoreHorizontal size={13} />
                      </button>
                    </Tooltip>

                    {/* 拖拽列宽调整把手 */}
                    <div
                      data-no-drag
                      className="nb-bitable-grid-col-resizer"
                      onPointerDown={(e) => handleResizeStart(e, col)}
                    />

                    {/* 列配置浮动菜单（Portal 渲染，避免被滚动容器裁剪；宽度设为 240px 保证中文日期/时间格式单行完整展示） */}
                    {isMenuOpen && columnMenu && (
                      <FloatingPanel
                        anchor={columnMenu.anchor}
                        trigger={columnMenu.trigger}
                        width={240}
                        gap={1}
                        align="right"
                        // 菜单整体滚动会让二级菜单与一级项错位，滚动即收起
                        onScroll={() => setDatetimeSubmenu(null)}
                        onClose={() => closeColumnMenu()}
                      >
                        <button
                          type="button"
                          className="nb-bitable-menu-item"
                          onClick={() => {
                            setColNameInput(col.name);
                            setEditingColNameId(col.id);
                            closeColumnMenu();
                          }}
                        >
                          <Edit2 size={13} />
                          <span>重命名列</span>
                        </button>

                        {/* 单选 / 多选中列表头：直接进入选项管理 */}
                        {isOptionField && (
                          <button
                            type="button"
                            className="nb-bitable-menu-item"
                            onClick={() => {
                              const anchor = getAnchorRect(headerCellRefs.current.get(col.id));
                              const th = headerCellRefs.current.get(col.id);
                              if (anchor && th) {
                                setOptionsEditor({ colId: col.id, anchor, trigger: th });
                              }
                              closeColumnMenu();
                            }}
                          >
                            {col.type === 'select' ? <Tag size={13} /> : <Tags size={13} />}
                            <span>编辑标签选项</span>
                          </button>
                        )}

                        <div style={{ height: 1, background: 'var(--editor-border, #f1f5f9)', margin: '3px 0' }} />

                        {/* 移动列位置 (向左移动 / 向右移动) */}
                        {onMoveColumn && (
                          <>
                            <div style={{ display: 'flex', gap: 4 }}>
                              <button
                                type="button"
                                disabled={colIdx === 0}
                                className="nb-bitable-btn-secondary"
                                onClick={() => {
                                  onMoveColumn(col.id, 'left');
                                  closeColumnMenu();
                                }}
                                style={{
                                  flex: 1,
                                  gap: 4,
                                  padding: '5px 6px',
                                  fontSize: 11,
                                  opacity: colIdx === 0 ? 0.4 : 1,
                                }}
                              >
                                <MoveLeft size={12} />
                                <span>向左移动</span>
                              </button>

                              <button
                                type="button"
                                disabled={colIdx === columns.length - 1}
                                className="nb-bitable-btn-secondary"
                                onClick={() => {
                                  onMoveColumn(col.id, 'right');
                                  closeColumnMenu();
                                }}
                                style={{
                                  flex: 1,
                                  gap: 4,
                                  padding: '5px 6px',
                                  fontSize: 11,
                                  opacity: colIdx === columns.length - 1 ? 0.4 : 1,
                                }}
                              >
                                <MoveRight size={12} />
                                <span>向右移动</span>
                              </button>
                            </div>
                            <div style={{ height: 1, background: 'var(--editor-border, #f1f5f9)', margin: '3px 0' }} />
                          </>
                        )}

                        {/* 多行文本专有的显示与格式配置（列级设置，对该列所有单元格生效） */}
                        {col.type === 'longText' && (() => {
                          const ltConfig = resolveLongTextConfig(col);
                          return (
                            <>
                              <div style={{ height: 1, background: 'var(--editor-border, #f1f5f9)', margin: '3px 0' }} />
                              <div style={{ padding: '2px 8px', fontSize: 10, color: 'var(--editor-text-muted, #94a3b8)' }}>
                                显示模式
                              </div>
                              <div style={{ display: 'flex', gap: 4 }}>
                                {DISPLAY_MODE_OPTIONS.map((opt) => {
                                  const active = ltConfig.displayMode === opt.id;
                                  return (
                                    <Tooltip key={opt.id} content={opt.hint} side="top" sideOffset={4}>
                                      <button
                                        type="button"
                                        className={active ? 'nb-bitable-btn-primary' : 'nb-bitable-btn-secondary'}
                                        onClick={() => {
                                          onUpdateColumn(col.id, {
                                            longText: { ...ltConfig, displayMode: opt.id },
                                          });
                                          closeColumnMenu();
                                        }}
                                        style={{
                                          flex: 1,
                                          padding: '4px 6px',
                                          fontSize: 11,
                                          fontWeight: active ? 600 : 400,
                                        }}
                                      >
                                        {opt.label}
                                      </button>
                                    </Tooltip>
                                  );
                                })}
                              </div>

                              <Tooltip content="开启后以富文本方式编辑与渲染，支持加粗、代码块等 Markdown 语法" side="bottom" sideOffset={4}>
                                <button
                                  type="button"
                                  className="nb-bitable-menu-item"
                                  onClick={() => {
                                    onUpdateColumn(col.id, {
                                      longText: { ...ltConfig, markdown: !ltConfig.markdown },
                                    });
                                    closeColumnMenu();
                                  }}
                                  style={{
                                    fontSize: 11,
                                    color: ltConfig.markdown ? 'var(--editor-accent, #3b82f6)' : undefined,
                                  }}
                                >
                                <span
                                  style={{
                                    width: 12,
                                    height: 12,
                                    borderRadius: 3,
                                    border: ltConfig.markdown
                                      ? 'none'
                                      : '1.5px solid var(--editor-border, #cbd5e1)',
                                    background: ltConfig.markdown ? 'var(--editor-accent, #3b82f6)' : 'transparent',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    color: '#ffffff',
                                    flexShrink: 0,
                                  }}
                                >
                                  {ltConfig.markdown && <Check size={10} strokeWidth={3.5} />}
                                </span>
                                <span>Markdown 富文本</span>
                              </button>
                            </Tooltip>
                          </>
                          );
                        })()}

                        {/* 日期时间字段专有的显示格式（列级设置，对该列所有单元格生效） */}
                        {isDateTimeFieldType(col.type) && (() => {
                          const dtConfig = resolveDateTimeConfig(col);
                          const showDateFormat = col.type === 'date' || col.type === 'dateTime';
                          const showTimeFormat = col.type === 'time' || col.type === 'dateTime';
                          return (
                            <>
                              <div style={{ height: 1, background: 'var(--editor-border, #f1f5f9)', margin: '3px 0' }} />
                              {showDateFormat && (
                                <>
                                  <div style={{ padding: '2px 8px', fontSize: 10, color: 'var(--editor-text-muted, #94a3b8)' }}>
                                    日期格式
                                  </div>
                                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
                                    {DATE_FORMAT_OPTIONS.map((opt) => {
                                      const active = dtConfig.dateFormat === opt.id;
                                      return (
                                        <Tooltip key={opt.id} content={opt.label} side="top" sideOffset={4}>
                                          <button
                                            type="button"
                                            className={active ? 'nb-bitable-btn-primary' : 'nb-bitable-btn-secondary'}
                                            onClick={() => {
                                              onUpdateColumn(col.id, {
                                                dateTime: { ...dtConfig, dateFormat: opt.id },
                                              });
                                              closeColumnMenu();
                                            }}
                                            style={{
                                              padding: '4px 5px',
                                              fontSize: 11,
                                              fontWeight: active ? 600 : 400,
                                              whiteSpace: 'nowrap',
                                            }}
                                          >
                                            {opt.sample}
                                          </button>
                                        </Tooltip>
                                      );
                                    })}
                                  </div>
                                </>
                              )}

                              {showTimeFormat && (
                                <>
                                  <div style={{ padding: '2px 8px', fontSize: 10, color: 'var(--editor-text-muted, #94a3b8)' }}>
                                    时间格式
                                  </div>
                                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
                                    {TIME_FORMAT_OPTIONS.map((opt) => {
                                      const active = dtConfig.timeFormat === opt.id;
                                      return (
                                        <Tooltip key={opt.id} content={opt.label} side="top" sideOffset={4}>
                                          <button
                                            type="button"
                                            className={active ? 'nb-bitable-btn-primary' : 'nb-bitable-btn-secondary'}
                                            onClick={() => {
                                              onUpdateColumn(col.id, {
                                                dateTime: { ...dtConfig, timeFormat: opt.id },
                                              });
                                              closeColumnMenu();
                                            }}
                                            style={{
                                              padding: '4px 5px',
                                              fontSize: 11,
                                              fontWeight: active ? 600 : 400,
                                              whiteSpace: 'nowrap',
                                            }}
                                          >
                                            {opt.sample}
                                          </button>
                                        </Tooltip>
                                      );
                                    })}
                                  </div>
                                </>
                              )}
                            </>
                          );
                        })()}

                        {/* 修改字段类型列表 */}
                        <div style={{ padding: '2px 8px', fontSize: 10, color: 'var(--editor-text-muted, #94a3b8)' }}>
                          更改字段类型
                        </div>
                        <div
                          // 列表滚动会让一级项与右侧二级菜单错位，滚动时直接收起二级菜单
                          onScroll={() => setDatetimeSubmenu(null)}
                          style={{ maxHeight: 160, overflowY: 'auto' }}
                        >
                          {ALL_FIELD_TYPES.map((t) => {
                            const tMeta = getFieldTypeMeta(t);
                            const isCurrent = col.type === t;
                            return (
                              <button
                                key={t}
                                type="button"
                                className="nb-bitable-menu-item"
                                // 鼠标移到别的类型项上时收起二级菜单，避免残留一个孤儿浮层
                                onMouseEnter={() => setDatetimeSubmenu(null)}
                                onClick={() => {
                                  onUpdateColumn(col.id, buildFieldTypePatch(col, t));
                                  closeColumnMenu();
                                }}
                                style={{
                                  background: isCurrent ? 'var(--editor-bg, #f1f5f9)' : undefined,
                                  fontSize: 11,
                                }}
                              >
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                  {tMeta.icon}
                                  <span>{tMeta.label}</span>
                                </div>
                              </button>
                            );
                          })}

                          {/* 日期与时间：一级项，悬停或点击在其右侧延伸出二级菜单 */}
                          <button
                            ref={datetimeItemRef}
                            type="button"
                            className={[
                              'nb-bitable-menu-item',
                              'has-submenu',
                              datetimeSubmenu ? 'is-submenu-open' : '',
                            ].filter(Boolean).join(' ')}
                            // 桌面端级联菜单用 hover 打开最顺手；click 作为兜底，触屏不是主场景
                            onMouseEnter={openDatetimeSubmenu}
                            onClick={(e) => {
                              e.stopPropagation();
                              openDatetimeSubmenu();
                            }}
                            style={{
                              background:
                                isDateTimeFieldType(col.type) && !datetimeSubmenu
                                  ? 'var(--editor-bg, #f1f5f9)'
                                  : undefined,
                              fontSize: 11,
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <CalendarClock size={13} color="#f59e0b" />
                              <span>日期与时间</span>
                            </div>
                            <ChevronRight size={12} style={{ opacity: 0.55, flexShrink: 0 }} />
                          </button>
                        </div>

                        {/* 二级菜单：从一级项右侧延伸；贴边时由 FloatingPanel 自动翻向左侧 */}
                        {datetimeSubmenu && (
                          <FloatingPanel
                            anchor={datetimeSubmenu.anchor}
                            trigger={datetimeSubmenu.trigger}
                            placement="side"
                            width={150}
                            gap={2}
                            onClose={() => setDatetimeSubmenu(null)}
                          >
                            {DATETIME_FIELD_TYPES.map((t) => {
                              const tMeta = getFieldTypeMeta(t);
                              const isCurrent = col.type === t;
                              return (
                                <button
                                  key={t}
                                  type="button"
                                  className="nb-bitable-menu-item"
                                  onClick={() => {
                                    onUpdateColumn(col.id, buildFieldTypePatch(col, t));
                                    closeColumnMenu();
                                  }}
                                  style={{
                                    background: isCurrent ? 'var(--editor-bg, #f1f5f9)' : undefined,
                                    fontSize: 11,
                                  }}
                                >
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                    {tMeta.icon}
                                    <span>{tMeta.label}</span>
                                  </div>
                                </button>
                              );
                            })}
                          </FloatingPanel>
                        )}

                        <div style={{ height: 1, background: 'var(--editor-border, #f1f5f9)', margin: '3px 0' }} />

                        <button
                          type="button"
                          className="nb-bitable-menu-item"
                          onClick={() => {
                            onAddColumn('left', col.id);
                            closeColumnMenu();
                          }}
                          style={{ fontSize: 11 }}
                        >
                          <ArrowLeft size={12} />
                          <span>在左侧插入列</span>
                        </button>

                        <button
                          type="button"
                          className="nb-bitable-menu-item"
                          onClick={() => {
                            onAddColumn('right', col.id);
                            closeColumnMenu();
                          }}
                          style={{ fontSize: 11 }}
                        >
                          <ArrowRight size={12} />
                          <span>在右侧插入列</span>
                        </button>

                        {onClearColumn && (
                          <button
                            type="button"
                            className="nb-bitable-menu-item"
                            onClick={() => {
                              onClearColumn(col.id);
                              closeColumnMenu();
                              showToast('已清空该列所有数据');
                            }}
                            style={{ fontSize: 11, color: 'var(--editor-text-muted, #64748b)' }}
                          >
                            <Eraser size={12} />
                            <span>清空此列数据</span>
                          </button>
                        )}

                        <div style={{ height: 1, background: 'var(--editor-border, #f1f5f9)', margin: '3px 0' }} />

                        <button
                          type="button"
                          className="nb-bitable-btn-danger"
                          style={{ width: '100%', justifyContent: 'flex-start' }}
                          onClick={() => {
                            onDeleteColumn(col.id);
                            closeColumnMenu();
                          }}
                        >
                          <Trash2 size={14} />
                          <span>删除此列</span>
                        </button>
                      </FloatingPanel>
                    )}
                  </div>
                </th>
              );
            })}

            {/* 新增列按钮表头 */}
            <th
              style={{
                width: 44,
                minWidth: 44,
                position: 'sticky',
                top: 0,
                zIndex: 5,
                background: 'var(--editor-surface, #f8fafc)',
                borderBottom: '1px solid var(--editor-border, #e2e8f0)',
                padding: '4px',
                textAlign: 'center',
              }}
            >
              <Tooltip content="添加新列" side="bottom" sideOffset={4}>
                <button
                  type="button"
                  className="nb-bitable-btn-ghost"
                  onClick={() => onAddColumn('right')}
                  aria-label="添加新列"
                  style={{ padding: '4px' }}
                >
                  <Plus size={14} />
                </button>
              </Tooltip>
            </th>
          </tr>
        </thead>

        {/* 表格记录行内容 (树形子任务、分组标题与选区渲染) */}
        <tbody ref={tbodyRef}>
          {gridItems.map((item, itemIndex) => {
            // 分组标题行：显示分组名称与记录数，支持展开/折叠与组间间距
            if (item.type === 'group') {
              const isCollapsed = collapsedGroupKeys.has(item.key);
              const isFirstGroup = itemIndex === 0 || !gridItems.slice(0, itemIndex).some((i) => i.type === 'group');
              return (
                <React.Fragment key={`group-${item.key}`}>
                  {!isFirstGroup && (
                    <tr aria-hidden="true" style={{ height: 10 }}>
                      <td
                        colSpan={columns.length + 2}
                        style={{
                          border: 'none',
                          padding: 0,
                          background: 'transparent',
                        }}
                      />
                    </tr>
                  )}
                  <tr
                    style={{
                      height: 36,
                      background: 'var(--editor-surface, #f8fafc)',
                    }}
                  >
                    <td
                      colSpan={columns.length + 2}
                      onClick={() => toggleGroupCollapse(item.key)}
                      style={{
                        borderBottom: '1px solid var(--editor-border, #e2e8f0)',
                        borderTop: isFirstGroup ? '1px solid var(--editor-border, #e2e8f0)' : undefined,
                        padding: '0 12px',
                        cursor: 'pointer',
                        background: 'var(--editor-surface, #f8fafc)',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          height: '100%',
                        }}
                      >
                        <button
                          type="button"
                          className="nb-bitable-btn-ghost"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleGroupCollapse(item.key);
                          }}
                          style={{
                            padding: 2,
                            color: 'var(--editor-text-muted, #64748b)',
                          }}
                        >
                          {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                        </button>

                        {item.color ? (
                          <OptionBadge option={{ id: item.key, label: item.label, color: item.color }} />
                        ) : (
                          <span
                            style={{
                              fontSize: 12,
                              fontWeight: 600,
                              color: 'var(--editor-text, #1e293b)',
                            }}
                          >
                            {item.label}
                          </span>
                        )}

                        <span
                          style={{
                            fontSize: 12,
                            color: 'var(--editor-text-muted, #94a3b8)',
                          }}
                        >
                          总数 {item.count}
                        </span>
                      </div>
                    </td>
                  </tr>
                </React.Fragment>
              );
            }

            const { row, depth, hasChildren, isCollapsed, rowNumber } = item.treeNode;
            const { instanceKey } = item;
            const rowSlotIdx = rowSlotIndex.get(instanceKey) ?? -1;
            const rIdx = rowSlotIdx >= 0 ? rowSlotIdx : (rowIdxMap.get(instanceKey) ?? -1);
            const isRowSelected =
              normalizedSelection !== null &&
              selection.type === 'row' &&
              rIdx >= normalizedSelection.minRowIdx &&
              rIdx <= normalizedSelection.maxRowIdx;
            const isRowDragging = rowDrag?.fromIdx === rowSlotIdx;

            // 落点指示线：槽位落在本行上方画顶边线，落到末行之后画底边线
            const rowIndicator = rowSlotIdx >= 0 ? getRowIndicator(rowSlotIdx) : null;
            // 把指示线画在每个单元格上而不是 tr 上：tr 的 box-shadow 在浏览器中渲染不可靠
            // （容易被 td 背景盖住、且部分浏览器直接忽略 tr 的 box-shadow）
            const rowDropShadow =
              rowIndicator === 'top'
                ? 'inset 0 2px 0 #3b82f6'
                : rowIndicator === 'bottom'
                  ? 'inset 0 -2px 0 #3b82f6'
                  : undefined;

            return (
              <tr
                key={instanceKey}
                ref={(el) => {
                  if (el) rowRefs.current.set(instanceKey, el);
                  else rowRefs.current.delete(instanceKey);
                }}
                style={{
                  // 存在全显示多行文本列时，height 退化为最小高度，实际行高由内容撑开
                  height: hasFullLongTextColumn ? undefined : 38,
                  minHeight: 38,
                  background: isRowSelected ? 'rgba(59, 130, 246, 0.08)' : 'var(--editor-surface, #ffffff)',
                  transition: 'background var(--transition-fast)',
                  // 被拖起的行整体压暗，明确「哪一行正在被搬运」
                  opacity: isRowDragging ? 0.45 : 1,
                }}
              >
                {/* 序号列单元格 (点击选中整行，拖拽换行，双击展开详情) */}
                <td
                  onMouseDown={(e) => {
                    e.stopPropagation();
                    if (rowSlotIdx >= 0) startRowDrag(e, rowSlotIdx);
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    // 拖拽结束紧跟的 click 不应再改变选区
                    if (consumeRowDraggedFlag()) return;
                    if (e.shiftKey && selection.type === 'row') {
                      setSelection({
                        type: 'row',
                        startRowId: selection.startRowId,
                        endRowId: instanceKey,
                      });
                    } else {
                      setSelection({ type: 'row', startRowId: instanceKey, endRowId: instanceKey });
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!isRowSelected) {
                      setSelection({ type: 'row', startRowId: instanceKey, endRowId: instanceKey });
                    }
                    setCellContextMenu({
                      x: e.clientX,
                      y: e.clientY,
                      targetRowId: row.id,
                      targetColId: columns[0]?.id || '',
                    });
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    if (onOpenRecord) onOpenRecord(row.id);
                  }}
                  style={{
                    position: 'sticky',
                    left: 0,
                    zIndex: 2,
                    // 行头横向吸附在左侧，同样必须用不透明底色，否则横向滚动时右侧单元格内容会透出来
                    background: isRowSelected
                      ? opaqueTint(ROW_HEADER_SELECTED_TINT)
                      : 'var(--editor-surface, #f8fafc)',
                    borderBottom: '1px solid var(--editor-border, #f1f5f9)',
                    borderRight: '1px solid var(--editor-border, #e2e8f0)',
                    fontSize: 12,
                    color: 'var(--editor-text-muted, #94a3b8)',
                    textAlign: 'center',
                    padding: 0,
                    cursor: rowDrag ? 'grabbing' : rowDragEnabled ? 'grab' : 'pointer',
                    // sticky 单元格有自己的背景色，指示线必须直接画在它上面，否则会被自身背景盖掉
                    boxShadow: rowDropShadow,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: '100%',
                      height: '100%',
                      position: 'relative',
                    }}
                  >
                    <Tooltip
                      content={
                        !rowDragEnabled
                          ? '存在排序规则时行序由排序决定，无法手动拖动'
                          : isGrouped
                            ? '拖拽可在分组内换行 · 单击选中整行 · 双击展开详情'
                            : '拖拽行头可换序 · 单击选中整行 · 双击展开详情'
                      }
                      disabled={Boolean(rowDrag)}
                      side="right"
                      sideOffset={4}
                    >
                      <span style={{ cursor: 'inherit', display: 'inline-block', width: '100%', lineHeight: 'inherit' }}>{rowNumber}</span>
                    </Tooltip>

                    {/* 行快捷操作 (展开详情、升级、降级、添加子任务、向上插入、向下插入、删除) */}
                    {/* data-no-drag：这些按钮位于行头内部，但按下时不应触发拖拽换行 */}
                    <div
                      data-no-drag
                      style={{
                        display: isRowSelected ? 'flex' : 'none',
                        position: 'absolute',
                        left: '100%',
                        top: '50%',
                        transform: 'translateY(-50%)',
                        zIndex: 99,
                        background: 'var(--editor-surface, #ffffff)',
                        border: '1px solid var(--editor-border, #cbd5e1)',
                        borderRadius: 7,
                        boxShadow: '0 6px 18px rgba(15,23,42,0.14)',
                        padding: '4px 6px',
                        gap: 3,
                        alignItems: 'center',
                        marginLeft: 4,
                      }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      {onOpenRecord && (
                        <Tooltip content="展开记录详情" side="top" sideOffset={4}>
                          <button
                            type="button"
                            aria-label="展开记录详情"
                            className="nb-bitable-row-action-btn"
                            onClick={() => onOpenRecord(row.id)}
                            style={{ color: 'var(--editor-accent, #3b82f6)' }}
                          >
                            <Maximize2 size={14} />
                          </button>
                        </Tooltip>
                      )}
                      {onOutdentRow && (
                        <Tooltip
                          content={row.parentId ? '升级为上一级' : '该行已是第一级'}
                          shortcut={row.parentId ? 'Shift+Tab' : undefined}
                          side="top"
                          sideOffset={4}
                          disabled={!row.parentId}
                        >
                          <button
                            type="button"
                            aria-label="升级为上一级"
                            disabled={!row.parentId}
                            className="nb-bitable-row-action-btn"
                            onClick={() => onOutdentRow(row.id)}
                            style={{ color: 'var(--editor-text, #334155)' }}
                          >
                            <IndentDecrease size={14} />
                          </button>
                        </Tooltip>
                      )}
                      {onIndentRow && (
                        <Tooltip content="降级为子任务" shortcut="Tab" side="top" sideOffset={4}>
                          <button
                            type="button"
                            aria-label="降级为子任务"
                            className="nb-bitable-row-action-btn"
                            onClick={() => handleIndentRowWithExpand(row.id)}
                            style={{ color: 'var(--editor-text, #334155)' }}
                          >
                            <IndentIncrease size={14} />
                          </button>
                        </Tooltip>
                      )}
                      {onAddSubRow && (
                        <Tooltip content="添加子任务" side="top" sideOffset={4}>
                          <button
                            type="button"
                            aria-label="添加子任务"
                            className="nb-bitable-row-action-btn"
                            onClick={() => handleAddSubRowWithExpand(row.id)}
                            style={{ color: 'var(--editor-accent, #3b82f6)' }}
                          >
                            <CornerDownRight size={14} />
                          </button>
                        </Tooltip>
                      )}
                      {onInsertRowAbove && (
                        <Tooltip content="在上方插入行" side="top" sideOffset={4}>
                          <button
                            type="button"
                            aria-label="在上方插入行"
                            className="nb-bitable-row-action-btn"
                            onClick={() => onInsertRowAbove(row.id)}
                            style={{ color: 'var(--editor-text, #334155)' }}
                          >
                            <ArrowUp size={14} />
                          </button>
                        </Tooltip>
                      )}
                      {onInsertRowBelow && (
                        <Tooltip content="在下方插入行" side="top" sideOffset={4}>
                          <button
                            type="button"
                            aria-label="在下方插入行"
                            className="nb-bitable-row-action-btn"
                            onClick={() => onInsertRowBelow(row.id)}
                            style={{ color: 'var(--editor-text, #334155)' }}
                          >
                            <ArrowDown size={14} />
                          </button>
                        </Tooltip>
                      )}
                      <Tooltip content="删除该行" side="top" sideOffset={4}>
                        <button
                          type="button"
                          aria-label="删除该行"
                          className="nb-bitable-row-action-btn"
                          onClick={() => onDeleteRow(row.id)}
                          style={{ color: '#ef4444' }}
                        >
                          <Trash2 size={14} />
                        </button>
                      </Tooltip>
                    </div>
                  </div>
                </td>

                {/* 各单元格内容 (支持矩形跨单元格选区、填充柄与悬浮菜单) */}
                {columns.map((col, colIdx) => {
                  const cIdx = colIdx;
                  const isCellSelected =
                    normalizedSelection !== null &&
                    rIdx >= normalizedSelection.minRowIdx &&
                    rIdx <= normalizedSelection.maxRowIdx &&
                    cIdx >= normalizedSelection.minColIdx &&
                    cIdx <= normalizedSelection.maxColIdx;

                  const isAnchor =
                    normalizedSelection !== null &&
                    rIdx === normalizedSelection.anchorRowIdx &&
                    cIdx === normalizedSelection.anchorColIdx;

                  const isColSelected =
                    normalizedSelection !== null &&
                    selection.type === 'col' &&
                    cIdx >= normalizedSelection.minColIdx &&
                    cIdx <= normalizedSelection.maxColIdx;

                  const isTopEdge = isCellSelected && rIdx === normalizedSelection.minRowIdx;
                  const isBottomEdge = isCellSelected && rIdx === normalizedSelection.maxRowIdx;
                  const isLeftEdge = isCellSelected && cIdx === normalizedSelection.minColIdx;
                  const isRightEdge = isCellSelected && cIdx === normalizedSelection.maxColIdx;
                  const isBottomRightCorner = isCellSelected && isBottomEdge && isRightEdge;

                  // 填充预览区域判定
                  const isInFillPreview =
                    fillPreview !== null &&
                    rIdx >= fillPreview.fromRow &&
                    rIdx <= fillPreview.toRow &&
                    cIdx >= fillPreview.fromCol &&
                    cIdx <= fillPreview.toCol;
                  const isFillTop = isInFillPreview && rIdx === fillPreview.fromRow;
                  const isFillBottom = isInFillPreview && rIdx === fillPreview.toRow;
                  const isFillLeft = isInFillPreview && cIdx === fillPreview.fromCol;
                  const isFillRight = isInFillPreview && cIdx === fillPreview.toCol;

                  const isFirstCol = colIdx === 0;
                  const isFrozen = colIdx < stickyCount;
                  const isLastFrozen = isFrozen && colIdx === stickyCount - 1;
                  const isExpandedLongText =
                    col.type === 'longText' && resolveLongTextConfig(col).displayMode === 'full';

                  // 边框阴影组合
                  const shadows: string[] = [];
                  if (rowDropShadow) shadows.push(rowDropShadow);
                  if (isCellSelected) {
                    if (isTopEdge) shadows.push('inset 0 2px 0 0 var(--editor-accent, #3b82f6)');
                    if (isBottomEdge) shadows.push('inset 0 -2px 0 0 var(--editor-accent, #3b82f6)');
                    if (isLeftEdge) shadows.push('inset 2px 0 0 0 var(--editor-accent, #3b82f6)');
                    if (isRightEdge) shadows.push('inset -2px 0 0 0 var(--editor-accent, #3b82f6)');
                  }
                  if (isInFillPreview) {
                    if (isFillTop) shadows.push('inset 0 2px 0 0 #60a5fa');
                    if (isFillBottom) shadows.push('inset 0 -2px 0 0 #60a5fa');
                    if (isFillLeft) shadows.push('inset 2px 0 0 0 #60a5fa');
                    if (isFillRight) shadows.push('inset -2px 0 0 0 #60a5fa');
                  }

                  let cellBg = 'inherit';
                  if (isInFillPreview) {
                    cellBg = 'rgba(59, 130, 246, 0.15)';
                  } else if (isCellSelected) {
                    cellBg =
                      isAnchor && !normalizedSelection.isSingleCell
                        ? 'rgba(59, 130, 246, 0.04)'
                        : 'rgba(59, 130, 246, 0.08)';
                  } else if (isColSelected) {
                    cellBg = 'rgba(59, 130, 246, 0.05)';
                  }

                  // 冻结列脱离文档流吸附在左侧，底色必须完全不透明，
                  // 否则横向滚动时被它盖住的单元格会透出来，出现「文字重影」
                  const solidCellBg = isFrozen
                    ? isInFillPreview
                      ? '#dbe9fd'
                      : isCellSelected
                        ? '#e7effd'
                        : isColSelected
                          ? '#f2f6fe'
                          : isRowSelected
                            ? '#eef4fe'
                            : 'var(--editor-surface, #ffffff)'
                    : cellBg;

                  return (
                    <td
                      key={col.id}
                      data-cell-row-idx={rIdx}
                      data-cell-col-idx={cIdx}
                      onMouseDown={(e) => handleCellMouseDown(e, instanceKey, col.id)}
                      onMouseEnter={() => handleCellMouseEnter(instanceKey, col.id)}
                      onContextMenu={(e) => handleCellContextMenu(e, instanceKey, col.id)}
                      style={{
                        // 内容不能反过来撑大列宽，否则触摸缩窄后仍会被长文本顶回原宽度。
                        maxWidth: col.width || 160,
                        borderBottom: '1px solid var(--editor-border, #f1f5f9)',
                        borderRight: isLastFrozen
                          ? '1px solid var(--editor-border, #cbd5e1)'
                          : '1px solid var(--editor-border, #f1f5f9)',
                        padding: 0,
                        height: 38,
                        verticalAlign: isExpandedLongText ? 'top' : 'middle',
                        // 冻结列改为 sticky 并吸附到左侧累计偏移处；
                        // 层级只取 1（高于随滚动平移的普通单元格即可），
                        // 保证序号列选中时弹出的行操作条（序号列层级更高）能浮在冻结列之上
                        position: isFrozen ? 'sticky' : 'relative',
                        left: isFrozen ? colOffsets[colIdx] : undefined,
                        zIndex: isFrozen ? 1 : undefined,
                        overflow: 'visible',
                        background: solidCellBg,
                        boxShadow: shadows.length > 0 ? shadows.join(', ') : undefined,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: isExpandedLongText ? 'flex-start' : 'center',
                          width: '100%',
                          height: isExpandedLongText ? 'auto' : '100%',
                          position: 'relative',
                          overflow: 'visible',
                        }}
                      >
                        {/* 第一列渲染子行层级缩进与折叠展开箭头 */}
                        {isFirstCol && (
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              paddingLeft: depth * 18 + 4,
                              marginRight: 2,
                            }}
                          >
                            {hasChildren ? (
                              <button
                                type="button"
                                className="nb-bitable-btn-ghost"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleCollapse(row.id);
                                }}
                                style={{
                                  padding: 1,
                                  color: 'var(--editor-text-muted, #64748b)',
                                }}
                              >
                                {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                              </button>
                            ) : depth > 0 ? (
                              <CornerDownRight size={11} color="var(--editor-text-muted, #94a3b8)" style={{ opacity: 0.7 }} />
                            ) : null}
                          </div>
                        )}

                        {/* 聚焦范围：在本单元格内点按/双击进入编辑时，移动端允许编辑框弹出键盘 */}
                        <div
                          data-nb-focus-scope=""
                          style={{
                            flex: 1,
                            minWidth: 0,
                            height: isExpandedLongText ? 'auto' : '100%',
                            position: 'relative',
                            overflow: 'visible',
                          }}
                        >
                          <BitableCellEditor
                            ref={selection.type === 'range' && isAnchor && normalizedSelection?.isSingleCell ? selectedCellEditorRef : undefined}
                            column={col}
                            value={row[col.id]}
                            onChange={(newVal) => onUpdateRow(row.id, col.id, newVal)}
                            onManageColumnOption={onManageColumnOption}
                          />
                        </div>
                      </div>

                      {/* 选区右下角 Excel 风格填充柄 */}
                      {isBottomRightCorner && normalizedSelection && (
                        <Tooltip content="拖拽自动填充 · 双击向下快速填充" side="bottom" sideOffset={4}>
                          <div
                            data-fill-handle
                            onMouseDown={(e) => startFillDrag(e, normalizedSelection)}
                            onDoubleClick={(e) => handleDoubleClickFill(e, normalizedSelection)}
                            style={{
                              position: 'absolute',
                              right: -4,
                              bottom: -4,
                              width: 7,
                              height: 7,
                              background: 'var(--editor-accent, #3b82f6)',
                              border: '1px solid #ffffff',
                              borderRadius: 1,
                              cursor: 'crosshair',
                              zIndex: 10,
                              boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
                            }}
                            className="nb-bitable-fill-handle"
                          />
                        </Tooltip>
                      )}
                    </td>
                  );
                })}

                {/* 尾部空白 */}
                <td
                  style={{
                    borderBottom: '1px solid var(--editor-border, #f1f5f9)',
                    boxShadow: rowDropShadow,
                  }}
                />
              </tr>
            );
          })}
        </tbody>

      {/* 底部统计栏与快速添加行：放在表格末尾原位，水平方向粘在左侧避免随滚动移动 */}
      <tfoot>
        <tr>
          <td
            colSpan={columns.length + 2}
            style={{
              padding: '8px 12px',
              borderTop: '1px solid var(--editor-border, #e2e8f0)',
              background: 'var(--editor-surface, #ffffff)',
            }}
          >
            {/* 水平粘性容器：表格横向滚动时，「添加一行记录」按钮始终固定在视口左侧可见位置 */}
            <div
              style={{
                position: 'sticky',
                left: 12,
                display: 'inline-flex',
                alignItems: 'center',
                width: 'fit-content',
              }}
            >
              <button
                type="button"
                className="nb-bitable-btn-secondary"
                onClick={onAddRow}
                style={{
                  borderStyle: 'dashed',
                  padding: '5px 12px',
                  color: 'var(--editor-text-muted, #64748b)',
                  fontWeight: 500,
                }}
              >
                <Plus size={13} />
                <span>添加一行记录</span>
              </button>
            </div>
          </td>
        </tr>
      </tfoot>
    </table>
    </div>

      {/* 单选 / 多选中列表头的选项管理面板（Portal 渲染） */}
      {optionsEditor &&
        (() => {
          const targetCol = columns.find((c) => c.id === optionsEditor.colId);
          if (!targetCol) return null;
          return (
            <SelectOptionsPanel
              anchor={optionsEditor.anchor}
              trigger={optionsEditor.trigger}
              title={`编辑「${targetCol.name}」的标签选项`}
              options={targetCol.options || []}
              isMulti={targetCol.type === 'multiSelect'}
              manageable
              onAddOption={(label, color) =>
                onManageColumnOption?.(targetCol.id, {
                  type: 'add',
                  option: { id: createId('opt'), label, color },
                })
              }
              onUpdateOption={(optionId, label, color) =>
                onManageColumnOption?.(targetCol.id, { type: 'update', optionId, label, color })
              }
              onDeleteOption={(optionId) =>
                onManageColumnOption?.(targetCol.id, { type: 'delete', optionId })
              }
              onMoveOption={(optionId, direction) =>
                onManageColumnOption?.(targetCol.id, { type: 'move', optionId, direction })
              }
              onClose={() => setOptionsEditor(null)}
            />
          );
        })()}

      {/* 表头拖拽时的跟随幽灵：按抓取偏移贴合被拖列，并实时提示落点序号 */}
      {colDrag && (
        <DragGhost
          x={colDrag.x - grabOffset.x}
          y={colDrag.y - grabOffset.y + 4}
          minWidth={colDragWidth}
        >
          {columns[colDrag.fromIdx]?.name ?? ''}
          {` · 移动到第 ${slotToFinalPosition(colDrag.insertAt, colDrag.fromIdx)} 列`}
        </DragGhost>
      )}

      {/* 行头拖拽时的跟随幽灵：提示落在本组/本表的第几行 */}
      {rowDrag && (
        <DragGhost x={rowDrag.x - rowGrabOffset.x} y={rowDrag.y - rowGrabOffset.y + 4}>
          {resolveRowTitle(rowSlots[rowDrag.fromIdx]?.rowId ?? '')}
          {rowDrag.valid
            ? ` · 移动到${isGrouped ? '组内' : ''}第 ${rowDropPosition} 行`
            : ' · 此处不可放置'}
        </DragGhost>
      )}

      {/* 单元格与选区悬浮右键上下文菜单：行、列相关操作分别收进二级菜单 */}
      {cellContextMenu && (
        <BitableContextMenu
          x={cellContextMenu.x}
          y={cellContextMenu.y}
          menuRef={contextMenuRef}
          onClose={() => setCellContextMenu(null)}
          entries={[
            {
              kind: 'item',
              key: 'copy',
              icon: <Copy size={13} color="var(--editor-text-muted, #64748b)" />,
              label: '复制',
              shortcut: formatShortcut('Ctrl+C'),
              onSelect: () => {
                const payload = buildClipboardPayload();
                if (payload !== null) {
                  if (navigator.clipboard?.writeText) {
                    navigator.clipboard.writeText(payload).catch(() => {});
                  }
                  showToast(
                    normalizedSelection?.isSingleCell
                      ? '已复制单元格数据'
                      : '已复制选区数据',
                  );
                }
              },
            },
            {
              kind: 'item',
              key: 'cut',
              icon: <Scissors size={13} color="var(--editor-text-muted, #64748b)" />,
              label: '剪切',
              shortcut: formatShortcut('Ctrl+X'),
              onSelect: () => {
                const payload = buildClipboardPayload();
                if (payload !== null) {
                  if (navigator.clipboard?.writeText) {
                    navigator.clipboard.writeText(payload).catch(() => {});
                  }
                }
                clearSelectedRange();
              },
            },
            {
              kind: 'item',
              key: 'paste',
              icon: <Clipboard size={13} color="var(--editor-text-muted, #64748b)" />,
              label: '粘贴',
              shortcut: formatShortcut('Ctrl+V'),
              onSelect: async () => {
                try {
                  if (navigator.clipboard?.readText) {
                    const text = await navigator.clipboard.readText();
                    if (text) {
                      applyPaste(text);
                      return;
                    }
                  }
                } catch {
                  // fallback
                }
                showToast(formatShortcut('请使用快捷键 Ctrl+V 粘贴', '无法读取剪贴板，请检查粘贴权限'));
              },
            },
            {
              kind: 'item',
              key: 'clear-range',
              icon: <Eraser size={13} color="var(--editor-text-muted, #64748b)" />,
              label: '清空选区',
              shortcut: 'Del',
              onSelect: clearSelectedRange,
            },
            { kind: 'divider', key: 'd1' },
            {
              kind: 'submenu',
              key: 'row',
              icon: <Rows3 size={13} color="var(--editor-text-muted, #64748b)" />,
              label: '行操作',
              children: [
                onInsertRowAbove && {
                  kind: 'item',
                  key: 'row-above',
                  icon: <ArrowUp size={13} color="var(--editor-text-muted, #64748b)" />,
                  label: '在上方插入行',
                  onSelect: () => {
                    onInsertRowAbove(cellContextMenu.targetRowId);
                    showToast('已在上方插入行');
                  },
                },
                onInsertRowBelow && {
                  kind: 'item',
                  key: 'row-below',
                  icon: <ArrowDown size={13} color="var(--editor-text-muted, #64748b)" />,
                  label: '在下方插入行',
                  onSelect: () => {
                    onInsertRowBelow(cellContextMenu.targetRowId);
                    showToast('已在下方插入行');
                  },
                },
                { kind: 'divider', key: 'row-d' },
                {
                  kind: 'item',
                  key: 'row-delete',
                  icon: <Trash2 size={13} color="#ef4444" />,
                  label: '删除行',
                  danger: true,
                  onSelect: () => {
                    if (normalizedSelection && selection.type === 'row') {
                      normalizedSelection.selectedRowIds.forEach((id) => onDeleteRow(id));
                    } else {
                      onDeleteRow(cellContextMenu.targetRowId);
                    }
                    setSelection({ type: 'none' });
                    showToast('已删除行');
                  },
                },
              ],
            },
            {
              kind: 'submenu',
              key: 'col',
              icon: <Columns3 size={13} color="var(--editor-text-muted, #64748b)" />,
              label: '列操作',
              children: [
                {
                  kind: 'item',
                  key: 'col-left',
                  icon: <MoveLeft size={13} color="var(--editor-text-muted, #64748b)" />,
                  label: '在左侧插入列',
                  onSelect: () => {
                    onAddColumn('left', cellContextMenu.targetColId);
                    showToast('已在左侧插入列');
                  },
                },
                {
                  kind: 'item',
                  key: 'col-right',
                  icon: <MoveRight size={13} color="var(--editor-text-muted, #64748b)" />,
                  label: '在右侧插入列',
                  onSelect: () => {
                    onAddColumn('right', cellContextMenu.targetColId);
                    showToast('已在右侧插入列');
                  },
                },
                onClearColumn && {
                  kind: 'item',
                  key: 'col-clear',
                  icon: <Eraser size={13} color="var(--editor-text-muted, #64748b)" />,
                  label: '清空整列数据',
                  onSelect: () => {
                    onClearColumn(cellContextMenu.targetColId);
                    showToast('已清空整列数据');
                  },
                },
                { kind: 'divider', key: 'col-d' },
                {
                  kind: 'item',
                  key: 'col-delete',
                  icon: <Trash2 size={13} color="#ef4444" />,
                  label: '删除列',
                  danger: true,
                  onSelect: () => {
                    onDeleteColumn(cellContextMenu.targetColId);
                    setSelection({ type: 'none' });
                  },
                },
              ],
            },
            { kind: 'divider', key: 'd2' },
            onOpenRecord && cellContextMenu.targetRowId ? {
              kind: 'item',
              key: 'open-record',
              icon: <Maximize2 size={13} color="var(--editor-accent, #3b82f6)" />,
              label: '展开记录详情',
              onSelect: () => onOpenRecord(cellContextMenu.targetRowId),
            } : null,
          ]}
        />
      )}
    </div>
  );
}
