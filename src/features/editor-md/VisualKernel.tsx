// NoteBoard Markdown 可视化内核（S08：visual 运行时独立组件）
// 🔴 拆分目的（docs/启动性能与低内存根治计划.md §P2/S08）：
//   1. source 初始模式（大文档/用户首选）不创建 TipTap 实例——内核只在
//      文档首次进入 visual 模式时挂载，挂载后常驻（display 切换，保留撤销栈与选区）。
//   2. 初始化锁（isInitializingRef）由协调器持有并以引用共享：程序化内容设置
//      在同步作用域内加锁/解锁，不再用 50ms 时间窗忽略真实输入。
//   3. 超链接弹窗、右键菜单、气泡菜单等 visual 专属 UI 全部内聚在本组件。

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useEditorActive } from '../../core/editor/EditorActivityContext';
import { EditorContent, useEditor } from '@tiptap/react';
import { installNodeViewPortalStore } from './nodeViewPortalStore';
import type { Editor } from '@tiptap/core';
import { undoDepth as prosemirrorUndoDepth } from '@tiptap/pm/history';
import { isInTable, __pastedCells } from '@tiptap/pm/tables';
import { on, off, emit } from '../../core/emitter';
import { registerShortcut } from '../../core/shortcuts';
import { buildExtensions } from './extensions';
import { getMarkdownManager } from './serialize';
// 🔴 J2：输入热路径只暂存不可变快照（O(1)）；序列化按历史组延迟执行
import {
  stagePendingVisualSnapshot,
  flushPendingVisualSnapshot,
  hasPendingVisualSnapshot,
} from './visualSnapshot';
import { handlePastedImageFile } from './imagePaste';
import { EditorBubbleMenu, TableToolbar } from './bubbleMenu';
import { BlockDragHandle } from './blockDragHandle';
import { TableDragHandles } from './tableDragHandle';
import { PasteFormatPrompt } from './PasteFormatPrompt';
import { EditorContextMenu } from './EditorContextMenu';
import { LinkModal } from './LinkModal';
import { useDocumentStore } from '../../stores/documentStore';
import { useWindowStore } from '../../stores/windowStore';
import { bumpDocumentRevision, getDocumentRevision } from '../../core/editor/editorRegistry';
import { autoSaveDocument } from './markdownAutoSave';
import { getAutoSaveDelayMs } from '../../stores/settingsStore';
import { registerHistoryMaterializeHook } from '../history/documentHistory';
import { saveViewState } from '../session/editorSuspension';
import { findVisualScrollContainer } from './visualScroller';
import { releaseNativeSelectionWithin } from './selectionPerformance';

interface VisualKernelProps {
  docKey: string;
  /** visual 容器是否可见（父组件以 display 切换；卸载由父控制挂载生命周期） */
  visible: boolean;
  /** editor 实例就绪/销毁回调（null 表示销毁） */
  onReady: (editor: Editor | null) => void;
  /** 初始化锁（协调器持有；程序化设置内容期间的同步作用域锁定） */
  isInitializingRef: React.MutableRefObject<boolean>;
  /** 原生历史深度镜像（分组识别用，协调器初始化时重置） */
  visualUndoDepthRef: React.MutableRefObject<number>;
  /** store 镜像防抖定时器（与 source 模式共享，切换时由协调器清理） */
  storeTimerRef: React.MutableRefObject<ReturnType<typeof setTimeout> | null>;
  /** 自动保存防抖定时器（与 source 模式共享） */
  diskTimerRef: React.MutableRefObject<ReturnType<typeof setTimeout> | null>;
  /** 沉浸阅读：编辑器只读，并隐藏气泡菜单、拖拽把手等编辑辅助浮层 */
  readOnly?: boolean;
}

// 🔴 P0-2（用户真机 4GB 内存泄漏根因）：链接点击回调必须在**模块级工厂**创建。
// 组件内创建的闭包与组件的其他闭包（handleOpenLinkModal 等）共享 V8 Context 作用域——
// 该 Context 持有被闭包捕获的 editor 变量槽；而 LinkClickHandler 的 options 处于
// schema→NodeType 链上（prosemirror 模块级 ResolveCache 经最近 resolve 的文档节点强持有
// NodeType）——组件闭包会令每个已销毁的 editor 从模块级根可达而永不回收：每次切换/
// 回收重建泄漏一个完整 editor+schema+扩展对象圈（真机频繁切换累积至 GB 级）。
// 工厂闭包只捕获参数作用域（docKey 字符串），与组件 Context 无关——经隔离浏览器
// WeakRef 存活实验证实：组件闭包 60/60 泄漏，工厂闭包 0/60。
// 点击链路：LinkClickHandler → emit('open-link-modal') → 组件内 on('open-link-modal')
// 监听（按 docKey 过滤）→ handleOpenLinkModal（组件内，可安全捕获 editor）。
function makeLinkModalOpener(docKey: string): () => void {
  return () => {
    emit('open-link-modal', { key: docKey });
  };
}

/** 标记过的块级源码框由浏览器处理换行，提前拦截其中与 Enter 重复的 Shift+Enter。 */
function suppressBlockSourceShiftEnter(event: React.KeyboardEvent<HTMLDivElement>): void {
  if (event.key !== 'Enter' || !event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent.isComposing) return;
  if (event.target instanceof HTMLTextAreaElement && event.target.hasAttribute('data-nb-markdown-block-source')) {
    event.preventDefault();
  }
}

export function VisualKernel({
  docKey,
  visible,
  onReady,
  isInitializingRef,
  visualUndoDepthRef,
  storeTimerRef,
  diskTimerRef,
  readOnly = false,
}: VisualKernelProps) {
  const active = useEditorActive();
  // 编辑辅助浮层仅在可编辑时出现
  const showEditingUi = active && visible && !readOnly;
  // 扩展只随文档身份构建一次；输入、焦点、菜单和标签激活都不重新分配整套扩展。
  // 链接回调继续由模块级工厂创建，不能重新引入持有 editor 的组件闭包。
  const extensions = useMemo(() => buildExtensions(docKey, {
    preserveLeadingListParagraph: true,
    onOpenLinkModal: makeLinkModalOpener(docKey),
    pasteFormatDetect: true,
    markdownClipboard: true,
    markdownDocument: true,
  }), [docKey]);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; hasSelection: boolean } | null>(null);
  // 超链接插入与编辑弹窗状态
  const [linkModalState, setLinkModalState] = useState<{
    isOpen: boolean;
    initialText: string;
    initialUrl: string;
    isEditing: boolean;
    from: number;
    to: number;
  } | null>(null);

  // 初始化 TipTap 编辑器
  const editor = useEditor({
    // 🔴 P0-2：onOpenLinkModal 必须用模块级工厂（makeLinkModalOpener 详见其注释）——
    //    禁止在此传入组件内创建的闭包（含箭头函数包裹 ref），否则每次回收重建
    //    泄漏一个完整 editor 圈（真机内存持续增长根因）
    extensions,
    content: '',
    // 早于 EditorContent 挂载接管节点视图门户登记表（官方实现每次登记复制整张表，长文档平方复杂度）
    onBeforeCreate: installNodeViewPortalStore,
    onUpdate: ({ editor, transaction }) => {
      // 🔴 程序事务识别：仅忽略初始化/程序化设置内容的事务（同步作用域锁）；
      //    显示即输入：界面宣布可输入后的第一笔真实按键必须立即进入保护队列
      if (isInitializingRef.current || !transaction.docChanged) {
        return;
      }

      // 🔴 内容版本递增：真实修改（含撤销/重做引起的变化）推进 revision
      bumpDocumentRevision(docKey);

      // 🔴 J2：输入热路径零全文工作——只捕获不可变 ProseMirror 文档根引用（O(1)）
      const nativeUndoDepth = prosemirrorUndoDepth(editor.state);
      const startsNewGroup = nativeUndoDepth > visualUndoDepthRef.current;

      // 新历史组开始：立即物化上一组末端（组内合并结束，跨组节点全部保留——
      // 不因延迟序列化把多组丢成一组）
      if (startsNewGroup && hasPendingVisualSnapshot(docKey)) {
        flushPendingVisualSnapshot(docKey);
      }

      const previousPendingExisted = hasPendingVisualSnapshot(docKey);
      const diffPosition = transaction.before.content.findDiffStart(transaction.doc.content);
      stagePendingVisualSnapshot(docKey, {
        doc: transaction.doc,
        revision: getDocumentRevision(docKey),
        manager: getMarkdownManager(editor),
        schema: editor.schema,
        // 组边界由原生 undoDepth 判定（与防抖物化无关——防抖后同组继续输入仍属同组）
        isNewGroup: startsNewGroup,
        // 组起点选区：本组首事务的 before 位置（TipTap 事务不公开初始选区，
        // 文档首差异位置就是本次修改在旧文档中的稳定落点）
        groupStartBefore: startsNewGroup || !previousPendingExisted
          ? (diffPosition == null ? undefined : { anchor: diffPosition, head: diffPosition })
          : undefined,
        selection: {
          anchor: editor.state.selection.anchor,
          head: editor.state.selection.head,
        },
      });
      visualUndoDepthRef.current = nativeUndoDepth;

      // 🔴 J2 dirty 快速路径：有未物化变化即受保护（保守标脏）；
      //    物化时（防抖/组边界/导航钩子）与基线精确比较重算——改回原文最终清脏
      useWindowStore.getState().setTabDirty(docKey, true);
      useDocumentStore.getState().setDirty(docKey, true);

      // 500ms → 物化暂存（序列化+历史组末端+store 镜像；连续输入不无限顺延——
      // 每次重置定时器，但组边界物化保证跨组及时提交）
      if (storeTimerRef.current) clearTimeout(storeTimerRef.current);
      storeTimerRef.current = setTimeout(() => {
        flushPendingVisualSnapshot(docKey);
      }, 500);

      // 自动保存间隔（默认 1s）→ 盘（auto 策略；先物化保证镜像为最新组末内容）
      if (diskTimerRef.current) clearTimeout(diskTimerRef.current);
      diskTimerRef.current = setTimeout(async () => {
        flushPendingVisualSnapshot(docKey);
        const latest = useDocumentStore.getState().getDocument(docKey)?.content ?? '';
        await autoSaveDocument(docKey, latest);
      }, getAutoSaveDelayMs());
    },
    editorProps: {
      attributes: {
        class: 'nb-prose',
        style: 'outline: none; max-width: var(--content-max-width); margin: 0 auto; padding: 16px 24px var(--nb-mode-clearance, 16px); min-height: 100%; font-size: var(--content-font-size); line-height: var(--content-line-height); font-family: var(--content-font-family); color: var(--editor-text);',
      },
      handlePaste: (view, event, slice) => {
        // Excel 复制单元格时可同时携带图片、HTML 表格和文本；表格内优先交给表格插件及默认文本粘贴。
        // 仅在存在可用文本或已解析的单元格结构时让行，纯图片仍沿用原有图片插入流程。
        if (isInTable(view.state) && (event.clipboardData?.getData('text/plain') || __pastedCells(slice))) {
          return false;
        }
        const items = event.clipboardData?.items;
        if (!items) return false;
        for (const item of Array.from(items)) {
          if (item.type.startsWith('image/')) {
            const file = item.getAsFile();
            if (file && editor) {
              event.preventDefault();
              handlePastedImageFile(editor, file, docKey);
              return true;
            }
          }
        }
        return false;
      },
      handleDrop: (_view, event) => {
        const files = event.dataTransfer?.files;
        if (!files || files.length === 0) return false;
        for (const file of Array.from(files)) {
          if (file.type.startsWith('image/')) {
            if (editor) {
              event.preventDefault();
              handlePastedImageFile(editor, file, docKey);
              return true;
            }
          }
        }
        return false;
      },
    },
  }, [docKey]);

  // 🔴 J2 的合并序列化已按复审要求重做：输入热路径只暂存不可变快照（O(1)），
  //    序列化按历史组延迟执行；编辑器内核常驻期间卸载前的最终内容
  //    由统一 flush 屏障（capabilities.flush）物化捕获。

  // 🔴 J2：注册历史导航/读取前的物化钩子（visual 快照的唯一 owner）——
  //    undo/redo/getCurrent/模式同步/迁移导出都先物化组末端，无需各入口冲刷
  useEffect(() => {
    return registerHistoryMaterializeHook(flushPendingVisualSnapshot);
  }, []);

  // editor 就绪/销毁通知协调器
  useEffect(() => {
    onReady(editor ?? null);
    return () => {
      onReady(null);
    };
  }, [editor, onReady]);

  // 浏览恢复检查点：滚动或选区变化时同步保存轻量视图状态，不序列化正文。
  // 全局错误边界导致编辑器树被卸载时，可在重挂载后恢复到用户刚才阅读的位置；
  // 初始化解析期间禁止覆盖已有恢复点，避免错误恢复时被首行默认选区抢先改写。
  useEffect(() => {
    if (!editor || !active || !visible) return;
    // 编辑器创建与 React 视图挂载存在短暂时间差，视图尚未就绪时等待后续挂载，不能读取空 DOM。
    const editorView = editor.view;
    if (!editorView?.dom) return;
    const scrollContainer = findVisualScrollContainer(editorView.dom);
    if (!scrollContainer) return;

    const saveRecoveryCheckpoint = () => {
      if (isInitializingRef.current || editor.isDestroyed) return;
      saveViewState(docKey, {
        kind: 'markdown' as const,
        selection: {
          anchor: editor.state.selection.anchor,
          head: editor.state.selection.head,
        },
        scrollTop: scrollContainer.scrollTop,
        mode: 'visual' as const,
      });
    };

    // 事务应用前保留原选区，排除正文加载、输入引起的光标跟随。
    const trackSelection = ({ nextState }: { nextState: typeof editor.state }) => {
      if (isInitializingRef.current || !editor.isFocused || editor.state.doc !== nextState.doc) return;
      const before = editor.state.selection;
      if (!before.eq(nextState.selection)) emit('cursor-moved', { key: docKey, anchor: before.anchor, head: before.head });
    };
    editor.on('beforeTransaction', trackSelection);
    editor.on('selectionUpdate', saveRecoveryCheckpoint);
    scrollContainer.addEventListener('scroll', saveRecoveryCheckpoint, { passive: true });
    return () => {
      editor.off('beforeTransaction', trackSelection);
      editor.off('selectionUpdate', saveRecoveryCheckpoint);
      scrollContainer.removeEventListener('scroll', saveRecoveryCheckpoint);
    };
  }, [active, docKey, editor, isInitializingRef, visible]);

  // 切走本标签时清除落在编辑器内的原生选区：隐藏保活标签会重算整棵子树样式，
  // 全选长文档时选中范围内每个元素都要额外计算高亮样式，点击其它标签要卡近一秒。
  // 必须在激活标签变化的同一时刻同步执行（早于 React 提交隐藏样式），因此直接订阅窗口状态，
  // 不等待 active 上下文随渲染更新；ProseMirror 选区与整块底板保留，重新聚焦时恢复原生选区。
  useEffect(() => {
    if (!editor) return;
    return useWindowStore.subscribe((state, prev) => {
      // isDestroyed 在视图尚未挂载时同样为 true，此后访问 view.dom 是安全的
      if (prev.activeKey !== docKey || state.activeKey === docKey || editor.isDestroyed) return;
      releaseNativeSelectionWithin(editor.view.dom);
    });
  }, [docKey, editor]);

  // 打开超链接插入与编辑模态弹窗
  const handleOpenLinkModal = useCallback(() => {
    if (!editor) return;

    let from = editor.state.selection.from;
    let to = editor.state.selection.to;
    let initialText = '';
    let initialUrl = '';
    let isEditing = false;

    // 1. 若光标处于已有超链接标记内，扩展选区到完整链接范围并回显信息
    if (editor.isActive('link')) {
      isEditing = true;
      editor.commands.extendMarkRange('link');
      from = editor.state.selection.from;
      to = editor.state.selection.to;
      initialText = editor.state.doc.textBetween(from, to);
      initialUrl = editor.getAttributes('link').href || '';
    } else if (!editor.state.selection.empty) {
      // 2. 当前选中了普通文本
      initialText = editor.state.doc.textBetween(from, to);
      initialUrl = '';
    } else {
      // 3. 空选区插入新超链接
      initialText = '';
      initialUrl = '';
    }

    setLinkModalState({
      isOpen: true,
      initialText,
      initialUrl,
      isEditing,
      from,
      to,
    });
  }, [editor]);
  // 🔴 P0-2：openLinkModalRef 桥接已移除——LinkClickHandler 现经 emit('open-link-modal')
  //    触发下方监听（组件内闭包不再传入 extension options，防 editor 圈泄漏）

  // 监听来自顶部操作栏或外部的唤起超链接弹窗请求
  useEffect(() => {
    const handleOpenModal = (payload: { key?: string }) => {
      if (!payload.key || payload.key === docKey) {
        handleOpenLinkModal();
      }
    };
    on('open-link-modal', handleOpenModal);
    return () => {
      off('open-link-modal', handleOpenModal);
    };
  }, [docKey, handleOpenLinkModal]);

  // 注册当前文档专用的 Ctrl+K 插入/编辑超链接快捷键（visual 内核存在时才注册）
  useEffect(() => {
    const unreg = registerShortcut({
      key: 'Ctrl+K',
      action: () => {
        const activeKey = useWindowStore.getState().activeKey;
        if (activeKey === docKey) {
          handleOpenLinkModal();
        }
      },
      scope: 'global',
      description: '插入或编辑超链接',
    });
    return () => {
      unreg();
    };
  }, [docKey, handleOpenLinkModal]);

  // 确认提交超链接
  const handleConfirmLink = useCallback(
    ({ text, url }: { text: string; url: string }) => {
      if (!editor || !linkModalState) return;

      const { from, to } = linkModalState;
      const targetUrl = url.trim();
      if (!targetUrl) {
        editor.chain().focus().setTextSelection({ from, to }).unsetLink().run();
        setLinkModalState(null);
        return;
      }

      const finalText = text.trim() || targetUrl;
      const originalText = editor.state.doc.textBetween(from, to);

      // 若文本未变且原本非空，仅更新 link 标记属性
      if (originalText === finalText && originalText.length > 0) {
        editor
          .chain()
          .focus()
          .setTextSelection({ from, to })
          .setLink({ href: targetUrl })
          .run();
      } else {
        // 替换文本并挂载超链接标记
        editor
          .chain()
          .focus()
          .setTextSelection({ from, to })
          .insertContent({
            type: 'text',
            text: finalText,
            marks: [
              {
                type: 'link',
                attrs: { href: targetUrl },
              },
            ],
          })
          .run();
      }
      setLinkModalState(null);
    },
    [editor, linkModalState]
  );

  // 沉浸阅读切换只读：不派发更新事件，避免被当作编辑触发保存或历史记录
  // 按实例记录已应用的状态，新建实例默认可编辑，只在状态真正变化时调用
  const appliedReadOnlyRef = useRef<{ editor: Editor | null; readOnly: boolean }>({ editor: null, readOnly: false });
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (appliedReadOnlyRef.current.editor !== editor) {
      appliedReadOnlyRef.current = { editor, readOnly: false };
    }
    if (appliedReadOnlyRef.current.readOnly === readOnly) return;
    appliedReadOnlyRef.current = { editor, readOnly };
    editor.setEditable(!readOnly, false);
    if (readOnly) setContextMenu(null);
  }, [editor, readOnly]);

  // 移除超链接
  const handleRemoveLink = useCallback(() => {
    if (!editor || !linkModalState) return;
    const { from, to } = linkModalState;
    editor.chain().focus().setTextSelection({ from, to }).unsetLink().run();
    setLinkModalState(null);
  }, [editor, linkModalState]);

  return (
    // 只在编辑状态统一鼠标指针，沉浸阅读继续使用浏览器默认样式。
    <div
      className={readOnly ? 'nb-md-visual-scroller' : 'nb-md-visual-scroller nb-text-editor-surface'}
      style={{
        height: '100%',
        overflow: 'auto',
        position: 'relative',
        display: visible ? 'block' : 'none',
      }}
      onKeyDownCapture={suppressBlockSourceShiftEnter}
      onContextMenu={(e) => {
        if (!editor || readOnly) return;
        // 块级源码框与输入控件保留浏览器原生右键菜单（支持复制/粘贴/全选）
        if (e.target instanceof Element && e.target.closest('input, textarea, select')) return;
        e.preventDefault();
        e.stopPropagation();

        const { empty } = editor.state.selection;
        if (empty) {
          const pos = editor.view.posAtCoords({ left: e.clientX, top: e.clientY });
          if (pos) {
            editor.commands.setTextSelection(pos.pos);
          }
        }
        setContextMenu({
          x: e.clientX,
          y: e.clientY,
          hasSelection: !empty,
        });
      }}
    >
      {showEditingUi && editor && <EditorBubbleMenu editor={editor} onOpenLinkModal={handleOpenLinkModal} />}
      {showEditingUi && editor && <TableToolbar editor={editor} />}
      {showEditingUi && editor && <BlockDragHandle editor={editor} />}
      {/* 表格行 / 列拖动把手：悬停或光标在单元格时出现 */}
      {showEditingUi && editor && <TableDragHandles editor={editor} />}
      {showEditingUi && editor && <PasteFormatPrompt editor={editor} />}
      {showEditingUi && contextMenu && editor && (
        <EditorContextMenu
          editor={editor}
          position={{ x: contextMenu.x, y: contextMenu.y }}
          hasSelection={contextMenu.hasSelection}
          onClose={() => setContextMenu(null)}
          onOpenLinkModal={handleOpenLinkModal}
        />
      )}
      {active && visible && linkModalState && (
        <LinkModal
          isOpen={linkModalState.isOpen}
          initialText={linkModalState.initialText}
          initialUrl={linkModalState.initialUrl}
          isEditing={linkModalState.isEditing}
          onClose={() => setLinkModalState(null)}
          onConfirm={handleConfirmLink}
          onRemove={handleRemoveLink}
        />
      )}
      <EditorContent editor={editor} style={{ height: '100%' }} />
    </div>
  );
}
