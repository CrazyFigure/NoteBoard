// NoteBoard 思维导图 / XMind / Markdown 双向转换器测试
// 详见 docs/08-数据契约与持久化.md 与 docs/09-开发路线图.md

import { describe, test, expect } from 'vitest';
import {
  parseMindmapDocument,
  serializeMindmapDocument,
  mindNodeToMarkdown,
  markdownToMindNode,
  mindNodeToXmindJson,
  xmindJsonToMindNode,
  createDefaultMindmap,
  exportToXmindZip,
  importFromXmindZip,
  moveMindNode,
  moveMindNodes,
  moveMindNodesForLayout,
  stampBalancedSides,
  toggleBalancedSides,
  isMindNodeDescendant,
} from '@/features/mindmap/mindmapConverter';
import type { MindNode } from '@/features/mindmap/mindmapTypes';

describe('mindmapConverter 转换器测试', () => {
  const sampleTree: MindNode = {
    id: 'root-1',
    text: 'NoteBoard 规划',
    isExpanded: true,
    children: [
      {
        id: 'c-1',
        text: '图表与格式',
        isExpanded: true,
        children: [
          { id: 'c-1-1', text: 'Mermaid', isExpanded: true, children: [] },
          { id: 'c-1-2', text: 'PlantUML', isExpanded: true, children: [] },
          { id: 'c-1-3', text: 'Draw.io', isExpanded: true, children: [] },
        ],
      },
      {
        id: 'c-2',
        text: '思维导图双模',
        isExpanded: true,
        children: [
          { id: 'c-2-1', text: '大纲编辑模式', isExpanded: true, children: [] },
          { id: 'c-2-2', text: '导图展示模式', isExpanded: true, children: [] },
        ],
      },
    ],
  };

  test('默认思维导图生成', () => {
    const defaultMap = createDefaultMindmap('我的笔记');
    expect(defaultMap.text).toBe('我的笔记');
    expect(defaultMap.children.length).toBeGreaterThan(0);
  });

  test('JSON 序列化与反序列化保真', () => {
    const jsonStr = serializeMindmapDocument(sampleTree);
    const parsed = parseMindmapDocument(jsonStr);
    expect(parsed.text).toBe('NoteBoard 规划');
    expect(parsed.children.length).toBe(2);
    expect(parsed.children[0].children[0].text).toBe('Mermaid');
  });

  test('Markdown 大纲与思维导图双向转换', () => {
    const md = mindNodeToMarkdown(sampleTree);
    expect(md).toContain('# NoteBoard 规划');
    expect(md).toContain('- 图表与格式');
    expect(md).toContain('  - Mermaid');

    const treeFromMd = markdownToMindNode(md);
    expect(treeFromMd.text).toBe('NoteBoard 规划');
    expect(treeFromMd.children.length).toBe(2);
    expect(treeFromMd.children[0].text).toBe('图表与格式');
    expect(treeFromMd.children[0].children.length).toBe(3);
    expect(treeFromMd.children[0].children[0].text).toBe('Mermaid');
  });

  test('XMind content.json 格式转换双向兼容', () => {
    const xmindJson = mindNodeToXmindJson(sampleTree);
    expect(Array.isArray(xmindJson)).toBe(true);
    expect(xmindJson[0].rootTopic.title).toBe('NoteBoard 规划');
    expect(xmindJson[0].rootTopic.children?.attached?.length).toBe(2);

    const convertedBack = xmindJsonToMindNode(xmindJson);
    expect(convertedBack.text).toBe('NoteBoard 规划');
    expect(convertedBack.children.length).toBe(2);
    expect(convertedBack.children[0].children[1].text).toBe('PlantUML');
  });

  test('XMind Zip 打包与解包导入', async () => {
    const blob = await exportToXmindZip(sampleTree);
    expect(blob.size).toBeGreaterThan(0);

    const arrayBuffer = await blob.arrayBuffer();
    const importedTree = await importFromXmindZip(arrayBuffer);
    expect(importedTree.text).toBe('NoteBoard 规划');
    expect(importedTree.children.length).toBe(2);
    expect(importedTree.children[0].children[2].text).toBe('Draw.io');
  });

  test('isMindNodeDescendant 正确判断子孙与循环引用关系', () => {
    expect(isMindNodeDescendant(sampleTree, 'c-1', 'c-1-1')).toBe(true);
    expect(isMindNodeDescendant(sampleTree, 'c-1', 'c-1')).toBe(true);
    expect(isMindNodeDescendant(sampleTree, 'c-1', 'c-2')).toBe(false);
    expect(isMindNodeDescendant(sampleTree, 'c-1-1', 'c-1')).toBe(false);
  });

  test('moveMindNode 支持整树移动 (inside / before / after)', () => {
    // 将 c-1-3 (Draw.io) 移入 c-2 (思维导图双模)
    const moved1 = moveMindNode(sampleTree, 'c-1-3', 'c-2', 'inside');
    expect(moved1.children[0].children.find((c) => c.id === 'c-1-3')).toBeUndefined();
    expect(moved1.children[1].children.find((c) => c.id === 'c-1-3')?.text).toBe('Draw.io');

    // 将 c-2 移到 c-1 前面
    const moved2 = moveMindNode(sampleTree, 'c-2', 'c-1', 'before');
    expect(moved2.children[0].id).toBe('c-2');
    expect(moved2.children[1].id).toBe('c-1');

    // 防循环移动：将父节点移入自身子节点应被安全忽略
    const invalidMove = moveMindNode(sampleTree, 'c-1', 'c-1-1', 'inside');
    expect(invalidMove).toEqual(sampleTree);
  });

  test('支持节点图标、多行备注与图片双向转换', () => {
    const richTree: MindNode = {
      id: 'root-rich',
      text: '项目发布总览',
      icon: '🚀',
      note: '第一季度重要里程碑',
      images: ['data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='],
      isExpanded: true,
      children: [
        {
          id: 'child-1',
          text: '核心功能研发',
          icon: '⭐️',
          note: '重点保障性能与视觉适配',
          children: [],
        },
      ],
    };

    // 1. JSON 双向保真
    const json = serializeMindmapDocument(richTree);
    const fromJson = parseMindmapDocument(json);
    expect(fromJson.icon).toBe('🚀');
    expect(fromJson.note).toBe('第一季度重要里程碑');
    expect(fromJson.images?.[0]).toContain('data:image/png;base64');
    expect(fromJson.children[0].icon).toBe('⭐️');
    expect(fromJson.children[0].note).toBe('重点保障性能与视觉适配');

    // 2. Markdown 转换保真
    const md = mindNodeToMarkdown(richTree);
    expect(md).toContain('# 🚀 项目发布总览');
    expect(md).toContain('> 第一季度重要里程碑');
    expect(md).toContain('> ![图片](data:image/png;base64');
    expect(md).toContain('- ⭐️ 核心功能研发');
    expect(md).toContain('> 重点保障性能与视觉适配');

    const fromMd = markdownToMindNode(md);
    expect(fromMd.text).toBe('项目发布总览');
    expect(fromMd.icon).toBe('🚀');
    expect(fromMd.note).toBe('第一季度重要里程碑');
    expect(fromMd.images?.[0]).toContain('data:image/png;base64');
    expect(fromMd.children[0].text).toBe('核心功能研发');
    expect(fromMd.children[0].icon).toBe('⭐️');
    expect(fromMd.children[0].note).toBe('重点保障性能与视觉适配');

    // 3. XMind markers & note 映射
    const xmindJson = mindNodeToXmindJson(richTree);
    expect(xmindJson[0].rootTopic.markers?.[0].markerId).toBe('🚀');
    expect(xmindJson[0].rootTopic.note?.plain.content).toBe('第一季度重要里程碑');
    expect(xmindJson[0].rootTopic.image?.src).toContain('data:image/png;base64');

    const fromXmind = xmindJsonToMindNode(xmindJson);
    expect(fromXmind.icon).toBe('🚀');
    expect(fromXmind.note).toBe('第一季度重要里程碑');
    expect(fromXmind.images?.[0]).toContain('data:image/png;base64');
  });

  test('moveMindNode 移动携带所有子节点、图标、备注与图片的完整子树', () => {
    const complexTree: MindNode = {
      id: 'root-complex',
      text: '根主题',
      isExpanded: true,
      children: [
        {
          id: 'branch-a',
          text: '分支 A',
          children: [
            {
              id: 'node-to-move',
              text: '待移动要点',
              icon: '🔥',
              note: '重要备注信息',
              images: ['data:image/png;base64,123'],
              children: [
                { id: 'sub-1', text: '子要点 1', children: [] },
                { id: 'sub-2', text: '子要点 2', children: [{ id: 'sub-2-1', text: '深层子要点', children: [] }] },
              ],
            },
          ],
        },
        {
          id: 'branch-b',
          text: '分支 B',
          children: [
            { id: 'target-b1', text: '目标 B1', children: [] },
          ],
        },
      ],
    };

    // 1. 将 node-to-move 移入 branch-b 下作为 target-b1 的后置兄弟
    const movedTree = moveMindNode(complexTree, 'node-to-move', 'target-b1', 'after');
    const branchA = movedTree.children.find((c) => c.id === 'branch-a')!;
    const branchB = movedTree.children.find((c) => c.id === 'branch-b')!;

    // 原分支 A 中不再含有 node-to-move
    expect(branchA.children.find((c) => c.id === 'node-to-move')).toBeUndefined();

    // 分支 B 中包含 node-to-move，且位于 target-b1 之后
    expect(branchB.children.length).toBe(2);
    expect(branchB.children[0].id).toBe('target-b1');
    const movedNode = branchB.children[1];
    expect(movedNode.id).toBe('node-to-move');
    expect(movedNode.text).toBe('待移动要点');
    expect(movedNode.icon).toBe('🔥');
    expect(movedNode.note).toBe('重要备注信息');
    expect(movedNode.images?.[0]).toBe('data:image/png;base64,123');

    // 验证其完整多层子树完整保留
    expect(movedNode.children.length).toBe(2);
    expect(movedNode.children[0].text).toBe('子要点 1');
    expect(movedNode.children[1].children[0].text).toBe('深层子要点');

    // 2. 将 node-to-move 直接作为根节点的子分支挂载 (inside 根主题)
    const movedToRoot = moveMindNode(movedTree, 'node-to-move', 'root-complex', 'inside');
    expect(movedToRoot.children.some((c) => c.id === 'node-to-move')).toBe(true);
  });

  test('标题中的节点内换行以 <br> 写入 Markdown 并可还原', () => {
    const root: MindNode = {
      id: 'root',
      text: '主题\n副标题',
      children: [{ id: 'c1', text: '第一行\n第二行', children: [{ id: 'c2', text: '子节点', children: [] }] }],
    };
    const md = mindNodeToMarkdown(root);
    expect(md).toContain('# 主题<br>副标题');
    expect(md).toContain('- 第一行<br>第二行');
    const parsed = markdownToMindNode(md);
    expect(parsed.text).toBe('主题\n副标题');
    expect(parsed.children[0].text).toBe('第一行\n第二行');
    expect(parsed.children[0].children[0].text).toBe('子节点');
  });
});

describe('节点手动宽度与空标题', () => {
  test('手动宽度随文档读写保留，非法宽度被丢弃', () => {
    const tree: MindNode = {
      id: 'root',
      text: '根',
      width: 320,
      children: [
        { id: 'a', text: '分支', width: 180, children: [] },
        { id: 'b', text: '非法', width: -5, children: [] },
      ],
    };
    const parsed = parseMindmapDocument(serializeMindmapDocument(tree));
    expect(parsed.width).toBe(320);
    expect(parsed.children[0].width).toBe(180);
    expect(parsed.children[1].width).toBeUndefined();
  });

  test('空标题（含根节点）保存后仍为空，不被当作 Markdown 重新解析', () => {
    const tree: MindNode = {
      id: 'root',
      text: '',
      children: [{ id: 'a', text: '', children: [] }],
    };
    const parsed = parseMindmapDocument(serializeMindmapDocument(tree));
    expect(parsed.id).toBe('root');
    expect(parsed.text).toBe('');
    expect(parsed.children).toHaveLength(1);
    expect(parsed.children[0].text).toBe('');
  });
});

describe('节点富文本格式与样式字段', () => {
  test('格式、对齐与图片显示方式随文档读写保留，非法值被丢弃', () => {
    const tree: MindNode = {
      id: 'root',
      text: '根节点',
      children: [
        {
          id: 'a',
          text: 'hello',
          marks: [{ start: 0, end: 2, bold: true, color: '#ef4444' }],
          textAlign: 'center',
          imageFit: 'fill',
          children: [],
        },
        { id: 'b', text: 'x', textAlign: 'right' as never, imageFit: 'stretch' as never, children: [] },
      ],
    };
    const parsed = parseMindmapDocument(serializeMindmapDocument(tree));
    expect(parsed.children[0].marks).toEqual([{ start: 0, end: 2, bold: true, color: '#ef4444' }]);
    expect(parsed.children[0].textAlign).toBe('center');
    expect(parsed.children[0].imageFit).toBe('fill');
    expect(parsed.children[1].textAlign).toBeUndefined();
    expect(parsed.children[1].imageFit).toBeUndefined();
  });
});

describe('多选节点批量移动 moveMindNodes', () => {
  /** root → a(a1, a2), b(b1), c */
  const makeTree = (): MindNode => ({
    id: 'root',
    text: '根',
    children: [
      { id: 'a', text: 'A', children: [{ id: 'a1', text: 'A1', children: [] }, { id: 'a2', text: 'A2', children: [] }] },
      { id: 'b', text: 'B', children: [{ id: 'b1', text: 'B1', children: [] }] },
      { id: 'c', text: 'C', children: [] },
    ],
  });
  const childIds = (node: MindNode | undefined) => node?.children.map((child) => child.id);

  test('挂为子节点时按文档顺序追加并展开目标', () => {
    const tree = makeTree();
    tree.children[2].isExpanded = false;
    const moved = moveMindNodes(tree, ['b1', 'a1'], 'c', 'inside');
    const c = moved.children.find((n) => n.id === 'c');
    expect(childIds(c)).toEqual(['a1', 'b1']);
    expect(c?.isExpanded).toBe(true);
    expect(childIds(moved.children[0])).toEqual(['a2']);
    // 原树不变
    expect(childIds(tree.children[0])).toEqual(['a1', 'a2']);
  });

  test('插到目标前 / 后时整体相邻且保持原顺序', () => {
    expect(childIds(moveMindNodes(makeTree(), ['c', 'a1'], 'b1', 'before').children[1])).toEqual(['a1', 'c', 'b1']);
    expect(childIds(moveMindNodes(makeTree(), ['c', 'a1'], 'b1', 'after').children[1])).toEqual(['b1', 'a1', 'c']);
  });

  test('祖先与子孙同时选中时只搬祖先，子孙随之移动', () => {
    const moved = moveMindNodes(makeTree(), ['a', 'a1'], 'c', 'inside');
    const c = moved.children.find((n) => n.id === 'c');
    expect(childIds(c)).toEqual(['a']);
    expect(childIds(c?.children[0])).toEqual(['a1', 'a2']);
  });

  test('目标落在任一源子树内或为源节点本身时原样返回', () => {
    const tree = makeTree();
    expect(moveMindNodes(tree, ['a', 'b'], 'a2', 'inside')).toBe(tree);
    expect(moveMindNodes(tree, ['a', 'b'], 'b', 'after')).toBe(tree);
    expect(moveMindNodes(tree, ['root'], 'c', 'inside')).toBe(tree);
  });
});

describe('双向导图节点移动与平衡开关', () => {
  const makeTenTree = (): MindNode => ({
    id: 'root',
    text: '中心主题',
    children: Array.from({ length: 10 }, (_, i) => ({ id: `n${i + 1}`, text: `${i + 1}`, children: [] })),
  });

  test('非平衡模式下可自由跨侧移动节点且不改变其他节点所在侧', () => {
    const tree = makeTenTree();
    // 初始 1..5 在右，6..10 在左；将 n6 移到右侧 n5 之后
    const moved = moveMindNodesForLayout(tree, ['n6'], 'n5', 'after', {
      layout: 'balanced',
      balancedSides: false,
    });
    expect(moved.children.filter((c) => c.side === 'right').map((c) => c.id)).toEqual(['n1', 'n2', 'n3', 'n4', 'n5', 'n6']);
    expect(moved.children.filter((c) => c.side === 'left').map((c) => c.id)).toEqual(['n7', 'n8', 'n9', 'n10']);

    // 拖到中心主题左侧留白时自动归入左侧
    const toLeftRoot = moveMindNodesForLayout(moved, ['n1'], 'root', 'inside', {
      layout: 'balanced',
      balancedSides: false,
      dropSide: 'left',
    });
    expect(toLeftRoot.children.filter((c) => c.side === 'right').map((c) => c.id)).toEqual(['n2', 'n3', 'n4', 'n5', 'n6']);
    expect(toLeftRoot.children.filter((c) => c.side === 'left').map((c) => c.id)).toEqual(['n7', 'n8', 'n9', 'n10', 'n1']);

    // 移入深层子节点内部后清除一级 side 标记
    const treeWithSub: MindNode = {
      id: 'root',
      text: '中心',
      children: [
        { id: 'a', text: 'A', side: 'right', children: [] },
        { id: 'b', text: 'B', side: 'left', children: [] },
      ],
    };
    const nested = moveMindNodesForLayout(treeWithSub, ['b'], 'a', 'inside', {
      layout: 'balanced',
      balancedSides: false,
    });
    expect(nested.children[0].children[0].side).toBeUndefined();
  });

  test('平衡模式下跨中线拖放仍能落入目标侧并维持数量均衡', () => {
    const tree: MindNode = {
      id: 'root',
      text: '中心',
      children: [
        { id: 'a', text: 'A', children: [] },
        { id: 'b', text: 'B', children: [] },
        { id: 'c', text: 'C', children: [] },
        { id: 'd', text: 'D', children: [] },
      ],
    };
    // C（左侧首个）拖到 B（右侧最末）下方 -> C 进入右侧末尾，B 移至左侧首位
    const movedToRight = moveMindNodesForLayout(tree, ['c'], 'b', 'after', {
      layout: 'balanced',
      balancedSides: true,
    });
    expect(movedToRight.children.map((n) => n.id)).toEqual(['a', 'c', 'b', 'd']);

    // B（右侧最末）拖到 C（左侧首个）上方 -> B 进入左侧首位，C 移至右侧
    const movedToLeft = moveMindNodesForLayout(tree, ['b'], 'c', 'before', {
      layout: 'balanced',
      balancedSides: true,
    });
    expect(movedToLeft.children.map((n) => n.id)).toEqual(['a', 'c', 'b', 'd']);
  });

  test('toggleBalancedSides 与 stampBalancedSides 平滑切换开关', () => {
    const unbalanced: MindNode = {
      id: 'root',
      text: '中心',
      children: [
        { id: 'r1', text: 'R1', side: 'right', children: [] },
        { id: 'l1', text: 'L1', side: 'left', children: [] },
        { id: 'r2', text: 'R2', side: 'right', children: [] },
        { id: 'r3', text: 'R3', side: 'right', children: [] },
      ],
    };
    // 开启平衡：先排右侧再排左侧，并清除 side 标记
    const balanced = toggleBalancedSides(unbalanced, true);
    expect(balanced.children.map((n) => n.id)).toEqual(['r1', 'r2', 'r3', 'l1']);
    expect(balanced.children.every((n) => n.side === undefined)).toBe(true);

    // 关闭平衡：将当前平衡分配的左右侧固化到各一级分支
    const backToUnbalanced = toggleBalancedSides(balanced, false);
    expect(backToUnbalanced.children.map((n) => n.side)).toEqual(['right', 'right', 'left', 'left']);

    // stampBalancedSides 仅填补未设置侧向的树
    const unstamped = makeTenTree();
    stampBalancedSides(unstamped, false);
    expect(unstamped.children.slice(0, 5).every((n) => n.side === 'right')).toBe(true);
    expect(unstamped.children.slice(5).every((n) => n.side === 'left')).toBe(true);
  });
});

test('XMind 中重复图片只写入一份资源，保留全部节点引用', async () => {
  const src = 'data:image/png;base64,' + 'AAAA'.repeat(16384);
  const children = Array.from({ length: 500 }, (_, i) => ({
    id: String(i), text: '节点', isExpanded: true, children: [], images: [src],
  }));
  const blob = await exportToXmindZip({ id: 'root', text: '导图', isExpanded: true, children });
  const zip = await (await import('jszip')).default.loadAsync(await blob.arrayBuffer());
  expect(zip.file(/^resources\/.+png$/)).toHaveLength(1);
  const content = await zip.file('content.json')!.async('string');
  expect(content.match(/xap:resources\/image-1.png/g)).toHaveLength(500);
  expect(content).not.toContain('base64');
});

test('万层导图在生成巨量缩进前提示拆分，避免调用栈溢出', () => {
  let node: MindNode = { id: 'leaf', text: '末尾', isExpanded: true, children: [] };
  for (let i = 0; i < 10000; i++) node = { id: String(i), text: '主题', isExpanded: true, children: [node] };
  expect(() => mindNodeToMarkdown(node)).toThrow('展开后内容过大');
});
