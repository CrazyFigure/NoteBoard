// NoteBoard 顶部标题栏快捷主题切换菜单组件
// 复用外观页的配色列表和明暗配对，避免新增主题后两处菜单不一致。

import { useState, useRef, useEffect } from 'react';
import { Palette, Check, Sparkles } from 'lucide-react';
import { Tooltip } from '../Tooltip';
import { on, off } from '../../core/emitter';
import { useLayoutStore } from '../../stores/layoutStore';
import { useSettingsStore } from '../../stores/settingsStore';
import type { ThemeMode } from '../../core/ipc/types';
import { paired, PRESETS } from '../../core/theme/palette';

export function ThemeMenu() {
  const [isOpen, setIsOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  const { settings, setThemeMode } = useSettingsStore();
  const currentMode = settings.appearance.themeMode;

  const a = settings.appearance;
  const split = isOpen ? `linear-gradient(135deg, ${paired(a, false).bg} 50%, ${paired(a, true).bg} 50%)` : '';
  const options = isOpen
    ? [
        { id: 'system' as const, name: '跟随系统', bg: split, accent: '#8877ee' },
        { id: 'schedule' as const, name: '定时切换', bg: split, accent: '#c98643' },
        ...PRESETS,
      ]
    : [];

  // 点击外部、收到全局标题栏关闭事件或按 Esc 键自动关闭浮层
  useEffect(() => {
    if (!isOpen) return;
    // 增加全局活跃菜单计数，通知标题栏拖拽空白区临时解除 drag-region
    useLayoutStore.getState().incrementActiveMenu();

    const handlePointerDown = (e: MouseEvent) => {
      if (
        menuRef.current &&
        !menuRef.current.contains(e.target as Node) &&
        buttonRef.current &&
        !buttonRef.current.contains(e.target as Node)
      ) {
        setIsOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };

    // 收到标题栏通知时主动关闭主题菜单
    const handleCloseEvent = () => {
      setIsOpen(false);
    };

    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    on('close-titlebar-menus', handleCloseEvent);

    return () => {
      // 菜单关闭后减少全局活跃菜单计数
      useLayoutStore.getState().decrementActiveMenu();
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
      off('close-titlebar-menus', handleCloseEvent);
    };
  }, [isOpen]);

  // 选择主题并关闭菜单
  const handleSelectTheme = (mode: ThemeMode) => {
    setThemeMode(mode);
    setIsOpen(false);
  };

  return (
    <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
      {/* 顶部主题快捷按钮 */}
      <Tooltip content="快捷切换主题" disabled={isOpen} side="bottom" sideOffset={6}>
        <button
          ref={buttonRef}
          type="button"
          onClick={() => setIsOpen((prev) => !prev)}
          style={{
            width: 36,
            height: 36,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            border: 'none',
            background: isOpen ? 'var(--toolbar-hover)' : 'transparent',
            color: isOpen ? 'var(--accent-strong)' : 'var(--editor-text-secondary)',
            cursor: 'pointer',
            flexShrink: 0,
            transition: 'all var(--transition-fast)',
          }}
          onMouseEnter={(e) => {
            if (!isOpen) {
              e.currentTarget.style.background = 'var(--toolbar-hover)';
              e.currentTarget.style.color = 'var(--editor-text)';
              e.currentTarget.style.transform = 'scale(1.05)';
            }
          }}
          onMouseLeave={(e) => {
            if (!isOpen) {
              e.currentTarget.style.background = 'transparent';
              e.currentTarget.style.color = 'var(--editor-text-secondary)';
              e.currentTarget.style.transform = 'scale(1)';
            }
          }}
          onMouseDown={(e) => {
            e.currentTarget.style.background = 'var(--toolbar-active)';
            e.currentTarget.style.transform = 'scale(0.92)';
          }}
          onMouseUp={(e) => {
            e.currentTarget.style.background = 'var(--toolbar-hover)';
            e.currentTarget.style.transform = 'scale(1.05)';
          }}
          aria-label="快捷切换主题"
        >
          <Palette size={15} />
        </button>
      </Tooltip>

      {/* 快捷主题选择浮层 */}
      {isOpen && (
        <div
          ref={menuRef}
          style={{
            position: 'absolute',
            top: 38,
            right: 0,
            width: 190,
            maxHeight: 'calc(100vh - 72px)',
            overflowY: 'auto',
            background: 'var(--editor-surface)',
            border: '1px solid var(--editor-border)',
            borderRadius: 'var(--radius-md)',
            boxShadow: 'var(--shadow-lg)',
            padding: '6px',
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
            zIndex: 1000,
            color: 'var(--editor-text)',
            fontSize: 'var(--ui-font-size, 13px)',
            fontFamily: 'var(--ui-font-family, inherit)',
            animation: 'fadeIn 0.15s ease',
          }}
        >
          {/* 浮层小标题 */}
          <div
            style={{
              padding: '6px 8px 4px',
              fontSize: 11,
              fontWeight: 600,
              color: 'var(--editor-text-muted)',
              borderBottom: '1px solid var(--editor-border)',
              marginBottom: 4,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <span>快捷选择主题</span>
            <Sparkles size={12} color="var(--accent-strong)" />
          </div>

          {/* 主题列表选项 */}
          {options.map((opt) => {
            const isSelected = currentMode === opt.id;

            return (
              <button
                className="nb-theme-shortcut"
                key={opt.id}
                type="button"
                onClick={() => handleSelectTheme(opt.id)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '7px 8px',
                  borderRadius: 'var(--radius-sm)',
                  border: 'none',
                  background: isSelected ? 'var(--editor-selection)' : 'transparent',
                  color: isSelected ? 'var(--accent-strong)' : 'var(--editor-text)',
                  cursor: 'pointer',
                  fontSize: 13,
                  textAlign: 'left',
                  transition: 'background var(--transition-fast), color var(--transition-fast)',
                }}
                onMouseEnter={(e) => {
                  if (!isSelected) {
                    e.currentTarget.style.background = 'var(--toolbar-hover)';
                  }
                }}
                onMouseLeave={(e) => {
                  if (!isSelected) {
                    e.currentTarget.style.background = 'transparent';
                  }
                }}
              >
                {/* 左侧：色块预览 + 主题名称 */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {/* 主题预览色块圆点 */}
                  <div
                    style={{
                      width: 14,
                      height: 14,
                      borderRadius: '50%',
                      background: opt.bg,
                      border: '1px solid var(--editor-border)',
                      boxShadow: `0 0 0 1.5px ${opt.accent}40`,
                      flexShrink: 0,
                    }}
                  />
                  <span style={{ overflowWrap: 'anywhere', fontWeight: isSelected ? 600 : 400 }}>{opt.name}</span>
                </div>

                {/* 右侧：选中指示 */}
                {isSelected && <Check size={14} strokeWidth={2.5} color="var(--accent-strong)" />}
              </button>
            );
          })}
          <button type="button" className="nb-btn-secondary nb-theme-shortcut" onClick={() => {
            setIsOpen(false);
            useLayoutStore.setState({ settingsTarget: 'appearance', settingsModalVisible: true });
          }}>管理外观</button>
        </div>
      )}
    </div>
  );
}
