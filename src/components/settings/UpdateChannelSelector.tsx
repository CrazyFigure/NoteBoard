// 更新渠道选择：GitHub / 腾讯云 CNB
// 所选渠道用于下载，检测更新时优先所选渠道，不通时才尝试另一个并自动切换到可用渠道。

import type { UpdateChannel } from '../../core/ipc/types';
import { IS_WEB } from '../../core/platform';
import { RELEASE_CHANNELS, useUpdateChannel } from '../../core/releaseChannel';
import { useSettingsStore } from '../../stores/settingsStore';
import { Tooltip } from '../Tooltip';
import './about-panel.css';

export const UPDATE_CHANNEL_ORDER: UpdateChannel[] = ['github', 'cnb'];

// 网页版由部署者更新镜像，渠道只影响字体包与插件
const CHANNEL_HINT = IS_WEB ? '字体包与插件从所选渠道下载' : '优先检测所选渠道，不通时自动切换到可用渠道';

interface UpdateChannelSelectorProps {
  /** 任务在途时禁止换渠道，避免下载来源与进行中的任务不一致 */
  disabled?: boolean;
  /** 渠道保存完成后回调，更新中心据此重新检查 */
  onChanged?: (channel: UpdateChannel) => void;
  /** 行首文字：设置页为「更新渠道」，更新中心为「更新源」 */
  label?: string;
}

export function UpdateChannelSelector({ disabled = false, onChanged, label = '更新渠道' }: UpdateChannelSelectorProps = {}) {
  const channel = useUpdateChannel();
  const setSystem = useSettingsStore((state) => state.setSystem);

  const handleSelect = (id: UpdateChannel) => {
    if (disabled || channel === id) return;
    void setSystem({ updateChannel: id }).then(() => onChanged?.(id));
  };

  return (
    <div className="nb-about-row" data-setting-id="updateChannel">
      <span>{label}</span>
      <Tooltip content={CHANNEL_HINT} side="top" sideOffset={4}>
        <div className="nb-about-segmented" role="radiogroup" aria-label={label}>
          {UPDATE_CHANNEL_ORDER.map((id) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={channel === id}
              disabled={disabled}
              className={`nb-about-segment${channel === id ? ' is-active' : ''}`}
              onClick={() => handleSelect(id)}
            >
              {RELEASE_CHANNELS[id].label}
            </button>
          ))}
        </div>
      </Tooltip>
    </div>
  );
}
