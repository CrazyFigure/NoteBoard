// 注册与设置共用按键和稳定标识，平台修饰键由快捷键框架转换。
export const NAVIGATION_SHORTCUTS = [
  { id: 'previousTab', key: 'Ctrl+ArrowLeft', label: '切换到上一个标签页' },
  { id: 'nextTab', key: 'Ctrl+ArrowRight', label: '切换到下一个标签页' },
  { id: 'cursorBack', key: 'Ctrl+Alt+ArrowLeft', label: '回退到上一个光标位置' },
  { id: 'cursorForward', key: 'Ctrl+Alt+ArrowRight', label: '前进到下一个光标位置' },
] as const;
