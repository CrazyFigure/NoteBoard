import type { CSSProperties } from 'react';
import { Copy, Edit3, ExternalLink, List, Unlink, type LucideIcon } from 'lucide-react';
import type { Editor } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import { emit } from '../../core/emitter';
import { showToast } from '../../stores/toastStore';
import { editWikiLinkNode } from '../wikilink/wikiLinkActions';
import { handleLinkClick } from './linkHandler';
import { convertSelectionToCodeBlock } from './blockConvert';
import type { selectionActions } from './selectionActions';

type Props = {
  editor: Editor;
  actions: ReturnType<typeof selectionActions>;
  style: CSSProperties;
  docKey?: string;
  onClose: () => void;
};

/** 按对象类型复用节点已有的编辑、预览和语言选择入口，避免复制一套表单逻辑。 */
export function ContextActions({ editor, actions, style, docKey, onClose }: Props) {
  const { selection, doc } = editor.state;
  const { $from, from } = selection;
  const editable = editor.isEditable;
  const entries: { label: string; run: () => void; Icon: LucideIcon }[] = [];
  const add = (label: string, run: () => void, Icon = Edit3) => entries.push({ label, run, Icon });
  const copy = (label: string, value: string) => {
    if (value) add(label, async () => {
      try { await navigator.clipboard.writeText(value); }
      catch { showToast('复制失败，请检查剪贴板权限', 'error'); }
    }, Copy);
  };
  const control = (pos: number, selector: string) => {
    const root = editor.view.nodeDOM(pos);
    if (root instanceof HTMLElement) return root.querySelector<HTMLElement>(selector);
  };

  if (selection instanceof NodeSelection) {
    const { attrs, type } = selection.node;
    const name = type.name;
    const source = () => {
      if (editable && docKey) add('在源码模式编辑', () => emit('toggle-md-view-mode', { key: docKey, mode: 'source' }));
    };
    if (name === 'wikiLink') {
      copy('复制双链', (attrs.embed ? '!' : '') + '[[' + attrs.inner + ']]');
      if (editable && docKey) add('编辑双链', () => void editWikiLinkNode(editor.view, from, docKey));
    } else if (name === 'mathInline' || name === 'mathBlock') {
      copy('复制 LaTeX', attrs.latex);
      if (editable) {
        add('编辑公式', () => control(from, '[data-node-view-wrapper]')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
        // 仅允许独占正文段的公式升为块，防止截断标题、列表首段和表格。
        const inline = name === 'mathInline';
        const start = inline ? $from.before() : from;
        const end = inline ? $from.after() : selection.to;
        const parent = doc.resolve(start);
        const target = inline ? editor.schema.nodes.mathBlock : editor.schema.nodes.paragraph;
        if ((inline ? $from.parent.type.name === 'paragraph' && $from.parent.childCount === 1 &&
            !actions.table && !selection.node.marks.length : !/[\r\n$]/.test(attrs.latex)) &&
            parent.parent.canReplaceWith(parent.index(), parent.index() + 1, target)) {
          add(inline ? '转为独立公式' : '转为行内公式', () => {
            const math = inline ? target.create(attrs) : target.create(null, editor.schema.nodes.mathInline.create(attrs));
            editor.view.dispatch(editor.state.tr.replaceWith(start, end, math));
          });
        }
      }
    } else if (name === 'footnoteReference' || name === 'footnoteDefinition') {
      const ref = name === 'footnoteReference';
      const id = ref ? attrs.id : /^\[\^([^\]]+)\]:/.exec(attrs.raw)?.[1];
      if (id) copy('复制脚注标识', '[^' + id + ']');
      if (id) add(ref ? '跳转到脚注定义' : '跳转到脚注引用', () => {
        let target = -1;
        doc.descendants((node, pos) => {
          if (target >= 0) return false;
          if (ref ? node.type.name === 'footnoteDefinition' && node.attrs.raw.startsWith('[^' + id + ']:')
            : node.type.name === 'footnoteReference' && node.attrs.id === id) target = pos;
        });
        if (target >= 0) editor.chain().setNodeSelection(target).scrollIntoView().run();
        else showToast('没有找到对应的脚注' + (ref ? '定义' : '引用'), 'info');
      }, ExternalLink);
      source();
    } else if (name === 'frontMatter' || name === 'rawHtmlInline' || name === 'mindmapBlock') {
      copy(name === 'frontMatter' ? '复制 YAML' : '复制源码', attrs.raw ?? attrs.code);
      source();
    } else if (['rawHtmlBlock', 'mermaidBlock', 'plantumlBlock', 'infographicBlock'].includes(name)) {
      copy('复制源码', attrs.raw ?? attrs.code);
      if (editable) add('编辑源码', () => control(from, '.nb-raw-html-btn, .nb-diagram-action-btn')?.click());
      if (name !== 'rawHtmlBlock' && control(from, '[aria-label="全屏放大查看"]')) {
        add('全屏预览', () => control(from, '[aria-label="全屏放大查看"]')?.click(), ExternalLink);
      }
    }
  } else if (actions.code) {
    copy('复制整个代码块', $from.parent.textContent);
    if (editable && selection.empty) add('转为正文', () => convertSelectionToCodeBlock(editor));
    if (editable) add('更改代码语言', () => control($from.before(), '[data-code-language]')?.click());
  } else if (!actions.cells && !actions.table) {
    const list = Math.max(actions.inside('taskItem'), actions.inside('listItem'));
    if (editable && list) {
      const item = $from.node(list);
      // 列表类型是父容器属性，明确标注整组范围，不让单项操作误改兄弟项。
      const parent = $from.node(list - 1);
      if (parent.type.name === 'orderedList' || parent.type.name === 'bulletList') {
        const ordered = parent.type.name === 'orderedList';
        const target = ordered ? editor.schema.nodes.bulletList : editor.schema.nodes.orderedList;
        if (target?.validContent(parent.content)) add(ordered ? '整组转无序列表' : '整组转有序列表', () => {
          editor.view.dispatch(editor.state.tr.setNodeMarkup($from.before(list - 1), target));
        }, List);
      }
      if (item.type.name === 'taskItem') add(item.attrs.checked ? '标记为未完成' : '标记为完成', () => {
        editor.view.dispatch(editor.state.tr.setNodeAttribute($from.before(list), 'checked', !item.attrs.checked));
      }, List);
      if (editor.can().sinkListItem(item.type)) add('降低列表层级', () => editor.commands.sinkListItem(item.type), List);
      const nested = list > 2 && ['listItem', 'taskItem'].includes($from.node(list - 2).type.name);
      if (editor.can().liftListItem(item.type)) add(nested ? '提升列表层级' : '移出列表', () => editor.commands.liftListItem(item.type), List);
    }
    const container = actions.inside('githubAlert') || actions.inside('calloutBlock');
    if (editable && container && actions.block) {
      const node = $from.node(container);
      add(node.type.name === 'githubAlert' ? '解除提示块' : '解除高亮块', () => {
        const pos = $from.before(container);
        editor.view.dispatch(editor.state.tr.replaceWith(pos, pos + node.nodeSize, node.content));
      }, Unlink);
    }
    const details = actions.inside('detailsBlock');
    if (editable && details) {
      const pos = $from.before(details);
      add('编辑折叠标题', () => control(pos, '.nb-details-title')?.focus());
      add('展开或收起折叠块', () => control(pos, '.nb-collapse-toggle')?.click());
      add('解除折叠并保留标题', () => {
        const node = $from.node(details);
        const title = node.attrs.summary;
        const content = title ? [editor.schema.nodes.paragraph.create(null, editor.schema.text(title)), ...node.content.content] : node.content;
        editor.view.dispatch(editor.state.tr.replaceWith(pos, pos + node.nodeSize, content));
      }, Unlink);
    }
  }

  if (actions.link && editor.isActive('link')) {
    const href = editor.getAttributes('link').href;
    copy('复制链接地址', href);
    add('打开链接', () => void handleLinkClick(href, docKey ?? ''), ExternalLink);
    if (editable) add('取消超链接', () => editor.chain().extendMarkRange('link').unsetLink().run(), Unlink);
  } else if (editable && actions.marks.has('link') && !actions.cells) {
    add('移除所选链接', () => editor.commands.unsetLink(), Unlink);
  }
  return <>{entries.map(({ label, run, Icon }) => (
    <button key={label} type="button" className="nb-text-select" style={style} onClick={() => {
      onClose();
      if (!editor.isDestroyed) run();
    }}>
      <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}><Icon size={15} />{label}</span>
    </button>
  ))}</>;
}
