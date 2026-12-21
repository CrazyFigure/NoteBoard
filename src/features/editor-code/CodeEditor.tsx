// NoteBoard CodeMirror 6 编辑器组件
// 裸 CM6（new EditorView / EditorState.create），挂载到 DOM
// 详见 docs/09-开发路线图.md 4.1

import { trackCodeSelection } from '../session/cursorSelection';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  EditorView,
  keymap,
  highlightWhitespace,
  lineNumbers,
  highlightActiveLineGutter,
} from '@codemirror/view';
import { Compartment, EditorState, Prec, Text, Transaction } from '@codemirror/state';
import { undoDepth as cmUndoDepth } from '@codemirror/commands';
import {
  createBaseExtensions,
  languageCompartment,
  wrapCompartment,
  lineNumberCompartment,
  typographyCompartment,
  whitespaceCompartment,
  lineEndingCompartment,
  showLineEndingsExtension,
} from './setup';
import { loadEditorLanguage } from './languages';
import { getLinterForLanguage } from './lint';
import {
  handleExpandJson,
  handleMinifyJson,
  handleValidateJson,
} from './jsonOps';
import type { LanguageId } from '../../core/ipc/types';
import { useDocumentStore } from '../../stores/documentStore';
import { useWindowStore } from '../../stores/windowStore';
import { getAutoSaveDelayMs, useSettingsStore } from '../../stores/settingsStore';
import { normalizeEol } from '../editor-md/serialize';
import {
  bumpDocumentRevision,
  getDocumentRevision,
  getEditorCapabilities,
  registerEditorCapabilities,
} from '../../core/editor/editorRegistry';
// 🔴 S09：自动保存统一走每文档写队列
import { queuedAutoSave } from '../session/documentSession';
import { perfMarkEditorInstanceReady } from '../../core/perf/editorReadyMark';
// 🔴 S11：回收前的视图状态在重挂载时恢复（选区/滚动/折叠）
import { takeReadingViewState } from '../session/editorSuspension';
import { restoreTextScroll } from '../reading/restoreTextPosition';
import { foldEffect } from '@codemirror/language';
import { createCodeEditorCapabilities } from './editorCapabilities';
import { CodeEditorContextMenu } from './CodeEditorContextMenu';
import {
  initializeDocumentHistory,
  isApplyingDocumentHistory,
  redoDocumentHistory,
  registerDocumentHistoryAdapter,
  registerHistoryMaterializeHook,
  undoDocumentHistory,
} from '../history/documentHistory';
import { discardPendingSourceSnapshot, flushPendingSourceSnapshot, hasPendingSourceSnapshot, stagePendingSourceSnapshot } from '../editor-md/visualSnapshot';
import { ReadingModeOverlay } from '../reading/ReadingModeOverlay';
import { isDocumentReading, requestReadingMode, useIsReading } from '../reading/readingMode';
import { isSharedReadonly, useSharedReadonly } from '../account/sharedReadonly';

/** 沉浸阅读时代码视图只读（compartment 仅作标识，可在多个实例间共享） */
const readingReadOnlyCompartment = new Compartment();
/** 只读之外还要吞掉 JSON 展开/压缩快捷键：它们直接派发事务，不受 readOnly 约束 */
const readingLockExtension = [
  EditorState.readOnly.of(true),
  EditorView.editable.of(false),
  Prec.highest(keymap.of(
    ['Shift-Alt-f', 'Alt-Shift-f', 'Mod-Alt-l', 'Mod-Alt-f', 'Shift-Alt-m', 'Alt-Shift-m', 'Mod-Alt-m']
      .map((key) => ({ key, run: () => true })),
  )),
];

// ── 实例代际 ──

/** CodeMirror 实例代际序号：同一 docKey 重挂载时递增，用于注册表删除保护 */
let nextEditorInstanceId = 0;

// ── React 组件 ──

interface CodeEditorProps {
  docKey: string;
}

export function CodeEditor({ docKey }: CodeEditorProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  // StrictMode 会重放挂载 effect；一次性读取的恢复点须交给同一次挂载产生的每个内核。
  const initialViewStateRef = useRef<{ docKey: string; state: unknown } | null>(null);
  const doc = useDocumentStore((s) => s.documents.get(docKey));
  const setContent = useDocumentStore((s) => s.setContent);
  const setTabDirty = useWindowStore((s) => s.setTabDirty);
  const editorSettings = useSettingsStore((s) => s.settings.editor);
  const typography = useSettingsStore((s) => s.settings.typography);
  // 右键菜单弹出坐标（null 表示关闭）
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
  const closeMenu = useCallback(() => setMenuPos(null), []);
  const rootRef = useRef<HTMLDivElement>(null);
  const isReading = useIsReading(docKey);
  // 网页只读共享同样锁定编辑
  const sharedReadonly = useSharedReadonly(docKey);
  const exitReading = useCallback(() => requestReadingMode(false), []);

  // 沉浸阅读期间只读，防止误触改动正文；退出后恢复编辑
  useEffect(() => {
    viewRef.current?.dispatch({
      effects: readingReadOnlyCompartment.reconfigure(
        isReading || sharedReadonly ? readingLockExtension : [],
      ),
    });
  }, [isReading, sharedReadonly]);

  // 监听编辑器设置变化并热重配（空格、换行符、行号、软换行等）
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: [
        whitespaceCompartment.reconfigure(
          editorSettings.showWhitespace ? highlightWhitespace() : [],
        ),
        lineEndingCompartment.reconfigure(
          editorSettings.showLineEndings ? showLineEndingsExtension : [],
        ),
        lineNumberCompartment.reconfigure(
          editorSettings.showLineNumbers !== false
            ? [lineNumbers(), highlightActiveLineGutter()]
            : [],
        ),
        wrapCompartment.reconfigure(
          editorSettings.softWrap ? EditorView.lineWrapping : [],
        ),
      ],
    });
  }, [
    editorSettings.showWhitespace,
    editorSettings.showLineEndings,
    editorSettings.showLineNumbers,
    editorSettings.softWrap,
  ]);

  // 监听排版字体与字号变化并热重配 CM6，并刷新字符度量
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const typographyExt = EditorView.theme({
      '&': {
        fontFamily: 'var(--mono-font-family)',
        fontSize: 'var(--mono-font-size)',
        height: '100%',
        caretColor: 'var(--cm-cursor)',
      },
      '.cm-scroller': {
        lineHeight: 'var(--mono-line-height, 1.5)',
        fontFamily: 'var(--mono-font-family)',
        fontSize: 'var(--mono-font-size)',
      },
      '.cm-content, .cm-line': {
        fontFamily: 'var(--mono-font-family)',
        fontSize: 'var(--mono-font-size)',
        caretColor: 'var(--cm-cursor)',
      },
      '.cm-content': {
        // 内边距由设置「代码编辑区边距」驱动
        padding: 'var(--mono-padding-y, 16px) var(--mono-padding-x, 24px)',
        caretColor: 'var(--cm-cursor)',
      },
    });
    view.dispatch({
      effects: typographyCompartment.reconfigure(typographyExt),
    });
    // 强制触发字符度量重排，确保光标与字符宽度即时贴合新字体
    view.requestMeasure();
  }, [
    typography.monoFontFamily,
    typography.monoFontFamilyZh,
    typography.monoFontSize,
    typography.monoLineHeight,
    typography.monoPaddingY,
    typography.monoPaddingX,
  ]);

  useEffect(() => {
    const currentDoc = useDocumentStore.getState().getDocument(docKey);
    if (!containerRef.current || !currentDoc) return;
    const container = containerRef.current;
    const lang = currentDoc.language;
    const initialEditorSettings = useSettingsStore.getState().settings.editor;
    initializeDocumentHistory(docKey, currentDoc.content ?? '', 'code');

    // 内容变更监听 → 更新 store（防抖 500ms）及自动保存（按设置间隔，仅在 auto 策略时）
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
    // 外部重载同步替换文档时不触发输入快照、脏态和自动保存
    let isExternalReloading = false;
    // 基线仅在真实保存/外部重载后重建，输入时用 Text.eq 保持即时精确脏态，避免每键转全文字符串。
    let baselineContent = currentDoc.baselineContent ?? '';
    let baselineText: Text | null = currentDoc.content === baselineContent ? null : Text.of(normalizeEol(baselineContent).split('\n'));
    const updateListener = EditorView.updateListener.of((update) => {
      trackCodeSelection(docKey, update);
      if (!update.docChanged || isExternalReloading) return;

      // 🔴 内容版本递增：真实修改（含撤销/重做引起的变化）都推进 revision，
      //    供注册表 flush 快照与后续迁移校验使用
      bumpDocumentRevision(docKey);

      const key = docKey;
      const targetDoc = useDocumentStore.getState().getDocument(key);
      if (baselineContent !== (targetDoc?.baselineContent ?? '')) {
        baselineContent = targetDoc?.baselineContent ?? '';
        baselineText = Text.of(normalizeEol(baselineContent).split('\n'));
      }
      baselineText ??= update.startState.doc;
      const isDirty = !update.state.doc.eq(baselineText);
      setTabDirty(key, isDirty);
      useDocumentStore.getState().setDirty(key, isDirty);

      // 历史导航只同步当前正文，不重新记入历史；真实输入只暂存不可变 Text 引用。
      if (isApplyingDocumentHistory(key)) {
        setContent(key, update.state.doc.toString());
      } else {
        const startsNewGroup = cmUndoDepth(update.state) > cmUndoDepth(update.startState);
        if (startsNewGroup && hasPendingSourceSnapshot(key)) flushPendingSourceSnapshot(key);
        const hadPending = hasPendingSourceSnapshot(key);
        stagePendingSourceSnapshot(key, {
          mode: 'code', text: update.state.doc, revision: getDocumentRevision(key), isNewGroup: startsNewGroup,
          groupStartBefore: startsNewGroup || !hadPending
            ? { anchor: update.startState.selection.main.anchor, head: update.startState.selection.main.head } : undefined,
          selection: { anchor: update.state.selection.main.anchor, head: update.state.selection.main.head },
        });
      }

      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        flushPendingSourceSnapshot(key);
      }, 500);

      // 若处于 auto 自动保存策略，按设置的自动保存间隔防抖写入磁盘
      // 🔴 S09：统一走每文档写队列（策略/外部状态/基线检查 + flush-and-compare 脏态 + 带证明暂存清理）
      if (targetDoc?.savePolicy === 'auto') {
        if (autoSaveTimer) clearTimeout(autoSaveTimer);
        autoSaveTimer = setTimeout(async () => {
          try {
            flushPendingSourceSnapshot(key);
            await queuedAutoSave(key, useDocumentStore.getState().getDocument(key)?.content ?? '');
          } catch (e) {
            console.error('代码/文本文件自动保存失败:', e);
          }
        }, getAutoSaveDelayMs());
      }
    });

    // JSON 与代码操作快捷键（展开、压缩、校验）
    const jsonOperationsKeymap = keymap.of([
      // 展开 / 格式化：Shift+Alt+F (VS Code 标准) 或 Mod-Alt-l (JetBrains 标准) 或 Mod-Alt-f
      {
        key: 'Shift-Alt-f',
        run: (v) => handleExpandJson(v, lang as LanguageId),
      },
      {
        key: 'Alt-Shift-f',
        run: (v) => handleExpandJson(v, lang as LanguageId),
      },
      {
        key: 'Mod-Alt-l',
        run: (v) => handleExpandJson(v, lang as LanguageId),
      },
      {
        key: 'Mod-Alt-f',
        run: (v) => handleExpandJson(v, lang as LanguageId),
      },
      // 压缩：Shift+Alt+M 或 Mod-Alt-m
      {
        key: 'Shift-Alt-m',
        run: (v) => handleMinifyJson(v),
      },
      {
        key: 'Alt-Shift-m',
        run: (v) => handleMinifyJson(v),
      },
      {
        key: 'Mod-Alt-m',
        run: (v) => handleMinifyJson(v),
      },
      // 校验：Shift+Alt+V 或 Mod-Alt-v 或 Mod-Alt-j
      {
        key: 'Shift-Alt-v',
        run: (v) => handleValidateJson(v),
      },
      {
        key: 'Alt-Shift-v',
        run: (v) => handleValidateJson(v),
      },
      {
        key: 'Mod-Alt-v',
        run: (v) => handleValidateJson(v),
      },
      {
        key: 'Mod-Alt-j',
        run: (v) => handleValidateJson(v),
      },
    ]);

    // 最高优先级接管撤销/重做，防止落入当前 CodeMirror 实例的局部历史
    const unifiedHistoryKeymap = Prec.highest(keymap.of([
      // 沉浸阅读只读：吞掉撤销/重做，避免绕过只读改动正文
      {
        key: 'Mod-z',
        run: () => {
          if (!isDocumentReading(docKey)) undoDocumentHistory(docKey);
          return true;
        },
      },
      {
        key: 'Mod-y',
        mac: 'Mod-Shift-z',
        run: () => {
          if (!isDocumentReading(docKey)) redoDocumentHistory(docKey);
          return true;
        },
      },
      {
        linux: 'Ctrl-Shift-z',
        run: () => {
          if (!isDocumentReading(docKey)) redoDocumentHistory(docKey);
          return true;
        },
      },
    ]));

    // 代码与纯文本排版（由 --mono-* CSS 变量驱动，并绑定主题光标）
    const typographyExt = EditorView.theme({
      '&': {
        fontFamily: 'var(--mono-font-family)',
        fontSize: 'var(--mono-font-size)',
        height: '100%',
        caretColor: 'var(--cm-cursor)',
      },
      '.cm-scroller': {
        lineHeight: 'var(--mono-line-height, 1.5)',
        fontFamily: 'var(--mono-font-family)',
        fontSize: 'var(--mono-font-size)',
      },
      '.cm-content, .cm-line': {
        fontFamily: 'var(--mono-font-family)',
        fontSize: 'var(--mono-font-size)',
        caretColor: 'var(--cm-cursor)',
      },
      '.cm-content': {
        // 移除 margin: 0 auto 与 maxWidth，避免破坏 CodeMirror 虚拟选区坐标
        // 内边距由设置「代码编辑区边距」驱动
        padding: 'var(--mono-padding-y, 16px) var(--mono-padding-x, 24px)',
        caretColor: 'var(--cm-cursor)',
      },
    });

    // 创建编辑器状态与实例（createBaseExtensions 已包含 typographyCompartment 与 languageCompartment）
    const state = EditorState.create({
      doc: currentDoc.content ?? '',
      extensions: [
        unifiedHistoryKeymap,
        ...createBaseExtensions(initialEditorSettings),
        updateListener,
        jsonOperationsKeymap,
        // 重挂载时若已在阅读中，直接以只读创建
        readingReadOnlyCompartment.of(
          isDocumentReading(docKey) || isSharedReadonly(docKey) ? readingLockExtension : [],
        ),
      ],
    });

    const view = new EditorView({
      state,
      parent: container,
    });
    // 保存、撤销/重做和回收前都先物化当前组，保持原有历史分组和即时保存行为。
    const unregisterMaterializeHook = registerHistoryMaterializeHook((key) => {
      if (key === docKey) flushPendingSourceSnapshot(key);
    });

    // 🔴 注册能力到 core 注册表（保存/搜索/工具栏统一入口）；
    // instanceId 保证旧实例的 disposer 无权删除新实例的注册
    const instanceId = `cm-${(nextEditorInstanceId += 1)}`;
    const disposeCapabilities = registerEditorCapabilities(
      createCodeEditorCapabilities(docKey, instanceId, view, lang as LanguageId),
    );
    viewRef.current = view;

    // 🔴 N10.2：编辑器实例与能力注册完成的里程碑（requestId 与打开请求对齐；
    //    诊断不记完整路径——只保留尾部 40 字符）
    //    （代理标记：真正 interactive = 该标记 + 首笔输入可进历史，后者由同步事务锁保证）
    perfMarkEditorInstanceReady(docKey, instanceId);

    // 🔴 S11：恢复回收前保存的视图状态（选区/滚动/折叠；一次性消费）
    if (initialViewStateRef.current?.docKey !== docKey) {
      initialViewStateRef.current = { docKey, state: takeReadingViewState(docKey) };
    }
    const restoredState = initialViewStateRef.current.state as {
      kind: 'code';
      selection: { anchor: number; head: number } | null;
      scrollTop: number;
      foldedRanges: Array<{ from: number; to: number }>;
    } | null;
    if (restoredState?.kind === 'code') {
      if (restoredState.foldedRanges.length > 0) {
        view.dispatch({
          // 文件在关闭期间可能被外部缩短，越界折叠不能使重新打开失败。
          effects: restoredState.foldedRanges.filter((range) => range.to <= view.state.doc.length).map((range) => foldEffect.of(range)),
        });
      }
      if (restoredState.selection) {
        const max = view.state.doc.length;
        view.dispatch({
          selection: {
            anchor: Math.max(0, Math.min(restoredState.selection.anchor, max)),
            head: Math.max(0, Math.min(restoredState.selection.head, max)),
          },
        });
      }
      restoreTextScroll(view, restoredState.scrollTop);
    }

    // 将统一历史节点应用到当前代码编辑器；程序化替换明确不进入原生历史
    const unregisterHistoryAdapter = registerDocumentHistoryAdapter(docKey, {
      applyEntry: (entry, navigation) => {
        const documentLength = view.state.doc.length;
        const normalizedContent = normalizeEol(entry.content);
        const normalizedLength = normalizedContent.length;
        const preferredSelection = navigation.selectionMode === 'code'
          ? navigation.selection
          : undefined;
        // 跨模式历史没有可直接复用的选区坐标时，定位到前后快照首个差异字符
        const fallbackPosition = Math.min(navigation.changeOffset, normalizedLength);
        const anchor = Math.max(0, Math.min(preferredSelection?.anchor ?? fallbackPosition, normalizedLength));
        const head = Math.max(0, Math.min(preferredSelection?.head ?? anchor, normalizedLength));
        const wasExternalReload = isExternalReloading;
        if (navigation.externalReload) {
          isExternalReloading = true;
          if (debounceTimer) clearTimeout(debounceTimer);
          if (autoSaveTimer) clearTimeout(autoSaveTimer);
          debounceTimer = null;
          autoSaveTimer = null;
        }
        try {
          view.dispatch({
            changes: view.state.doc.toString() === normalizedContent
              ? undefined
              : { from: 0, to: documentLength, insert: entry.content },
            selection: { anchor, head },
            annotations: Transaction.addToHistory.of(false),
            scrollIntoView: !navigation.externalReload,
          });
        } finally {
          isExternalReloading = wasExternalReload;
        }
        // 外部重载（如自动重新加载或弹窗确认前）不抢夺当前焦点；普通历史导航交还焦点
        if (!navigation.externalReload) view.focus();
      },
    });

    // 注入当前排版配置
    view.dispatch({
      effects: typographyCompartment.reconfigure(typographyExt),
    });

    // 动态异步加载语言语法高亮与 Linter 扩展（纯文本按文件名细分配置方言）
    loadEditorLanguage(lang as LanguageId, currentDoc.displayName, currentDoc.content).then((ext) => {
      const lintExt = getLinterForLanguage(lang as LanguageId);
      view.dispatch({
        effects: languageCompartment.reconfigure([
          ext,
          ...(lintExt ? [lintExt] : []),
        ]),
      });
    });

    // 监听 Ctrl + 鼠标滚轮 实时缩放代码字号（Mac 为 Cmd + 滚轮）
    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? 1 : -1;
      const curTypography = useSettingsStore.getState().settings.typography;
      const currentSize = curTypography.monoFontSize;
      const newSize = Math.max(10, Math.min(32, currentSize + delta));
      if (newSize !== currentSize) {
        useSettingsStore.getState().setTypography({ monoFontSize: newSize });
      }
    };

    container.addEventListener('wheel', handleWheel, { passive: false });

    // 🔴 S06：字体包从 fallback 切换到真实字形后统一度量刷新（CodeMirror 自绘光标依赖测量缓存）
    const handleFontsSettled = () => {
      view.requestMeasure();
    };
    window.addEventListener('noteboard-fonts-settled', handleFontsSettled);

    return () => {
      // 卸载前同步刷新权威内容，避免快速切换标签时 500ms 防抖尚未落入 store 而丢字
      const remainingDoc = useDocumentStore.getState().getDocument(docKey);
      // 后缀重载已提交新格式时，旧实例卸载不能把原格式正文写回新镜像。
      if (getEditorCapabilities(docKey)?.instanceId === instanceId
        && remainingDoc?.kind === currentDoc.kind && remainingDoc.language === currentDoc.language) {
        const latestContent = flushPendingSourceSnapshot(docKey) ?? view.state.doc.toString();
        useDocumentStore.getState().setContent(docKey, latestContent);
      } else if (!useDocumentStore.getState().hasDocument(docKey)) {
        // 放弃并关闭的文档不再物化历史；旧实例也不能消费同路径新实例的快照。
        discardPendingSourceSnapshot(docKey);
      }
      if (debounceTimer) clearTimeout(debounceTimer);
      if (autoSaveTimer) clearTimeout(autoSaveTimer);
      unregisterHistoryAdapter();
      unregisterMaterializeHook();
      container.removeEventListener('wheel', handleWheel);
      window.removeEventListener('noteboard-fonts-settled', handleFontsSettled);
      view.destroy();
      // 注销能力注册（内部有代际保护，旧清理不会误删新实例）
      disposeCapabilities();
      viewRef.current = null;
    };
  }, [docKey, setContent, setTabDirty]);

  if (!doc) return null;

  return (
    // 外层负责居中与背景色，并在编辑状态统一正文和空白的鼠标指针，避免内部 .cm-content 居中导致坐标偏移。
    <div
      className={isReading ? undefined : 'nb-text-editor-surface'}
      ref={rootRef}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        background: 'var(--nb-writing-bg, var(--editor-bg))',
        display: 'flex',
        justifyContent: 'center',
      }}
      onClick={(e) => {
        // 点击外层空白区域时自动聚焦编辑器
        if (e.target === e.currentTarget && viewRef.current) {
          viewRef.current.focus();
        }
      }}
      onContextMenu={(e) => {
        // 编辑区右键弹出自定义菜单（全局已禁用原生菜单）
        if (!viewRef.current) return;
        e.preventDefault();
        viewRef.current.focus();
        setMenuPos({ x: e.clientX, y: e.clientY });
      }}
    >
      {/* 代码/纯文本编辑器内部容器（宽度受 --mono-max-width 约束） */}
      <div
        ref={containerRef}
        style={{
          width: '100%',
          maxWidth: 'var(--mono-max-width, 100%)',
          height: '100%',
        }}
      />
      {/* 右键菜单：复制 / 粘贴；key 保证每次右键重新快照选区 */}
      {menuPos && viewRef.current && (
        <CodeEditorContextMenu
          key={`${menuPos.x},${menuPos.y}`}
          view={viewRef.current}
          position={menuPos}
          onClose={closeMenu}
        />
      )}
      {/* 沉浸阅读：进度条与退出按钮 */}
      {isReading && <ReadingModeOverlay rootRef={rootRef} onExit={exitReading} />}
    </div>
  );
}
