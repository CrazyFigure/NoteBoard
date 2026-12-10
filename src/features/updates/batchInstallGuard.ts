// 「更新全部」批次的后续软件安装授权。
// 组件更新在后台继续完成，但任意关闭入口都会取消该批次后续的下载安装与重启；
// 即使批次结束前重新打开弹窗，被取消的批次也不会恢复。

export interface BatchInstallGuard {
  /** 开始一个新批次并返回其令牌；新批次会取代旧批次 */
  arm: () => number;
  /** 取消当前批次的后续软件安装（关闭弹窗时调用） */
  cancel: () => void;
  /** 指定批次的令牌是否仍被允许继续执行后续软件安装 */
  isActive: (token: number) => boolean;
}

/** 创建批次授权；令牌递增保证过期批次无法自行恢复。 */
export function createBatchInstallGuard(): BatchInstallGuard {
  let token = 0;
  let armed = false;
  return {
    arm: () => {
      token += 1;
      armed = true;
      return token;
    },
    cancel: () => {
      armed = false;
    },
    isActive: (candidate) => armed && candidate === token,
  };
}
