// PDF 移动端工具栏与收起的缩放菜单：窄屏保持单行胶囊布局，桌面端保留完整平铺控件。
import { el, icon, button, iconButton, tip } from '../shared/view.mjs';

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** fixed 弹层在存在 transform 的祖先中可能偏移；按实测位置二次校正。 */
function place(node, left, top) {
  node.style.left = `${left}px`;
  node.style.top = `${top}px`;
  const rect = node.getBoundingClientRect();
  if (Math.abs(rect.left - left) > 0.5 || Math.abs(rect.top - top) > 0.5) {
    node.style.left = `${2 * left - rect.left}px`;
    node.style.top = `${2 * top - rect.top}px`;
  }
}

export const pdfToolbarCss = `
  .np-pdf-zoom-trigger{display:none}
  .np-pdf-zoom-pop{position:fixed;z-index:1001;width:216px;padding:8px;border:1px solid var(--editor-border);border-radius:12px;background:var(--editor-bg);box-shadow:var(--shadow-lg,0 10px 30px rgba(0,0,0,.18));animation:np-pdf-pop-in .12s ease-out}
  .np-pdf-zoom-step{display:flex;align-items:center;gap:2px;padding:2px;border-radius:9px;background:var(--editor-surface);border:1px solid var(--editor-border)}
  .np-pdf-zoom-step button{width:34px;min-width:34px;height:34px;padding:0;border:0;border-radius:7px;background:transparent;color:var(--editor-text)}
  .np-pdf-zoom-step button:hover:not(:disabled){background:var(--toolbar-hover)}
  .np-pdf-zoom-step button:active:not(:disabled){background:var(--toolbar-active);transform:scale(.94)}
  .np-pdf-zoom-step .np-pdf-zoom-input{flex:1;min-width:0;width:auto;height:34px;padding:0 4px;border:0;border-radius:6px;background:transparent;text-align:center;font-size:14px;font-weight:500;font-variant-numeric:tabular-nums}
  .np-pdf-zoom-step .np-pdf-zoom-input:focus{outline:none;background:var(--editor-bg);box-shadow:0 0 0 1.5px var(--editor-accent)}
  .np-pdf-zoom-presets{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:8px}
  .np-pdf-zoom-presets button{height:36px;min-width:0;padding:0 8px;border-radius:8px;font-size:12.5px;gap:5px}
  .np-pdf-zoom-presets button:active:not(:disabled){transform:scale(.96)}
  @keyframes np-pdf-pop-in{from{opacity:0;transform:translateY(-4px) scale(.98)}}
  :host([data-mobile-shell]) .np-toolbar .np-name,:host([data-mobile-shell]) .np-toolbar .np-pdf-zoom-sep{display:none}
  :host([data-mobile-shell]) .np-toolbar .np-pdf-pager{margin-right:auto}
  @media(max-height:500px){:host([data-mobile-shell]) .np-toolbar{min-height:40px;padding:4px 10px}}
  @media(max-width:760px){
    .np-toolbar{flex-wrap:nowrap;min-height:44px;padding:5px 10px;gap:4px;background:var(--editor-bg)}
    .np-toolbar .np-name,.np-toolbar .np-sep,.np-toolbar .np-pdf-desktop{display:none}
    .np-toolbar .np-pdf-pager{margin-right:auto;display:inline-flex;align-items:center;height:34px;padding:0 2px;gap:0;border-radius:9px;background:var(--editor-surface);border:1px solid color-mix(in srgb,var(--editor-border) 85%,transparent)}
    .np-toolbar .np-pdf-pager button{width:28px;min-width:28px;height:30px;padding:0;border:0;border-radius:7px;background:transparent;color:var(--editor-text-secondary,var(--editor-text))}
    .np-toolbar .np-pdf-pager button:hover:not(:disabled){background:var(--toolbar-hover);color:var(--editor-text)}
    .np-toolbar .np-pdf-pager button:active:not(:disabled){background:var(--toolbar-active);transform:scale(.92)}
    .np-toolbar .np-pdf-pager .np-field{width:var(--np-pdf-page-w,2.6ch);min-width:24px;max-width:52px;height:26px;padding:0 2px;border:0;border-radius:5px;background:transparent;font-size:13px;font-weight:600;text-align:center}
    .np-toolbar .np-pdf-pager .np-field:focus{background:var(--editor-bg);box-shadow:0 0 0 1.5px var(--editor-accent)}
    .np-toolbar .np-pdf-pager .np-muted{margin:0 3px 0 1px!important;font-size:12px;white-space:nowrap}
    .np-toolbar .np-pdf-zoom-trigger{display:inline-flex;align-items:center;justify-content:center;gap:3px;height:34px;min-width:0;padding:0 8px 0 10px;border-radius:9px;background:var(--editor-surface);border:1px solid color-mix(in srgb,var(--editor-border) 85%,transparent);font-size:13px;font-weight:500;font-variant-numeric:tabular-nums;color:var(--editor-text)}
    .np-toolbar .np-pdf-zoom-trigger:hover{background:var(--toolbar-hover)}
    .np-toolbar .np-pdf-zoom-trigger:active{background:var(--toolbar-active);transform:scale(.96)}
    .np-toolbar .np-pdf-zoom-trigger[aria-expanded=true]{border-color:var(--editor-accent);color:var(--editor-accent);background:color-mix(in srgb,var(--editor-accent) 10%,var(--editor-bg))}
    .np-toolbar .np-pdf-zoom-trigger svg{color:var(--editor-text-muted);transition:transform .15s}
    .np-toolbar .np-pdf-zoom-trigger[aria-expanded=true] svg{color:inherit;transform:rotate(180deg)}
    .np-toolbar button.np-pdf-side-toggle,.np-toolbar button.np-reading{width:34px;min-width:34px;height:34px;padding:0;border-color:transparent;background:transparent;border-radius:9px}
    .np-toolbar button.np-pdf-side-toggle:hover,.np-toolbar button.np-reading:hover{background:var(--toolbar-hover)}
    .np-toolbar button.np-pdf-side-toggle:active,.np-toolbar button.np-reading:active{background:var(--toolbar-active);transform:scale(.92)}
    .np-toolbar button.np-pdf-side-toggle[aria-pressed=true],.np-toolbar button.np-reading[aria-pressed=true]{border-color:transparent;background:color-mix(in srgb,var(--editor-accent) 12%,transparent);color:var(--editor-accent)}
  }
`;

/**
 * 移动端缩放弹出菜单：在工具栏只保留百分比触发按钮，把加减、输入、适合宽度与实际大小收进浮层。
 */
export function createZoomMenu({ getZoom, isFit, setZoom, fitWidth, min = 0.25, max = 4, step = 0.1 }) {
  const trigger = el('button', 'np-pdf-zoom-trigger');
  trigger.type = 'button';
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-label', '缩放与视图');
  const label = el('span', 'np-pdf-zoom-label');
  trigger.append(label, icon('chevron-down', 12));
  tip(trigger, '缩放与视图');

  let pop = null;
  let input = null;
  let minusBtn = null;
  let plusBtn = null;
  let fitBtn = null;
  let actualBtn = null;
  let scope = null;

  /** 同步工具栏百分比与弹出浮层内的激活态。 */
  function update() {
    const zoom = getZoom();
    const percent = `${Math.round(zoom * 100)}%`;
    label.textContent = percent;
    if (!pop) return;
    const root = pop.getRootNode();
    if (input && root.activeElement !== input) input.value = percent;
    if (minusBtn) minusBtn.disabled = zoom <= min + 0.001;
    if (plusBtn) plusBtn.disabled = zoom >= max - 0.001;
    const fit = isFit();
    fitBtn?.setAttribute('aria-pressed', String(fit));
    actualBtn?.setAttribute('aria-pressed', String(!fit && Math.round(zoom * 100) === 100));
  }

  function stepBy(direction) {
    const current = getZoom();
    // 与桌面缩放步进对齐到 10% 刻度，避免从自适应小数比例步进后数值零碎。
    const next = Math.round((current + direction * step) / step) * step || current + direction * step;
    setZoom(clamp(next, min, max));
    update();
  }

  function commitInput() {
    if (!input) return;
    const n = parseFloat(input.value.replace(/[^\d.]/g, ''));
    if (Number.isFinite(n) && n > 0) setZoom(clamp(n / 100, min, max));
    update();
  }

  function outside(event) {
    if (!pop) return;
    if (!event.composedPath().some((node) => node === pop || node === trigger)) close();
  }

  function onRootKey(event) {
    if (event.key !== 'Escape' || !pop) return;
    event.preventDefault();
    event.stopPropagation();
    close(true);
  }

  const closeQuietly = () => close();

  function close(focusTrigger = false) {
    if (!pop) return;
    pop.remove();
    pop = null;
    input = null;
    minusBtn = null;
    plusBtn = null;
    fitBtn = null;
    actualBtn = null;
    trigger.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true);
    scope?.removeEventListener('keydown', onRootKey, true);
    scope = null;
    removeEventListener('resize', closeQuietly);
    if (focusTrigger) trigger.focus();
  }

  function open() {
    const root = trigger.getRootNode();
    const mountHost = root instanceof ShadowRoot ? root : root instanceof Document ? root.body : null;
    if (!mountHost) return;

    pop = el('div', 'np-pdf-zoom-pop');
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', '缩放控制');

    const stepper = el('div', 'np-pdf-zoom-step');
    minusBtn = iconButton('minus', '缩小', () => stepBy(-1), 'np-ghost');
    input = el('input', 'np-field np-pdf-zoom-input');
    input.type = 'text';
    input.inputMode = 'numeric';
    input.setAttribute('aria-label', '缩放百分比');
    tip(input, '输入百分比后回车');
    input.addEventListener('focus', () => input?.select());
    input.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter') {
        commitInput();
        input?.blur();
      } else if (event.key === 'Escape') {
        update();
        close(true);
      }
    });
    input.addEventListener('blur', commitInput);
    plusBtn = iconButton('plus', '放大', () => stepBy(1), 'np-ghost');
    stepper.append(minusBtn, input, plusBtn);

    const presets = el('div', 'np-pdf-zoom-presets');
    fitBtn = button('适合宽度', () => { fitWidth(); update(); }, { icon: 'fit-width', iconSize: 14, className: 'np-pdf-zoom-preset' });
    actualBtn = button('实际大小', () => { setZoom(1); update(); }, { icon: 'scan', iconSize: 14, className: 'np-pdf-zoom-preset' });
    presets.append(fitBtn, actualBtn);

    pop.append(stepper, presets);
    mountHost.append(pop);
    update();

    // 优先右对齐展开在触发按钮下方；底部空间不足时向上翻转。
    const rect = trigger.getBoundingClientRect();
    const box = pop.getBoundingClientRect();
    const below = innerHeight - rect.bottom - 8;
    const top = box.height > below && rect.top > below ? rect.top - box.height - 6 : rect.bottom + 6;
    const left = Math.max(8, Math.min(innerWidth - box.width - 8, rect.right - box.width));
    place(pop, left, top);

    trigger.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', outside, true);
    scope = root;
    scope.addEventListener('keydown', onRootKey, true);
    addEventListener('resize', closeQuietly);
  }

  trigger.addEventListener('click', () => (pop ? close() : open()));
  update();

  return {
    trigger,
    update,
    close,
    destroy() {
      close();
      trigger.remove();
    },
  };
}
