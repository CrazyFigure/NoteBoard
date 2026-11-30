// 验证移动端 PDF 缩放弹出菜单的展开、步进、输入、预设激活态与关闭行为。
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><div id="host"></div>', { pretendToBeVisual: true });
const listeners = new Map();
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  ShadowRoot: dom.window.ShadowRoot,
  Document: dom.window.Document,
  innerWidth: 390,
  innerHeight: 844,
  addEventListener: (type, fn) => {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(fn);
  },
  removeEventListener: (type, fn) => listeners.get(type)?.delete(fn),
});

const { createZoomMenu } = await import('../pdf/toolbar.mjs');

test('缩放菜单可展开调节百分比、切换适合宽度与实际大小，并随外部或 Esc 关闭', () => {
  const root = dom.window.document.getElementById('host').attachShadow({ mode: 'open' });
  let zoom = 0.56;
  let fit = true;
  const menu = createZoomMenu({
    getZoom: () => zoom,
    isFit: () => fit,
    setZoom: (next) => { fit = false; zoom = next; },
    fitWidth: () => { fit = true; zoom = 0.56; },
  });
  root.append(menu.trigger);

  assert.equal(menu.trigger.textContent, '56%');
  assert.equal(menu.trigger.getAttribute('aria-expanded'), 'false');

  // 展开菜单后同步当前百分比与适合宽度激活态
  menu.trigger.click();
  const pop = root.querySelector('.np-pdf-zoom-pop');
  assert.ok(pop);
  assert.equal(menu.trigger.getAttribute('aria-expanded'), 'true');
  const input = pop.querySelector('.np-pdf-zoom-input');
  const [fitBtn, actualBtn] = pop.querySelectorAll('.np-pdf-zoom-preset');
  assert.equal(input.value, '56%');
  assert.equal(fitBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(actualBtn.getAttribute('aria-pressed'), 'false');

  // 点击放大对齐到 10% 步进并退出自适应
  const [minusBtn, plusBtn] = pop.querySelectorAll('.np-pdf-zoom-step button');
  plusBtn.click();
  assert.equal(fit, false);
  assert.equal(Math.round(zoom * 100), 70);
  assert.equal(menu.trigger.textContent, '70%');
  assert.equal(input.value, '70%');
  assert.equal(fitBtn.getAttribute('aria-pressed'), 'false');

  // 切换到实际大小（100%）与缩小
  actualBtn.click();
  assert.equal(Math.round(zoom * 100), 100);
  assert.equal(actualBtn.getAttribute('aria-pressed'), 'true');
  minusBtn.click();
  assert.equal(Math.round(zoom * 100), 90);
  assert.equal(actualBtn.getAttribute('aria-pressed'), 'false');

  // 输入百分比并回车确认
  input.value = '125';
  input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  assert.equal(Math.round(zoom * 100), 125);
  assert.equal(menu.trigger.textContent, '125%');

  // 切回适合宽度
  fitBtn.click();
  assert.equal(fit, true);
  assert.equal(menu.trigger.textContent, '56%');
  assert.equal(fitBtn.getAttribute('aria-pressed'), 'true');

  // 按 Escape 收起菜单，再点击外部也会收起
  root.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(root.querySelector('.np-pdf-zoom-pop'), null);
  assert.equal(menu.trigger.getAttribute('aria-expanded'), 'false');

  menu.trigger.click();
  assert.ok(root.querySelector('.np-pdf-zoom-pop'));
  dom.window.document.body.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, composed: true }));
  assert.equal(root.querySelector('.np-pdf-zoom-pop'), null);

  menu.destroy();
  assert.equal(root.querySelector('.np-pdf-zoom-trigger'), null);
});
