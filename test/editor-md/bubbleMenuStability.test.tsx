// NoteBoard 选区气泡菜单稳定性回归测试
// TipTap 3.30 会在配置引用变化时派发事务；重复渲染必须保持配置引用不变，防止 React #185。

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, it, vi } from 'vitest';
import { Editor } from '@tiptap/core';
import type { PluginKey } from '@tiptap/pm/state';
import { EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { EditorBubbleMenu } from '../../src/features/editor-md/bubbleMenu';
import { SafeMarkdownHighlight, TextColor } from '../../src/features/editor-md/markdownInlineMarks';

const bubbleProps = vi.hoisted(() => [] as Array<{ shouldShow: unknown; options: unknown; pluginKey: unknown; style: unknown }>);

vi.mock('@tiptap/react/menus', () => ({
  BubbleMenu: (props: { shouldShow: unknown; options: unknown; pluginKey: unknown; style?: unknown; children: React.ReactNode }) => {
    bubbleProps.push({ shouldShow: props.shouldShow, options: props.options, pluginKey: props.pluginKey, style: props.style });
    return props.children;
  },
}));

vi.mock('../../src/components/Tooltip', () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
}));

// jsdom 未实现 Range 几何接口，TipTap focus() 触发的 scrollIntoView 需要它们
if (typeof Range !== 'undefined') {
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  }
  if (!Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () =>
      ({
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        width: 0,
        height: 0,
        x: 0,
        y: 0,
        toJSON: () => {},
      }) as DOMRect;
  }
}

beforeEach(() => {
  bubbleProps.length = 0;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
});

it('父组件重复渲染时 BubbleMenu 的事务配置引用应保持稳定', async () => {
  const scrollContainer = document.createElement('div');
  scrollContainer.style.overflowY = 'auto';
  const editorDom = document.createElement('div');
  scrollContainer.appendChild(editorDom);
  document.body.appendChild(scrollContainer);
  const editor = {
    view: { dom: editorDom },
    isActive: () => false,
    getAttributes: () => ({}),
    // 缩进和对齐按钮渲染时读取选区内的段落（空文档即左对齐）
    state: { selection: { from: 0, to: 0 }, doc: { nodesBetween: () => undefined } },
  } as unknown as Editor;

  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    for (let index = 0; index < 8; index += 1) {
      await act(async () => {
        root.render(<EditorBubbleMenu editor={editor} />);
      });
    }

    expect(bubbleProps).toHaveLength(8);
    expect(new Set(bubbleProps.map((item) => item.shouldShow)).size).toBe(1);
    expect(new Set(bubbleProps.map((item) => item.options)).size).toBe(1);
    expect(new Set(bubbleProps.map((item) => item.style)).size).toBe(1);
    // 外层浮层必须具备高于块选区底板（.nb-sel-block::after，z-index: 1）的层叠层级，防止菜单被选区染色
    expect((bubbleProps[0].style as { zIndex?: number } | undefined)?.zIndex).toBeGreaterThanOrEqual(1000);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    scrollContainer.remove();
  }
});

it('菜单先于正文渲染时应使用挂载后的滚动容器作为定位边界', async () => {
  // TipTap 在 EditorContent 挂载前把正文放在临时容器中，不能缓存该容器的零尺寸边界。
  const editor = new Editor({ extensions: [StarterKit], content: '<p>选中文字</p>' });
  const temporaryParent = editor.view.dom.parentElement;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        <div style={{ overflowY: 'auto' }} data-testid="editor-scroll-container">
          <EditorBubbleMenu editor={editor} />
          <EditorContent editor={editor} />
        </div>
      );
    });

    const scrollContainer = host.querySelector('[data-testid="editor-scroll-container"]');
    expect(editor.view.dom.parentElement).not.toBe(temporaryParent);
    const options = bubbleProps.at(-1)?.options as {
      flip: { boundary: HTMLElement };
      shift: { boundary: HTMLElement };
      scrollTarget: HTMLElement;
    };
    // 定位约束和滚动监听必须指向同一个真实容器，否则选区会被挤向窗口左侧。
    expect(options.flip.boundary).toBe(scrollContainer);
    expect(options.shift.boundary).toBe(scrollContainer);
    expect(options.scrollTarget).toBe(scrollContainer);
  } finally {
    await act(async () => root.unmount());
    editor.destroy();
    host.remove();
  }
});

it('鼠标按住拖选期间不显示菜单，松开后按最终选区显示', async () => {
  const editor = new Editor({ extensions: [StarterKit], content: '<p>选中文字</p>' });
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        <div style={{ overflowY: 'auto' }}>
          <EditorBubbleMenu editor={editor} />
          <EditorContent editor={editor} />
        </div>
      );
    });
    const { shouldShow, pluginKey } = bubbleProps.at(-1) as {
      shouldShow: (props: { editor: Editor; state: Editor['state'] }) => boolean;
      pluginKey: PluginKey;
    };
    const metas: unknown[] = [];
    editor.on('transaction', ({ transaction }) => metas.push(transaction.getMeta(pluginKey)));
    editor.commands.setTextSelection({ from: 1, to: 3 });

    // jsdom 无 elementFromPoint，让 ProseMirror 自身的按下处理跳过坐标定位
    vi.spyOn(editor.view, 'posAtCoords').mockReturnValue(null);
    editor.view.dom.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    expect(shouldShow({ editor, state: editor.state })).toBe(false);

    await act(async () => {
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    });
    expect(shouldShow({ editor, state: editor.state })).toBe(true);
    // 松开后主动通知插件显示并重新定位
    expect(metas).toContain('show');
    expect(metas).toContain('updatePosition');
  } finally {
    await act(async () => root.unmount());
    editor.destroy();
    host.remove();
  }
});

async function mountBubbleEditor(content = '<p>测试文档</p><p>测试文档</p>') {
  const editor = new Editor({
    extensions: [StarterKit, SafeMarkdownHighlight.configure({ multicolor: true }), TextColor],
    content,
  });
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <div style={{ overflowY: 'auto' }}>
        <EditorBubbleMenu editor={editor} />
        <EditorContent editor={editor} />
      </div>,
    );
  });
  const cleanup = async () => {
    await act(async () => root.unmount());
    editor.destroy();
    host.remove();
  };
  return { editor, host, cleanup };
}

function getButton(host: HTMLElement, selector: string): HTMLButtonElement {
  const button = host.querySelector(selector);
  expect(button).toBeInstanceOf(HTMLButtonElement);
  return button as HTMLButtonElement;
}

it('高亮后再选中未高亮文本（含拖选）时，文本高亮按钮激活态应同步复位', async () => {
  const { editor, host, cleanup } = await mountBubbleEditor();
  try {
    expect(editor.state.doc.textBetween(3, 5)).toBe('文档');
    expect(editor.state.doc.textBetween(9, 11)).toBe('文档');

    const highlightButton = () => getButton(host, 'button[aria-label="文本高亮"]');

    await act(async () => {
      editor.commands.setTextSelection({ from: 3, to: 5 });
    });
    expect(highlightButton().getAttribute('data-active')).toBe('false');

    await act(async () => {
      highlightButton().click();
    });
    await act(async () => {
      getButton(host, 'button[aria-label="柠檬黄"]').click();
    });
    expect(highlightButton().getAttribute('data-active')).toBe('true');

    // 模拟鼠标拖选第二段未高亮文本：拖选期间暂不同步，松开后按新选区同步复位
    vi.spyOn(editor.view, 'posAtCoords').mockReturnValue(null);
    await act(async () => {
      editor.view.dom.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      editor.commands.setTextSelection({ from: 9, to: 11 });
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    });
    expect(highlightButton().getAttribute('data-active')).toBe('false');

    // 切回第一段已高亮文本时，按钮重新显示激活态；清除高亮后立即复位
    await act(async () => {
      editor.commands.setTextSelection({ from: 3, to: 5 });
    });
    expect(highlightButton().getAttribute('data-active')).toBe('true');

    await act(async () => {
      highlightButton().click();
    });
    const clearButton = Array.from(host.querySelectorAll('button')).find((btn) => btn.textContent?.includes('清除高亮'));
    expect(clearButton).toBeInstanceOf(HTMLButtonElement);
    await act(async () => {
      (clearButton as HTMLButtonElement).click();
    });
    expect(highlightButton().getAttribute('data-active')).toBe('false');
  } finally {
    await cleanup();
  }
});

it('粗体与字体颜色按钮在点击及跨选区切换时应保持状态同步', async () => {
  const { editor, host, cleanup } = await mountBubbleEditor();
  try {
    const boldButton = () => getButton(host, 'button[aria-label^="粗体"]');
    const textColorButton = () => getButton(host, 'button[aria-label="字体颜色"]');

    await act(async () => {
      editor.commands.setTextSelection({ from: 3, to: 5 });
    });
    await act(async () => {
      boldButton().click();
    });
    expect(boldButton().getAttribute('data-active')).toBe('true');

    await act(async () => {
      editor.commands.setTextSelection({ from: 9, to: 11 });
    });
    expect(boldButton().getAttribute('data-active')).toBe('false');

    await act(async () => {
      editor.commands.setTextSelection({ from: 3, to: 5 });
    });
    await act(async () => {
      textColorButton().click();
    });
    await act(async () => {
      getButton(host, 'button[aria-label="红色"]').click();
    });
    expect(textColorButton().getAttribute('data-active')).toBe('true');

    await act(async () => {
      editor.commands.setTextSelection({ from: 9, to: 11 });
    });
    expect(textColorButton().getAttribute('data-active')).toBe('false');
  } finally {
    await cleanup();
  }
});

it('空选区连续输入不触发额外菜单重渲染，且收起选区时自动关闭已展开面板', async () => {
  const { editor, host, cleanup } = await mountBubbleEditor();
  try {
    const highlightButton = () => getButton(host, 'button[aria-label="文本高亮"]');
    const rendersAtIdle = bubbleProps.length;

    for (let index = 0; index < 5; index += 1) {
      await act(async () => {
        editor.commands.insertContent('a');
      });
    }
    expect(bubbleProps).toHaveLength(rendersAtIdle);

    await act(async () => {
      editor.commands.setTextSelection({ from: 1, to: 3 });
    });
    await act(async () => {
      highlightButton().click();
    });
    expect(highlightButton().getAttribute('aria-expanded')).toBe('true');

    await act(async () => {
      editor.commands.setTextSelection(1);
    });
    expect(highlightButton().getAttribute('aria-expanded')).toBe('false');
  } finally {
    await cleanup();
  }
});

// 触屏选区手柄或键盘可在不点击菜单外部的情况下改变选区，行内格式相同也要更新段落操作权限。
it('对齐面板展开时从正文切到列表，及时禁用对齐操作', async () => {
  const { editor, host, cleanup } = await mountBubbleEditor('<p>正文</p><ul><li><p>列表</p></li></ul>');
  try {
    await act(async () => { editor.commands.setTextSelection({ from: 1, to: 3 }); });
    await act(async () => { getButton(host, 'button[aria-label="缩进和对齐"]').click(); });
    const align = () => getButton(host, 'button[role="menuitem"]');
    expect(align().disabled).toBe(false);
    await act(async () => { editor.commands.setTextSelection({ from: 7, to: 9 }); });
    expect(editor.state.doc.textBetween(7, 9)).toBe('列表');
    expect(align().disabled).toBe(true);
  } finally {
    await cleanup();
  }
});

// WebView 在未取消的 touchend 后会合成鼠标按下，可能为当前正文唤起键盘。
it('触摸展开和操作气泡子菜单时取消原生点按，滑动不触发命令', async () => {
  const { editor, host, cleanup } = await mountBubbleEditor();
  const touch = (target: Element, type: string, y = 12) => {
    const point = { clientX: 10, clientY: y, identifier: 1 };
    const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
      touches: type === 'touchend' ? [] : [point], changedTouches: [point],
    });
    act(() => { target.dispatchEvent(event); });
    return event;
  };
  try {
    await act(async () => { editor.commands.setTextSelection({ from: 1, to: 3 }); });
    const button = getButton(host, 'button[aria-label="文本高亮"]');
    const trigger = button.querySelector('svg')!;
    const dom = editor.view.dom;
    await act(async () => dom.focus());
    // 验证已有输入策略不会被菜单取消或滚动永久覆盖。
    dom.setAttribute('inputmode', 'text');
    touch(trigger, 'touchstart');
    expect(dom.getAttribute('inputmode')).toBe('none');
    touch(trigger, 'touchcancel');
    expect(dom.getAttribute('inputmode')).toBe('text');
    touch(trigger, 'touchstart');
    touch(trigger, 'touchmove', 42);
    touch(trigger, 'touchend');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(dom.getAttribute('inputmode')).toBe('text');

    // 支持手动键盘策略的内核在点击命令执行期间保持手动模式。
    Object.defineProperty(dom, 'virtualKeyboardPolicy', { value: 'auto' });
    const policies: Array<string | null> = [];
    button.addEventListener('click', () => policies.push(dom.getAttribute('virtualkeyboardpolicy')));
    touch(trigger, 'touchstart');
    expect(touch(trigger, 'touchend').defaultPrevented).toBe(true);
    expect(policies).toEqual(['manual']);
    expect(dom.getAttribute('virtualkeyboardpolicy')).toBe('manual');
    expect(document.activeElement).toBe(dom);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    const color = getButton(host, 'button[aria-label="柠檬黄"]');
    touch(color, 'touchstart');
    expect(touch(color, 'touchend').defaultPrevented).toBe(true);
    expect(button.getAttribute('data-active')).toBe('true');
    expect(editor.state.selection).toMatchObject({ from: 1, to: 3 });

    // 已高亮的选区不能直接设文字颜色，先取消高亮再换色。
    touch(trigger, 'touchstart');
    touch(trigger, 'touchend');
    const clear = Array.from(host.querySelectorAll('button')).find(el => el.textContent?.includes('清除高亮'))!;
    touch(clear, 'touchstart');
    touch(clear, 'touchend');
    expect(button.getAttribute('data-active')).toBe('false');
    expect(dom.getAttribute('virtualkeyboardpolicy')).toBe('manual');
    const palette = getButton(host, 'button[aria-label="字体颜色"]');
    touch(palette, 'touchstart');
    touch(palette, 'touchend');
    const red = getButton(host, 'button[aria-label="红色"]');
    touch(red, 'touchstart');
    touch(red, 'touchend');
    await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); });
    expect(editor.getAttributes('textColor').color).toBe('#d44c47');
    expect(dom.getAttribute('virtualkeyboardpolicy')).toBe('manual');
    dom.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(dom.hasAttribute('virtualkeyboardpolicy')).toBe(false);
    expect(dom.getAttribute('inputmode')).toBe('text');
  } finally {
    await cleanup();
  }
});
