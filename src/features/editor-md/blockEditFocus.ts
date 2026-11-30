// 新建块级节点（公式块、图表块）后的一次性编辑态聚焦标记。
// 仅保存轻量时间戳，不引入 DOM / React / store 依赖，供输入规则与节点视图解耦通信。

/** 自动进入编辑态的有效时间窗（毫秒） */
const EDIT_FOCUS_WINDOW_MS = 1000;

export type AutoFocusBlockType = 'mathBlock' | 'mermaidBlock' | 'infographicBlock';

const pendingFocusTimestamps = new Map<AutoFocusBlockType, number>();

/** 标记下一次挂载的指定类型块应直接进入编辑态并聚焦源码输入框 */
export function requestBlockEditFocus(type: AutoFocusBlockType): void {
  pendingFocusTimestamps.set(type, Date.now());
}

/** 消费对应类型的一次性编辑态聚焦请求；仅在时间窗内返回 true */
export function consumeBlockEditFocus(type: AutoFocusBlockType): boolean {
  const requestedAt = pendingFocusTimestamps.get(type);
  if (requestedAt === undefined) return false;
  pendingFocusTimestamps.delete(type);
  return Date.now() - requestedAt <= EDIT_FOCUS_WINDOW_MS;
}
