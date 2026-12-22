// 背景编辑与导入。请求头仅在当前面板内存中存在，不进入草稿。
import { useEffect, useRef, useState } from 'react';
import { Check, Image as ImageIcon, ImagePlus, Link2 } from 'lucide-react';
import type { Paper } from '../../core/ipc/types';
import { IS_WEB } from '../../core/platform';
import { ACCEPT, fetchPicture, prepareImage } from '../../core/theme/imageImport';
import { resourceId } from '../../core/theme/paper';
import { SettingsSelect, type SettingsSelectOption } from './SettingsSelect';

const kinds = [
  ['plain', '纯色'],
  ['lines', '横线'],
  ['grid', '方格'],
  ['dots', '点阵'],
  ['fiber', '纸纹'],
  ['image', '图片'],
] as const;

const STRENGTH_OPTIONS: readonly SettingsSelectOption<NonNullable<Paper['strength']>>[] = [
  { value: 'subtle', label: '清淡' },
  { value: 'normal', label: '适中' },
  { value: 'strong', label: '明显' },
];

const SCOPE_OPTIONS: readonly SettingsSelectOption<NonNullable<Paper['scope']>>[] = [
  { value: 'editor', label: '仅编辑区' },
  { value: 'workspace', label: '整个工作区' },
];

interface Props {
  paper: Paper;
  pickingImage: boolean;
  onSelectKind: (kind: Paper['kind']) => void;
  update: (next: Paper) => void;
  onImportImage: (next: Paper, id: string, blob: Blob) => Promise<boolean>;
  busy: (flag: boolean) => void;
}

export function PaperSettings({ paper: p, pickingImage, onSelectKind, update, onImportImage, busy }: Props) {
  const [remote, setRemote] = useState(false);
  const [url, setUrl] = useState('');
  const [headers, setHeaders] = useState('');
  const [error, setError] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => pending.current?.abort(), []);
  const patch = (delta: Partial<Paper>) => update({ ...p, ...delta });
  const activeKind = pickingImage ? 'image' : p.kind;
  const showImageBox = activeKind === 'image';
  const showPaperOptions = activeKind !== 'plain' && (activeKind !== 'image' || !!p.image);
  // 导入完成前冻结输入，避免异步结果覆盖后续选择。
  async function process(file?: Blob) {
    setError('');
    busy(true);
    const controller = new AbortController();
    pending.current = controller;
    const timer = window.setTimeout(() => controller.abort(), 30000);
    try {
      const input = file ?? (await fetchPicture(url, headers, controller.signal));
      if (controller.signal.aborted) throw new Error('图片请求超时');
      const { blob, imageColor } = await prepareImage(input);
      if (controller.signal.aborted) throw new Error('图片处理超时');
      const id = resourceId();
      const ok = await onImportImage({ ...p, kind: 'image', image: id, imageColor }, id, blob);
      if (ok) {
        setHeaders('');
        setUrl('');
        setRemote(false);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : typeof e === 'string' ? e : '图片处理失败');
    } finally {
      window.clearTimeout(timer);
      busy(false);
    }
  }
  return (
    <>
      <h3>背景样式</h3>
      <div className="nb-ap-kinds">
        {kinds.map(([kind, label]) => (
          <button
            key={kind}
            type="button"
            data-kind={kind}
            aria-pressed={kind === activeKind}
            onClick={() => {
              onSelectKind(kind);
              setError('');
              if (kind !== 'image') {
                setHeaders('');
                setUrl('');
                setRemote(false);
              }
            }}
          >
            {kind === 'image' && <ImageIcon aria-hidden size={16} />}
            {label}
            {kind === activeKind && <Check aria-hidden size={14} />}
          </button>
        ))}
      </div>
      {showImageBox && (
        <div className="nb-ap-box">
          <input
            type="file"
            hidden
            ref={picker}
            accept={ACCEPT}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void process(file);
            }}
          />
          <div className="nb-ap-group">
            <button type="button" className="nb-btn-secondary" onClick={() => picker.current?.click()}>
              <ImagePlus size={14} />
              本地图片
            </button>
            <button
              type="button"
              className="nb-btn-secondary"
              aria-expanded={remote}
              onClick={() => {
                setRemote(!remote);
                setError('');
                if (remote) setHeaders('');
              }}
            >
              <Link2 size={14} />
              网络链接
            </button>
            {p.image && (
              <button
                type="button"
                className="nb-ap-link"
                onClick={() => patch({ image: undefined, imageColor: undefined, kind: 'plain' })}
              >
                移除图片
              </button>
            )}
          </div>
          {remote && (
            <>
              <input
                type="url"
                placeholder="https://example.com/paper.webp"
                aria-label="图片链接"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
              <details>
                <summary>自定义请求头</summary>
                <textarea
                  aria-label="请求头"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={IS_WEB ? 'Accept: image/*' : 'Referer: https://example.com/'}
                  value={headers}
                  onChange={(e) => setHeaders(e.target.value)}
                />
                <small>
                  每行一个名称和值，仅用于本次请求。
                  {IS_WEB
                    ? '网页端受跨域限制，不能指定 Referer、Cookie 等请求头。'
                    : '跨站跳转会清除自定义请求头。'}
                </small>
              </details>
              <button type="button" className="nb-btn-secondary" disabled={!url.trim()} onClick={() => void process()}>
                导入图片
              </button>
            </>
          )}
          {error && <em role="alert">{error}</em>}
          <small>JPG、PNG、WebP、GIF、BMP、AVIF 等，最大 16 MB。动图仅取首帧，图片仅保存在本机。</small>
          {p.image && <small>图片居中铺满，深色模式下自动调暗。</small>}
        </div>
      )}
      {showPaperOptions && (
        <div className="nb-ap-row">
          {/* 避免用 label 包裹自定义下拉按钮，否则点击文字会先关后开导致闪烁 */}
          <div className="nb-ap-group">
            <span>背景浓度</span>
            <SettingsSelect
              ariaLabel="背景浓度"
              value={p.strength ?? 'normal'}
              options={STRENGTH_OPTIONS}
              onChange={(strength) => patch({ strength })}
            />
          </div>
          <div className="nb-ap-group">
            <span>应用范围</span>
            <SettingsSelect
              ariaLabel="应用范围"
              value={p.scope ?? 'editor'}
              options={SCOPE_OPTIONS}
              onChange={(scope) => patch({ scope })}
            />
          </div>
        </div>
      )}
    </>
  );
}
