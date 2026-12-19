// Android 路径必须在确认并通过读写校验后才能进入设置，取消或权限失败时保留原配置。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AndroidDirectoryField } from '../../src/mobile/AndroidDirectory';
import { useMobileStore } from '../../src/mobile/mobileStore';
import * as ipc from '../../src/core/ipc/commands';

vi.mock('../../src/core/platform', () => ({ USES_WINDOWS_PATHS: false }));
vi.mock('../../src/core/ipc/commands', () => ({
  prepareMobileDirectory: vi.fn(),
  requestAllFilesAccess: vi.fn(),
  readDir: vi.fn(async () => [
    { name: '笔记', path: '/storage/笔记', isDir: true },
    { name: '文件.md', path: '/storage/文件.md', isDir: false },
  ]),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const select = vi.fn();
const workspace = '/data/app/workspace';
const platform = { platform: 'android', isMobile: true, defaultWorkspace: workspace, externalRoot: '/storage', allFilesAccess: false };

beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  useMobileStore.getState().setPlatform(platform);
  act(() => root.render(<AndroidDirectoryField label="备份" value="/old" backupSource={workspace} onSelect={select} />));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useMobileStore.setState({ platform: null });
});

/** 通过真实输入事件更新 React 受控文本框。 */
function typePath(value: string) {
  const input = host.querySelector('input')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function click(label: string) {
  const button = Array.from(host.querySelectorAll('button')).find((item) => item.textContent === label);
  expect(button, label).toBeDefined();
  await act(async () => { button!.click(); });
}

describe('安卓设置目录', () => {
  it('手输只在确认后校验，失败时不覆盖配置，可更正后重试', async () => {
    typePath('content://tree/primary');
    expect(ipc.prepareMobileDirectory).not.toHaveBeenCalled();
    vi.mocked(ipc.prepareMobileDirectory).mockRejectedValueOnce('无效路径');
    await click('应用路径');
    expect(select).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('无效路径');
    typePath(' /storage//本地 备份/ ');
    await click('应用路径');
    expect(ipc.prepareMobileDirectory).toHaveBeenLastCalledWith('/storage/本地 备份', workspace);
    expect(select).toHaveBeenCalledWith('/storage/本地 备份');
  });

  it('恢复默认时即使配置未变也会丢弃未应用的内容', async () => {
    const reset = vi.fn(async () => {});
    act(() => root.render(<AndroidDirectoryField label="暂存" value="/default" onSelect={select} onReset={reset} />));
    typePath('/draft');
    await click('恢复默认');
    expect(reset).toHaveBeenCalledOnce();
    expect(host.querySelector('input')?.value).toBe('/default');
    expect(ipc.prepareMobileDirectory).not.toHaveBeenCalled();
  });

  it('设置自身的范围限制在创建新目录前生效', async () => {
    act(() => root.render(<AndroidDirectoryField label="图片" value="/old" onSelect={select} validate={() => '超出同步范围'} />));
    typePath('/storage/其他');
    await click('应用路径');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('超出同步范围');
    expect(ipc.prepareMobileDirectory).not.toHaveBeenCalled();
  });

  it('无存储权限时可选私有备份，取消不创建目录', async () => {
    await click('选择文件夹');
    await click('取消');
    expect(ipc.prepareMobileDirectory).not.toHaveBeenCalled();
    await click('选择文件夹');
    await click('选择此文件夹');
    expect(select).toHaveBeenCalledWith('/data/app/backups');
    expect(ipc.requestAllFilesAccess).not.toHaveBeenCalled();
  });

  it('授权返回后可浏览手机目录、返回上级，选择失败仍可重试', async () => {
    await click('选择文件夹');
    await click('授权手机存储');
    expect(ipc.requestAllFilesAccess).toHaveBeenCalledOnce();
    act(() => useMobileStore.getState().setPlatform({ ...platform, allFilesAccess: true }));
    await click('手机存储');
    expect(host.textContent).not.toContain('文件.md');
    await click('笔记');
    await click('上一级');
    await click('笔记');
    vi.mocked(ipc.prepareMobileDirectory).mockRejectedValueOnce('不可写');
    await click('选择此文件夹');
    expect(select).not.toHaveBeenCalled();
    await click('选择此文件夹');
    expect(select).toHaveBeenCalledWith('/storage/笔记');
    expect(useMobileStore.getState().overlays).toHaveLength(0);
  });
});
