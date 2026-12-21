// 预设与用户主题共用颜色计算，避免在每个界面分支中枚举主题名称。
import type { AppearanceSettings, Palette, ThemeId } from '../ipc/types';
import { contrastRatio, parseColor, relativeLuminance } from './contrast';
import { THEMES } from './themes';

export const PRESETS: Palette[] = [
  { id: 'chen-guang', name: '晨光', bg: '#ffffff', text: '#1e293b', accent: '#3b82f6', sidebar: '#ffffff' },
  { id: 'hu-po', name: '琥珀', bg: '#faf9f5', text: '#141413', accent: '#d97757', sidebar: '#f5f4ef' },
  { id: 'paper', name: '羊皮纸', bg: '#f2e8d5', text: '#443324', accent: '#a67545', sidebar: '#e9ddc6' },
  { id: 'bamboo', name: '青竹', bg: '#e4ede3', text: '#23382e', accent: '#49836a', sidebar: '#d9e6da' },
  { id: 'mo-ye', name: '墨夜', bg: '#111113', text: '#e4e4e7', accent: '#60a5fa', sidebar: '#0a0a0b' },
  { id: 'dusk', name: '暮光', bg: '#29231f', text: '#eaded2', accent: '#e8a477', sidebar: '#231e1b' },
  { id: 'ocean', name: '深海', bg: '#17212e', text: '#dae6f2', accent: '#78aee8', sidebar: '#111b27' },
  { id: 'black', name: '纯黑', bg: '#000000', text: '#d9dce3', accent: '#a8b4c8', sidebar: '#000000' },
];

export function validHex(value: unknown): value is string {
  return typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
}

export const isDark = (p: Palette) => relativeLuminance(p.bg) < 0.179;
export const baseTheme = (p: Palette): ThemeId =>
  isDark(p) ? 'mo-ye' : p.id === 'hu-po' ? 'hu-po' : 'chen-guang';

/** 旧版曾保存但不读取配对设置，首次主动修改后才启用。 */
export function paired(a: AppearanceSettings, dark: boolean): Palette {
  const id = a.personalization && (dark ? a.systemDarkTheme : a.systemLightTheme);
  const fallback = dark ? 'mo-ye' : 'chen-guang';
  return PRESETS.find((p) => p.id === id && isDark(p) === dark) ?? PRESETS.find((p) => p.id === fallback)!;
}

export function timeOf(value: string | undefined, fallback: string) {
  return value && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : fallback;
}

export function schedule(a: Pick<AppearanceSettings, 'personalization'>, now: Date) {
  const light = timeOf(a.personalization?.lightAt, '07:00');
  const night = timeOf(a.personalization?.darkAt, '19:00');
  const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  // 支持夜班用户跨午夜的浅色时段，使用本地日历处理夏令时。
  const dark = light < night ? time < light || time >= night : time >= night && time < light;
  const next = [light, night].map((t) => {
    const date = new Date(now);
    const [hour, minute] = t.split(':').map(Number);
    date.setHours(hour, minute, 0, 0);
    if (date <= now) date.setDate(date.getDate() + 1);
    return date.getTime() - now.getTime();
  });
  return { dark, delay: Math.min(...next) };
}

export function activePalette(a: AppearanceSettings, systemDark: boolean, now = new Date()): Palette {
  if (a.themeMode === 'system') return paired(a, systemDark);
  if (a.themeMode === 'schedule') return paired(a, schedule(a, now).dark);
  return PRESETS.find((p) => p.id === a.themeMode) ?? PRESETS[0];
}

export function hex(rgb: number[]) {
  return '#' + rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
}

export function mix(a: string, b: string, amount: number) {
  const end = parseColor(b);
  return hex(parseColor(a).map((v, i) => v + (end[i] - v) * amount));
}

/** 在保持色相的同时提高清晰度，不强制改动用户选择的正文色。 */
export function readable(color: string, bg: string, ratio = 4.5) {
  const end = relativeLuminance(bg) < 0.179 ? '#ffffff' : '#000000';
  for (let i = 0; i < 20; i++) {
    const value = mix(color, end, i / 20);
    if (contrastRatio(value, bg) >= ratio) return value;
  }
  return end;
}

/** 只生成需要覆盖的语义变量，原有三套主题无覆盖时保持逐色一致。 */
export function paletteVars(p: Palette, override?: string): Record<string, string> {
  const vars: Record<string, string> = {};
  const set = (keys: string, value: string) => {
    for (const key of keys.split(' ')) vars['--' + key] = value;
  };
  const { bg, text, sidebar } = p;
  const shade = (amount: number) => mix(bg, text, amount);
  if (!Object.hasOwn(THEMES, p.id)) {
    set('editor-bg tab-bg tab-active-bg titlebar-bg statusbar-bg cm-gutter-bg scrollbar-track', bg);
    set('editor-text editor-heading code-block-text cm-cursor cm-gutter-active-text board-icon-fg', text);
    set('editor-text-secondary statusbar-text rail-fg', readable(shade(0.65), bg));
    set('editor-text-muted cm-gutter-text', readable(shade(0.51), bg, 3));
    set('editor-border tab-border cm-indent-guide board-panel-border control-border', shade(0.17));
    set('nb-dark-control', shade(0.06));
    set('editor-surface board-panel-bg rail-bg', shade(0.035));
    set('editor-code-bg code-block-bg tab-inactive-bg', shade(0.055));
    set('toolbar-hover rail-hover-bg tab-hover-bg board-button-hover-bg', shade(0.085));
    set('toolbar-active scrollbar-thumb', shade(0.18));
    set('explorer-bg explorer-surface outline-bg', sidebar);
    const sideText = readable(text, sidebar);
    set('explorer-text', sideText);
    set('explorer-text-muted', readable(mix(sidebar, sideText, 0.55), sidebar, 3));
    set('explorer-hover outline-item-hover-bg', mix(sidebar, sideText, 0.09));
    set('explorer-active explorer-border explorer-indent-guide', mix(sidebar, sideText, 0.16));
  } else if (!validHex(override)) return vars;
  const accent = validHex(override) ? override : p.accent;
  const strong = readable(accent, bg, 3);
  const rgb = parseColor(strong).join(',');
  set('editor-accent accent-500', accent);
  set(
    'accent-strong editor-border-focus tab-active-indicator tab-dirty-dot cm-bracket-outline board-selection-outline',
    strong,
  );
  set('accent-strong-rgb', rgb);
  set('nb-on-accent', relativeLuminance(strong) < 0.179 ? '#ffffff' : '#151515');
  set('editor-link code-inline-text', readable(accent, bg));
  set('outline-item-active-text', readable(accent, sidebar));
  set('editor-quote-bg cm-active-line-bg', `rgba(${rgb},.07)`);
  set(
    'editor-selection cm-selection-bg cm-bracket-bg outline-item-active-bg board-button-active-bg',
    `rgba(${rgb},.18)`,
  );
  set('code-inline-bg cm-fold-placeholder-bg', mix(bg, strong, 0.1));
  return vars;
}
