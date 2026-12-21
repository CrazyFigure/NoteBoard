// 外观页只修改临时副本，保存时才切换全局样式及同步其它窗口。
import { useEffect, useRef, useState } from 'react';
import { Check, Clock3, Monitor, Moon, Palette as PaletteIcon, Sun } from 'lucide-react';
import type { AppearanceSettings, Palette, Paper, Personalization } from '../../core/ipc/types';
import { IS_WEB } from '../../core/platform';
import { systemAccent } from '../../core/ipc/commands';
import { activePalette, isDark, paired, PRESETS, readable } from '../../core/theme/palette';
import {
  commitImages,
  currentImageUrl,
  displayedImage,
  paperFor,
  paperStyle,
  readImage,
  accentFor,
} from '../../core/theme/paper';
import { DEFAULT_SETTINGS, useSettingsStore } from '../../stores/settingsStore';
import { showToast } from '../../stores/toastStore';
import { PaperSettings } from './PaperSettings';
import './appearance.css';

const modes = [
  ['fixed', '固定主题', PaletteIcon],
  ['system', '跟随系统', Monitor],
  ['schedule', '定时切换', Clock3],
] as const;
/** 小型笔记预览，不挂载编辑器。更换或关闭时及时释放临时 URL。 */
function Preview({
  p,
  paper,
  drafts,
  accent,
}: {
  p: Palette;
  paper: Paper;
  drafts: Map<string, Blob>;
  accent: string;
}) {
  const [image, setImage] = useState<string>();
  const [missing, setMissing] = useState(false);
  const id = displayedImage(paper);
  useEffect(() => {
    let disposed = false;
    let url: string | undefined;
    setImage(undefined);
    setMissing(false);
    const shared = id && currentImageUrl(id);
    if (shared) {
      setImage(shared);
      return;
    }
    if (id)
      void Promise.resolve(drafts.get(id) ?? readImage(id))
        .then((blob) => {
          if (!disposed) {
            url = URL.createObjectURL(blob);
            setImage(url);
          }
        })
        .catch(() => {
          if (!disposed) setMissing(true);
        });
    return () => {
      disposed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, drafts]);
  const ink = readable(accent, p.bg);
  const style = paperStyle(paper, isDark(p), image);
  return (
    <div
      className="nb-ap-preview"
      style={
        {
          '--editor-bg': p.bg,
          '--editor-text': p.text,
          color: p.text,
          // 纹理本身透明，切换时用同一条背景声明绘制底色，避免简写重置背景色。
          background: !style ? p.bg : paper.kind === 'image' ? style : `${style} ${p.bg}`,
        } as React.CSSProperties
      }
    >
      <div
        style={
          paper.scope === 'workspace' ? {} : { background: p.sidebar, color: readable(p.text, p.sidebar) }
        }
      >
        <span>我的笔记</span>
        <b
          style={{
            color: readable(accent, paper.scope === 'workspace' ? p.bg : p.sidebar),
            background: accent + '22',
          }}
        >
          随手记
        </b>
        <span>读书摘录</span>
      </div>
      <article>
        <strong>写给明天的信</strong>
        <p>给今天留一点空白，记下沿途的风景。</p>
        <span style={{ color: ink, borderLeft: '3px solid ' + accent }}>
          {' '}
          {missing ? '本机缺少图片，请重新选择' : p.name}
        </span>
      </article>
    </div>
  );
}

export function AppearancePanel() {
  const saved = useSettingsStore((s) => s.settings.appearance);
  const save = useSettingsStore((s) => s.setAppearance);
  // 独立预览不临时改写全局样式，退出设置时自动丢弃未保存的草稿。
  const [draft, setDraft] = useState<AppearanceSettings>();
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [night, setNight] = useState<boolean>();
  const [systemColor, setSystemColor] = useState<string | null>();
  const drafts = useRef(new Map<string, Blob>()).current;
  // 即使设置对象未变，系统亮暗切换时预览也要刷新。
  useSettingsStore((s) => s.resolvedTheme);
  const a = draft ?? saved;
  const config = a.personalization ?? {};
  const mode = a.themeMode === 'system' || a.themeMode === 'schedule' ? a.themeMode : 'fixed';
  const matches =
    typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches;
  const automatic = mode !== 'fixed';
  const current = activePalette(a, matches);
  const dark = automatic ? (night ?? isDark(current)) : isDark(current);
  const p = automatic ? paired(a, dark) : current;
  const paper = paperFor(a);
  const override = config.accent;
  const accent = accentFor(a, systemColor) ?? p.accent;
  const lightAt = config.lightAt ?? '07:00';
  const darkAt = config.darkAt ?? '19:00';
  const invalidTime = mode === 'schedule' && (!lightAt || !darkAt || lightAt === darkAt);
  const missingImage = paper.kind === 'image' && !paper.image;

  useEffect(() => {
    let live = true;
    if (override === 'system')
      void systemAccent()
        .catch(() => null)
        .then((color) => {
          if (live) setSystemColor(color);
        });
    return () => {
      live = false;
    };
  }, [override]);

  // 取消直接回到已保存的外观，换图后无需保留前一张临时图片。
  function change(next: AppearanceSettings) {
    for (const id of drafts.keys()) if (id !== paperFor(next).image) drafts.delete(id);
    setDraft(next);
  }
  function patch(settings: Partial<Personalization>, top: Partial<AppearanceSettings> = {}) {
    change({
      ...a,
      systemLightTheme: paired(a, false).id,
      systemDarkTheme: paired(a, true).id,
      ...top,
      personalization: { ...config, ...settings },
    });
  }
  function select(item: Palette) {
    const toDark = isDark(item);
    setNight(toDark);
    const key = toDark ? 'systemDarkTheme' : 'systemLightTheme';
    patch({}, automatic ? { [key]: item.id } : { themeMode: item.id });
  }
  function reset() {
    setDraft(undefined);

    drafts.clear();

    setNight(undefined);
  }
  async function apply() {
    setSaving(true);
    try {
      await commitImages(saved, a, drafts, () => save(a));
      reset();
      showToast('外观已保存', 'success');
    } catch {
      showToast('无法保存外观，请检查本机存储空间或权限', 'error');
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="nb-ap" data-setting-id="theme">
      <fieldset disabled={busy || saving}>
        <div className="nb-ap-row">
          <h3>主题配色方案</h3>
          <button
            className="nb-ap-link"
            onClick={() => {
              change(DEFAULT_SETTINGS.appearance);
              setNight(undefined);
            }}
          >
            恢复默认
          </button>
        </div>
        <Preview p={p} accent={accent} paper={paper} drafts={drafts} />
        <div className="nb-ap-modes">
          {modes.map(([id, label, Icon]) => (
            <button
              key={id}
              aria-pressed={mode === id}
              onClick={() => {
                patch({}, { themeMode: id === 'fixed' ? p.id : id });
                setNight(undefined);
              }}
            >
              <Icon size={14} />
              {label}
            </button>
          ))}
        </div>
        {mode === 'schedule' && (
          <div className="nb-ap-row">
            <label>
              浅色 <input type="time" value={lightAt} onChange={(e) => patch({ lightAt: e.target.value })} />
            </label>
            <label>
              深色 <input type="time" value={darkAt} onChange={(e) => patch({ darkAt: e.target.value })} />
            </label>
            {invalidTime && <em>请选择两个不同的时间</em>}
          </div>
        )}
        {automatic && (
          <div className="nb-ap-pair">
            {[false, true].map((d) => {
              const Icon = d ? Moon : Sun;
              return (
                <button
                  key={String(d)}
                  aria-pressed={dark === d}
                  onClick={() => {
                    setNight(d);
                  }}
                >
                  <Icon size={15} />
                  {d ? '深色' : '浅色'} · {paired(a, d).name}
                </button>
              );
            })}
          </div>
        )}
        <div className="nb-ap-grid">
          {PRESETS.filter((item) => !automatic || isDark(item) === dark).map((item) => (
            <button
              key={item.id}
              className="nb-ap-card"
              aria-pressed={item.id === p.id}
              style={{ background: item.bg, color: item.text }}
              onClick={() => select(item)}
            >
              {/* 用同一行字样对照正文和强调色，名称沿用正文色。 */}
              <span aria-hidden className="nb-ap-sample">
                A<span style={{ color: item.accent }}>a</span>
              </span>
              {item.name}
              {item.id === p.id && <Check aria-hidden size={14} />}
            </button>
          ))}
        </div>
        <PaperSettings
          paper={paper}
          drafts={drafts}
          busy={setBusy}
          update={(next) =>
            patch({
              paper: next,
              accent:
                override === 'image' && (next.kind !== 'image' || !next.imageColor) ? 'theme' : override,
            })
          }
        />
        {(!IS_WEB || override === 'system' || (paper.kind === 'image' && paper.imageColor)) && (
          <div className="nb-ap-row">
            <h3>强调色</h3>
            <select
              aria-label="强调色来源"
              value={override ?? 'theme'}
              onChange={(e) => patch({ accent: e.target.value as Personalization['accent'] })}
            >
              <option value="theme">跟随主题</option>
              {(!IS_WEB || override === 'system') && <option value="system">跟随系统</option>}
              {paper.kind === 'image' && paper.imageColor && <option value="image">跟随图片</option>}
            </select>
          </div>
        )}
        {override === 'system' && systemColor === null && (
          <small>设备未提供系统强调色，已使用主题颜色。</small>
        )}
      </fieldset>
      {(draft || busy) && (
        <div className="nb-ap-actions">
          {missingImage && !busy && <em>请选择背景图片</em>}
          <button className="nb-btn-secondary" disabled={saving || busy} onClick={reset}>
            取消
          </button>
          <button
            className="nb-btn-primary"
            disabled={busy || saving || invalidTime || missingImage}
            onClick={() => void apply()}
          >
            {busy ? '正在处理' : saving ? '保存中' : '保存外观'}
          </button>
        </div>
      )}
    </section>
  );
}
