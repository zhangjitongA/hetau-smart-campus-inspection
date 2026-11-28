/* =====================================================================
   UI 工具：元素创建 / 通知 / 弹窗 / 抽屉
   ===================================================================== */
import { icon, hydrateIcons } from './icons.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function h(tag, attrs = {}, html = '') {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v);
  }
  if (html) el.innerHTML = html;
  return el;
}

/* ------------------------------ 通知 ------------------------------ */
export function toast(msg, kind = 'ok', ms = 2600) {
  const root = $('#toastRoot');
  const map = { ok: 'check-circle', warn: 'alert-tri', err: 'alert-tri', info: 'info' };
  const el = h('div', { class: `toast ${kind}` }, `<span class="ic" data-icon="${map[kind] || 'info'}"></span><span>${msg}</span>`);
  hydrateIcons(el);
  root.appendChild(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 260);
  }, ms);
  return el;
}

/* ------------------------------ 弹窗 ------------------------------ */
let modalStack = [];

export function modal({ title, body, footer, width = 720, height = null, cls = '', iconName = 'info', onClose, native = false }) {
  const mask = h('div', { class: 'mask' });
  const box = h(native ? 'dialog' : 'div', { class: `modal ${cls}`, 'aria-label': title }, '');
  box.style.width = width + 'px';
  if (height) box.style.height = height + 'px';
  box.style.maxHeight = 'calc(100vh - 60px)';
  box.innerHTML = `
    <div class="modal-hd">
      <span class="ic" data-icon="${iconName}"></span>
      <h3>${title}</h3>
      <button class="close" data-close><span class="ic" data-icon="close"></span></button>
    </div>
    <div class="modal-bd">${body}</div>
    ${footer ? `<div class="modal-ft">${footer}</div>` : ''}
  `;
  hydrateIcons(box);
  if (native) {
    $('#modalRoot').append(box);
    box.showModal();
  } else $('#modalRoot').append(mask, box);
  const close = () => {
    if (!box.isConnected) return;
    if (native) box.close();
    mask.remove(); box.remove();
    modalStack = modalStack.filter(m => m !== close);
    onClose && onClose();
  };
  if (native) {
    box.addEventListener('cancel', e => { e.preventDefault(); close(); });
    box.addEventListener('keydown', e => { if (e.key === 'Escape') e.stopPropagation(); });
    box.addEventListener('click', e => {
      const r=box.getBoundingClientRect();
      if (e.target===box && (e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom)) close();
    });
  }
  modalStack.push(close);
  mask.addEventListener('click', close);
  box.querySelector('[data-close]').addEventListener('click', close);
  // footer 中的 data-close 也生效
  box.querySelectorAll('[data-close-btn]').forEach(b => b.addEventListener('click', close));
  return { el: box, close };
}

export function closeTopModal() {
  const fn = modalStack[modalStack.length - 1];
  if (fn) { fn(); return true; }
  return false;
}

/* ------------------------------ 抽屉 ------------------------------ */
export function drawer({ title, sub = '', body, footer, wide = false, iconName = 'info', onClose }) {
  const mask = h('div', { class: 'mask' });
  const box = h('div', { class: `drawer${wide ? ' wide' : ''}` }, '');
  box.innerHTML = `
    <div class="drawer-hd">
      <span class="ic" data-icon="${iconName}"></span>
      <h3>${title}</h3><span class="sub">${sub}</span>
      <button class="close" data-close><span class="ic" data-icon="close"></span></button>
    </div>
    <div class="drawer-bd">${body}</div>
    ${footer ? `<div class="drawer-ft">${footer}</div>` : ''}
  `;
  hydrateIcons(box);
  $('#drawerRoot').append(mask, box);
  const close = () => {
    mask.remove(); box.remove();
    modalStack = modalStack.filter(m => m !== close);
    onClose && onClose();
  };
  modalStack.push(close);
  mask.addEventListener('click', close);
  box.querySelector('[data-close]').addEventListener('click', close);
  box.querySelectorAll('[data-close-btn]').forEach(b => b.addEventListener('click', close));
  return { el: box, close };
}

/* ------------------------------ 确认框 ------------------------------ */
export function confirmBox({ title = '请确认', text, okText = '确认', cancelText = '取消', danger = false }) {
  return new Promise(resolve => {
    let accepted=false;
    const m = modal({
      native:true, onClose:()=>resolve(accepted),
      title,
      iconName: 'shield',
      width: 460,
      body: `<div class="info-box" style="font-size:13.5px">${text}</div>`,
      footer: `<button class="btn" data-no>${cancelText}</button>
               <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-yes>${okText}</button>`
    });

    m.el.querySelector('[data-no]').onclick = () => { m.close(); };
    m.el.querySelector('[data-yes]').onclick = () => { accepted=true; m.close(); };

  });
}

/* ------------------------------ 其它 ------------------------------ */
export function fmt(n) { return Number(n).toLocaleString('zh-CN'); }

export function ringSet(el, pct) {
  const fg = el.querySelector('.ring-fg');
  const c = el.querySelector('.ring-bg');
  if (!fg || !c) return;
  const r = parseFloat(fg.getAttribute('r'));
  const L = 2 * Math.PI * r;
  fg.style.strokeDasharray = `${L}`;
  fg.style.strokeDashoffset = `${L}`;
  requestAnimationFrame(() => {
    fg.style.strokeDashoffset = `${L * (1 - pct / 100)}`;
  });
}

export { icon, hydrateIcons };
