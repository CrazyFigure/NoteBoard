// 编辑器与打印副本同时挂在文档里，重复 ID 会让箭头、渐变和裁剪路径指向打印时被隐藏的原图。
const RESOURCE_SELECTOR = 'marker[id], clipPath[id], linearGradient[id], radialGradient[id], filter[id], mask[id], pattern[id], symbol[id], defs [id]';

/** 仅在各自的 SVG 内重定向本地绘制资源，不改变外部链接或原编辑器内容。 */
export function isolatePrintSvgResources(root: HTMLElement): void {
  let sequence = 0;
  for (const svg of root.querySelectorAll('svg')) {
    const ids = new Map<string, string>();
    for (const resource of svg.querySelectorAll(RESOURCE_SELECTOR)) {
      if (resource.closest('svg') !== svg) continue;
      const id = 'nb-pdf-resource-' + ++sequence;
      ids.set(resource.id, id);
      resource.id = id;
    }
    if (!ids.size) continue;

    const rewrite = (value: string) => value.replace(/url\(\s*(['"]?)#([^'")\s]+)\1\s*\)/g,
      (match, _quote, id) => ids.has(id) ? 'url(#' + ids.get(id) + ')' : match);
    for (const el of [svg, ...svg.querySelectorAll('*')]) {
      if (el.closest('svg') !== svg) continue;
      for (const attr of el.attributes) {
        if (attr.localName === 'href' && attr.value.startsWith('#')) {
          const target = ids.get(attr.value.slice(1));
          if (target) attr.value = '#' + target;
        } else if (attr.value.includes('url(')) {
          attr.value = rewrite(attr.value);
        }
      }
      if (el.localName === 'style' && el.textContent?.includes('url(')) {
        el.textContent = rewrite(el.textContent);
      }
    }
  }
}
