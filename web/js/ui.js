// Tiny DOM + UI kit. All user-provided strings are inserted as text nodes,
// never as HTML, so library metadata can't inject markup or script.
const SVGNS = 'http://www.w3.org/2000/svg';

export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) applyAttrs(el, attrs);
  append(el, children);
  return el;
}

function applyAttrs(el, attrs) {
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else if (k === 'disabled') el.disabled = !!v;
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function icon(name, cls = '') {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('class', 'icon ' + cls);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVGNS, 'use');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}

export function btn(label, onClick, opts = {}) {
  const b = h('button', {
    type: 'button',
    class: 'btn ' + (opts.class || ''),
    title: opts.title || (typeof label === 'string' ? label : null),
    'aria-label': opts.aria || opts.title || (typeof label === 'string' ? label : null),
    onClick: (e) => { e.stopPropagation(); onClick?.(e); },
    disabled: opts.disabled,
  });
  if (opts.icon) b.append(icon(opts.icon));
  if (label && !opts.iconOnly) b.append(h('span', null, label));
  if (opts.pressed != null) b.setAttribute('aria-pressed', String(!!opts.pressed));
  return b;
}

export function iconBtn(name, title, onClick, cls = '') {
  return btn(title, onClick, { icon: name, iconOnly: true, title, class: 'icon-btn ' + cls });
}

export function clear(el) { while (el.firstChild) el.firstChild.remove(); return el; }

export function fmtDuration(sec) {
  sec = Math.max(0, Math.round(sec || 0));
  const m = Math.floor(sec / 60), s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function parseDuration(str) {
  const parts = String(str).trim().split(':').map(Number);
  if (parts.some(isNaN)) return 0;
  return parts.reduce((acc, p) => acc * 60 + p, 0);
}

export function stars(n, max = 5, ch = '★') {
  return ch.repeat(n) + '☆'.repeat(Math.max(0, max - n));
}

// ---------- Toast ----------
let toastTimer;
export function toast(msg, ms = 2200) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

// ---------- Panels with navigation stack ----------
let current = null;
const layer = () => document.getElementById('panel-layer');

export function isPanelOpen() { return !!current; }
export function currentPanelId() { return current?.id; }

export function closePanel() {
  if (!current) return;
  const p = current;
  current = null;
  p.onClose?.();
  p.root.classList.remove('open');
  p.backdrop.classList.remove('open');
  setTimeout(() => { p.root.remove(); p.backdrop.remove(); }, 200);
  document.dispatchEvent(new CustomEvent('panelclose', { detail: p.id }));
}

/**
 * openPanel({ id, side: 'left'|'right'|'center'|'bottom', width, title, render(nav) -> Node, actions(nav) -> Node[] })
 */
export function openPanel(view, opts = {}) {
  if (current && current.id === opts.id && opts.toggle !== false) { closePanel(); return null; }
  if (current) {
    const old = current; current = null;
    old.onClose?.(); old.root.remove(); old.backdrop.remove();
  }
  const side = opts.side || 'left';
  const backdrop = h('div', { class: 'backdrop' + (opts.modal ? ' modal' : ''), onPointerdown: (e) => { if (e.target === backdrop) closePanel(); } });
  const root = h('section', { class: `panel panel-${side}`, role: 'dialog', 'aria-modal': opts.modal ? 'true' : 'false' });
  if (opts.width) root.style.width = opts.width;
  const header = h('header', { class: 'panel-head' });
  const body = h('div', { class: 'panel-body' });
  root.append(header, body);
  const stack = [];
  const nav = {
    root, body,
    push(v) { stack.push(v); paint(); },
    pop() { if (stack.length > 1) { stack.pop()?.onLeave?.(); paint(); } else closePanel(); },
    replace(v) { stack.pop(); stack.push(v); paint(); },
    refresh() { paint(true); },
    close: closePanel,
    get depth() { return stack.length; },
  };
  // Build the new view first, then swap it in with one DOM operation. Emptying
  // the scroller first would collapse it and snap its scroll position to the top
  // and back, which iPad Safari can render with stale, misplaced content.
  function paint(keepScroll) {
    const v = stack[stack.length - 1];
    const head = [];
    if (stack.length > 1) head.push(iconBtn('back', 'Back', () => nav.pop(), 'back'));
    else if (opts.leading) head.push(opts.leading(nav));
    head.push(h('h2', { class: 'panel-title' }, v.title || ''));
    const acts = h('div', { class: 'panel-actions' });
    if (v.actions) append(acts, [v.actions(nav)]);
    acts.append(iconBtn('close', 'Close', closePanel, 'close'));
    head.push(acts);
    const content = v.render(nav);
    header.replaceChildren(...head.filter(Boolean));
    if (content) body.replaceChildren(content); else body.replaceChildren();
    if (!keepScroll && body.scrollTop !== 0) body.scrollTop = 0;
    v.onShow?.(nav);
  }
  current = { id: opts.id, root, backdrop, onClose: opts.onClose };
  layer().append(backdrop, root);
  stack.push(view);
  paint();
  requestAnimationFrame(() => { root.classList.add('open'); backdrop.classList.add('open'); });
  return nav;
}

// ---------- Menus (popover action lists) ----------
export function menu(anchor, items, opts = {}) {
  const old = document.querySelector('.menu-pop');
  old?.parentElement?.remove();
  const wrap = h('div', { class: 'menu-wrap', onPointerdown: (e) => { if (e.target === wrap) wrap.remove(); } });
  const pop = h('div', { class: 'menu-pop', role: 'menu' });
  for (const it of items) {
    if (!it) continue;
    if (it === '-') { pop.append(h('div', { class: 'menu-sep' })); continue; }
    const b = h('button', {
      type: 'button', role: 'menuitem',
      class: 'menu-item' + (it.danger ? ' danger' : '') + (it.checked ? ' checked' : ''),
      disabled: it.disabled,
      onClick: (e) => { e.stopPropagation(); wrap.remove(); it.action?.(); },
    }, it.icon ? icon(it.icon) : null, h('span', null, it.label), it.hint ? h('kbd', null, it.hint) : null);
    pop.append(b);
  }
  wrap.append(pop);
  document.body.append(wrap);
  const r = anchor.getBoundingClientRect();
  const pw = pop.offsetWidth, ph = pop.offsetHeight;
  let x = Math.min(window.innerWidth - pw - 8, Math.max(8, r.left + r.width / 2 - pw / 2));
  let y = r.bottom + 6;
  if (y + ph > window.innerHeight - 8) y = Math.max(8, r.top - ph - 6);
  if (opts.align === 'left') x = Math.max(8, r.left);
  pop.style.left = x + 'px';
  pop.style.top = y + 'px';
  pop.querySelector('button:not([disabled])')?.focus({ preventScroll: true });
  return wrap;
}

// ---------- Dialogs ----------
function dialog(build) {
  return new Promise((resolve) => {
    const wrap = h('div', { class: 'dialog-wrap' });
    const box = h('div', { class: 'dialog', role: 'alertdialog', 'aria-modal': 'true' });
    const done = (v) => { wrap.remove(); document.removeEventListener('keydown', onKey, true); resolve(v); };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); done(null); }
    };
    document.addEventListener('keydown', onKey, true);
    build(box, done);
    wrap.append(box);
    document.body.append(wrap);
    (box.querySelector('input,select,textarea') || box.querySelector('.btn.primary'))?.focus();
  });
}

export function confirmDialog(message, { ok = 'OK', danger = false, detail } = {}) {
  return dialog((box, done) => {
    box.append(h('p', { class: 'dialog-msg' }, message));
    if (detail) box.append(h('p', { class: 'dialog-detail' }, detail));
    box.append(h('div', { class: 'dialog-actions' },
      btn('Cancel', () => done(false)),
      btn(ok, () => done(true), { class: danger ? 'danger' : 'primary' })));
  });
}

export function promptDialog(message, value = '', { ok = 'OK', placeholder = '', type = 'text' } = {}) {
  return dialog((box, done) => {
    const input = h('input', { type, value, placeholder, class: 'field', autocomplete: 'off', autocapitalize: 'words' });
    const form = h('form', { onSubmit: (e) => { e.preventDefault(); done(input.value.trim()); } },
      h('p', { class: 'dialog-msg' }, message), input,
      h('div', { class: 'dialog-actions' },
        btn('Cancel', () => done(null)),
        h('button', { type: 'submit', class: 'btn primary' }, ok)));
    box.append(form);
    setTimeout(() => input.select(), 30);
  });
}

export function choiceDialog(message, choices) {
  return dialog((box, done) => {
    box.append(h('p', { class: 'dialog-msg' }, message));
    const list = h('div', { class: 'dialog-choices' });
    for (const c of choices) list.append(btn(c.label, () => done(c.value), { class: c.primary ? 'primary' : (c.danger ? 'danger' : '') }));
    list.append(btn('Cancel', () => done(null)));
    box.append(list);
  });
}

// ---------- Form helpers ----------
export function row(label, control, hint) {
  // Only wrap simple controls in <label>: a label around a composite widget would
  // forward taps on its text to the first button inside it (e.g. a token's ×).
  const simple = control instanceof HTMLElement && /^(INPUT|SELECT|TEXTAREA)$/.test(control.tagName);
  return h(simple ? 'label' : 'div', { class: 'form-row' },
    h('span', { class: 'form-label' }, label),
    control,
    hint ? h('span', { class: 'form-hint' }, hint) : null);
}

export function toggle(checked, onChange) {
  const input = h('input', { type: 'checkbox', class: 'switch', checked, onChange: () => onChange(input.checked) });
  return input;
}

export function select(options, value, onChange) {
  const s = h('select', { class: 'field', onChange: () => onChange(s.value) });
  for (const o of options) {
    const [v, l] = Array.isArray(o) ? o : [o, o];
    s.append(h('option', { value: v, selected: String(v) === String(value) ? 'selected' : null }, l));
  }
  s.value = value;
  return s;
}

export function segmented(options, value, onChange) {
  const wrap = h('div', { class: 'segmented', role: 'radiogroup' });
  for (const [v, l] of options) {
    const b = h('button', {
      type: 'button', role: 'radio', 'aria-checked': String(v === value), class: v === value ? 'on' : '',
      onClick: () => {
        for (const x of wrap.children) { x.classList.remove('on'); x.setAttribute('aria-checked', 'false'); }
        b.classList.add('on'); b.setAttribute('aria-checked', 'true');
        onChange(v);
      },
    }, l);
    wrap.append(b);
  }
  return wrap;
}

// Rating control: tap or slide across symbols.
export function ratingInput(value, max, onChange, sym = '★', off = '☆') {
  const el = h('div', { class: 'rating-input', role: 'slider', 'aria-valuemin': '0', 'aria-valuemax': String(max), tabindex: '0' });
  let v = value;
  const paint = () => {
    clear(el);
    for (let i = 1; i <= max; i++) el.append(h('span', { class: i <= v ? 'on' : '' }, i <= v ? sym : off));
    el.setAttribute('aria-valuenow', String(v));
  };
  const setFromX = (x) => {
    const r = el.getBoundingClientRect();
    const n = Math.max(0, Math.min(max, Math.ceil(((x - r.left) / r.width) * max)));
    if (n !== v) { v = n; paint(); onChange(v); }
  };
  el.addEventListener('pointerdown', (e) => {
    el.setPointerCapture(e.pointerId);
    const r = el.getBoundingClientRect();
    const n = Math.ceil(((e.clientX - r.left) / r.width) * max);
    if (n === v && n === 1) { v = 0; paint(); onChange(0); return; }
    setFromX(e.clientX);
  });
  el.addEventListener('pointermove', (e) => { if (e.buttons) setFromX(e.clientX); });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight' && v < max) { v++; paint(); onChange(v); }
    if (e.key === 'ArrowLeft' && v > 0) { v--; paint(); onChange(v); }
  });
  paint();
  return el;
}

// Token field for multi-valued metadata (composers, genres, tags, labels) with suggestions.
// With opts.catalog ([[value, hint], …]) it also gets a drop-down list: library values first, then the catalog.
const fold = (t) => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export function tokenField(values, suggestions, onChange, placeholder = 'Add…', opts = {}) {
  const vals = [...values];
  const catalog = opts.catalog || null;
  const wrap = h('div', { class: 'token-field' + (catalog ? ' has-dropdown' : '') });
  const input = h('input', { class: 'token-input', placeholder, autocapitalize: 'words', autocomplete: 'off', autocorrect: 'off', spellcheck: 'false' });
  const sugg = h('div', { class: 'token-sugg' });
  const list = h('div', { class: 'token-dropdown', role: 'listbox', hidden: true });
  let open = false;
  const has = (v) => vals.some(x => x.toLowerCase() === String(v).toLowerCase());
  const commit = (text) => {
    for (const part of String(text).split(',')) {
      const t = part.trim();
      if (t && !has(t)) vals.push(t);
    }
    input.value = '';
    paint(); onChange([...vals]);
  };
  const paint = () => {
    for (const el of [...wrap.querySelectorAll('.token')]) el.remove();
    vals.forEach((v, i) => {
      wrap.insertBefore(h('span', { class: 'token' }, v,
        h('button', { type: 'button', class: 'token-x', 'aria-label': 'Remove ' + v, onClick: (e) => { e.preventDefault(); vals.splice(i, 1); paint(); onChange([...vals]); } }, '×')), input);
    });
    paintSugg();
  };
  const option = (value, hint) => h('button', {
    type: 'button', class: 'dd-item', role: 'option',
    onPointerdown: (e) => e.preventDefault(), // keep the keyboard/focus while choosing
    onClick: (e) => { e.preventDefault(); commit(value); setOpen(false); input.blur(); },
  }, h('span', { class: 'dd-name' }, value), hint ? h('span', { class: 'dd-hint' }, hint) : null);
  const paintList = () => {
    clear(list);
    const q = fold(input.value.trim());
    const match = (v) => !q || fold(v).includes(q);
    const mine = suggestions.filter(v => !has(v) && match(v));
    const lib = new Set(suggestions.map(fold));
    const cat = catalog.filter(([v]) => !has(v) && !lib.has(fold(v)) && match(v));
    if (mine.length) { list.append(h('div', { class: 'dd-group' }, 'In your library')); for (const v of mine) list.append(option(v)); }
    if (cat.length) { list.append(h('div', { class: 'dd-group' }, opts.catalogLabel || 'Suggestions')); for (const [v, hint] of cat) list.append(option(v, hint)); }
    const typed = input.value.trim();
    if (typed && !has(typed) && ![...mine, ...cat.map(c => c[0])].some(v => fold(v) === fold(typed))) list.append(option(typed, 'Add new'));
  };
  const setOpen = (v) => {
    open = v && !!catalog;
    list.hidden = !open;
    chevron?.setAttribute('aria-expanded', String(open));
    if (open) paintList();
  };
  const paintSugg = () => {
    clear(sugg);
    if (catalog) { if (open) paintList(); return; }
    const q = fold(input.value.trim());
    if (!q) return;
    const matches = suggestions.filter(s => fold(s).includes(q) && !has(s)).slice(0, 6);
    for (const m of matches) sugg.append(h('button', { type: 'button', class: 'chip', onPointerdown: (e) => { e.preventDefault(); commit(m); } }, m));
  };
  const chevron = catalog ? h('button', {
    type: 'button', class: 'dd-toggle', 'aria-label': 'Show list', 'aria-expanded': 'false',
    onPointerdown: (e) => e.preventDefault(),
    onClick: (e) => { e.preventDefault(); setOpen(!open); },
  }, icon('down')) : null;
  input.addEventListener('input', () => {
    if (input.value.includes(',')) commit(input.value);
    else if (catalog) setOpen(true);
    else paintSugg();
  });
  input.addEventListener('focus', () => { if (catalog) setOpen(true); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); if (input.value.trim()) commit(input.value); }
    if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); }
    if (e.key === 'Backspace' && !input.value && vals.length) { vals.pop(); paint(); onChange([...vals]); }
  });
  input.addEventListener('blur', () => {
    if (input.value.trim()) commit(input.value);
    setTimeout(() => { if (document.activeElement !== input) setOpen(false); }, 120);
  });
  // Close when tapping elsewhere (the list can be opened with the chevron without focusing the input).
  const outer = h('div', { class: 'token-wrap' }, wrap, sugg, list);
  if (catalog) {
    const onDoc = (e) => {
      if (!outer.isConnected) { document.removeEventListener('pointerdown', onDoc, true); return; }
      if (open && !outer.contains(e.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDoc, true);
  }
  wrap.append(input);
  if (chevron) wrap.append(chevron);
  paint();
  return outer;
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export async function shareOrDownload(blob, filename) {
  const file = new File([blob], filename, { type: blob.type });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: filename }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  downloadBlob(blob, filename);
}

export function safeFilename(name) {
  return String(name || 'score').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').slice(0, 120).trim() || 'score';
}

export function pickFiles(accept, multiple = true, capture) {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept, multiple: multiple || null, capture: capture || null, style: { display: 'none' } });
    input.addEventListener('change', () => { resolve([...input.files]); input.remove(); });
    input.addEventListener('cancel', () => { resolve([]); input.remove(); });
    document.body.append(input);
    input.click();
  });
}
