// NoteBoard 块级原始 HTML 节点视图
// 可渲染的 HTML 块按过滤后的结果显示（与 GitHub 渲染 README 一致），不可渲染的保持只读源码样式；
// 自带样式表 / SVG / 整页文档的复杂 HTML 放入 Shadow DOM 隔离渲染，样式与编辑器互不干扰；
// 双击或点击"编辑"进入源码编辑，修改只作用于 raw 原文，渲染结果从不写回文件。
// 从插入菜单新建的块 raw 为空：挂载后直接进入编辑；未输入内容时失焦或"完成"保留空块（显示占位，序列化时忽略），
// 仅按 Esc / "取消" 时移除。

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { Selection } from '@tiptap/pm/state';
import { convertFileSrc } from '@tauri-apps/api/core';
import { Code2 } from 'lucide-react';
import { Tooltip } from '../../components/Tooltip';
import { useDocumentStore } from '../../stores/documentStore';
import { useWindowStore } from '../../stores/windowStore';
import { useExplorerStore } from '../explorer/explorerStore';
import type { Editor } from '@tiptap/core';
import { findMdDocKeyByEditor } from './editorInstances';
import { handleRenderedHtmlLinkClick, isAbsoluteLocalPath, resolveRelativeDocPath } from './linkHandler';
import { ISOLATED_BODY_CLASS, renderRawHtmlPreview } from './rawHtmlRender';
import { formatShortcut } from '../../core/shortcuts';
import { BLOCK_RESIZE_HANDLE_ATTR, BlockHeightResizeHandle, useSyncedBlockHeight } from './BlockHeightResizeHandle';

/** 可视化模式插入的空 HTML 块 */
export function insertRawHtmlContent() {
  return { type: 'rawHtmlBlock', attrs: { raw: '' } };
}

/** 源码模式插入的 HTML 片段：前后空行保证被识别为独立的块级 HTML，块内不能有空行 */
export const RAW_HTML_SOURCE_SNIPPET = '\n<p align="center">\n  HTML 内容\n</p>\n\n';

// 新建空块时编辑框的输入提示
const EDITOR_PLACEHOLDER = formatShortcut('输入 HTML，例如：\n<p align="center"><b>标题</b><br>副标题</p>\n\n块内不要留空行；Ctrl+Enter 完成，Esc 取消');

// 网络地址、内联数据与已转换的 asset 地址无需解析
const PASSTHROUGH_SRC_PATTERN = /^(?:https?:|data:|blob:|asset:)/i;

/**
 * 文档所在目录（图片节点共用；未保存的文档回退到资源管理器根目录）。
 * 传入编辑器时优先按其所属文档解析：分屏打开不同目录的文档时，`../assets/x.png` 等相对路径
 * 不能按另一侧的活动标签解析；编辑器尚未登记（首帧渲染）时退回活动标签。
 */
export function documentBaseDir(editor?: Editor | null): string | null {
  const ownerKey = editor ? findMdDocKeyByEditor(editor) : null;
  const docKey = ownerKey ?? useWindowStore.getState().activeKey;
  const currentDoc = docKey ? useDocumentStore.getState().getDocument(docKey) : null;
  return currentDoc?.dirPath || useExplorerStore.getState().root || null;
}

/** 当前活动文档所在目录 */
function currentBaseDir(): string | null {
  return documentBaseDir(null);
}

/** 本地图片路径转换为 webview 可加载的 asset 地址（双链嵌入按被嵌入笔记的目录解析时同样使用） */
export function resolveLocalSrc(src: string, baseDir: string | null): string {
  if (PASSTHROUGH_SRC_PATTERN.test(src) || src.startsWith('#')) return src;
  const absPath = baseDir ? resolveRelativeDocPath(baseDir, src) : isAbsoluteLocalPath(src) ? src : null;
  if (!absPath) return src;
  try {
    return convertFileSrc(absPath);
  } catch {
    return src;
  }
}

/** 按当前文档目录解析 HTML 中的图片地址（行内 HTML 视图共用） */
export function resolveDocumentImageSrc(src: string): string {
  return resolveLocalSrc(src, currentBaseDir());
}

// 隔离渲染的基础样式：重置从编辑器继承的排版（行高、字距、空白处理等），只沿用文字颜色与字体以适配主题；
// 选择器包在 :where() 中不增加优先级，HTML 自带样式表可直接覆盖
const ISOLATED_BASE_CSS = `
:host {
  all: initial;
  display: block;
  color: inherit;
  font-family: inherit;
  font-size: inherit;
  color-scheme: inherit;
}
:where(.${ISOLATED_BODY_CLASS} > :first-child) { margin-top: 0; }
:where(.${ISOLATED_BODY_CLASS} > :last-child) { margin-bottom: 0; }
:where(a) { color: var(--editor-link, LinkText); }
:where(img, video) { max-width: 100%; }
:where(a, img) { -webkit-user-drag: none; }
`;

// 所有隔离块共享同一份构造样式表，避免每块重复解析；运行环境不支持时退回 <style> 元素
let isolatedBaseSheet: CSSStyleSheet | null | undefined;

function getIsolatedBaseSheet(): CSSStyleSheet | null {
  if (isolatedBaseSheet !== undefined) return isolatedBaseSheet;
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(ISOLATED_BASE_CSS);
    isolatedBaseSheet = sheet;
  } catch {
    isolatedBaseSheet = null;
  }
  return isolatedBaseSheet;
}

function createStyleElement(css: string): HTMLStyleElement {
  const style = document.createElement('style');
  style.textContent = css;
  return style;
}

/** 在 Shadow DOM 中渲染已过滤的复杂 HTML */
function IsolatedHtml({ html, styles }: { html: string; styles: string[] }) {
  const hostRef = useRef<HTMLDivElement>(null);

  // 绘制前写入，避免先闪出空白再撑开高度
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
    // 内容已经过 DOMPurify 过滤
    root.innerHTML = html;
    const baseSheet = getIsolatedBaseSheet();
    if (baseSheet && 'adoptedStyleSheets' in root) root.adoptedStyleSheets = [baseSheet];
    // 样式表以 textContent 写入，不会被当作 HTML 解析；基础样式在前，HTML 自带样式可覆盖
    root.prepend(...(baseSheet ? [] : [createStyleElement(ISOLATED_BASE_CSS)]), ...styles.map(createStyleElement));
  }, [html, styles]);

  return <div ref={hostRef} className="nb-md-html-shadow" />;
}

export function RawHtmlBlockComponent({ node, editor, getPos, selected, updateAttributes, deleteNode }: NodeViewProps) {
  const raw = String(node.attrs.raw ?? '');
  // 新插入的空块直接进入编辑
  const [editing, setEditing] = useState(() => raw === '' && editor.isEditable);
  const [draft, setDraft] = useState('');
  const {
    customHeight,
    editHeight,
    editMinHeight,
    textareaResize,
    handleHeightChange,
    syncHeightBeforeEdit,
  } = useSyncedBlockHeight({ minHeight: 60, maxHeight: 1600, defaultEditMinHeight: 80 });
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const contentRef = useRef<HTMLElement | null>(null);
  const setContentRef = (el: HTMLElement | null) => {
    contentRef.current = el;
  };
  const baseDir = documentBaseDir(editor);
  const preview = useMemo(
    () => renderRawHtmlPreview(raw, (src) => resolveLocalSrc(src, baseDir), { isolate: true }),
    [raw, baseDir],
  );

  const startEditing = () => {
    if (!editor.isEditable) return;
    syncHeightBeforeEdit(contentRef.current);
    setDraft(raw);
    setEditing(true);
  };

  // 提交修改：末尾空白与解析时的处理保持一致；内容为空时保留空块（点到外面不让块消失），
  // 空块显示占位、序列化时被忽略，不会写出多余空行
  const commit = () => {
    const next = draft.replace(/\s+$/, '');
    setEditing(false);
    if (next !== raw) {
      updateAttributes({ raw: next });
    }
  };

  // 取消修改：空块（刚插入、尚未输入）直接移除
  const cancel = () => {
    setEditing(false);
    if (raw === '') deleteNode();
  };

  // 通过按钮或快捷键结束编辑后把焦点交还编辑器，便于继续输入（失焦提交不抢焦点）。
  // 光标放到块后的文本位置：若停留在节点选中态，继续打字会把整个 HTML 块替换掉
  const finish = (action: () => void) => {
    const pos = getPos();
    action();
    if (typeof pos !== 'number') {
      editor.commands.focus();
      return;
    }
    editor
      .chain()
      .focus()
      .command(({ tr }) => {
        // 块仍在时从其后方查找，被移除时从原位置查找
        const target = Math.min(tr.doc.nodeAt(pos)?.type.name === 'rawHtmlBlock' ? pos + 1 : pos, tr.doc.content.size);
        const $target = tr.doc.resolve(target);
        const selection = Selection.findFrom($target, 1, true) ?? Selection.findFrom($target, -1, true);
        if (selection) tr.setSelection(selection);
        return true;
      })
      .run();
  };

  // 进入编辑时聚焦编辑框：插入命令链中的 focus() 会在下一帧把焦点交还编辑器，需排在其后执行
  useEffect(() => {
    if (!editing) return;
    const frame = requestAnimationFrame(() => textareaRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [editing]);

  if (editing) {
    return (
      <NodeViewWrapper className="nb-raw-html is-editing" contentEditable={false}>
        <div className="nb-raw-html-editor-bar">
          <span>编辑 HTML 源码</span>
          <span className="nb-raw-html-editor-actions">
            {/* 按下时阻止 textarea 失焦，否则失焦提交会先于"取消"执行 */}
            <button type="button" className="nb-raw-html-btn is-primary" onMouseDown={(e) => e.preventDefault()} onClick={() => finish(commit)}>
              完成
            </button>
            <button type="button" className="nb-raw-html-btn" onMouseDown={(e) => e.preventDefault()} onClick={() => finish(cancel)}>
              取消
            </button>
          </span>
        </div>
        <textarea
          ref={textareaRef}
          className="nb-raw-html-textarea"
          data-nb-markdown-block-source=""
          value={draft}
          placeholder={EDITOR_PLACEHOLDER}
          rows={Math.min(Math.max(draft.split('\n').length, 4), 24)}
          spellCheck={false}
          // 用户主动进入编辑，移动端聚焦守卫需放行
          data-nb-allow-autofocus=""
          style={{
            height: editHeight,
            minHeight: editHeight !== undefined ? editMinHeight : undefined,
            resize: textareaResize,
            boxSizing: 'border-box',
          }}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Escape') {
              e.preventDefault();
              finish(cancel);
            } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              finish(commit);
            }
          }}
        />
        <BlockHeightResizeHandle
          targetRef={textareaRef}
          height={customHeight}
          onHeightChange={handleHeightChange}
          minHeight={60}
          maxHeight={1600}
          label="调整 HTML 块高度"
        />
      </NodeViewWrapper>
    );
  }

  return (
    <NodeViewWrapper
      className={`nb-raw-html${selected ? ' is-selected' : ''}${editor.isEditable ? ' is-editable' : ''}`}
      contentEditable={false}
      // 双击进入编辑：在第二次按下时（捕获阶段）判定，而非依赖 dblclick——
      // 渲染内容里的链接、图片会被浏览器当作拖拽源，按下后轻微移动即取消 dblclick，导致这些区域双击无效
      onMouseDownCapture={(e: ReactMouseEvent<HTMLElement>) => {
        if (e.detail !== 2 || e.button !== 0 || (e.target as Element).closest(`button, [${BLOCK_RESIZE_HANDLE_ATTR}]`)) return;
        e.preventDefault();
        e.stopPropagation();
        startEditing();
      }}
    >
      {preview.kind === 'render' ? (
        <div
          ref={setContentRef}
          className="nb-md-html-render"
          style={customHeight !== null ? { height: customHeight, overflow: 'auto' } : undefined}
          // 内容已经过 DOMPurify 白名单过滤
          dangerouslySetInnerHTML={{ __html: preview.html }}
          // 链接一律拦截原生跳转；Ctrl/Cmd + 单击或中键单击用系统默认浏览器打开（本地文件在 NoteBoard 内打开）
          onClick={(e) => {
            handleRenderedHtmlLinkClick(e);
          }}
          onAuxClick={(e) => {
            handleRenderedHtmlLinkClick(e);
          }}
        />
      ) : preview.kind === 'isolated' ? (
        <div
          ref={setContentRef}
          className="nb-md-html-render is-isolated"
          style={customHeight !== null ? { height: customHeight, overflow: 'auto' } : undefined}
          // Shadow DOM 内的点击冒泡到这里，链接处理按事件路径取实际目标
          onClick={(e) => {
            handleRenderedHtmlLinkClick(e);
          }}
          onAuxClick={(e) => {
            handleRenderedHtmlLinkClick(e);
          }}
        >
          <IsolatedHtml html={preview.html} styles={preview.styles} />
        </div>
      ) : (
        <pre
          ref={setContentRef}
          className="nb-md-raw-block nb-md-raw-html"
          data-label="HTML"
          style={customHeight !== null ? { height: customHeight, overflow: 'auto' } : undefined}
        >
          {/* 空块：新建后未输入即失焦，或清空了源码 */}
          {raw || '空 HTML 块（双击编辑）'}
        </pre>
      )}
      {editor.isEditable && (
        <span className="nb-raw-html-toolbar">
          <Tooltip content="编辑 HTML 源码（双击块亦可）" side="top" sideOffset={4}>
            <button
              type="button"
              className="nb-raw-html-btn"
              aria-label="编辑 HTML 源码"
              onMouseDown={(e) => e.preventDefault()}
              onClick={startEditing}
            >
              <Code2 size={12} />
              <span>HTML</span>
            </button>
          </Tooltip>
        </span>
      )}
      <BlockHeightResizeHandle
        overlay
        targetRef={contentRef}
        height={customHeight}
        onHeightChange={handleHeightChange}
        minHeight={60}
        maxHeight={1600}
        label="调整 HTML 块高度"
      />
    </NodeViewWrapper>
  );
}
