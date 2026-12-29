import { HIDE_SHORTCUTS } from '../core/platform';
import { formatShortcut } from '../core/shortcuts';

/** 菜单统一传入 Windows 键名，手机不留空标签，桌面和平板按平台显示。 */
export function ShortcutBadge({ shortcut }: { shortcut?: string }) {
  if (!shortcut || HIDE_SHORTCUTS) return null;
  return <kbd className="nb-shortcut-kbd">{formatShortcut(shortcut)}</kbd>;
}
