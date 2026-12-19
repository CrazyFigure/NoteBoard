import { IS_NATIVE_MOBILE } from '../../core/platform';

// 沿用桌面导图的上限。移动端单张 RGBA 画布最多约 61 MiB，给解码和编码留出空间。
const MAX_SIDE = 16_000;
const MAX_PIXELS = IS_NATIVE_MOBILE ? 16_000_000 : 60_000_000;

/** 创建画布前按单边和面积同时限幅。超长图允许低于 0.25 倍，避免最低倍率反过来突破上限。 */
export function rasterSize(width: number, height: number, requested: number) {
  if (![width, height, requested].every((n) => Number.isFinite(n) && n > 0)) {
    throw new Error('图片尺寸或缩放比例无效');
  }
  const scale = Math.min(requested, MAX_SIDE / width, MAX_SIDE / height, Math.sqrt(MAX_PIXELS / width / height));
  // 限幅后向下取整，避免两个方向同时向上舍入超过总像素预算。
  const round = scale < requested ? Math.floor : Math.round;
  return {
    width: Math.max(1, round(width * scale)),
    height: Math.max(1, round(height * scale)),
    scale,
  };
}
