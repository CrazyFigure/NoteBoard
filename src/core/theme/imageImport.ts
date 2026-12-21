// 图片只在导入时联网、解码和缩放；保存后所有窗口都只读取静态副本。
import { IS_MOBILE_UI, IS_WEB } from '../platform';
import { downloadWallpaper } from '../ipc/commands';
import { hex } from './palette';

const LIMIT = 16 * 1024 * 1024;
const TOO_LARGE = '图片不能超过 16 MB';
const INVALID = '图片损坏或当前设备不支持此格式';
export const ACCEPT = 'image/jpeg,image/png,image/webp,image/gif,image/bmp,image/avif,image/heic,image/heif';

export function parseRequest(link: string, raw: string, web: boolean) {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    throw new Error('请输入完整的图片链接');
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
    throw new Error('仅支持不含账号密码的 HTTP(S) 链接');
  const headers: [string, string][] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const sep = line.indexOf(':');
    const key = line.slice(0, sep).trim().toLowerCase();
    const value = line.slice(sep + 1).trim();
    if (
      sep < 1 ||
      !/^[a-z0-9_-]+$/.test(key) ||
      !value ||
      value.length > 8192 ||
      headers.length >= 16 ||
      /[\r\n\0]/.test(value)
    )
      throw new Error('格式为每行一个 名称: 值，最多 16 行');
    if (
      /^(host|connection|content-length|transfer-encoding|upgrade|accept-encoding|proxy-authorization|te|trailer|expect)$/.test(
        key,
      )
    )
      throw new Error('不允许设置该请求头');
    if (web && /^(user-agent|referer|origin|cookie|sec-.*|proxy-.*)$/.test(key))
      throw new Error('该请求头受浏览器限制，请使用客户端导入');
    if (
      url.protocol !== 'https:' &&
      !['accept', 'referer', 'origin', 'user-agent', 'accept-language'].includes(key)
    )
      throw new Error('带认证信息的图片请使用 HTTPS');
    headers.push([key, value]);
  }
  return { url: url.href, headers };
}

export async function fetchPicture(link: string, raw: string, signal: AbortSignal) {
  const { url, headers } = parseRequest(link, raw, IS_WEB);
  if (!IS_WEB) return downloadWallpaper(url, headers);
  // 禁止隐式携带站点 Cookie，有自定义头时禁止自动转发。
  const response = await fetch(url, {
    headers,
    signal,
    credentials: 'omit',
    redirect: headers.length ? 'error' : 'follow',
    referrerPolicy: 'no-referrer',
  }).catch(() => {
    throw new Error('连接失败，请检查链接、跨域权限或请求头');
  });
  if (!response.ok || !response.body) throw new Error(`下载失败（HTTP ${response.status}）`);
  const reader = response.body.getReader();
  let size = 0;
  const parts: BlobPart[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > LIMIT) {
      void reader.cancel();
      throw new Error(TOO_LARGE);
    }
    parts.push(value);
  }
  return new Blob(parts);
}

/** 取 32×32 个像素做颜色聚类，忽略透明区，相近颜色只展示一次。 */
export function sampleColors(bytes: Uint8ClampedArray) {
  const bins = new Map<number, number[]>();
  for (let i = 0; i < bytes.length; i += 4) {
    if (bytes[i + 3] < 128) continue;
    const r = bytes[i],
      g = bytes[i + 1],
      b = bytes[i + 2];
    const key = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5);
    const bin = bins.get(key) ?? [0, 0, 0, 0];
    bin[0] += r;
    bin[1] += g;
    bin[2] += b;
    bin[3]++;
    bins.set(key, bin);
  }
  const colors: number[][] = [];
  for (const [r, g, b, count] of [...bins.values()].sort((a, b) => b[3] - a[3])) {
    const color = [r / count, g / count, b / count];
    if (colors.every((c) => Math.hypot(c[0] - color[0], c[1] - color[1], c[2] - color[2]) > 48))
      colors.push(color);
    if (colors.length === 5) break;
  }
  return colors.map(hex);
}

// 在占比最高的色样里优先选有明显色相的颜色，避免白墙或天空高光盖过主体。
export function representativeColor(swatches: string[]) {
  return (
    swatches.find((hex) => {
      const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
      return Math.max(...channels) - Math.min(...channels) >= 36;
    }) ?? swatches[0]
  );
}

export function fittedSize(w: number, h: number, mobile: boolean) {
  // 同一图片可能同时占用解码缓冲和合成纹理，控制总像素而非文件字节数。
  const cap = mobile ? 768 * 1024 : 1600 * 900;
  if (!w || !h || w * h > (mobile ? 24000000 : 50000000) || Math.max(w, h) > 16384)
    throw new Error('图片分辨率过高，请先缩小');
  const scale = Math.min(1, Math.sqrt(cap / (w * h)), (mobile ? 1920 : 2560) / Math.max(w, h));
  return [Math.max(1, Math.floor(w * scale)), Math.max(1, Math.floor(h * scale))];
}

/** 通过图片元信息先限制像素数，拒绝 SVG、HTML 等主动内容。 */
async function dimensions(blob: Blob) {
  const bytes = new Uint8Array(await blob.slice(0, 32).arrayBuffer());
  const head = String.fromCharCode(...bytes);
  if (
    !/^(\xff\xd8\xff|\x89PNG|RIFF....WEBP|GIF8[79]a|BM|....ftyp(avif|avis|heic|heix|mif1|hevc))/s.test(head)
  )
    throw new Error(INVALID);
  // 固定头格式先筛掉异常大的画布，避免小文件解压后耗尽移动端内存。
  // 仍交由浏览器识别 EXIF 方向，保证竖拍照片导入后宽高正确。
  const view = new DataView(bytes.buffer);
  if (bytes.length >= 26) {
    if (head.startsWith('PNG')) fittedSize(view.getUint32(16), view.getUint32(20), IS_MOBILE_UI);
    if (head.startsWith('GIF')) fittedSize(view.getUint16(6, true), view.getUint16(8, true), IS_MOBILE_UI);
    if (head.startsWith('BM') && view.getUint32(14, true) >= 40) {
      fittedSize(view.getUint32(18, true), Math.abs(view.getInt32(22, true)), IS_MOBILE_UI);
    }
  }
  const source = new Image();
  const url = URL.createObjectURL(blob);
  try {
    source.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      source.onload = () => resolve();
      source.onerror = () => reject(new Error(INVALID));
      source.src = url;
    });
    return fittedSize(source.naturalWidth, source.naturalHeight, IS_MOBILE_UI);
  } finally {
    source.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}

/** 以首帧作为静态图片。只在导入时取色和缩放。 */
export async function prepareImage(input: Blob) {
  if (input.size > LIMIT) throw new Error(TOO_LARGE);
  const [width, height] = await dimensions(input);
  // 只保留一个静态帧。旧 WebKit 缺少 createImageBitmap 时用原生 Image 绘制。
  let bitmap: ImageBitmap | HTMLImageElement;
  let sourceUrl: string | undefined;
  if (typeof createImageBitmap === 'function') {
    bitmap = await createImageBitmap(input, {
      resizeWidth: width,
      resizeHeight: height,
      resizeQuality: 'high',
    }).catch(() => {
      throw new Error(INVALID);
    });
  } else {
    bitmap = new Image();
    sourceUrl = URL.createObjectURL(input);
    bitmap.src = sourceUrl;
    try {
      await bitmap.decode();
    } catch {
      URL.revokeObjectURL(sourceUrl);
      throw new Error(INVALID);
    }
  }
  const canvas = document.createElement('canvas');
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法创建图片画布，请关闭其他窗口后重试');
    canvas.width = canvas.height = 32;
    ctx.drawImage(bitmap, 0, 0, 32, 32);
    const swatches = sampleColors(ctx.getImageData(0, 0, 32, 32).data);
    canvas.width = width;
    canvas.height = height;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const encode = (type: string) =>
      new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('图片处理失败'))), type, 0.86),
      );
    let blob = await encode('image/webp');
    if (blob.size > 4 * 1024 * 1024) blob = await encode('image/jpeg');
    return { blob, imageColor: representativeColor(swatches) };
  } finally {
    if ('close' in bitmap) bitmap.close();
    if (sourceUrl) URL.revokeObjectURL(sourceUrl);
    canvas.width = canvas.height = 0;
  }
}
