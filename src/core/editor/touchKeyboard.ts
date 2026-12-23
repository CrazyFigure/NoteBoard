// 正文和输入框使用同一长按阈值，避免长按选词触发单击输入。
export const HOLD_MS = 350;
// 单击立即定位光标，等第二次点按的窗口结束后才唤起软键盘。
export const DOUBLE_TAP_MS = 250;
export const DOUBLE_TAP_RADIUS = 32;
// 正文与菜单统一按 CSS 像素区分指尖抖动和滚动手势。
export const TOUCH_SLOP = 10;

// 文本类 input（按钮、复选框等聚焦不会弹出键盘，无需拦截）
const TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'email', 'number', 'password', 'tel', 'url']);

/** 是否会弹出软键盘的可编辑元素 */
export function isKeyboardTarget(element: HTMLElement): boolean {
  if (element.isContentEditable) return true;
  if (element instanceof HTMLTextAreaElement) return !element.readOnly;
  if (element instanceof HTMLInputElement) {
    return !element.readOnly && TEXT_INPUT_TYPES.has(element.type);
  }
  return false;
}

interface TouchKeyboard {
  show?: () => void;
  hide?: () => void;
  boundingRect?: DOMRect;
}

/** 键盘已打开时保留当前输入状态，Android 宿主会独立上报输入法可见性。 */
export function keyboardVisible(keyboard = touchKeyboard()) {
  return document.documentElement.hasAttribute('data-nb-ime') || (keyboard?.boundingRect?.height ?? 0) > 0;
}

// 格式命令可能在菜单卸载后的动画帧才重新聚焦正文。按编辑器保存恢复动作，
// 连续换色、加粗等操作共用首次点按前的状态，直到用户主动返回正文。
const menuKeyboard = new WeakMap<HTMLElement, () => void>();

export function releaseMenuKeyboard(root: HTMLElement) {
  const restore = menuKeyboard.get(root);
  if (!restore) return;
  menuKeyboard.delete(root);
  root.removeEventListener('pointerdown', resumeEditing, true);
  root.removeEventListener('blur', resumeEditing);
  restore();
}

function resumeEditing(event: Event) {
  const root = event.currentTarget as HTMLElement;
  if (event.type === 'blur' || isEditingTap(root, event.target)) releaseMenuKeyboard(root);
}

/** 软键盘接口只在部分安全上下文中可用。 */
export function touchKeyboard() {
  return (navigator as Navigator & { virtualKeyboard?: TouchKeyboard }).virtualKeyboard;
}

/** 正文内嵌的按钮、只读节点和独立输入控件不代表用户要编辑外层正文。 */
export function isEditingTap(root: HTMLElement, target: EventTarget | null) {
  if (!(target instanceof Element) || !root.contains(target)) return false;
  if (target === root) return true;
  const control = target.closest('button, input, textarea, select, [role="button"], [contenteditable]');
  return !control || control === root || !root.contains(control);
}

/** 保留焦点和选区，仅阻止合成点击、异步格式命令再次拉起已关闭的键盘。 */
export function protectMenuKeyboard(root: HTMLElement) {
  if (menuKeyboard.has(root)) return false;
  // 长按已请求收起键盘，宿主的可见状态可能尚未更新。
  const longPress = root.getAttribute('inputmode') === 'none' && root.getAttribute('virtualkeyboardpolicy') === 'manual';
  if (!longPress && keyboardVisible()) return false;
  // 普通输入框不支持手动唤起策略，须保留原有的 numeric、search 等输入模式。
  const formField = root instanceof HTMLInputElement || root instanceof HTMLTextAreaElement;
  const manual = !formField && 'virtualKeyboardPolicy' in root;
  const attr = manual ? 'virtualkeyboardpolicy' : 'inputmode';
  const original = root.getAttribute(attr);
  root.setAttribute(attr, manual ? 'manual' : 'none');
  menuKeyboard.set(root, () => {
    if (original === null) root.removeAttribute(attr);
    else root.setAttribute(attr, original);
  });
  root.addEventListener('pointerdown', resumeEditing, true);
  // 搜索等普通表单失焦后可能由快捷键重新打开，不能把临时属性带到下一次输入。
  if (formField) root.addEventListener('blur', resumeEditing);
  return true;
}

/** 单击等待期或长按结束时，后续菜单应恢复手势开始前的属性。 */
export function finishKeyboardGesture(root: HTMLElement, restore: () => void) {
  if (menuKeyboard.has(root)) menuKeyboard.set(root, restore);
  else restore();
}

/** 点按非输入区域时立即接管尚未结束的单击等待，避免延迟唤起。 */
export function isKeyboardProtected(root: HTMLElement) {
  return menuKeyboard.has(root);
}
