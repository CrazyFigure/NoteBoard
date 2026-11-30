// 双向导图（非平衡 / 平衡）与全布局拖拽、样式控件及缩进按钮布局回归测试
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/components/Tooltip', () => ({ Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
import { MindmapRenderer, findMindmapDropTarget } from '@/features/mindmap/MindmapRenderer';
import { MindmapStyleControls } from '@/features/mindmap/MindmapStyleControls';
import { MindmapEditor } from '@/features/mindmap/MindmapEditor';
import { serializeMindmapDocument } from '@/features/mindmap/mindmapConverter';
import { computeMindmapLayout } from '@/features/mindmap/mindmapLayout';
import { getMindmapTheme } from '@/features/mindmap/mindmapTheme';
import type { MindNode } from '@/features/mindmap/mindmapTypes';
import { useDocumentStore } from '@/stores/documentStore';
import { useWindowStore } from '@/stores/windowStore';

describe('findMindmapDropTarget 多布局拖拽落点判定', () => {
  it('大节点内部不会因中心距更远而被相邻小节点抢走命中', () => {
    const tree: MindNode = {
      id: 'root',
      text: '中心',
      children: [
        { id: 'big', text: '大节点', note: '1\n2\n3\n4\n5\n6', width: 280, children: [] },
        { id: 'small', text: '小', children: [] },
      ],
    };
    const { nodes } = computeMindmapLayout(tree, 'right', 6);
    const big = nodes.find((n) => n.node.id === 'big')!;
    const hit = findMindmapDropTarget(nodes, big.x + 12, big.y + big.height - 6, 'small', new Set(['small']), 'right');
    expect(hit?.targetId).toBe('big');
  });

  it('向左布局与双向导图左侧子节点向左侧延伸区域命中 inside', () => {
    const tree: MindNode = {
      id: 'root',
      text: '中心',
      children: [
        { id: 'l', text: '左分支', side: 'left', children: [] },
        { id: 'r', text: '右分支', side: 'right', children: [] },
      ],
    };
    const { nodes } = computeMindmapLayout(tree, 'balanced', 6, { balancedSides: false });
    const leftNode = nodes.find((n) => n.node.id === 'l')!;
    const hit = findMindmapDropTarget(nodes, leftNode.x - 45, leftNode.y + leftNode.height / 2, 'r', new Set(['r']), 'balanced');
    expect(hit?.targetId).toBe('l');
    expect(hit?.pos).toBe('inside');
  });

  it('组织图（向下 / 向上）在子节点展开侧热区命中 inside', () => {
    const tree: MindNode = {
      id: 'root',
      text: '中心',
      children: [
        { id: 'a', text: 'A', children: [] },
        { id: 'b', text: 'B', children: [] },
      ],
    };
    const down = computeMindmapLayout(tree, 'tree', 6).nodes;
    const aDown = down.find((n) => n.node.id === 'a')!;
    const hitDown = findMindmapDropTarget(down, aDown.x + 4, aDown.y + aDown.height + 30, 'b', new Set(['b']), 'tree');
    expect(hitDown?.targetId).toBe('a');
    expect(hitDown?.pos).toBe('inside');

    const up = computeMindmapLayout(tree, 'tree-up', 6).nodes;
    const aUp = up.find((n) => n.node.id === 'a')!;
    const hitUp = findMindmapDropTarget(up, aUp.x + 4, aUp.y - 30, 'b', new Set(['b']), 'tree-up');
    expect(hitUp?.targetId).toBe('a');
    expect(hitUp?.pos).toBe('inside');
  });

  it('双向导图拖到中心主题左 / 右半区与留白区可准确识别 dropSide', () => {
    const tree: MindNode = {
      id: 'root',
      text: '中心主题',
      children: [{ id: 'a', text: 'A', side: 'right', children: [] }],
    };
    const { nodes } = computeMindmapLayout(tree, 'balanced', 6, { balancedSides: false });
    const rootNode = nodes.find((n) => n.level === 0)!;
    // 左侧空白区（当前左侧无分支）
    const leftHit = findMindmapDropTarget(nodes, rootNode.x - 100, rootNode.y + rootNode.height / 2, 'a', new Set(['a']), 'balanced');
    expect(leftHit?.targetId).toBe('root');
    expect(leftHit?.pos).toBe('inside');
    expect(leftHit?.dropSide).toBe('left');
    // 中心主题右半区
    const rightHit = findMindmapDropTarget(nodes, rootNode.x + rootNode.width - 10, rootNode.y + rootNode.height / 2, 'a', new Set(['a']), 'balanced');
    expect(rightHit?.targetId).toBe('root');
    expect(rightHit?.dropSide).toBe('right');
  });
});

describe('双向导图画布交互与样式开关', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  const nodeEl = (id: string) => host.querySelector(`[data-node-id="${id}"]`) as HTMLElement;
  const centerOf = (id: string) => {
    const el = nodeEl(id);
    const layer = host.querySelector('.nb-mindmap-transform') as HTMLElement;
    const [panX, panY] = /translate3d\(([-\d.]+)px, ([-\d.]+)px/.exec(layer.style.transform)!.slice(1).map(Number);
    return {
      x: panX + parseFloat(el.style.left) + parseFloat(el.style.width) / 2,
      y: panY + parseFloat(el.style.top) + parseFloat(el.style.height) / 2,
      left: panX + parseFloat(el.style.left),
      top: panY + parseFloat(el.style.top),
      width: parseFloat(el.style.width),
      height: parseFloat(el.style.height),
    };
  };

  it('非平衡模式下拖拽节点到对侧、同侧 Enter 新增与删除分支均不跳侧', async () => {
    const onChange = vi.fn<(next: MindNode) => void>();
    const initial: MindNode = {
      id: 'root',
      text: '中心主题',
      isExpanded: true,
      children: [
        { id: 'n1', text: '1', isExpanded: true, children: [] },
        { id: 'n2', text: '2', isExpanded: true, children: [] },
        { id: 'n3', text: '3', isExpanded: true, children: [] },
        { id: 'n4', text: '4', isExpanded: true, children: [] },
      ],
    };

    function Harness() {
      const [tree, setTree] = useState(initial);
      const theme = getMindmapTheme();
      return (
        <MindmapRenderer
          root={tree}
          onChange={(next) => {
            onChange(next);
            setTree(next);
          }}
          zoom={1}
          onZoomChange={() => {}}
          layout="balanced"
          balancedSides={false}
          theme={theme}
          edgeStyle={theme.edgeStyle}
          maxNodeWidth={300}
          defaultTextAlign="left"
          defaultImageFit="original"
        />
      );
    }

    await act(async () => root.render(<Harness />));
    const canvas = host.firstElementChild as HTMLElement;

    // 1. 将左侧 n3 拖到右侧 n2 下方（after），形成右侧 3 个、左侧 1 个
    const p3 = centerOf('n3');
    const p2 = centerOf('n2');
    await act(async () => {
      nodeEl('n3').dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', button: 0, clientX: p3.x, clientY: p3.y,
      }));
      canvas.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', button: 0, clientX: p2.x, clientY: p2.top + p2.height * 0.85,
      }));
      canvas.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', button: 0, clientX: p2.x, clientY: p2.top + p2.height * 0.85,
      }));
    });

    const afterDrag = onChange.mock.lastCall![0];
    expect(afterDrag.children.filter((c) => c.side === 'right').map((c) => c.id)).toEqual(['n1', 'n2', 'n3']);
    expect(afterDrag.children.filter((c) => c.side === 'left').map((c) => c.id)).toEqual(['n4']);

    // 2. 选中左侧 n4 并按 Enter，新建同级分支应继续留在左侧
    await act(async () => nodeEl('n4').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    const afterEnter = onChange.mock.lastCall![0];
    expect(afterEnter.children.filter((c) => c.side === 'left')).toHaveLength(2);
    expect(afterEnter.children.filter((c) => c.side === 'right')).toHaveLength(3);
  });

  it('样式下拉在双向导图模式下展示「平衡导图」开关并可切换', async () => {
    const onBalancedChange = vi.fn();
    await act(async () => {
      root.render(
        <MindmapStyleControls
          layout="balanced"
          balancedSides={false}
          themeId="classic"
          onLayoutChange={() => {}}
          onBalancedSidesChange={onBalancedChange}
          onThemeChange={() => {}}
          onEdgeStyleChange={() => {}}
        />,
      );
    });

    const trigger = host.querySelector('.nb-mindmap-style-trigger') as HTMLElement;
    await act(async () => trigger.click());
    const toggle = host.querySelector('input[role="switch"][aria-label="平衡导图"]') as HTMLInputElement;
    expect(toggle).not.toBeNull();
    expect(toggle.checked).toBe(false);
    await act(async () => toggle.click());
    expect(onBalancedChange).toHaveBeenCalledWith(true);
  });

  it('缩进树状图下悬停添加按钮不向下遮挡子行', async () => {
    const tree: MindNode = {
      id: 'root',
      text: '中心',
      isExpanded: true,
      children: [{ id: 'a', text: 'A', isExpanded: true, children: [{ id: 'a1', text: 'A1', children: [] }] }],
    };
    const theme = getMindmapTheme();
    await act(async () => {
      root.render(
        <MindmapRenderer
          root={tree}
          onChange={() => {}}
          zoom={1}
          onZoomChange={() => {}}
          layout="indent-right"
          theme={theme}
          edgeStyle={theme.edgeStyle}
          maxNodeWidth={300}
          defaultTextAlign="left"
          defaultImageFit="original"
        />,
      );
    });
    const addBtn = nodeEl('a').querySelector('.nb-node-add-btn') as HTMLElement;
    expect(addBtn.style.bottom).toBe('-9px');
    expect(addBtn.style.left).toContain('18px');
  });

  it('MindmapEditor 切换双向导图与平衡导图开关并正确持久化', async () => {
    const docKey = 'C:/test/bidirectional-editor.mindmap';
    const initialTree: MindNode = {
      id: 'root',
      text: '中心主题',
      isExpanded: true,
      children: [
        { id: '1', text: '1', side: 'right', isExpanded: true, children: [] },
        { id: '2', text: '2', side: 'right', isExpanded: true, children: [] },
        { id: '3', text: '3', side: 'right', isExpanded: true, children: [] },
        { id: '4', text: '4', side: 'left', isExpanded: true, children: [] },
      ],
    };
    const content = serializeMindmapDocument(initialTree, { layout: 'balanced', theme: 'classic', balanced: false });
    useDocumentStore.getState().upsertFromPayload({
      key: docKey,
      displayName: 'bidirectional-editor.mindmap',
      dirPath: 'C:/test',
      kind: 'mindmap',
      language: 'json',
      content,
      encoding: 'utf8',
      eol: 'lf',
      size: content.length,
      mtime: 0,
      readonly: false,
    });
    useWindowStore.getState().openTab({
      key: docKey,
      displayName: 'bidirectional-editor.mindmap',
      path: docKey,
      kind: 'mindmap',
      language: 'json',
      isDirty: false,
      isPreview: false,
      viewMode: null,
      externalStatus: null,
      isDetached: false,
    });

    await act(async () => root.render(<MindmapEditor docKey={docKey} />));

    // 打开布局下拉，打开「平衡导图」开关
    const layoutTrigger = host.querySelectorAll('.nb-mindmap-style-trigger')[0] as HTMLElement;
    await act(async () => layoutTrigger.click());
    const toggle = host.querySelector('input[role="switch"][aria-label="平衡导图"]') as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    await act(async () => toggle.click());

    const savedOn = JSON.parse(useDocumentStore.getState().getDocument(docKey)!.content!) as {
      balanced?: boolean;
      root: MindNode;
    };
    expect(savedOn.balanced).toBe(true);
    expect(savedOn.root.children.map((c) => c.id)).toEqual(['1', '2', '3', '4']);

    // 关闭「平衡导图」开关后，固化各一级分支当前侧向并从元信息移除 balanced
    await act(async () => toggle.click());
    const savedOff = JSON.parse(useDocumentStore.getState().getDocument(docKey)!.content!) as {
      balanced?: boolean;
      root: MindNode;
    };
    expect(savedOff.balanced).toBeUndefined();
    expect(savedOff.root.children.map((c) => c.side)).toEqual(['right', 'right', 'left', 'left']);
  });
});
