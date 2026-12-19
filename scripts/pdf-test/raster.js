/* global document, window, createImageBitmap */
// 在桌面宿主内实际编码、解码，避免只测尺寸计算而漏掉 WebKit 的空画布问题。
import { chartToBlob } from '../../src/features/export/chartExport';
import { exportMindmapImageBlob } from '../../src/features/mindmap/mindmapImageExport';
import { getMindmapTheme } from '../../src/features/mindmap/mindmapTheme';

async function verify(name, blob, expectedSide) {
  const bitmap = await createImageBitmap(blob);
  const { width, height } = bitmap;
  try {
    if (Math.abs(Math.max(width, height) - expectedSide) >= 2 || Math.max(width, height) > 16000 || width * height > 60_000_000) {
      throw Error(`${name} 输出尺寸异常 ${width} × ${height}`);
    }
    // 缩略图至少应能分辨背景与内容。
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 32;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0, 32, 32);
    const colors = new Set(new Uint32Array(ctx.getImageData(0, 0, 32, 32).data.buffer));
    if (colors.size < 2) throw Error(name + ' 输出空白');
    await window.trace({ phase: '图片回读', name, width, height, bytes: blob.size });
  } finally {
    bitmap.close();
  }
}

export async function checkRasterExports() {
  for (const [w, h, side] of [[480, 240, 960], [120000, 1200, 16000], [1200, 120000, 16000], [16000, 16000, 7745]]) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
      <rect width="${w}" height="${h}" fill="red"/><rect width="${w / 2}" height="${h}" fill="blue"/></svg>`;
    const source = { kind: 'svg', svg };
    const vector = await chartToBlob(source, 'svg');
    if (!(await vector.text()).includes(`width="${w}"`)) throw Error('矢量原图宽度改变');
    await verify(`${w} × ${h}`, await chartToBlob(source, 'png'), side);
  }
  // 单侧导图的高度超过 64000，旧版的最小倍率会突破单边限制。
  const children = Array.from({ length: 1800 }, (_, i) => ({
    id: 's' + i, isExpanded: true, children: [], text: 'Node ' + i,
  }));
  const root = { id: 'root', isExpanded: true, text: 'Root', children };
  for (const format of ['png', 'jpeg']) {
    const image = await exportMindmapImageBlob({
      root, theme: getMindmapTheme(), layout: 'right', fontFamily: 'Arial', edgeStyle: 'curve', maxNodeWidth: 240, format,
    });
    await verify('思维导图 ' + format, image, 16000);
  }
}
