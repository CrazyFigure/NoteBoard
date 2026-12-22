import { afterEach, expect, it, vi } from 'vitest';

// 启动时基于移动外壳和短边判断，不能让桌面窄窗口误套手机规则。
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each([
  ['竖屏手机', 360, 690, true, true],
  ['横屏手机', 844, 390, true, true],
  ['平板', 600, 960, true, false],
  ['桌面窄窗口', 360, 690, false, false],
] as const)('%s 的键盘提示', async (_, width, height, mobile, hidden) => {
  vi.stubGlobal('innerWidth', width);
  vi.stubGlobal('innerHeight', height);
  vi.stubGlobal('__NB_TARGET_PLATFORM__', mobile ? 'android' : 'windows');
  const { formatShortcut } = await import('@/core/shortcuts');
  expect(formatShortcut('复制 (Ctrl+C)')).toBe(hidden ? '复制' : '复制 (Ctrl+C)');
  expect(formatShortcut('按 Ctrl+S 保存', '保存')).toBe(hidden ? '保存' : '按 Ctrl+S 保存');
  expect(formatShortcut('内容 (Table)')).toBe('内容 (Table)');
  expect(formatShortcut('Esc')).toBe(hidden ? '' : 'Esc');
  expect(formatShortcut('Ctrl+Shift+C')).toBe(hidden ? '' : 'Ctrl+Shift+C');
  expect(formatShortcut('一级标题 (H1)')).toBe('一级标题 (H1)');
});
