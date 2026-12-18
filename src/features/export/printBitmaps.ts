// 仅处理打印副本中的位图。保持正文、公式及 SVG 的矢量输出。
const PRINT_DPI = 180;
const CSS_DPI = 96;
export const PAGE_HEIGHT = 1009; // A4 扣除上下各 15 mm 后的 CSS 像素高度
const IMAGE_TIMEOUT = 5000;

/** 同时约束两个方向，超长截图也不能分配超出单页的像素缓冲区。 */
export function bitmapSize(width: number, height: number, cssWidth: number, cssHeight: number) {
  const scale = Math.min(1, cssWidth * PRINT_DPI / CSS_DPI / width, cssHeight * PRINT_DPI / CSS_DPI / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** 仅在当前批次进入处理时请求懒加载资源，损坏或超时沿用浏览器的原始图片。 */
function loadImage(img: HTMLImageElement): Promise<void> {
  img.loading = 'eager';
  if (img.complete) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      img.removeEventListener('load', finish);
      img.removeEventListener('error', finish);
      resolve();
    };
    const timer = setTimeout(finish, IMAGE_TIMEOUT);
    img.addEventListener('load', finish);
    img.addEventListener('error', finish);
  });
}

/** 先缩放再编码，避免原始大画布转成 Base64 后产生多份常驻副本。 */
async function encode(source: CanvasImageSource, width: number, height: number, jpeg: boolean) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  let retained = false;
  try {
    // 缩放后立即读回编码，使用 CPU 缓冲区，避免创建额外的 GPU 纹理。
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('无法创建 PDF 图片缓冲区');
    ctx.imageSmoothingQuality = 'medium';
    ctx.drawImage(source, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, jpeg ? 'image/jpeg' : 'image/png', 0.92));
    if (!blob) throw new Error('无法编码 PDF 图片');
    return URL.createObjectURL(blob);
  } catch (error) {
    // asset 协议及远程图片可能禁止读回像素，直接打印已缩小的画布，避免退回超大原图。
    if (!(error instanceof DOMException && error.name === 'SecurityError')) throw error;
    retained = true;
    return canvas;
  } finally {
    if (!retained) canvas.width = canvas.height = 0;
  }
}

/** 将源画布与对应打印图片配对，克隆的 canvas 本身不含像素。 */
export function pairCanvases(source: HTMLElement, clone: HTMLElement) {
  const pairs = new Map<HTMLImageElement, HTMLCanvasElement>();
  const copies = clone.querySelectorAll('canvas');
  source.querySelectorAll('canvas').forEach((canvas, index) => {
    const target = copies[index];
    if (!target || !canvas.width || !canvas.height) return;
    const img = document.createElement('img');
    img.style.cssText = canvas.style.cssText;
    img.style.width = (canvas.clientWidth || canvas.width) + 'px';
    img.style.aspectRatio = canvas.width + ' / ' + canvas.height;
    target.replaceWith(img);
    pairs.set(img, canvas);
  });
  return pairs;
}

/** 按打印布局复用同源同尺寸的图片，返回唯一位图总像素供桌面端估算合理体积。 */
export async function prepareBitmaps(root: HTMLElement, pairs: Map<HTMLImageElement, HTMLCanvasElement>,
  urls: Set<string>, pageWidth: number) {
  const cache = new Map<string, string | HTMLCanvasElement>();
  const pixels = new Map<string, number>();
  const blobTypes = new Map<string, string>();
  const images = Array.from(root.querySelectorAll('img'));
  const deadline = performance.now() + 30000;

  async function prepare(img: HTMLImageElement, index: number) {
    const canvas = pairs.get(img);
    if (!canvas) {
      await loadImage(img);
      if (!img.complete) throw new Error('PDF 图片加载超时，请检查图片来源');
    }
    const src = img.currentSrc || img.src;
    const w = canvas?.width ?? img.naturalWidth;
    const h = canvas?.height ?? img.naturalHeight;
    if (!w || !h || /^data:image\/svg\+xml|\.svgz?(?:[?#]|$)/i.test(src)) return;
    // Blob URL 本身没有扩展名，通过响应头识别 SVG 及照片格式，不读取响应体。
    let mime = blobTypes.get(src) ?? '';
    if (src.startsWith('blob:') && !blobTypes.has(src)) {
      const response = await fetch(src).catch(() => null);
      mime = response?.headers.get('content-type') ?? '';
      await response?.body?.cancel().catch(() => {});
      blobTypes.set(src, mime);
    }
    if (mime.startsWith('image/svg+xml')) return;
    const rect = img.getBoundingClientRect();
    const cssWidth = Math.min(pageWidth, rect.width || w);
    const cssHeight = Math.min(PAGE_HEIGHT, rect.height || cssWidth * h / w);
    const size = bitmapSize(w, h, cssWidth, cssHeight);
    const key = canvas ? 'canvas:' + index : size.width + 'x' + size.height + ':' + src;
    pixels.set(key, size.width * size.height);
    if (!canvas && size.width === w && size.height === h) return;
    // 保留原图的 CSS 宽度，避免替换后因固有尺寸变化而重新排版。
    // transform 下的思维导图要保留布局宽度，不能对已经缩放的宽度再次应用变换。
    if (img.offsetWidth) img.style.width = img.offsetWidth + 'px';
    let encoded = cache.get(key);
    if (!encoded) {
      const jpeg = mime === 'image/jpeg' || /^data:image\/jpeg|\.jpe?g(?:[?#]|$)/i.test(src);
      encoded = await encode(canvas ?? img, size.width, size.height, jpeg);
      if (typeof encoded === 'string') urls.add(encoded);
      cache.set(key, encoded);
    }
    if (typeof encoded !== 'string') {
      // 禁止读回的位图仅在打印树内部绘制和复用，保留浏览器的跨域限制。
      const copy = encoded.cloneNode(false) as HTMLCanvasElement;
      const ctx = copy.getContext('2d');
      if (!ctx) throw new Error('无法绘制 PDF 图片');
      ctx.drawImage(encoded, 0, 0);
      copy.style.cssText = img.style.cssText;
      copy.className = img.className;
      img.replaceWith(copy);
      return;
    }
    img.closest('picture')?.querySelectorAll('source').forEach((el) => el.remove());
    img.removeAttribute('srcset');
    img.src = encoded;
    await loadImage(img);
    if (!img.naturalWidth) throw new Error('PDF 图片加载失败');
  }

  // 串行处理，避免多个 8K 解码缓冲区和编码器同时占用内存。
  for (const [index, img] of images.entries()) {
    if (performance.now() > deadline) throw new Error('PDF 图片准备超时，请检查外部资源');
    await prepare(img, index);
  }
  let count = 0;
  for (const value of pixels.values()) count += value;
  return count;
}
