import { useEffect, useRef, useState, type ReactNode } from 'react';
import { BookOpenText, X } from 'lucide-react';
import { createPortal } from 'react-dom';
import { ShortcutBadge } from '../../components/ShortcutBadge';
import { HIDE_SHORTCUTS, IS_MOBILE_UI } from '../../core/platform';
import { useBackDismiss } from '../../mobile/components';
import { inlineKeys } from '../editor-md/inlineFormat';
import './syntax-guide.css';

// 固定示例直接展示排版，不挂载第二个编辑器，也不加载外部图片。
type Example = [string, string, ReactNode, string?];
const groups: { title: string; rows: Example[] }[] = [
  { title: '文字格式', rows: [
    ['加粗', '**重点**', <strong>重点</strong>, inlineKeys.bold],
    ['斜体', '*注释*', <i>注释</i>, inlineKeys.italic],
    ['下划线', '++关注++', <u>关注</u>, inlineKeys.underline],
    ['删除线', '~~已取消~~', <s>已取消</s>, inlineKeys.strike],
    ['行内代码', '`const x`', <code>const x</code>, inlineKeys.code],
    ['高亮', '==关键点==', <mark>关键点</mark>],
  ] },
  { title: '段落与列表', rows: [
    ['一级标题', '# 计划', <strong style={{ fontSize: 21 }}>计划</strong>, 'Ctrl+Alt+1'],
    ['二级标题', '## 进度', <strong style={{ fontSize: 17 }}>进度</strong>, 'Ctrl+Alt+2'],
    ['引用', '> 摘录', <span className="sg-quote">摘录</span>],
    ['无序列表', '- 灵感', '•　灵感', 'Ctrl+Shift+8'],
    ['有序列表', '1. 草稿', '1. 草稿', 'Ctrl+Shift+7'],
    ['任务列表', '- [ ] 待办\n- [x] 完成', <>☐ 待办<br />☑ <s>完成</s></>, 'Ctrl+Shift+9'],
    ['分隔线', '---', <hr />],
  ] },
  { title: '链接与图片', rows: [
    ['超链接', '[示例](https://example.com)', <u className="sg-link">示例</u>, 'Ctrl+K'],
    ['双向链接', '[[读书笔记]]', <span className="sg-link">读书笔记</span>],
    ['图片', '![山景](山景.png)', <svg width="76" height="42" viewBox="0 0 76 42" aria-label="山景"><rect width="76" height="42" rx="5" fill="#dcecff" /><circle cx="57" cy="12" r="6" fill="#ffbb56" /><path d="M2 40L27 9L52 40" fill="#719fe6" /><path d="M26 40L48 19L74 40" fill="#4681ce" /></svg>],
    ['脚注', '说明[^1]\n\n[^1]: 来源', <>说明<sup className="sg-link">1</sup><br />1. 来源</>],
  ] },
  { title: '代码与表格', rows: [
    ['代码块', '```js\nconst x = 1\n```', <code>const x = 1</code>],
    ['表格', '| 项目 | 状态 |\n| --- | --- |\n| 设计 | 完成 |', <table><tbody><tr><th>项目</th><th>状态</th></tr><tr><td>设计</td><td>完成</td></tr></tbody></table>],
    ['行内公式', '$x^2 + y^2$', <i>x² + y²</i>],
    ['独立公式', '$$\na^2 + b^2 = c^2\n$$', <i>a² + b² = c²</i>],
  ] },
];

/** 原生模态框负责焦点与 Escape，Android 返回键也优先退出速查。 */
export default function SyntaxGuide({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState(0);
  useBackDismiss(IS_MOBILE_UI, onClose);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  return createPortal(
    <dialog ref={dialog} className="nb-syntax-guide" aria-label="Markdown 常用语法"
      onCancel={onClose} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="sg-body">
        <header><BookOpenText size={21} />Markdown 常用语法
          <button aria-label="关闭" onClick={onClose}><X size={19} /></button>
        </header>
        <nav aria-label="语法分类">
          {groups.map(({ title }, i) => (
            <button key={title} aria-pressed={i === index} onClick={() => setIndex(i)}>{title}</button>
          ))}
        </nav>
        <div key={index} className="sg-scroll">
          <div className="sg-row sg-head"><span>格式</span><span>Markdown 写法</span><span>显示效果</span>{!HIDE_SHORTCUTS && <span>快捷键</span>}</div>
          {groups[index].rows.map(([name, syntax, preview, key]) => (
            <div className="sg-row" key={name}>
              <span>{name}</span><code>{syntax}</code><span>{preview}</span>
              {!HIDE_SHORTCUTS && <span><ShortcutBadge shortcut={key} /></span>}
            </div>
          ))}
        </div>
      </div>
    </dialog>, document.body,
  );
}
