import { describe, expect, it } from 'vitest';
import {
  computeViewportFitScale,
  parseSvgDimensions,
  prepareDisplaySvg,
} from '@/features/diagram-preview/svgDisplay';

describe('svgDisplay 尺寸解析与视口缩放工具', () => {
  it('优先读取根 <svg> 的 viewBox，兼容负原点、小数与内部嵌套 <svg>', () => {
    const svg =
      '<svg width="100%" viewBox="-8 -8.5 640.5 320.25" style="max-width: 640.5px;">' +
      '<g><svg width="16" height="16" viewBox="0 0 16 16"></svg></g>' +
      '</svg>';
    expect(parseSvgDimensions(svg)).toEqual({ width: 640.5, height: 320.25 });
  });

  it('无 viewBox 时读取根属性 width/height，支持 pt 换算且不被 stroke-width 干扰', () => {
    const svg = '<svg stroke-width="2" width="300pt" height="150pt"><rect /></svg>';
    expect(parseSvgDimensions(svg)).toEqual({ width: 400, height: 200 });

    const pxSvg = '<svg width="480px" height="240"><rect /></svg>';
    expect(parseSvgDimensions(pxSvg)).toEqual({ width: 480, height: 240 });
  });

  it('属性缺失时可回退至根标签内联 style 尺寸，忽略 max-width 与百分比', () => {
    const svg = '<svg style="max-width: 900px; width: 520px; height: 260px;"><g /></svg>';
    expect(parseSvgDimensions(svg)).toEqual({ width: 520, height: 260 });

    const percentOnly = '<svg width="100%" height="auto"><g /></svg>';
    expect(parseSvgDimensions(percentOnly)).toBeNull();
  });

  it('prepareDisplaySvg 仅改写根标签，保留 foreignObject 非严格 XML HTML 标签并移除 max-width', () => {
    const mermaidSvg =
      '<svg id="m1" width="100%" viewBox="0 0 800 420" style="max-width: 800px; background-color: transparent;">' +
      '<g><foreignObject width="120" height="40"><div xmlns="http://www.w3.org/1999/xhtml">山风<br>工厂</div></foreignObject></g>' +
      '</svg>';

    const prepared = prepareDisplaySvg(mermaidSvg);
    expect(prepared.width).toBe(800);
    expect(prepared.height).toBe(420);
    expect(prepared.svg).toContain('width="800"');
    expect(prepared.svg).toContain('height="420"');
    expect(prepared.svg).toContain('viewBox="0 0 800 420"');
    expect(prepared.svg).not.toContain('width="100%"');
    expect(prepared.svg).not.toContain('max-width');
    expect(prepared.svg).toContain('background-color: transparent');
    // 必须保留原始 <br> 不被 XML DOMParser 改坏
    expect(prepared.svg).toContain('<div xmlns="http://www.w3.org/1999/xhtml">山风<br>工厂</div>');
  });

  it('prepareDisplaySvg 在缺少 viewBox 时自动补全 viewBox，且保留已有 viewBox 不变', () => {
    const noViewBox = '<svg width="300pt" height="150pt" style="max-width: 400px"><path /></svg>';
    const prepared = prepareDisplaySvg(noViewBox);
    expect(prepared.svg).toContain('width="400"');
    expect(prepared.svg).toContain('height="200"');
    expect(prepared.svg).toContain('viewBox="0 0 400 200"');
    expect(prepared.svg).not.toContain('style=');

    const negViewBox = '<svg width="100%" viewBox="-10 -20 500 300"><path /></svg>';
    expect(prepareDisplaySvg(negViewBox).svg).toContain('viewBox="-10 -20 500 300"');
  });

  it('computeViewportFitScale 正确缩小大图、放大适中小图、钳制极限并兜底零尺寸', () => {
    // 大图缩小适配
    expect(
      computeViewportFitScale({
        contentWidth: 2000,
        contentHeight: 1000,
        viewportWidth: 1064,
        viewportHeight: 864,
        paddingX: 32,
        paddingY: 32,
      }),
    ).toBe(0.5);

    // 小图按 maxFitScale 上限适度放大
    expect(
      computeViewportFitScale({
        contentWidth: 200,
        contentHeight: 100,
        viewportWidth: 1064,
        viewportHeight: 864,
        paddingX: 32,
        paddingY: 32,
        maxFitScale: 2.5,
      }),
    ).toBe(2.5);

    // 超大图受 minScale 约束
    expect(
      computeViewportFitScale({
        contentWidth: 20000,
        contentHeight: 20000,
        viewportWidth: 600,
        viewportHeight: 600,
        minScale: 0.15,
      }),
    ).toBe(0.15);

    // jsdom 无布局尺寸时兜底返回 1
    expect(
      computeViewportFitScale({
        contentWidth: 0,
        contentHeight: 100,
        viewportWidth: 800,
        viewportHeight: 600,
      }),
    ).toBe(1);
    expect(
      computeViewportFitScale({
        contentWidth: 300,
        contentHeight: 200,
        viewportWidth: 0,
        viewportHeight: 0,
      }),
    ).toBe(1);
  });
});
