// 外观页修改即时生效并串行自动保存，顶部预览同步反映当前外观。
import { useEffect, useRef, useState } from 'react';
import { Check, Clock3, Monitor, Moon, Palette as PaletteIcon, RotateCcw, Sun } from 'lucide-react';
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
import { Tooltip } from '../Tooltip';
import { PaperSettings } from './PaperSettings';
import { SettingsSelect, type SettingsSelectOption } from './SettingsSelect';
import './appearance.css';

const modes = [
  ['fixed', '固定主题', PaletteIcon],
  ['system', '跟随系统', Monitor],
  ['schedule', '定时切换', Clock3],
] as const;
/** 判断外观设置是否与默认值一致 */
function isDefaultAppearance(a: AppearanceSettings): boolean {
  const def = DEFAULT_SETTINGS.appearance;
  const paper = paperFor(a);
  const config = a.personalization ?? {};
  return (
    a.themeMode === def.themeMode &&
    paired(a, false).id === def.systemLightTheme &&
    paired(a, true).id === def.systemDarkTheme &&
    paper.kind === 'plain' &&
    !paper.image &&
    (config.accent ?? 'theme') === 'theme' &&
    (config.lightAt ?? '07:00') === '07:00' &&
    (config.darkAt ?? '19:00') === '19:00'
  );
}

/** 小型笔记预览，不挂载编辑器。更换或关闭时及时释放临时 URL。 */
function Preview({
  p,
  paper,
  accent,
}: {
  p: Palette;
  paper: Paper;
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
      void readImage(id)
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
  }, [id]);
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
  // 乐观更新当前界面并串行持久化，保证连续点击不丢失或闪回旧状态。
  const [optimistic, setOptimistic] = useState<AppearanceSettings>();
  const [busy, setBusy] = useState(false);
  const [pickingImage, setPickingImage] = useState(false);
  const [timeDraft, setTimeDraft] = useState<{ lightAt: string; darkAt: string }>();
  const [night, setNight] = useState<boolean>();
  const [systemColor, setSystemColor] = useState<string | null>();
  const latestRef = useRef<AppearanceSettings | undefined>(undefined);
  const pendingCountRef = useRef(0);
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  // 即使设置对象未变，系统亮暗切换时预览也要刷新。
  useSettingsStore((s) => s.resolvedTheme);
  const a = optimistic ?? saved;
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
  const lightAt = timeDraft?.lightAt ?? config.lightAt ?? '07:00';
  const darkAt = timeDraft?.darkAt ?? config.darkAt ?? '19:00';
  const invalidTime = mode === 'schedule' && (!lightAt || !darkAt || lightAt === darkAt);
  const isDefault = isDefaultAppearance(a) && !pickingImage && !timeDraft;

  const accentOptions: SettingsSelectOption<NonNullable<Personalization['accent']>>[] = [
    { value: 'theme', label: '跟随主题' },
    ...(!IS_WEB || override === 'system' ? [{ value: 'system' as const, label: '跟随系统' }] : []),
    ...(paper.kind === 'image' && paper.imageColor ? [{ value: 'image' as const, label: '跟随图片' }] : []),
  ];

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

  // 串行提交外观变更，失败时提示并回滚到已保存状态；单个任务失败不阻塞后续队列。
  function commit(next: AppearanceSettings, newImage?: { id: string; blob: Blob }): Promise<boolean> {
    latestRef.current = next;
    pendingCountRef.current += 1;
    setOptimistic(next);
    const task = async () => {
      const before = useSettingsStore.getState().settings.appearance;
      const blobMap = newImage ? new Map([[newImage.id, newImage.blob]]) : new Map<string, Blob>();
      try {
        await commitImages(before, next, blobMap, () => save(next));
        return true;
      } catch {
        showToast('无法保存外观，请检查本机存储空间或权限', 'error');
        return false;
      } finally {
        pendingCountRef.current -= 1;
        if (pendingCountRef.current === 0) {
          latestRef.current = undefined;
          setOptimistic(undefined);
        }
      }
    };
    const result = queueRef.current.then(task, task);
    queueRef.current = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  // 以最新目标状态为基准合并增量字段，避免快速连点覆盖前一次选择。
  function buildNext(settings: Partial<Personalization>, top: Partial<AppearanceSettings> = {}) {
    const base = latestRef.current ?? saved;
    const baseConfig = base.personalization ?? {};
    return {
      ...base,
      systemLightTheme: paired(base, false).id,
      systemDarkTheme: paired(base, true).id,
      ...top,
      personalization: { ...baseConfig, ...settings },
    };
  }

  function patch(settings: Partial<Personalization>, top: Partial<AppearanceSettings> = {}) {
    void commit(buildNext(settings, top));
  }

  function select(item: Palette) {
    const toDark = isDark(item);
    setNight(toDark);
    const key = toDark ? 'systemDarkTheme' : 'systemLightTheme';
    patch({}, automatic ? { [key]: item.id } : { themeMode: item.id });
  }

  // 定时切换时间非法时仅保留局部编辑值，避免把无效时间写入全局设置。
  function updateScheduleTime(nextLightAt: string, nextDarkAt: string) {
    if (!nextLightAt || !nextDarkAt || nextLightAt === nextDarkAt) {
      setTimeDraft({ lightAt: nextLightAt, darkAt: nextDarkAt });
      return;
    }
    setTimeDraft(undefined);
    patch({ lightAt: nextLightAt, darkAt: nextDarkAt });
  }

  function patchPaper(next: Paper, newImage?: { id: string; blob: Blob }) {
    const base = latestRef.current ?? saved;
    const currentAccent = base.personalization?.accent;
    const nextAccent =
      currentAccent === 'image' && (next.kind !== 'image' || !next.imageColor) ? 'theme' : currentAccent;
    if (!next.image && next.kind !== 'image') setPickingImage(false);
    return commit(buildNext({ paper: next, accent: nextAccent }), newImage);
  }

  // 尚无已选图片时仅展开选图面板，避免将空的图片模式写入设置。
  function handleSelectPaperKind(kind: Paper['kind']) {
    if (kind === 'image' && !paper.image) {
      setPickingImage(true);
      return;
    }
    setPickingImage(false);
    if (kind !== paper.kind) void patchPaper({ ...paper, kind });
  }

  async function handleImportImage(next: Paper, id: string, blob: Blob) {
    const ok = await patchPaper(next, { id, blob });
    if (ok) setPickingImage(false);
    return ok;
  }

  function handleResetDefault() {
    setPickingImage(false);
    setTimeDraft(undefined);
    setNight(undefined);
    void commit(DEFAULT_SETTINGS.appearance).then((ok) => {
      if (ok) showToast('已恢复默认外观', 'success');
    });
  }

  return (
    <section className="nb-ap" data-setting-id="theme">
      <fieldset disabled={busy}>
        <div className="nb-ap-row">
          <h3>主题配色方案</h3>
          <Tooltip content={isDefault ? '已是默认设置' : '恢复默认外观'}>
            {/* 禁用的按钮不响应指针事件，外包一层保证提示仍可显示 */}
            <span style={{ display: 'inline-flex' }}>
              <button
                type="button"
                className="nb-btn-secondary"
                disabled={isDefault || busy}
                onClick={handleResetDefault}
                style={{ padding: '4px 10px', fontSize: 12 }}
              >
                <RotateCcw size={13} />
                恢复默认
              </button>
            </span>
          </Tooltip>
        </div>
        <Preview p={p} accent={accent} paper={paper} />
        <div className="nb-ap-modes">
          {modes.map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              aria-pressed={mode === id}
              onClick={() => {
                setTimeDraft(undefined);
                setNight(undefined);
                patch({}, { themeMode: id === 'fixed' ? p.id : id });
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
              浅色{' '}
              <input
                type="time"
                value={lightAt}
                onChange={(e) => updateScheduleTime(e.target.value, darkAt)}
              />
            </label>
            <label>
              深色{' '}
              <input
                type="time"
                value={darkAt}
                onChange={(e) => updateScheduleTime(lightAt, e.target.value)}
              />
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
                  type="button"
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
              type="button"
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
          pickingImage={pickingImage}
          onSelectKind={handleSelectPaperKind}
          busy={setBusy}
          update={(next) => void patchPaper(next)}
          onImportImage={handleImportImage}
        />
        {(!IS_WEB || override === 'system' || (paper.kind === 'image' && paper.imageColor)) && (
          <div className="nb-ap-row">
            <h3>强调色</h3>
            <SettingsSelect
              ariaLabel="强调色来源"
              value={override ?? 'theme'}
              options={accentOptions}
              onChange={(value) => patch({ accent: value })}
            />
          </div>
        )}
        {override === 'system' && systemColor === null && (
          <small>设备未提供系统强调色，已使用主题颜色。</small>
        )}
      </fieldset>
    </section>
  );
}
