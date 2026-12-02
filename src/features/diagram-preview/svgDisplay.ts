// SVG 图表展示尺寸归一化与视口缩放计算工具
// 供 Mermaid / PlantUML 内嵌块、全屏预览弹窗与独立分屏编辑器共用，解决 Mermaid 默认输出 width="100%" 导致在 flex 容器中缩成 300x150 小图的问题。

export interface SvgDimensions {
  width: number;
  height: number;
}

export interface PreparedDisplaySvg {
  svg: string;
  width: number | null;
  height: number | null;
}

export interface ViewportFitScaleParams {
  contentWidth: number;
  contentHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  paddingX?: number;
  paddingY?: number;
  minScale?: number;
  maxFitScale?: number;
}

/** 仅匹配根 `<svg ...>` 开始标签，避免误改内部嵌套图标 `<svg>` */
const ROOT_SVG_OPEN_TAG_RE = /<svg\b([^>]*)>/i;

/** 读取属性值的通用匹配工厂（带空白边界，避免把 stroke-width 误判为 width） */
function readAttributeValue(attrText: string, name: string): string | null {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const match = re.exec(attrText);
  if (!match) return null;
  return (match[1] ?? match[2] ?? '').trim();
}

/** 解析纯数字、px 或 pt 长度为像素值；百分比与 auto 返回 null */
function parsePixelLength(raw: string | null): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const match = /^(\d+(?:\.\d+)?|\.\d+)\s*(px|pt)?$/i.exec(trimmed);
  if (!match) return null;
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num <= 0) return null;
  const unit = match[2]?.toLowerCase();
  if (unit === 'pt') {
    // 1pt = 4/3px（CSS 标准换算）
    return Math.round(((num * 4) / 3) * 1000) / 1000;
  }
  return num;
}

/** 从内联 style 字符串中提取精确属性名对应的像素长度（排除 max-width / min-width） */
function parseStyleLength(styleText: string | null, prop: 'width' | 'height'): number | null {
  if (!styleText) return null;
  const decls = styleText.split(';');
  for (const decl of decls) {
    const colonIdx = decl.indexOf(':');
    if (colonIdx <= 0) continue;
    const key = decl.slice(0, colonIdx).trim().toLowerCase();
    if (key !== prop) continue;
    const val = parsePixelLength(decl.slice(colonIdx + 1));
    if (val !== null) return val;
  }
  return null;
}

/**
 * 从 SVG 根标签解析展示尺寸。
 * 优先级：viewBox > 根标签数值型 width/height 属性 > 根标签 style 里的 width/height。
 */
export function parseSvgDimensions(svgText: string): SvgDimensions | null {
  const openMatch = ROOT_SVG_OPEN_TAG_RE.exec(svgText);
  if (!openMatch) return null;
  const attrText = openMatch[1];

  // 1. 优先读取 viewBox（兼容负 minX/minY、小数、逗号或空白分隔）
  const viewBoxRaw = readAttributeValue(attrText, 'viewBox');
  if (viewBoxRaw) {
    const parts = viewBoxRaw.split(/[\s,]+/).filter(Boolean);
    if (parts.length === 4) {
      const w = Number(parts[2]);
      const h = Number(parts[3]);
      if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
        return { width: w, height: h };
      }
    }
  }

  // 2. 其次读取根标签 width / height 属性（支持无单位、px、pt）
  const attrWidth = parsePixelLength(readAttributeValue(attrText, 'width'));
  const attrHeight = parsePixelLength(readAttributeValue(attrText, 'height'));
  if (attrWidth !== null && attrHeight !== null) {
    return { width: attrWidth, height: attrHeight };
  }

  // 3. 最后读取根标签内联 style 中的 width / height（支持单一维度缺失时与属性互补）
  const styleRaw = readAttributeValue(attrText, 'style');
  const styleWidth = parseStyleLength(styleRaw, 'width');
  const styleHeight = parseStyleLength(styleRaw, 'height');
  const width = attrWidth ?? styleWidth;
  const height = attrHeight ?? styleHeight;
  if (width !== null && height !== null) {
    return { width, height };
  }

  return null;
}

/** 格式化数字属性，去掉无意义的浮点尾零 */
function formatSvgNumber(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

/**
 * 归一化根 `<svg>` 标签的尺寸与样式，确保在 flex / 居中容器中有明确的固有宽高。
 * 仅改写根 `<svg ...>` 开始标签，绝不经 DOMParser 重序列化整段 SVG，以免破坏 Mermaid foreignObject 内嵌 HTML。
 */
export function prepareDisplaySvg(svgText: string): PreparedDisplaySvg {
  if (!svgText) return { svg: svgText, width: null, height: null };
  const openMatch = ROOT_SVG_OPEN_TAG_RE.exec(svgText);
  if (!openMatch) return { svg: svgText, width: null, height: null };

  const dims = parseSvgDimensions(svgText);
  if (!dims) return { svg: svgText, width: null, height: null };

  let attrPart = openMatch[1];
  const selfClosing = /\/\s*$/.test(attrPart);
  if (selfClosing) {
    attrPart = attrPart.replace(/\/\s*$/, '');
  }

  // 1. 移除根标签原有的 width 与 height 属性，防止百分比 width="100%" 与新属性冲突
  attrPart = attrPart.replace(/(^|\s)(?:width|height)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '$1');

  // 2. 清理根标签 style 中的 max-width / max-height / width / height，保留其他内联样式
  const styleAttrMatch = /(^|\s)style\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrPart);
  if (styleAttrMatch) {
    const rawStyle = styleAttrMatch[2] ?? styleAttrMatch[3] ?? '';
    const kept = rawStyle
      .split(';')
      .map((decl) => decl.trim())
      .filter((decl) => decl && !/^(?:max-width|max-height|width|height)\s*:/i.test(decl));
    attrPart = attrPart.replace(/(^|\s)style\s*=\s*(?:"[^"]*"|'[^']*')/i, '$1');
    if (kept.length > 0) {
      attrPart = `${attrPart.trimEnd()} style="${kept.join(';')}"`;
    }
  }

  // 3. 写入显式像素 width / height，并在缺失 viewBox 时补全（已有 viewBox 时绝不覆盖）
  const widthStr = formatSvgNumber(dims.width);
  const heightStr = formatSvgNumber(dims.height);
  const hasViewBox = /(?:^|\s)viewBox\s*=/i.test(attrPart);
  const cleanedAttrs = attrPart.replace(/\s+/g, ' ').trim();
  const extraAttrs = [
    cleanedAttrs,
    `width="${widthStr}"`,
    `height="${heightStr}"`,
    ...(hasViewBox ? [] : [`viewBox="0 0 ${widthStr} ${heightStr}"`]),
  ]
    .filter(Boolean)
    .join(' ');

  const nextOpenTag = `<svg ${extraAttrs}${selfClosing ? ' /' : ''}>`;
  const nextSvg =
    svgText.slice(0, openMatch.index) +
    nextOpenTag +
    svgText.slice(openMatch.index + openMatch[0].length);

  return {
    svg: nextSvg,
    width: dims.width,
    height: dims.height,
  };
}

/**
 * 计算将内容居中适配进视口所需的缩放倍数；
 * 任一宽高非法或为 0（如单元测试无布局引擎环境）时安全回退为 1。
 */
export function computeViewportFitScale({
  contentWidth,
  contentHeight,
  viewportWidth,
  viewportHeight,
  paddingX = 32,
  paddingY = 32,
  minScale = 0.15,
  maxFitScale = 2,
}: ViewportFitScaleParams): number {
  if (
    !Number.isFinite(contentWidth) ||
    !Number.isFinite(contentHeight) ||
    !Number.isFinite(viewportWidth) ||
    !Number.isFinite(viewportHeight) ||
    contentWidth <= 0 ||
    contentHeight <= 0 ||
    viewportWidth <= 0 ||
    viewportHeight <= 0
  ) {
    return 1;
  }

  const availW = Math.max(1, viewportWidth - paddingX * 2);
  const availH = Math.max(1, viewportHeight - paddingY * 2);
  const raw = Math.min(availW / contentWidth, availH / contentHeight);
  const clamped = Math.max(minScale, Math.min(maxFitScale, raw));
  return Math.round(clamped * 1000) / 1000;
}
