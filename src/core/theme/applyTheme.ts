// NoteBoard 主题应用逻辑
// 写 data-theme + 注入排版 CSS 变量
// 详见 docs/06-主题与设计规范.md §9

import { activePalette, baseTheme, isDark, paired, paletteVars, schedule, validHex } from './palette';
import { accentFor, applyPaper, paperFor } from './paper';
import { systemAccent } from '../ipc/commands';
import type {
  AppearanceSettings,
  Palette,
  ThemeId,
  ThemeMode,
  TypographySettings,
  ContentWidth,
} from '../ipc/types';
import { THEMES } from './themes';

// localStorage 键名
const THEME_RESOLVED_KEY = 'nb.theme.resolved';
const TYPOGRAPHY_KEY = 'nb.typography';

// ── 主题解析 ──

// 未开启个性化时与旧版完全一致。
export const SYSTEM_LIGHT_THEME: ThemeId = 'chen-guang';
export const SYSTEM_DARK_THEME: ThemeId = 'mo-ye';
const CACHE = 'nb.theme.palette';
const prefersDark = () =>
  typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-color-scheme: dark)').matches;

export function resolveTheme(themeMode: ThemeMode, appearance?: AppearanceSettings): ThemeId {
  return baseTheme(
    activePalette(
      appearance ?? { themeMode, systemLightTheme: SYSTEM_LIGHT_THEME, systemDarkTheme: SYSTEM_DARK_THEME },
      prefersDark(),
    ),
  );
}

let appliedKeys: string[] = [];
let accentTicket = 0;
let lastAccent: string | undefined;

function paint(p: Palette, accent?: string) {
  const root = document.documentElement;
  const vars = paletteVars(p, accent);
  for (const key of appliedKeys) if (!(key in vars)) root.style.removeProperty(key);
  appliedKeys = Object.keys(vars);
  for (const [key, value] of Object.entries(vars)) root.style.setProperty(key, value);
  root.dataset.theme = baseTheme(p);
}

/** 按需读取平台色，旧请求完成时不得覆盖新选择。 */
export function applyTheme(themeId: ThemeId, a?: AppearanceSettings): void {
  const current = a ?? {
    themeMode: themeId,
    systemLightTheme: SYSTEM_LIGHT_THEME,
    systemDarkTheme: SYSTEM_DARK_THEME,
  };
  const p = activePalette(current, prefersDark());
  const accent = current.personalization?.accent;
  const ticket = ++accentTicket;
  // 首屏只缓存当前固定配色或明暗两套配色。程序关闭期间换色也可在 React 启动前解析。
  const render = (color?: string) => {
    paint(p, color);
    const { themeMode, personalization } = current;
    const auto = themeMode === 'schedule' || themeMode === 'system';
    const snapshot = {
      themeMode,
      accent: color,
      lightAt: personalization?.lightAt,
      darkAt: personalization?.darkAt,
      light: auto ? paired(current, false) : p,
      dark: auto ? paired(current, true) : undefined,
    };
    try {
      localStorage.setItem(THEME_RESOLVED_KEY, baseTheme(p));
      localStorage.setItem(CACHE, JSON.stringify(snapshot));
    } catch {
      /* 禁用缓存不影响切换 */
    }
  };
  render(accentFor(current, lastAccent));
  const dark = isDark(p);
  applyPaper(paperFor(current), dark);
  if (accent === 'system') {
    void systemAccent()
      .catch(() => null)
      .then((value) => {
        if (ticket !== accentTicket) return;
        const next = validHex(value) ? value : undefined;
        if (lastAccent === next) return;
        lastAccent = next;
        render(lastAccent);
      });
  }
}

// ── 排版变量注入 ──

// 预设宽度与 CSS 值的映射
export const CONTENT_WIDTH_MAP: Record<string, string> = {
  narrow: '65%',
  standard: '80%',
  wide: '92%',
  full: '100%',
};

// 预设宽度与百分比数值的映射（供滑动条读取）
export const CONTENT_WIDTH_PERCENT_MAP: Record<string, number> = {
  narrow: 65,
  standard: 80,
  wide: 92,
  full: 100,
};

/**
 * 将 contentWidth 解析为合法的 CSS 宽度值 (如 '80%', '75%')
 */
export function resolveContentWidth(width: string | ContentWidth | undefined): string {
  if (!width) return '80%';
  if (CONTENT_WIDTH_MAP[width]) return CONTENT_WIDTH_MAP[width];
  if (typeof width === 'string') {
    if (width.endsWith('%') || width.endsWith('px') || width.endsWith('vw') || width.endsWith('rem')) {
      return width;
    }
    const num = Number(width);
    if (!isNaN(num) && num > 0) {
      return `${num}%`;
    }
  }
  return '80%';
}

/**
 * 将 contentWidth 解析为数值百分比 (供滑动条使用，40~100)
 */
export function contentWidthToPercent(width: string | ContentWidth | undefined): number {
  if (!width) return 80;
  if (CONTENT_WIDTH_PERCENT_MAP[width] !== undefined) {
    return CONTENT_WIDTH_PERCENT_MAP[width];
  }
  if (typeof width === 'string') {
    const num = parseInt(width.replace('%', ''), 10);
    if (!isNaN(num)) {
      return Math.max(40, Math.min(100, num));
    }
  }
  return 80;
}

/**
 * 格式化单个字体名称，带有空格或特殊字符时自动添加英文引号
 */
export function quoteFontFamily(font: string): string {
  const trimmed = font.trim();
  if (!trimmed) return '';
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed;
  }
  if (/[\s,]/g.test(trimmed)) {
    return `"${trimmed.replace(/"/g, '')}"`;
  }
  return trimmed;
}

/**
 * 智能组合西文字体与中文字体，并附加高容错默认回退字体链
 * 西文字体优先匹配英文字母与符号，中文字体优先匹配汉字
 */
export function formatFontFamily(
  enFont?: string,
  zhFont?: string,
  genericFallback: 'sans-serif' | 'monospace' = 'sans-serif',
): string {
  const list: string[] = [];

  // 西文字体优先匹配西文/数字/符号
  if (enFont && enFont.trim()) {
    const parts = enFont
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    for (const p of parts) {
      list.push(quoteFontFamily(p));
    }
  }

  // 中文字体匹配汉字/全角标点
  if (zhFont && zhFont.trim()) {
    const parts = zhFont
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    for (const p of parts) {
      list.push(quoteFontFamily(p));
    }
  }

  if (genericFallback === 'monospace') {
    // 等宽字体回退链优先尝试可选应用字体；未下载时浏览器会自然跳过并落到系统字体。
    const monoFallbacks = [
      '"JetBrains Mono"',
      '"Maple Mono Normal NF CN"',
      'Consolas',
      '"Cascadia Code"',
      '"Microsoft YaHei Mono"',
      '"Courier New"',
      'monospace',
    ];
    for (const fb of monoFallbacks) {
      const cleanFb = fb.replace(/"/g, '').toLowerCase();
      if (!list.some((item) => item.replace(/"/g, '').toLowerCase() === cleanFb)) {
        list.push(fb);
      }
    }
  } else {
    const sansFallbacks = [
      '-apple-system',
      'BlinkMacSystemFont',
      '"Segoe UI"',
      '"Microsoft YaHei UI"',
      '"Noto Sans SC"',
      'Roboto',
      'sans-serif',
    ];
    for (const fb of sansFallbacks) {
      const cleanFb = fb.replace(/"/g, '').toLowerCase();
      if (!list.some((item) => item.replace(/"/g, '').toLowerCase() === cleanFb)) {
        list.push(fb);
      }
    }
  }

  return list.join(', ');
}

// 默认代码排版优先采用可选应用字体；首次缺失时由启动提示引导下载或保存系统字体兜底。
const DEFAULT_TYPOGRAPHY: TypographySettings = {
  contentFontFamily: '',
  contentFontFamilyZh: '',
  monoFontFamily: 'JetBrains Mono',
  monoFontFamilyZh: 'Maple Mono Normal NF CN',
  contentFontSize: 16,
  monoFontSize: 14,
  contentLineHeight: 1.7,
  contentParagraphSpacing: 14,
  monoLineHeight: 1.5,
  contentWidth: 'wide',
  monoContentWidth: 'full',
  monoPaddingY: 16,
  monoPaddingX: 24,
  explorerFontFamily: '',
  explorerFontFamilyZh: '',
  explorerFontSize: 13,
  explorerLineHeight: 24,
  uiFontFamily: '',
  uiFontFamilyZh: '',
  uiFontSize: 13,
};

/**
 * 注入排版 CSS 变量到 documentElement
 * 全部走 CSS 变量，不用动态 <style>、不用 !important、不直改 DOM style
 */
export function applyTypography(t: Partial<TypographySettings>): void {
  const root = document.documentElement;
  const merged = { ...DEFAULT_TYPOGRAPHY, ...t };

  // 1. Markdown / 正文排版 (西文字体 + 中文字体)
  const contentFontFamilyCss = formatFontFamily(
    merged.contentFontFamily,
    merged.contentFontFamilyZh,
    'sans-serif',
  );
  root.style.setProperty('--content-font-family', contentFontFamilyCss);
  root.style.setProperty('--content-font-size', `${merged.contentFontSize}px`);
  root.style.setProperty('--content-line-height', `${merged.contentLineHeight}`);
  // Markdown 正文段落间距（相邻段落之间的空白高度）
  root.style.setProperty('--content-paragraph-spacing', `${merged.contentParagraphSpacing ?? 14}px`);
  // Markdown 正文内容区域最大宽度（默认 wide 宽屏 92%）
  root.style.setProperty('--content-max-width', resolveContentWidth(merged.contentWidth));

  // 2. 代码 / 纯文本排版（.sql / .txt / .json 等及代码块）(西文等宽 + 中文等宽)
  const monoFontFamilyCss = formatFontFamily(merged.monoFontFamily, merged.monoFontFamilyZh, 'monospace');
  root.style.setProperty('--mono-font-family', monoFontFamilyCss);
  root.style.setProperty('--mono-font-size', `${merged.monoFontSize}px`);
  root.style.setProperty('--mono-line-height', `${merged.monoLineHeight ?? 1.5}`);
  // 代码与纯文本编辑区域最大宽度（默认 full 全宽 100%）
  root.style.setProperty('--mono-max-width', resolveContentWidth(merged.monoContentWidth ?? 'full'));
  // 代码与纯文本编辑区内边距（文本与顶部、行号槽、右侧之间的留白）
  root.style.setProperty('--mono-padding-y', `${merged.monoPaddingY ?? 16}px`);
  root.style.setProperty('--mono-padding-x', `${merged.monoPaddingX ?? 24}px`);

  // 3. 文件树排版（资源管理器）
  const explorerFontFamilyCss = formatFontFamily(
    merged.explorerFontFamily,
    merged.explorerFontFamilyZh,
    'sans-serif',
  );
  root.style.setProperty('--explorer-font-family', explorerFontFamilyCss);
  root.style.setProperty('--explorer-font-size', `${merged.explorerFontSize ?? 13}px`);
  root.style.setProperty('--explorer-item-height', `${merged.explorerLineHeight ?? 24}px`);

  // 4. 软件全局界面 UI 排版（包括设置弹窗、提示、标题栏与状态栏等）
  const uiFontFamilyCss = formatFontFamily(merged.uiFontFamily, merged.uiFontFamilyZh, 'sans-serif');
  root.style.setProperty('--ui-font-family', uiFontFamilyCss);
  root.style.setProperty('--ui-font-size', `${merged.uiFontSize ?? 13}px`);

  // 缓存到 localStorage，供 main.tsx 防首屏闪烁读取
  try {
    localStorage.setItem(TYPOGRAPHY_KEY, JSON.stringify(merged));
  } catch {
    // ignore
  }
}

/**
 * 从 localStorage 读取缓存的排版设置并应用
 * 供 main.tsx 在 React 渲染前同步调用
 */
export function applyCachedTypography(): void {
  try {
    const cached = localStorage.getItem(TYPOGRAPHY_KEY);
    if (cached) {
      const t = JSON.parse(cached) as Partial<TypographySettings>;
      applyTypography(t);
    }
  } catch {
    // ignore
  }
}

/**
 * 从 localStorage 读取缓存的主题并应用
 * 供 main.tsx 在 React 渲染前同步调用
 * 返回 false 表示没有缓存，需要从系统设置加载
 */
export function applyCachedTheme(): boolean {
  try {
    const cached = localStorage.getItem(THEME_RESOLVED_KEY) as ThemeId | null;
    const raw = localStorage.getItem(CACHE);
    if (raw) {
      const { themeMode, lightAt, darkAt, light, dark, accent } = JSON.parse(raw);
      const night =
        themeMode === 'schedule'
          ? schedule({ personalization: { lightAt, darkAt } }, new Date()).dark
          : themeMode === 'system' && prefersDark();
      const p = night ? dark : light;
      if (p && [p.text, p.bg, p.accent, p.sidebar].every(validHex)) {
        paint(p, accent);
        return true;
      }
    }
    if (cached && Object.hasOwn(THEMES, cached)) {
      document.documentElement.dataset.theme = cached;
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

// ── 系统主题跟随 ──

let mediaQueryUnlisten: (() => void) | null = null;

/** 每个窗口最多一个切换定时器。唤醒、重新聚焦、系统换色时重新核对。 */
export function startSystemThemeListener(a: AppearanceSettings, onChange: () => void): void {
  stopSystemThemeListener();
  if (typeof window === 'undefined') return;
  const automatic = a.themeMode === 'system';
  const timed = a.themeMode === 'schedule';
  if (!automatic && !timed && a.personalization?.accent !== 'system') return;
  const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
  let timer: number | undefined;
  const arm = () => {
    if (!timed) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(refresh, schedule(a, new Date()).delay);
  };
  // 普通聚焦且配色未变时无需重复写 CSS 或缓存。系统强调色仅在回到前台时复查。
  let last = activePalette(a, prefersDark()).id;
  const refresh = () => {
    if (!document.hidden) {
      const next = activePalette(a, prefersDark()).id;
      if (last !== next || a.personalization?.accent === 'system') onChange();
      last = next;
    }
    arm();
  };
  arm();
  if (automatic) mq?.addEventListener('change', refresh);
  window.addEventListener('focus', refresh);
  document.addEventListener('visibilitychange', refresh);
  mediaQueryUnlisten = () => {
    if (automatic) mq?.removeEventListener('change', refresh);
    window.clearTimeout(timer);
    window.removeEventListener('focus', refresh);
    document.removeEventListener('visibilitychange', refresh);
  };
}

export function stopSystemThemeListener(): void {
  mediaQueryUnlisten?.();
  mediaQueryUnlisten = null;
}
