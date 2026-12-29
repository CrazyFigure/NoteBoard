// 桌面 Markdown 操作栏按实际按钮宽度收纳，复用原按钮及下拉菜单。
import React, { Children, Fragment, isValidElement, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Ellipsis } from 'lucide-react';
import { ToolbarButton, ToolbarDivider } from './ToolbarComponents';

const GAP = 2;
// 分隔线宽 1px，两边各 3px 外边距，再加一个按钮间距。
const DIVIDER_SPACE = 7 + GAP;

/** 只展开用于条件渲染的片段，整个下拉菜单仍算一个按钮。 */
function flatten(nodes: ReactNode): React.ReactElement[] {
  return Children.toArray(nodes).flatMap((node) => {
    if (!isValidElement<{ children?: ReactNode }>(node)) return [];
    return node.type === Fragment ? flatten(node.props.children) : [node];
  });
}

/** 全部放得下时不预留三点。溢出时保留最长前缀，分隔线随右侧按钮一起移动。 */
export function visibleToolCount(widths: number[], available: number, more: number) {
  let used = 0;
  let visible = 0;
  for (const width of widths) {
    used += width + (used ? GAP : 0);
    if (used + GAP + more <= available) visible++;
  }
  return used <= available ? widths.length : visible;
}

export function MarkdownToolbarOverflow({ children, actions }: { children: ReactNode; actions: ReactNode }) {
  const tools = flatten(children);
  const views = flatten(actions);
  const items = [...tools, ...views].flatMap((node, index, all) => (
    node.type === ToolbarDivider ? [] : [{
      node,
      divider: all[index - 1]?.type === ToolbarDivider,
    }]
  ));
  const firstView = items.length - views.length;
  const row = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [count, setCount] = useState(items.length);
  const [open, setOpen] = useState(false);
  const overflow = count < items.length;

  // 隐藏的按钮仍参与测量，字体、标题文字或异步加载的导出按钮变化后也能恢复正确位置。
  useLayoutEffect(() => {
    const bar = row.current!;
    const trigger = more.current!;
    const buttons = Array.from(bar.querySelectorAll<HTMLElement>('[data-md-tool]'));
    const measure = () => {
      const widths = buttons.map((button) => button.getBoundingClientRect().width
        + (button.dataset.divider ? DIVIDER_SPACE : 0));
      const next = visibleToolCount(widths, bar.getBoundingClientRect().width, trigger.getBoundingClientRect().width);
      if (next !== count) {
        setOpen(false);
        setCount(next);
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    [bar, trigger, ...buttons].forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [count, items.length]);

  // 外部点击和 Escape 均关闭浮层，保留编辑区选区。
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: MouseEvent) => {
      if (!more.current?.contains(event.target as Node) && !panel.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', dismiss, true);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', dismiss, true);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  // 测量不包含分隔线和自动留白，避免换行或切分位置改变时反复抖动。
  const renderItem = ({ node, divider }: typeof items[number], index: number) => (
    <div key={index} style={{
      display: 'flex', flex: 'none', alignItems: 'center', gap: GAP,
      marginLeft: index === firstView && index < count ? 'auto' : undefined,
    }}>
      {divider && index !== count && <ToolbarDivider />}
      <div data-md-tool="" data-divider={divider || undefined} style={{ display: 'flex' }}>
        {node}
      </div>
    </div>
  );

  return (
    <div ref={row} style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: GAP, flex: 1, minWidth: 0 }}>
      {items.slice(0, count).map(renderItem)}
      <div ref={more} style={{
        display: 'flex', flex: 'none', marginLeft: count <= firstView ? 'auto' : undefined,
        ...(!overflow && { position: 'absolute', visibility: 'hidden', height: 0, overflow: 'hidden' }),
      }}>
        <ToolbarButton icon={<Ellipsis size={15} strokeWidth={2.2} />} title="更多" active={open} onClick={() => setOpen(!open)} />
      </div>
      <div ref={panel} role="group" aria-label="更多操作"
        onClick={(event) => {
          // 普通命令执行后关闭，菜单触发器需要继续展示下一层。
          const button = (event.target as HTMLElement).closest('button');
          if (button?.parentElement?.hasAttribute('data-md-tool')
            || (event.target as Element).closest('.nb-toolbar-dropdown-item')) setOpen(false);
        }}
        style={{
          position: 'absolute', top: 'calc(100% + 4px)', right: 0, zIndex: 120,
          display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: GAP,
          width: 'max-content', maxWidth: '100%', padding: 4,
          background: 'var(--editor-surface, #fff)', border: '1px solid var(--editor-border)',
          borderRadius: 7, boxShadow: '0 6px 20px rgba(0, 0, 0, 0.16)',
          ...(!open && { visibility: 'hidden', height: 0, overflow: 'hidden', padding: 0, border: 0 }),
        }}>
        {items.slice(count).map((item, index) => renderItem(item, count + index))}
      </div>
    </div>
  );
}
