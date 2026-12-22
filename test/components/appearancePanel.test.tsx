// 外观设置面板回归测试：
// 1. 恢复默认按钮采用带图标的次级按钮样式，默认状态下禁用。
// 2. 移除「保存外观」「取消」按钮，所有修改即时生效并串行自动保存。
// 3. 背景浓度、应用范围、强调色均使用统一自定义下拉框 SettingsSelect。

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppearancePanel } from '../../src/components/settings/AppearancePanel';
import { TooltipProvider } from '../../src/components/Tooltip';
import type { AppearanceSettings } from '../../src/core/ipc/types';
import { DEFAULT_SETTINGS, useSettingsStore } from '../../src/stores/settingsStore';

describe('外观设置面板', () => {
  let host: HTMLDivElement;
  let root: Root;
  let previousSettings: typeof DEFAULT_SETTINGS;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    previousSettings = useSettingsStore.getState().settings;
    useSettingsStore.setState({ settings: structuredClone(DEFAULT_SETTINGS) });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    useSettingsStore.setState({ settings: previousSettings });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function renderPanel() {
    act(() => {
      root.render(
        <TooltipProvider>
          <AppearancePanel />
        </TooltipProvider>,
      );
    });
  }

  function findButton(label: string) {
    return Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent?.trim() === label,
    );
  }

  function selectDropdown(ariaLabel: string, optionLabel: string) {
    const trigger = host.querySelector<HTMLButtonElement>(`[role="combobox"][aria-label="${ariaLabel}"]`);
    expect(trigger).not.toBeNull();
    act(() => trigger!.click());
    const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (item) => item.textContent?.trim() === optionLabel,
    );
    expect(option).toBeDefined();
    act(() => option!.click());
  }

  /** 将 mock 保存接到 store 状态，模拟真实异步保存落盘 */
  function mockSave() {
    return vi.spyOn(useSettingsStore.getState(), 'setAppearance').mockImplementation(async (next) => {
      useSettingsStore.setState((state) => ({
        settings: { ...state.settings, appearance: structuredClone(next) },
      }));
    });
  }

  it('默认外观下恢复默认带图标且禁用，无保存/取消按钮与原生 select', () => {
    renderPanel();
    const resetBtn = findButton('恢复默认');
    expect(resetBtn).toBeDefined();
    expect(resetBtn!.classList.contains('nb-btn-secondary')).toBe(true);
    expect(resetBtn!.querySelector('svg')).not.toBeNull();
    expect(resetBtn!.disabled).toBe(true);
    expect(findButton('保存外观')).toBeUndefined();
    expect(findButton('取消')).toBeUndefined();
    expect(host.querySelector('select')).toBeNull();
  });

  it('点击主题卡片立即保存，恢复默认可立即还原并重新禁用', async () => {
    const save = mockSave();
    renderPanel();
    const paperCard = Array.from(host.querySelectorAll<HTMLButtonElement>('.nb-ap-card')).find((btn) =>
      btn.textContent?.includes('羊皮纸'),
    );
    expect(paperCard).toBeDefined();
    await act(async () => {
      paperCard!.click();
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0].systemLightTheme).toBe('paper');
    const resetBtn = findButton('恢复默认')!;
    expect(resetBtn.disabled).toBe(false);

    await act(async () => {
      resetBtn.click();
    });
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][0]).toEqual(DEFAULT_SETTINGS.appearance);
    expect(findButton('恢复默认')!.disabled).toBe(true);
  });

  it('背景样式与三个下拉选项均使用 SettingsSelect 并点击即保存', async () => {
    const save = mockSave();
    renderPanel();
    const linesBtn = host.querySelector<HTMLButtonElement>('[data-kind="lines"]')!;
    await act(async () => {
      linesBtn.click();
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0].personalization?.paper?.kind).toBe('lines');
    expect(host.querySelector('select')).toBeNull();

    // 三个下拉框均为自定义 combobox
    expect(host.querySelector('[role="combobox"][aria-label="背景浓度"]')).not.toBeNull();
    expect(host.querySelector('[role="combobox"][aria-label="应用范围"]')).not.toBeNull();
    expect(host.querySelector('[role="combobox"][aria-label="强调色来源"]')).not.toBeNull();

    selectDropdown('背景浓度', '清淡');
    await act(async () => {});
    expect(save.mock.calls.at(-1)![0].personalization?.paper?.strength).toBe('subtle');

    selectDropdown('应用范围', '整个工作区');
    await act(async () => {});
    expect(save.mock.calls.at(-1)![0].personalization?.paper?.scope).toBe('workspace');

    selectDropdown('强调色来源', '跟随系统');
    await act(async () => {});
    expect(save.mock.calls.at(-1)![0].personalization?.accent).toBe('system');
  });

  it('定时切换模式下时间相同时提示且不保存，改为不同时间后立即保存', async () => {
    const save = mockSave();
    renderPanel();
    const scheduleBtn = findButton('定时切换')!;
    await act(async () => {
      scheduleBtn.click();
    });
    expect(save).toHaveBeenCalledTimes(1);

    const timeInputs = host.querySelectorAll<HTMLInputElement>('input[type="time"]');
    expect(timeInputs).toHaveLength(2);
    const setTime = (input: HTMLInputElement, value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };

    await act(async () => {
      setTime(timeInputs[0], '19:00');
    });
    expect(host.textContent).toContain('请选择两个不同的时间');
    expect(save).toHaveBeenCalledTimes(1);

    await act(async () => {
      setTime(timeInputs[0], '08:30');
    });
    expect(host.textContent).not.toContain('请选择两个不同的时间');
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][0].personalization).toMatchObject({ lightAt: '08:30', darkAt: '19:00' });
  });

  it('无图片时点击图片卡片仅展开选图框，不写入空图片配置', async () => {
    const save = mockSave();
    renderPanel();
    const imageBtn = host.querySelector<HTMLButtonElement>('[data-kind="image"]')!;
    await act(async () => {
      imageBtn.click();
    });
    expect(save).not.toHaveBeenCalled();
    expect(host.textContent).toContain('本地图片');
    expect(host.textContent).toContain('网络链接');
    expect(host.querySelector('[role="combobox"][aria-label="背景浓度"]')).toBeNull();
    expect(host.querySelector('[role="combobox"][aria-label="应用范围"]')).toBeNull();
  });

  it('连续快速点击时串行合并最新状态，避免后一次覆盖前一次选择', async () => {
    const resolvers: Array<() => void> = [];
    const savedList: AppearanceSettings[] = [];
    vi.spyOn(useSettingsStore.getState(), 'setAppearance').mockImplementation(async (next) => {
      savedList.push(structuredClone(next));
      await new Promise<void>((resolve) => {
        resolvers.push(() => {
          useSettingsStore.setState((state) => ({
            settings: { ...state.settings, appearance: structuredClone(next) },
          }));
          resolve();
        });
      });
    });

    renderPanel();
    const paperCard = Array.from(host.querySelectorAll<HTMLButtonElement>('.nb-ap-card')).find((btn) =>
      btn.textContent?.includes('羊皮纸'),
    )!;
    const gridBtn = host.querySelector<HTMLButtonElement>('[data-kind="grid"]')!;

    await act(async () => {
      paperCard.click();
      gridBtn.click();
    });

    // 第一次请求尚未结束时，第二次请求尚未发出
    expect(savedList).toHaveLength(1);
    expect(savedList[0].systemLightTheme).toBe('paper');

    await act(async () => {
      resolvers.shift()!();
    });
    expect(savedList).toHaveLength(2);
    expect(savedList[1].systemLightTheme).toBe('paper');
    expect(savedList[1].personalization?.paper?.kind).toBe('grid');

    await act(async () => {
      resolvers.shift()!();
    });
    expect(useSettingsStore.getState().settings.appearance.systemLightTheme).toBe('paper');
    expect(useSettingsStore.getState().settings.appearance.personalization?.paper?.kind).toBe('grid');
  });
});
