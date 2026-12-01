// 设置中心整理与设置搜索回归测试
// 覆盖：搜索跳转与高亮、Esc 只清空查询、索引与页面锚点一致、老用户设置在新布局中原样显示。

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsModal } from '../../src/components/settings/SettingsModal';
import { TooltipProvider } from '../../src/components/Tooltip';
import { SETTINGS_SEARCH_INDEX, TAB_LABELS, isTabVisible, type TabType } from '../../src/components/settings/settingsSearchIndex';
import { DEFAULT_SETTINGS, useSettingsStore } from '../../src/stores/settingsStore';

// 字体选择与字体包检查与本测试无关，不触发原生字体接口。
vi.mock('../../src/components/settings/FontSelect', () => ({ FontSelect: () => null }));
vi.mock('../../src/components/settings/FontPackSettingsCard', () => ({ FontPackSettingsCard: () => null }));

// 页面内联渲染的栏目；同步、历史、插件、账号等外部面板依赖各自的 store，不在一致性校验范围内
const INLINE_TABS: TabType[] = ['general', 'appearance', 'typography', 'editor', 'file', 'shortcuts', 'about'];

describe('设置搜索与布局整理', () => {
  let host: HTMLDivElement;
  let root: Root;
  let onClose: ReturnType<typeof vi.fn>;
  let previous: ReturnType<typeof useSettingsStore.getState>['settings'];

  beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    previous = useSettingsStore.getState().settings;
    await act(async () => useSettingsStore.setState({ settings: structuredClone(DEFAULT_SETTINGS) }));
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    onClose = vi.fn();
    act(() => root.render(<TooltipProvider><SettingsModal isOpen onClose={onClose} /></TooltipProvider>));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    await act(async () => useSettingsStore.setState({ settings: previous }));
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function switchTab(label: string) {
    const button = Array.from(host.querySelectorAll<HTMLButtonElement>('.nb-settings-nav button'))
      .find((item) => item.textContent === label);
    expect(button).toBeDefined();
    act(() => button!.click());
  }

  /** 原生 setter 与 input 事件模拟用户输入，使 React 的受控更新正常执行 */
  function typeQuery(text: string) {
    const input = host.querySelector<HTMLInputElement>('input[aria-label="搜索设置"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    return input;
  }

  /** 等待下一帧的定位与高亮 */
  async function nextFrame() {
    await act(async () => { await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))); });
  }

  function activeNavLabel() {
    return Array.from(host.querySelectorAll<HTMLButtonElement>('.nb-settings-nav button'))
      .find((button) => button.style.fontWeight === '600')?.textContent;
  }

  it('导航以「通用」开头并默认进入通用页', () => {
    const labels = Array.from(host.querySelectorAll('.nb-settings-nav button')).map((button) => button.textContent);
    expect(labels.slice(0, 5)).toEqual(['通用', '外观', '排版与字体', '编辑器', '文件与保存']);
    expect(activeNavLabel()).toBe('通用');
    expect(host.querySelector('[data-setting-id="restoreSession"]')).not.toBeNull();
  });

  it('搜索「行号」跳到编辑器页并高亮该设置项', async () => {
    typeQuery('行号');
    const result = Array.from(host.querySelectorAll<HTMLButtonElement>('.nb-settings-search-result'))
      .find((button) => button.textContent?.includes('显示行号'));
    expect(result).toBeDefined();
    expect(result!.textContent).toContain('编辑器 › 代码与纯文本');
    act(() => result!.click());
    await nextFrame();
    expect(activeNavLabel()).toBe('编辑器');
    expect(host.querySelector<HTMLInputElement>('input[aria-label="搜索设置"]')!.value).toBe('');
    expect(host.querySelector('[data-setting-id="showLineNumbers"]')!.classList.contains('nb-setting-flash')).toBe(true);
  });

  it('回车互换不再出现在设置搜索和编辑器页', () => {
    typeQuery('Enter 与 Shift + Enter 互换');
    expect(host.textContent).toContain('没有匹配的设置');
    switchTab('编辑器');
    expect(host.querySelector('[data-setting-id="swapEnterKeys"]')).toBeNull();
  });

  it('没有匹配时显示空状态', () => {
    typeQuery('不存在的设置项xyz');
    expect(host.textContent).toContain('没有匹配的设置');
  });

  it('有查询内容时 Esc 只清空搜索，不关闭设置；再按 Esc 才关闭', () => {
    const input = typeQuery('托盘');
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(input.value).toBe('');
    expect(onClose).not.toHaveBeenCalled();
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('索引中每个可用条目都能在对应页面找到 data-setting-id 锚点', () => {
    for (const tab of INLINE_TABS) {
      if (!isTabVisible(tab)) continue;
      switchTab(TAB_LABELS[tab]);
      const missing = SETTINGS_SEARCH_INDEX
        .filter((entry) => entry.tab === tab && (entry.available?.() ?? true))
        .filter((entry) => !host.querySelector(`[data-setting-id="${entry.id}"]`))
        .map((entry) => entry.id);
      expect(missing, `${TAB_LABELS[tab]} 缺少锚点`).toEqual([]);
    }
  });

  it('老用户的非默认设置在新布局中原样显示', async () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.file.restoreSession = false;
    settings.file.restoreReadingPosition = false;
    settings.file.showHiddenFiles = true;
    settings.file.explorerOpenMode = 'single';
    settings.editor.showLineNumbers = false;
    settings.layout.titleBarButtons = { ...settings.layout.titleBarButtons, theme: false };
    await act(async () => useSettingsStore.setState({ settings }));

    const checkbox = (id: string) => host.querySelector<HTMLInputElement>(`[data-setting-id="${id}"] input[type="checkbox"]`)!;
    switchTab('通用');
    expect(checkbox('restoreSession').checked).toBe(false);
    expect(checkbox('restoreReadingPosition').checked).toBe(false);

    switchTab('文件与保存');
    expect(checkbox('showHiddenFiles').checked).toBe(true);
    expect(host.querySelector('[data-setting-id="explorerOpenMode"] [aria-label="打开文件的方式"]')!.textContent).toContain('单击打开');

    switchTab('编辑器');
    expect(checkbox('showLineNumbers').checked).toBe(false);

    switchTab('外观');
    expect(host.querySelector<HTMLInputElement>('input[aria-label="标题栏显示切换主题"]')!.checked).toBe(false);
    expect(host.querySelector<HTMLInputElement>('input[aria-label="标题栏显示回到主界面"]')!.checked).toBe(true);

    // 快捷键页区分可视化正文、列表与块内的回车规则。
    switchTab('快捷键');
    const shortcut = (label: string) => Array.from(host.querySelectorAll('kbd'))
      .find((kbd) => kbd.parentElement?.textContent?.includes(label))?.textContent;
    expect(shortcut('正文与块内换行、分段')).toBe('Enter');
    expect(shortcut('列表续项')).toBe('Enter');
    expect(shortcut('源码、代码块和表格换行')).toBe('Enter');
    expect(shortcut('列表项内换行')).toBe('Shift + Enter');
    expect(shortcut('行内公式换行')).toBe('Shift + Enter');
  });

  it('关于页显示「自动检查更新」：旧设置缺字段视为开启，可手动关闭', async () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    // 模拟加该开关之前的旧设置文件
    delete (settings.system as { autoCheckUpdate?: boolean }).autoCheckUpdate;
    await act(async () => useSettingsStore.setState({ settings }));
    const setSystem = vi.spyOn(useSettingsStore.getState(), 'setSystem').mockResolvedValue(undefined);
    switchTab('关于');
    const toggle = host.querySelector<HTMLInputElement>('[data-setting-id="autoCheckUpdate"] input[aria-label="自动检查更新"]')!;
    expect(toggle).not.toBeNull();
    expect(toggle.checked).toBe(true);
    await act(async () => toggle.click());
    expect(setSystem).toHaveBeenCalledWith({ autoCheckUpdate: false });
  });

  it('编辑器页恢复默认会重置行号设置', async () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.editor.showLineNumbers = false;
    await act(async () => useSettingsStore.setState({ settings }));
    const setEditor = vi.spyOn(useSettingsStore.getState(), 'setEditor').mockResolvedValue(undefined);
    switchTab('编辑器');
    const reset = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.textContent?.includes('恢复默认'))!;
    expect(reset.disabled).toBe(false);
    act(() => reset.click());
    const confirm = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).filter((button) => button.textContent === '恢复默认').at(-1)!;
    await act(async () => confirm.click());
    expect(setEditor).toHaveBeenCalledWith(expect.objectContaining({ showLineNumbers: true }));
  });

  it('设置开关渲染为现代化 switch 控件，关闭态行带 is-off 且标题栏按钮带前置图标', async () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.editor.showLineNumbers = false;
    settings.system.autoCheckUpdate = false;
    settings.layout.titleBarButtons = { ...settings.layout.titleBarButtons, theme: false };
    await act(async () => useSettingsStore.setState({ settings }));

    switchTab('外观');
    const titleBarCard = host.querySelector('[data-setting-id="titleBarButtons"]')!;
    const titleBarRows = Array.from(titleBarCard.querySelectorAll('.nb-settings-toggle-row'));
    expect(titleBarRows.length).toBe(4);
    expect(titleBarRows.every((row) => row.querySelector('.nb-settings-toggle-icon svg') !== null)).toBe(true);
    const themeSwitch = host.querySelector<HTMLInputElement>('input[role="switch"][aria-label="标题栏显示切换主题"]')!;
    const homeSwitch = host.querySelector<HTMLInputElement>('input[role="switch"][aria-label="标题栏显示回到主界面"]')!;
    expect(themeSwitch.closest('.nb-settings-switch')).not.toBeNull();
    expect(themeSwitch.closest('.nb-settings-toggle-row')?.classList.contains('is-off')).toBe(true);
    expect(homeSwitch.closest('.nb-settings-toggle-row')?.classList.contains('is-off')).toBe(false);

    const setEditor = vi.spyOn(useSettingsStore.getState(), 'setEditor').mockResolvedValue(undefined);
    switchTab('编辑器');
    const lineNumbersRow = host.querySelector('[data-setting-id="showLineNumbers"]')!;
    const lineNumbersSwitch = lineNumbersRow.querySelector<HTMLInputElement>('input[role="switch"]')!;
    expect(lineNumbersSwitch.checked).toBe(false);
    expect(lineNumbersRow.classList.contains('is-off')).toBe(true);
    await act(async () => lineNumbersSwitch.click());
    expect(setEditor).toHaveBeenCalledWith({ showLineNumbers: true });
    // 验证状态更新为开启后，该行移除 is-off 柔化类名
    await act(async () => {
      const updated = structuredClone(useSettingsStore.getState().settings);
      updated.editor.showLineNumbers = true;
      useSettingsStore.setState({ settings: updated });
    });
    expect(host.querySelector('[data-setting-id="showLineNumbers"]')?.classList.contains('is-off')).toBe(false);

    switchTab('关于');
    const aboutCheck = host.querySelector('[data-setting-id="autoCheckUpdate"] .nb-about-check')!;
    expect(aboutCheck.classList.contains('is-off')).toBe(true);
    expect(aboutCheck.querySelector<HTMLInputElement>('input[role="switch"]')).not.toBeNull();
  });

  it('搜索并切换多维表格「子任务默认收起」开关：缺字段视为关闭，开启后提交 editor 配置', async () => {
    typeQuery('子任务默认收起');
    const result = Array.from(host.querySelectorAll<HTMLButtonElement>('.nb-settings-search-result'))
      .find((button) => button.textContent?.includes('子任务默认收起'));
    expect(result).toBeDefined();
    expect(result!.textContent).toContain('编辑器 › 多维表格');
    act(() => result!.click());
    await nextFrame();
    expect(activeNavLabel()).toBe('编辑器');

    const row = host.querySelector('[data-setting-id="bitableSubtaskCollapsed"]')!;
    expect(row).not.toBeNull();
    expect(row.classList.contains('nb-setting-flash')).toBe(true);

    // 模拟缺少该字段的旧设置文件，确认缺省视为关闭（即子任务默认展开）
    const setEditor = vi.spyOn(useSettingsStore.getState(), 'setEditor').mockResolvedValue(undefined);
    const legacy = structuredClone(DEFAULT_SETTINGS);
    delete (legacy.editor as { bitableSubtaskDefaultCollapsed?: boolean }).bitableSubtaskDefaultCollapsed;
    await act(async () => useSettingsStore.setState({ settings: legacy }));

    const toggle = host.querySelector<HTMLInputElement>('[data-setting-id="bitableSubtaskCollapsed"] input[role="switch"]')!;
    expect(toggle.checked).toBe(false);
    expect(host.querySelector('[data-setting-id="bitableSubtaskCollapsed"]')?.classList.contains('is-off')).toBe(true);

    await act(async () => toggle.click());
    expect(setEditor).toHaveBeenCalledWith({ bitableSubtaskDefaultCollapsed: true });
  });

  it('搜索并切换通用页「左侧栏自动关闭」开关：缺字段视为关闭，开启后提交 layout 配置', async () => {
    typeQuery('左侧栏自动关闭');
    const result = Array.from(host.querySelectorAll<HTMLButtonElement>('.nb-settings-search-result'))
      .find((button) => button.textContent?.includes('左侧栏自动关闭'));
    expect(result).toBeDefined();
    expect(result!.textContent).toContain('通用 › 左侧栏');
    act(() => result!.click());
    await nextFrame();
    expect(activeNavLabel()).toBe('通用');

    const row = host.querySelector('[data-setting-id="autoCloseExplorer"]')!;
    expect(row).not.toBeNull();
    expect(row.classList.contains('nb-setting-flash')).toBe(true);

    // 模拟缺少该字段的旧设置文件，确认缺省视为关闭（即默认保持展开左侧栏）
    const setLayout = vi.spyOn(useSettingsStore.getState(), 'setLayout').mockResolvedValue(undefined);
    const legacy = structuredClone(DEFAULT_SETTINGS);
    delete (legacy.layout as { autoCloseExplorer?: boolean }).autoCloseExplorer;
    await act(async () => useSettingsStore.setState({ settings: legacy }));

    const toggle = host.querySelector<HTMLInputElement>('[data-setting-id="autoCloseExplorer"] input[role="switch"]')!;
    expect(toggle.checked).toBe(false);
    expect(host.querySelector('[data-setting-id="autoCloseExplorer"]')?.classList.contains('is-off')).toBe(true);

    await act(async () => toggle.click());
    expect(setLayout).toHaveBeenCalledWith({ autoCloseExplorer: true });
  });

  it('搜索并切换文件与保存页「文件被外部修改时自动重新加载」开关：缺字段视为关闭，开启后提交 file 配置', async () => {
    typeQuery('自动重新加载');
    const result = Array.from(host.querySelectorAll<HTMLButtonElement>('.nb-settings-search-result'))
      .find((button) => button.textContent?.includes('文件被外部修改时自动重新加载'));
    expect(result).toBeDefined();
    expect(result!.textContent).toContain('文件与保存 › 外部文件变更');
    act(() => result!.click());
    await nextFrame();
    expect(activeNavLabel()).toBe('文件与保存');

    const row = host.querySelector('[data-setting-id="autoReloadOnExternalChange"]')!;
    expect(row).not.toBeNull();
    expect(row.classList.contains('nb-setting-flash')).toBe(true);

    // 模拟缺少该字段的旧设置文件，确认缺省视为关闭（即保持原有弹窗确认行为）
    const setFile = vi.spyOn(useSettingsStore.getState(), 'setFile').mockResolvedValue(undefined);
    const legacy = structuredClone(DEFAULT_SETTINGS);
    delete (legacy.file as { autoReloadOnExternalChange?: boolean }).autoReloadOnExternalChange;
    await act(async () => useSettingsStore.setState({ settings: legacy }));

    const toggle = host.querySelector<HTMLInputElement>('[data-setting-id="autoReloadOnExternalChange"] input[role="switch"]')!;
    expect(toggle.checked).toBe(false);
    expect(host.querySelector('[data-setting-id="autoReloadOnExternalChange"]')?.classList.contains('is-off')).toBe(true);

    await act(async () => toggle.click());
    expect(setFile).toHaveBeenCalledWith({ autoReloadOnExternalChange: true });

    // 开启态在设置页应直接呈现为选中且不带 is-off 柔化类名
    await act(async () => {
      const updated = structuredClone(useSettingsStore.getState().settings);
      updated.file.autoReloadOnExternalChange = true;
      useSettingsStore.setState({ settings: updated });
    });
    expect(toggle.checked).toBe(true);
    expect(host.querySelector('[data-setting-id="autoReloadOnExternalChange"]')?.classList.contains('is-off')).toBe(false);
  });
});
