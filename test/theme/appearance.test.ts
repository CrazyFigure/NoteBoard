import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppearanceSettings } from '../../src/core/ipc/types';
import {
  applyCachedTheme,
  applyTheme,
  startSystemThemeListener,
  stopSystemThemeListener,
} from '../../src/core/theme/applyTheme';
import {
  PRESETS,
  activePalette,
  baseTheme,
  paired,
  paletteVars,
  schedule,
} from '../../src/core/theme/palette';
import { contrastRatio } from '../../src/core/theme/contrast';
import { applyPaper, commitImages, accentFor, paperFor, paperStyle } from '../../src/core/theme/paper';
import {
  fittedSize,
  parseRequest,
  representativeColor,
  sampleColors,
} from '../../src/core/theme/imageImport';
import * as ipc from '../../src/core/ipc/commands';

const a: AppearanceSettings = {
  themeMode: 'system',
  systemLightTheme: 'hu-po',
  systemDarkTheme: 'dusk',
  personalization: {},
};
const day = (hour: number, minute = 0) => new Date(2026, 11, 21, hour, minute);

describe('外观与系统配对', () => {
  beforeEach(() =>
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
  afterEach(() => {
    stopSystemThemeListener();
    applyTheme('chen-guang');
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('保留旧设置和新配对，丢失或明暗错误时分别回退', () => {
    expect(paired({ ...a, personalization: undefined }, false).id).toBe('chen-guang');
    expect(activePalette(a, false).id).toBe('hu-po');
    expect(activePalette(a, true).id).toBe('dusk');
    expect(paired({ ...a, systemLightTheme: 'black' }, false).id).toBe('chen-guang');
    expect(paired({ ...a, systemDarkTheme: 'bamboo' }, true).id).toBe('mo-ye');
  });

  it('程序关闭期间系统换色，首帧使用对应配色且不缓存图片', () => {
    applyTheme('hu-po', { ...a, personalization: { paper: { kind: 'plain', image: '0'.repeat(32) } } });
    expect(localStorage.getItem('nb.theme.palette')).not.toContain('image');
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    expect(applyCachedTheme()).toBe(true);
    expect(document.documentElement.dataset.theme).toBe('mo-ye');
    expect(document.documentElement.style.getPropertyValue('--editor-bg')).toBe('#29231f');
  });

  it('允许夜班用户跨午夜，并只安排最近一次切换', () => {
    const timed: AppearanceSettings = {
      ...a,
      themeMode: 'schedule',
      personalization: { lightAt: '20:30', darkAt: '06:00' },
    };
    expect(schedule(timed, day(20, 29))).toEqual({ dark: true, delay: 60000 });
    expect(activePalette(timed, true, day(20, 30)).name).toBe('琥珀');
    expect(activePalette(timed, true, day(0, 20)).name).toBe('琥珀');
    expect(activePalette(timed, false, day(6)).name).toBe('暮光');
    vi.useFakeTimers();
    vi.setSystemTime(day(20, 29));
    const refresh = vi.fn();
    startSystemThemeListener(timed, refresh);
    startSystemThemeListener(timed, refresh);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(60000);
    expect(refresh).toHaveBeenCalledTimes(1);
    startSystemThemeListener({ ...timed, themeMode: 'black' }, refresh);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('预设可读，切回原配色不残留变量', () => {
    for (const p of PRESETS) {
      expect(contrastRatio(p.text, p.bg)).toBeGreaterThanOrEqual(4.5);
      const vars = paletteVars(p);
      if (vars['--editor-link'])
        expect(contrastRatio(vars['--editor-link'], p.bg)).toBeGreaterThanOrEqual(4.5);
    }
    const p = PRESETS[5];
    expect(baseTheme(p)).toBe('mo-ye');
    applyTheme('mo-ye', {
      ...a,
      themeMode: p.id,
      personalization: { accent: 'image', paper: { kind: 'image', imageColor: p.bg } },
    });
    const style = document.documentElement.style;
    expect(style.getPropertyValue('--editor-bg')).toBe(p.bg);
    expect(contrastRatio(style.getPropertyValue('--accent-strong'), p.bg)).toBeGreaterThanOrEqual(3);
    applyTheme('hu-po');
    expect(style.getPropertyValue('--editor-bg')).toBe('');
  });

  it('旧的系统取色响应不能覆盖手动选择', async () => {
    let finish!: (color: string) => void;
    vi.spyOn(ipc, 'systemAccent').mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    applyTheme('hu-po', { ...a, personalization: { accent: 'system' } });
    applyTheme('chen-guang');
    finish('#ab3311');
    await Promise.resolve();
    await Promise.resolve();
    expect(document.documentElement.style.getPropertyValue('--editor-accent')).toBe('');
  });
});

describe('图片导入与资源生命周期', () => {
  afterEach(() => {
    applyPaper({ kind: 'plain' }, false);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('限制解码尺寸且不放大小图，缩略采样跳过透明和相近颜色', () => {
    expect(fittedSize(3840, 2160, false)).toEqual([1600, 900]);
    expect(fittedSize(2160, 2880, true)).toEqual([768, 1024]);
    expect(fittedSize(40, 20, true)).toEqual([40, 20]);
    expect(() => fittedSize(10000, 10000, false)).toThrow();
    expect(
      sampleColors(
        new Uint8ClampedArray([0, 0, 0, 0, 255, 0, 0, 255, 255, 0, 0, 255, 243, 0, 0, 255, 0, 0, 255, 255]),
      ),
    ).toEqual(['#fb0000', '#0000ff']);
  });

  it('请求头保留值中的冒号，拒绝不安全的来源和受限头', () => {
    expect(
      parseRequest('https://example.org/a', 'Referer: https://a.test:324/\nUser-Agent: Notes', false).headers,
    ).toEqual([
      ['referer', 'https://a.test:324/'],
      ['user-agent', 'Notes'],
    ]);
    expect(() => parseRequest('https://example.org', 'Cookie: hidden', true)).toThrow();
    expect(() => parseRequest('file:///a', '', false)).toThrow();
    expect(() => parseRequest('http://example.org', 'Authorization: token', false)).toThrow();
    expect(() => parseRequest('https://example.org', 'Host: unknown', false)).toThrow();
  });

  it('图片取色跳过高光，切换到纸张后回退主题色', () => {
    const imageColor = representativeColor(['#ffffff', '#12bbcc']);
    expect(imageColor).toBe('#12bbcc');
    const conf: AppearanceSettings = {
      ...a,
      personalization: { accent: 'image', paper: { kind: 'image', imageColor } },
    };
    expect(accentFor(conf)).toBe(imageColor);
    expect(
      accentFor({ ...a, personalization: { accent: 'image', paper: { kind: 'grid', imageColor } } }),
    ).toBeUndefined();
  });

  it('同一张图在夜间自动调暗，缺图不产生网络请求', () => {
    const p = paperFor({ ...a, personalization: { paper: { kind: 'image' } } });
    expect(paperStyle(p, true)).toBe('');
    expect(paperStyle(p, true, 'blob:local')).toContain('#0006');
    expect(paperStyle(p, false, 'blob:local')).not.toContain('#0006');
  });

  it('图片写入或保存失败时保留旧图，保存成功后清理旧图', async () => {
    const old = '1'.repeat(32),
      id = '2'.repeat(32);
    const before: AppearanceSettings = { ...a, personalization: { paper: { kind: 'image', image: old } } };
    const after: AppearanceSettings = {
      ...a,
      personalization: { paper: { kind: 'image', image: id } },
    };
    const write = vi.spyOn(ipc, 'saveWallpaper').mockResolvedValue(undefined);
    const remove = vi.spyOn(ipc, 'removeWallpaper').mockResolvedValue(undefined);
    const drafts = new Map([[id, new Blob()]]);
    await expect(
      commitImages(before, after, drafts, async () => {
        throw new Error('fail');
      }),
    ).rejects.toThrow('fail');
    expect(write).toHaveBeenCalledTimes(1);
    expect(remove.mock.calls).toEqual([[id]]);
    await commitImages(before, after, drafts, async () => {});
    expect(remove.mock.calls).toEqual([[id], [old]]);
  });

  it('标签共用当前图，换为纯色后释放 URL 并忽略迟到的读取', async () => {
    const revoke = vi.fn();
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:test', revokeObjectURL: revoke });
    const read = vi.spyOn(ipc, 'readWallpaper').mockResolvedValue(new Blob());
    const paper = { kind: 'image' as const, image: 'f'.repeat(32) };
    applyPaper(paper, false);
    await Promise.resolve();
    applyPaper(paper, true);
    expect(read).toHaveBeenCalledTimes(1);
    applyPaper({ ...paper, image: 'b'.repeat(32) }, false);
    applyPaper({ kind: 'plain' }, false);
    await Promise.resolve();
    expect(revoke).toHaveBeenCalledWith('blob:test');
    expect(document.documentElement.dataset.paper).toBeUndefined();
  });
});
