// 原生端使用应用私有数据目录，Web 只写当前浏览器，不上传到服务器。
import type { AppearanceSettings, Paper } from '../ipc/types';
import { IS_WEB } from '../platform';
import { readWallpaper, removeWallpaper, saveWallpaper } from '../ipc/commands';
import { validHex } from './palette';

export function resourceId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(
    '',
  );
}

function localImage(id: string, action: 'get' | 'put' | 'delete', blob?: Blob): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('nb.wallpapers', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('pictures');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('pictures', action === 'get' ? 'readonly' : 'readwrite');
      const store = tx.objectStore('pictures');
      const req = action === 'put' ? store.put(blob, id) : store[action](id);
      tx.oncomplete = () => {
        db.close();
        if (action === 'get' && !(req.result instanceof Blob)) reject(new Error('本机没有该图片'));
        else resolve(req.result);
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error);
      };
    };
  });
}

export function readImage(id: string) {
  return IS_WEB ? localImage(id, 'get') : readWallpaper(id);
}

function imageIds(a: AppearanceSettings) {
  const id = a.personalization?.paper?.image;
  return new Set(id && /^[a-f0-9]{32}$/.test(id) ? [id] : []);
}

/** 先写新图，配置保存成功后再清理被替换的资源。取消编辑不产生文件。 */
export async function commitImages(
  before: AppearanceSettings,
  after: AppearanceSettings,
  drafts: Map<string, Blob>,
  save: () => Promise<void>,
) {
  const old = imageIds(before);
  const next = imageIds(after);
  const written: string[] = [];
  const discard = async (id: string) => {
    try {
      if (IS_WEB) await localImage(id, 'delete');
      else await removeWallpaper(id);
    } catch (error) {
      console.warn('清理旧背景失败', error);
    }
  };
  try {
    for (const id of next) {
      const blob = drafts.get(id);
      if (!blob || old.has(id)) continue;
      if (IS_WEB) await localImage(id, 'put', blob);
      else await saveWallpaper(id, blob);
      written.push(id);
    }
    await save();
  } catch (error) {
    await Promise.all(written.map(discard));
    throw error;
  }
  await Promise.all([...old].filter((id) => !next.has(id)).map(discard));
}

export function paperFor(a: AppearanceSettings): Paper {
  return a.personalization?.paper ?? { kind: 'plain' };
}

export function accentFor(a: AppearanceSettings, system?: string | null) {
  const source = a.personalization?.accent;
  const paper = paperFor(a);
  const value =
    source === 'system'
      ? system
      : source === 'image' && paper.kind === 'image'
        ? paper.imageColor
        : undefined;
  return validHex(value) ? value : undefined;
}

export function displayedImage(paper: Paper) {
  return paper.kind === 'image' ? paper.image : undefined;
}

/** 静态多层背景只画一次。纸纹由固定的小纹理平铺，不在滚动中采样。 */
export function paperStyle(p: Paper, dark: boolean, url?: string) {
  const opacity = p.strength === 'subtle' ? 8 : p.strength === 'strong' ? 24 : 15;
  if (p.kind === 'image') {
    if (!url) return '';
    const dim = dark ? 'linear-gradient(#0006,#0006), ' : '';
    const tint = `color-mix(in srgb, var(--editor-bg) ${100 - opacity}%, transparent)`;
    return `linear-gradient(${tint},${tint}), ${dim}url("${url}") center / cover no-repeat var(--editor-bg)`;
  }
  const color = `color-mix(in srgb, var(--editor-text) ${opacity}%, transparent)`;
  const line = `transparent calc(100% - 1px), ${color} 0`;
  const tile = `0 0 / 24px 24px`;
  const horizontal = `linear-gradient(${line}) ${tile}`;
  switch (p.kind) {
    case 'lines':
      return horizontal;
    case 'grid':
      return `${horizontal}, linear-gradient(90deg, ${line}) ${tile}`;
    case 'dots':
      return `radial-gradient(circle, ${color} 1px, transparent 1.4px) ${tile}`;
    case 'fiber':
      if (!fiberTile()) return '';
      return `linear-gradient(color-mix(in srgb,var(--editor-bg) ${100 - opacity}%, transparent),color-mix(in srgb,var(--editor-bg) ${100 - opacity}%, transparent)), url("${fiber}") repeat`;
    default:
      return '';
  }
}

// 延迟生成一次 128 像素的灰度纤维；透明区域直接露出底色。
let fiber = '';
function fiberTile() {
  if (fiber) return fiber;
  const tile = document.createElement('canvas');
  tile.width = tile.height = 128;
  const ctx = tile.getContext('2d');
  if (!ctx) return '';
  for (let i = 0; i < 9000; i++) {
    ctx.fillStyle = i % 2 ? '#ffffff55' : '#00000055';
    ctx.fillRect(Math.random() * 128, Math.random() * 128, 1 + Math.random() * 3, 1);
  }
  fiber = tile.toDataURL();
  return fiber;
}

// 多个保活标签共用一个 URL。旧异步请求完成时不可覆盖更新后的选择。
let currentId: string | undefined;
let currentUrl: string | undefined;
let generation = 0;

/** 当前背景与设置预览共用浏览器解码缓存。借用方不能释放此 URL。 */
export function currentImageUrl(id: string) {
  return id === currentId ? currentUrl : undefined;
}
export function applyPaper(p: Paper, dark: boolean) {
  const root = document.documentElement;
  const id = displayedImage(p);
  const ticket = ++generation;
  if (currentId !== id) {
    if (currentUrl) URL.revokeObjectURL(currentUrl);
    currentId = id;
    currentUrl = undefined;
  }
  const paint = () => {
    const style = paperStyle(p, dark, currentUrl);
    if (style) {
      root.dataset.paper = p.scope === 'workspace' ? 'workspace' : 'editor';
      root.style.setProperty('--nb-paper', style);
    } else {
      delete root.dataset.paper;
      root.style.removeProperty('--nb-paper');
    }
  };
  paint();
  if (id && !currentUrl) {
    void readImage(id)
      .then((blob) => {
        if (ticket !== generation) return;
        currentUrl = URL.createObjectURL(blob);
        paint();
      })
      .catch(() => {
        /* 跨设备缺图时保留主题底色 */
      });
  }
}
