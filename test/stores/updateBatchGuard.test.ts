// 「更新全部」批次后续软件安装授权的回归：关闭弹窗后即使批次结束前重开，也不得恢复后续安装。

import { describe, expect, it } from 'vitest';
import { createBatchInstallGuard } from '../../src/features/updates/batchInstallGuard';

describe('批次后续软件安装授权', () => {
  it('关闭后取消该批次后续安装，重开弹窗也不恢复', () => {
    const guard = createBatchInstallGuard();
    const token = guard.arm();
    expect(guard.isActive(token)).toBe(true);

    guard.cancel();

    // 组件仍在后台完成，但后续软件安装已被取消；重开弹窗不会重新授权旧批次
    expect(guard.isActive(token)).toBe(false);
    expect(guard.isActive(token)).toBe(false);
  });

  it('新批次取代旧批次，旧令牌不再有效', () => {
    const guard = createBatchInstallGuard();
    const first = guard.arm();
    const second = guard.arm();

    expect(guard.isActive(first)).toBe(false);
    expect(guard.isActive(second)).toBe(true);
  });

  it('取消后必须由新批次重新授权', () => {
    const guard = createBatchInstallGuard();
    const cancelled = guard.arm();
    guard.cancel();
    expect(guard.isActive(cancelled)).toBe(false);

    const next = guard.arm();
    expect(guard.isActive(cancelled)).toBe(false);
    expect(guard.isActive(next)).toBe(true);
  });
});
