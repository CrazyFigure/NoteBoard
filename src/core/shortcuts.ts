// NoteBoard 快捷键框架
// 注册表 + 作用域（编辑器聚焦 vs 全局）+ Ctrl+B 冲突解决
// 详见 docs/07-UI布局与交互规范.md §9

import { HIDE_SHORTCUTS, USES_COMMAND_KEY } from './platform';

type ShortcutScope = 'global' | 'editor' | 'explorer' | 'outline';

interface ShortcutEntry {
  /** 如 'Ctrl+S'、'Ctrl+K Ctrl+O'（chord） */
  key: string;
  action: () => void;
  scope: ShortcutScope;
  /** 描述（用于设置界面只读列表） */
  description: string;
  /** 是否阻止默认行为 */
  preventDefault?: boolean;
  /** 可关闭的导航键只在命中时独占事件，关闭后保留编辑器原始行为。 */
  exclusiveWhen?: (event: KeyboardEvent) => boolean;
}

const registry: ShortcutEntry[] = [];
let activeScope: ShortcutScope = 'global';
// 录制快捷键期间暂停应用内快捷键，避免录制 Ctrl+S 等组合时误触发保存
let suspended = false;

/** 暂停 / 恢复应用内快捷键分发（浏览器默认行为仍照常屏蔽） */
export function setShortcutsSuspended(value: boolean): void {
  suspended = value;
}

/** 设置当前快捷键作用域（编辑器聚焦时切换为 'editor'） */
export function setShortcutScope(scope: ShortcutScope): void {
  activeScope = scope;
}

/** 注册快捷键 */
export function registerShortcut(entry: ShortcutEntry): () => void {
  registry.push(entry);
  return () => {
    const idx = registry.indexOf(entry);
    if (idx >= 0) registry.splice(idx, 1);
  };
}

/** 将 KeyboardEvent 转换为快捷键字符串 */
function eventToKey(e: KeyboardEvent): string {
  const parts: string[] = [];
  // 注册表沿用 Ctrl 标记；Mac 的 Command 映射为主修饰键，Windows 保持原有行为。
  if (e.ctrlKey || USES_COMMAND_KEY && e.metaKey) parts.push('Ctrl');
  if (e.shiftKey) parts.push('Shift');
  if (e.altKey) parts.push('Alt');
  if (e.metaKey && !USES_COMMAND_KEY) parts.push('Meta');

  // 处理特定物理按键码（如 Slash/NumpadDivide，防止输入法等环境干扰导致 e.key 非预期）
  if (e.code === 'Slash' || e.code === 'NumpadDivide') {
    parts.push('/');
  } else if (USES_COMMAND_KEY && e.altKey && /^(Key[A-Z]|Digit[0-9])$/.test(e.code)) {
    // Mac 上 Option + 字母 / 数字会输入特殊字符（如 Option+F → ƒ），按物理键位取字母才能匹配注册表
    parts.push(e.code.slice(-1));
  } else {
    parts.push(e.key.length === 1 ? e.key.toUpperCase() : e.key);
  }
  return parts.join('+');
}

/**
 * 快捷键显示文本按平台转换：界面文案统一按 Windows 书写（Ctrl / Alt），
 * Mac 上主修饰键显示为 Cmd、Alt 显示为 Option；重做在 Mac 上为 Cmd + Shift + Z（Cmd + Y 不通用）。
 * 可传入整句文案（如 "按 Ctrl+S 保存"），只替换其中的按键名。
 */
export function formatShortcut(text: string, touchLabel?: string): string {
  // 手机仅隐藏界面提示，不改变用户输入和实际快捷键绑定。
  if (HIDE_SHORTCUTS) {
    if (touchLabel !== undefined) return touchLabel;
    return text
      .replace(/\s*[(（](?:Ctrl|Alt|Shift|Esc|Enter|Tab|⌘)(?=[ +）)])[^）)]*[)）]/g, '')
      .replace(/^(?:Ctrl|Alt|Shift|Esc|Enter|Tab|Delete|Backspace|F\d+)(?:\s*\+.*)?$/, '');
  }
  if (!USES_COMMAND_KEY) return text;
  return text
    .replace(/\bCtrl(\s*\+\s*)Y\b/g, 'Cmd$1Shift$1Z')
    .replace(/\bCtrl\b/g, 'Cmd')
    .replace(/\bAlt\b/g, 'Option');
}

/**
 * 替换文本快捷键的展示文案：Ctrl+H 与 Ctrl+R 均可打开替换。
 * Mac 上 Cmd+H 被系统「隐藏应用」占用，因此展示 Cmd+R。
 */
export const REPLACE_SHORTCUT = USES_COMMAND_KEY ? 'Ctrl+R' : 'Ctrl+H';

/** 判定是否为应屏蔽的浏览器默认系统/导航/刷新快捷键 */
export function shouldPreventBrowserDefault(e: KeyboardEvent): boolean {
  const key = e.key;
  const ctrlOrMeta = e.ctrlKey || e.metaKey;

  // 1. 刷新类: F5, Ctrl+R, Ctrl+Shift+R, Ctrl+F5
  if (key === 'F5' || (ctrlOrMeta && (key === 'r' || key === 'R'))) {
    return true;
  }

  // 2. 开发者工具与源码: F12, Ctrl+U, Ctrl+Shift+I/J/C
  if (
    key === 'F12' ||
    (ctrlOrMeta && (key === 'u' || key === 'U')) ||
    (ctrlOrMeta && e.shiftKey && ['I', 'i', 'J', 'j', 'C', 'c'].includes(key))
  ) {
    return true;
  }

  // 3. 浏览器查找与搜索: Ctrl+F, F3, Shift+F3, Ctrl+G, Ctrl+Shift+G
  if (
    key === 'F3' ||
    (ctrlOrMeta && (key === 'f' || key === 'F' || key === 'g' || key === 'G'))
  ) {
    return true;
  }

  // 4. 浏览器其他外壳功能: Ctrl+P(打印), Ctrl+H(历史), Ctrl+J(下载), Ctrl+D(收藏), Ctrl+T(新建标签), Ctrl+Shift+T, Ctrl+W(关闭网页), Ctrl+S(保存网页), Ctrl+O(打开本地网页)
  if (
    ctrlOrMeta &&
    ['p', 'P', 'h', 'H', 'j', 'J', 'd', 'D', 't', 'T', 'w', 'W', 's', 'S', 'o', 'O'].includes(key)
  ) {
    return true;
  }

  // 5. 辅助与光标浏览: F7
  if (key === 'F7') {
    return true;
  }

  // 6. 浏览器后退/前进导航: Alt+Left, Alt+Right
  // Mac 的后退是 Cmd+←，Option+←/→ 是系统标准的按词移动，这里拦下会让编辑器收不到按键
  if (!USES_COMMAND_KEY && !e.ctrlKey && e.altKey && (key === 'ArrowLeft' || key === 'ArrowRight')) {
    return true;
  }

  // 7. 非输入区域的 Backspace 键导致页面后退
  if (key === 'Backspace') {
    const target = e.target as HTMLElement | null;
    const isEditable =
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable ||
        Boolean(target.closest('.cm-editor')) ||
        Boolean(target.closest('.ProseMirror')));
    if (!isEditable) {
      return true;
    }
  }

  return false;
}

/** 初始化全局键盘监听 */
export function initShortcuts(): () => void {
  const isEditorUnderline = (e: KeyboardEvent) =>
    (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'u' && !e.altKey && !e.shiftKey &&
    e.target instanceof Element && e.target.closest('[data-md-inline-format]');
  const preventSource = (e: KeyboardEvent) => {
    if (isEditorUnderline(e)) e.preventDefault();
  };
  const handler = (e: KeyboardEvent) => {
    // ProseMirror 和 CodeMirror 会跳过已取消的事件，Ctrl+U 留到冒泡阶段兜底。
    if (shouldPreventBrowserDefault(e) && !isEditorUnderline(e)) {
      e.preventDefault();
    }
    if (suspended) return;

    const key = eventToKey(e);
    // 按作用域优先级查找：当前作用域 > global
    const entries = registry.filter(
      (entry) => entry.key === key && (entry.scope === activeScope || entry.scope === 'global'),
    );
    // 作用域优先：editor/explorer/outline > global
    const scoped = entries.find((entry) => entry.scope === activeScope);
    const global = entries.find((entry) => entry.scope === 'global');
    const match = scoped ?? global;
    if (match?.exclusiveWhen) {
      if (!match.exclusiveWhen(e)) return;
      e.stopImmediatePropagation();
    }
    if (match) {
      if (match.preventDefault !== false) e.preventDefault();
      match.action();
    }
  };

  window.addEventListener('keydown', handler, true);
  window.addEventListener('keydown', preventSource);
  return () => {
    window.removeEventListener('keydown', handler, true);
    window.removeEventListener('keydown', preventSource);
  };
}
