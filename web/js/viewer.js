// The reader: page layout (single / two-up / half-page turns), crop, fast
// cached rendering, tap & swipe page turns, links/buttons, annotation routing.
import { state, saveScore, saveSettings, pageOrder, emit } from './store.js';
import { renderPage, pageSize, thumbnail, purgeAllCanvases } from './pdf.js';
import * as A from './annotate.js';
import { h, clear, toast, iconBtn, btn, confirmDialog } from './ui.js';
import { uid } from './db.js';

const V = {
  stage: null,
  score: null,
  order: [],
  index: 0,          // display index of the (first) visible page
  half: false,       // half-page turn in progress (top shows next page)
  setlist: null,     // { id, index }
  range: null,       // { start, end } display indices (bookmarks in setlists)
  returnStack: [],
  performance: false,
  mode: 'read',      // read | link | button
  pendingLink: null,
  token: 0,
  tiles: [],
  listeners: new Set(),
  placeholder: null,
};
export const viewer = V;

export function onViewerChange(fn) { V.listeners.add(fn); return () => V.listeners.delete(fn); }
function notify() { for (const fn of V.listeners) fn(V); }

const settings = () => state.settings;
const dpr = () => Math.min(window.devicePixelRatio || 1, settings().renderQuality === 'high' ? 2 : 1.5);

export function initViewer(stage) {
  V.stage = stage;
  let t;
  // Never rebuild the page under a pen stroke: wait until it ends.
  const onResize = () => { clearTimeout(t); t = setTimeout(() => (A.isDrawing() ? onResize() : layout(false)), 120); };
  window.addEventListener('resize', onResize);
  window.visualViewport?.addEventListener('resize', onResize);
  A.anno.onChange = (key) => redrawInk(key);
  setupGestures(stage);
}

export function isTwoUp() {
  const mode = settings().twoUp;
  if (!V.score || V.order.length < 2) return false;
  if (mode === 'always') return true;
  if (mode === 'never') return false;
  return window.innerWidth > window.innerHeight * 1.05;
}

export async function openScore(id, { page = null, setlist = null, range = null, atEnd = false } = {}) {
  const score = state.scores.get(id);
  if (!score) { toast('Score not found'); return; }
  await A.flushAll();
  if (V.score?.id !== id) A.resetHistory();
  V.placeholder = null;
  V.score = score;
  V.order = pageOrder(score);
  V.setlist = setlist;
  V.range = range;
  V.half = false;
  V.returnStack = [];
  A.anno.score = score;
  const start = range ? range.start : 0;
  const end = range ? range.end : V.order.length - 1;
  let idx = page != null ? page : (range ? start : (score.lastPage || 0));
  if (atEnd) idx = end;
  V.index = clamp(idx, start, end);
  if (isTwoUp() && !atEnd) V.index = start + Math.floor((V.index - start) / 2) * 2;
  if (isTwoUp() && atEnd) V.index = Math.max(start, end - ((end - start) % 2));
  score.opened = Date.now();
  saveScore(score);
  emit('opened', score);
  await layout(true, 'none');
  notify();
}

export function showPlaceholder(title, setlist) {
  V.score = null; V.order = []; V.placeholder = title; V.setlist = setlist; V.range = null;
  A.anno.score = null;
  clear(V.stage);
  V.stage.append(h('div', { class: 'placeholder-card' }, h('div', { class: 'ph-label' }, 'Placeholder'), h('div', { class: 'ph-title' }, title || 'Untitled'), h('div', { class: 'ph-hint' }, 'Tap the right side to continue')));
  notify();
}

export function closeScore() {
  A.flushAll();
  V.score = null; V.order = []; V.setlist = null; V.placeholder = null;
  A.anno.score = null;
  clear(V.stage);
  notify();
}

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

export function bounds() {
  return V.range ? [V.range.start, V.range.end] : [0, Math.max(0, V.order.length - 1)];
}

// -------------------------- navigation --------------------------
let turnHook = null;
export function setTurnHook(fn) { turnHook = fn; }

export async function next() {
  turnHook?.();
  if (V.placeholder != null) return advanceSetlist(1);
  if (!V.score) return;
  const [, end] = bounds();
  const step = isTwoUp() ? 2 : 1;
  if (!isTwoUp() && settings().halfTurns && !V.half && V.index < end) {
    V.half = true; await layout(true, 'half'); afterTurn(); return;
  }
  if (V.half) { V.half = false; V.index++; await layout(true, 'none'); afterTurn(); return; }
  if (V.index + step > end) {
    if (V.setlist) return advanceSetlist(1);
    bump('end'); return;
  }
  V.index += step;
  await layout(true, 'next');
  afterTurn();
}

export async function prev() {
  turnHook?.();
  if (V.placeholder != null) return advanceSetlist(-1);
  if (!V.score) return;
  const [start] = bounds();
  if (V.half) { V.half = false; await layout(true, 'prev'); afterTurn(); return; }
  const step = isTwoUp() ? 2 : 1;
  if (V.index - step < start) {
    if (V.index > start) { V.index = start; await layout(true, 'prev'); afterTurn(); return; }
    if (V.setlist) return advanceSetlist(-1);
    bump('start'); return;
  }
  V.index -= step;
  await layout(true, 'prev');
  afterTurn();
}

export async function goto(displayIndex, { remember = false } = {}) {
  if (!V.score) return;
  if (remember) pushReturn();
  const [start, end] = bounds();
  V.index = clamp(displayIndex, start, end);
  if (isTwoUp()) V.index = start + Math.floor((V.index - start) / 2) * 2;
  V.half = false;
  await layout(true, 'fade');
  afterTurn();
}

function pushReturn() {
  V.returnStack.push(V.index);
  if (V.returnStack.length > 20) V.returnStack.shift();
}

export async function goBack() {
  const i = V.returnStack.pop();
  if (i == null) return;
  V.index = i; V.half = false;
  await layout(true, 'fade');
  afterTurn();
}

function afterTurn() {
  if (V.score) {
    V.score.lastPage = V.index;
    clearTimeout(V._saveT);
    const s = V.score;
    V._saveT = setTimeout(() => saveScore(s), 800);
  }
  notify();
}

function bump(which) {
  V.stage.classList.remove('bump-start', 'bump-end');
  void V.stage.offsetWidth;
  V.stage.classList.add('bump-' + which);
  setTimeout(() => V.stage.classList.remove('bump-' + which), 300);
}

let setlistOpener = null;
export function setSetlistOpener(fn) { setlistOpener = fn; }
async function advanceSetlist(dir) {
  if (!V.setlist || !setlistOpener) return;
  const sl = state.setlists.get(V.setlist.id);
  if (!sl) return;
  const ni = V.setlist.index + dir;
  if (ni < 0 || ni >= sl.items.length) { bump(dir > 0 ? 'end' : 'start'); toast(dir > 0 ? 'End of setlist' : 'Start of setlist'); return; }
  await setlistOpener(sl, ni, dir < 0);
}

// -------------------------- layout & render --------------------------
function cropFor(score, src) {
  const c = score.crop?.pages?.[src] || score.crop?.all;
  return c || { t: 0, r: 0, b: 0, l: 0 };
}

async function geomFor(src, boxW, boxH) {
  const sz = await pageSize(V.score.fileId, src);
  const c = cropFor(V.score, src);
  const fw = 1 - c.l - c.r, fh = 1 - c.t - c.b;
  const aspect = (sz.w * fw) / (sz.h * fh);
  let w = boxW, hh = boxW / aspect;
  if (hh > boxH) { hh = boxH; w = boxH * aspect; }
  const fullW = w / fw;
  const fullH = fullW * (sz.h / sz.w);
  return { fullW, fullH, offX: c.l * fullW, offY: c.t * fullH, w, h: hh };
}

function stageBox() {
  const cs = getComputedStyle(V.stage);
  const pl = parseFloat(cs.paddingLeft) || 0, pr = parseFloat(cs.paddingRight) || 0;
  const pt = parseFloat(cs.paddingTop) || 0, pb = parseFloat(cs.paddingBottom) || 0;
  return { x: pl, y: pt, w: V.stage.clientWidth - pl - pr, h: V.stage.clientHeight - pt - pb };
}

export async function layout(fromNav = false, anim = 'none') {
  if (!V.score) return;
  const token = ++V.token;
  const box = stageBox();
  const order = V.order;
  const tiles = [];
  const d = dpr();
  if (isTwoUp()) {
    const left = order[V.index];
    const right = V.index + 1 <= bounds()[1] ? order[V.index + 1] : null;
    const halfW = box.w / 2;
    const gl = await geomFor(left, halfW, box.h);
    const gr = right != null ? await geomFor(right, halfW, box.h) : null;
    tiles.push({ src: left, geom: gl, x: box.x + halfW - gl.w, y: box.y + (box.h - gl.h) / 2, c0: 0, c1: gl.h });
    if (gr) tiles.push({ src: right, geom: gr, x: box.x + halfW, y: box.y + (box.h - gr.h) / 2, c0: 0, c1: gr.h });
  } else if (V.half) {
    const cur = order[V.index], nxt = order[V.index + 1];
    const gc = await geomFor(cur, box.w, box.h);
    const gn = await geomFor(nxt, box.w, box.h);
    const split = clamp(settings().halfSplit || 0.5, 0.2, 0.8);
    const y0 = box.y + (box.h - gc.h) / 2;
    const cut = gc.h * split;
    const yn = y0; // next page's top aligned to current page's top
    tiles.push({ src: nxt, geom: gn, x: box.x + (box.w - gn.w) / 2, y: yn, c0: 0, c1: Math.min(gn.h, cut), half: 'top' });
    tiles.push({ src: cur, geom: gc, x: box.x + (box.w - gc.w) / 2, y: y0, c0: cut, c1: gc.h, half: 'bottom' });
  } else {
    const src = order[V.index];
    const g = await geomFor(src, box.w, box.h);
    tiles.push({ src, geom: g, x: box.x + (box.w - g.w) / 2, y: box.y + (box.h - g.h) / 2, c0: 0, c1: g.h });
  }
  if (token !== V.token) return;

  // Render (cache hits are instant).
  const canvases = await Promise.all(tiles.map(t => renderPage(V.score.fileId, t.src, t.geom, d, { priority: 10 }).catch(e => { console.error(e); return null; })));
  if (token !== V.token) return;
  await Promise.all(tiles.map(t => A.loadItems(A.pageKey(V.score.id, t.src))));
  if (token !== V.token) return;

  const layer = h('div', { class: 'tiles tone-' + settings().pageTone });
  V.tiles = tiles;
  tiles.forEach((t, i) => {
    const tile = h('div', { class: 'tile' + (t.half ? ' half-' + t.half : '') });
    Object.assign(tile.style, { left: t.x + 'px', top: (t.y + t.c0) + 'px', width: t.geom.w + 'px', height: (t.c1 - t.c0) + 'px' });
    const wrap = h('div', { class: 'page-wrap' });
    Object.assign(wrap.style, { top: -t.c0 + 'px', width: t.geom.w + 'px', height: t.geom.h + 'px' });
    const canvas = canvases[i] && !canvases[i].isConnected ? canvases[i] : (canvases[i] ? cloneCanvas(canvases[i]) : h('div', { class: 'page-error' }, 'Page could not be rendered'));
    canvas.style.width = t.geom.w + 'px'; canvas.style.height = t.geom.h + 'px';
    const ink = h('canvas', { class: 'ink' });
    // The live (in-progress stroke) canvas gets its backing store only while a
    // stroke is being drawn, which keeps iPad Safari's canvas memory budget low.
    const live = h('canvas', { class: 'ink live' });
    live.width = 0; live.height = 0;
    ink.width = Math.round(t.geom.w * d); ink.height = Math.round(t.geom.h * d);
    for (const c of [ink, live]) { c.style.width = t.geom.w + 'px'; c.style.height = t.geom.h + 'px'; }
    const marks = h('div', { class: 'marks' });
    wrap.append(canvas, ink, live, marks);
    tile.append(wrap);
    if (t.half === 'top') tile.append(h('div', { class: 'half-edge' }));
    layer.append(tile);
    t.el = tile; t.wrap = wrap; t.ink = ink; t.live = live; t.marks = marks; t.dpr = d;
    t.key = A.pageKey(V.score.id, t.src);
    t.toNorm = (cx, cy) => {
      const r = wrap.getBoundingClientRect();
      return [((cx - r.left) + t.geom.offX) / t.geom.fullW, ((cy - r.top) + t.geom.offY) / t.geom.fullH];
    };
    drawInk(t);
    drawMarks(t);
  });

  const old = [...V.stage.querySelectorAll('.tiles')];
  const animName = settings().turnAnimation === 'none' ? 'none' : (anim === 'next' || anim === 'prev') ? settings().turnAnimation : (anim === 'fade' ? 'fade' : 'none');
  if (animName === 'none' || !old.length) {
    old.forEach(disposeLayer);
    V.stage.append(layer);
  } else {
    layer.classList.add('enter-' + (animName === 'slide' ? anim : 'fade'));
    V.stage.append(layer);
    requestAnimationFrame(() => layer.classList.add('entered'));
    setTimeout(() => old.forEach(disposeLayer), 180);
  }
  // Placeholder elements from a previous setlist item
  V.stage.querySelector('.placeholder-card')?.remove();
  prefetch(d);
}

function cloneCanvas(src) {
  const c = document.createElement('canvas');
  c.width = src.width; c.height = src.height; c.className = src.className;
  c.dataset.clone = '1';
  const ctx = c.getContext('2d');
  if (ctx) ctx.drawImage(src, 0, 0);
  return c;
}

// iPad Safari caps the total memory of all canvases and only reclaims a
// detached canvas when it is garbage-collected, which can be much later.
// Once over the cap, new canvases silently get no drawing context, so the
// pen would draw nothing. Release backing stores explicitly instead. Page
// canvases still held by the render cache are left alone (it frees them).
function disposeLayer(layer) {
  for (const c of layer.querySelectorAll('canvas.ink, canvas[data-clone], canvas[data-orphan]')) { c.width = 0; c.height = 0; }
  layer.remove();
}

// Get a 2D context for one of a tile's ink canvases ('ink' or 'live'). If
// Safari refuses (memory cap), free the page cache and retry on a fresh element.
function inkContext(t, which) {
  const el = t[which];
  const w = Math.round(t.geom.w * t.dpr), hh = Math.round(t.geom.h * t.dpr);
  if (el.width !== w || el.height !== hh) { el.width = w; el.height = hh; }
  let ctx = el.getContext('2d');
  if (ctx) return ctx;
  console.warn('Canvas memory exhausted; freeing page cache');
  purgeAllCanvases();
  const fresh = el.cloneNode(false);
  fresh.width = w; fresh.height = hh;
  ctx = fresh.getContext('2d');
  if (!ctx) return null;
  el.replaceWith(fresh); el.width = 0; el.height = 0;
  t[which] = fresh;
  return ctx;
}
// Size the live canvas for a stroke; false if no memory could be had.
function armLive(t) { return !!inkContext(t, 'live'); }
function disarmLive(t) { if (t?.live) { t.live.width = 0; t.live.height = 0; } }

async function prefetch(d) {
  if (!V.score) return;
  const box = stageBox();
  const [start, end] = bounds();
  const two = isTwoUp();
  const ahead = two ? [V.index + 2, V.index + 3, V.index - 2, V.index - 1] : [V.index + 1, V.index + 2, V.index - 1];
  const scoreId = V.score.id;
  for (const i of ahead) {
    if (i < start || i > end || !V.score || V.score.id !== scoreId) continue;
    const src = V.order[i];
    try {
      const g = await geomFor(src, two ? box.w / 2 : box.w, box.h);
      renderPage(V.score.fileId, src, g, d, { priority: 1 }).catch(() => {});
      A.loadItems(A.pageKey(scoreId, src));
    } catch { /* ignore */ }
  }
}

function drawInk(t) {
  const items = A.cachedItems(t.key) || [];
  const ctx = inkContext(t, 'ink');
  if (ctx) A.drawItems(ctx, items, t.geom, t.dpr, V.score.layers);
}

function redrawInk(key) {
  for (const t of V.tiles) if (t.key === key && t.ink?.isConnected) drawInk(t);
}

export function redrawAllInk() { for (const t of V.tiles) if (t.ink?.isConnected) drawInk(t); }

// -------------------------- links & buttons --------------------------
function drawMarks(t) {
  clear(t.marks);
  const s = V.score;
  const place = (el, x, y) => {
    el.style.left = (x * t.geom.fullW - t.geom.offX) + 'px';
    el.style.top = (y * t.geom.fullH - t.geom.offY) + 'px';
  };
  for (const L of s.links || []) {
    if (L.src !== t.src) continue;
    const el = h('button', { type: 'button', class: 'mark link', title: 'Jump to linked page', 'aria-label': 'Link to page ' + (displayOf(L.toSrc) + 1) }, '↷');
    el.addEventListener('pointerdown', e => e.stopPropagation());
    el.addEventListener('click', (e) => { e.stopPropagation(); onLinkTap(L); });
    place(el, L.x, L.y);
    t.marks.append(el);
  }
  for (const B of s.buttons || []) {
    if (B.src !== t.src) continue;
    const el = h('button', { type: 'button', class: 'mark action', title: B.label || 'Button' }, h('span', null, B.label || '•'));
    el.addEventListener('pointerdown', e => e.stopPropagation());
    el.addEventListener('click', (e) => { e.stopPropagation(); onButtonTap(B); });
    place(el, B.x, B.y);
    t.marks.append(el);
  }
  if (V.pendingLink && V.pendingLink.src === t.src) {
    const el = h('div', { class: 'mark link pending' }, '↷');
    place(el, V.pendingLink.x, V.pendingLink.y);
    t.marks.append(el);
  }
}

function displayOf(src) { const i = V.order.indexOf(src); return i < 0 ? 0 : i; }

async function onLinkTap(L) {
  if (V.mode === 'link') {
    if (await confirmDialog('Delete this link?', { ok: 'Delete', danger: true })) {
      V.score.links = V.score.links.filter(x => x.id !== L.id);
      await saveScore(V.score); layout();
    }
    return;
  }
  pushReturn();
  V.index = displayOf(L.toSrc);
  if (isTwoUp()) V.index = Math.floor(V.index / 2) * 2;
  V.half = false;
  await layout(true, 'fade');
  afterTurn();
}

let buttonHandler = null;
export function setButtonHandler(fn) { buttonHandler = fn; }
async function onButtonTap(B) {
  if (V.mode === 'button') {
    buttonHandler?.(B, 'edit');
    return;
  }
  buttonHandler?.(B, 'run');
}

export function setMode(mode) {
  V.mode = mode;
  V.pendingLink = null;
  V.stage.classList.toggle('mode-link', mode === 'link');
  V.stage.classList.toggle('mode-button', mode === 'button');
  if (V.score) layout();
  notify();
}

async function handleModeTap(t, x, y) {
  if (V.mode === 'link') {
    if (!V.pendingLink) {
      V.pendingLink = { src: t.src, x, y };
      toast('Now go to the destination page and tap where the music continues', 3500);
      layout();
    } else {
      const L = { id: uid(), src: V.pendingLink.src, x: V.pendingLink.x, y: V.pendingLink.y, toSrc: t.src, toX: x, toY: y };
      V.score.links = [...(V.score.links || []), L];
      V.pendingLink = null;
      await saveScore(V.score);
      toast('Link created');
      layout();
    }
    notify();
    return true;
  }
  if (V.mode === 'button') {
    buttonHandler?.({ id: uid(), src: t.src, x, y, action: 'page', arg: 1, label: '' }, 'new');
    return true;
  }
  return false;
}

// -------------------------- gestures --------------------------
let chromeToggler = () => {};
export function setChromeToggler(fn) { chromeToggler = fn; }
let annotateRequest = () => {};
export function setAnnotateRequest(fn) { annotateRequest = fn; }

function tileAt(cx, cy) {
  for (const t of V.tiles) {
    const r = t.el?.getBoundingClientRect();
    if (r && cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom) return t;
  }
  return null;
}

// On-screen input readout (Settings > Show input diagnostics).
let hud = null;
const hudLines = [];
function dbg(msg) {
  if (!settings().inputDebug) { hud?.remove(); hud = null; return; }
  if (!hud) { hud = h('pre', { class: 'input-hud' }); document.body.append(hud); }
  if (msg) { hudLines.push(msg); if (hudLines.length > 10) hudLines.shift(); }
  const s = settings();
  hud.textContent = `Stave ${self.STAVE_VERSION || '?'} · annotate ${A.anno.active ? 'on' : 'off'} · tool ${A.anno.tool} · pencil-only ${s.pencilOnly ? 'on' : 'off'}\n` + hudLines.join('\n');
}
export function refreshInputHud() { dbg(); }

// The first time Apple Pencil touches the page, stop fingers from drawing so a
// resting hand can't leave marks or interrupt strokes (unless the user chose).
let penSeen = false;
function penDetected() {
  if (penSeen) return;
  penSeen = true;
  const s = settings();
  if (s.pencilOnly || s.pencilOnlyChosen) return;
  saveSettings({ pencilOnly: true });
  toast('Apple Pencil detected: only Pencil draws now, so your hand can rest on the screen. Change this in Settings.', 4500);
}

// "Only Pencil draws" ignores finger touches. If no Pencil has been used yet,
// say so rather than failing silently: the device may not see a Pencil at all.
let lastFingerHint = 0;
function fingerIgnored() {
  if (penSeen || Date.now() - lastFingerHint < 8000) return;
  lastFingerHint = Date.now();
  toast('\u201cOnly Pencil draws\u201d is on, so touches the iPad reports as fingers don\u2019t draw. Some styluses count as fingers. Turn it off in Settings to draw with them.', 6000);
}

function setupGestures(stage) {
  let g = null;
  let longT = null;
  stage.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    const t = tileAt(e.clientX, e.clientY);
    const isPen = e.pointerType === 'pen';
    const isMouseOrPen = e.pointerType !== 'touch';
    const log = (what) => dbg(`down ${e.pointerType}#${e.pointerId} tile:${t ? 'yes' : 'no'} → ${what}`);
    // Another pointer while a stroke is in progress: Pencil takes over from a
    // resting palm or finger; anything else is ignored (it must not end the stroke).
    if (g?.annot && g.id !== e.pointerId) {
      if (isPen && g.type !== 'pen') { A.cancelDrawing(); disarmLive(g.tile); g = null; }
      else { log('ignored (stroke in progress)'); return; }
    }
    if (isPen) penDetected();
    // Annotation
    if (V.score && t && (A.anno.active || (isPen && settings().pencilAutoAnnotate && !V.performance && V.mode === 'read'))) {
      if (!A.anno.active) annotateRequest(true);
      if (!(settings().pencilOnly && e.pointerType === 'touch')) {
        if (!armLive(t)) { log('NO CANVAS MEMORY'); toast('Out of drawing memory. Close and reopen the score.'); e.preventDefault(); return; }
        if (A.pointerDown(t, e)) {
          try { stage.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
          g = { annot: true, id: e.pointerId, tile: t, type: e.pointerType, moves: 0 };
          log('stroke (' + A.anno.tool + ')');
        } else { disarmLive(t); log('placed ' + A.anno.tool); }
        e.preventDefault();
        return;
      }
      log('finger ignored (pencil-only)');
      fingerIgnored();
    } else log(!V.score ? 'no score' : !t ? 'outside page' : 'not annotating');
    g = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), tile: t, mouse: isMouseOrPen };
    if (V.performance) {
      longT = setTimeout(() => { g = null; performanceExitPrompt(); }, 900);
    }
  });
  stage.addEventListener('pointermove', (e) => {
    if (!g || g.id !== e.pointerId) return;
    if (g.annot) { g.moves++; A.pointerMove(e); e.preventDefault(); return; }
    if (Math.hypot(e.clientX - g.x, e.clientY - g.y) > 12) clearTimeout(longT);
  });
  const end = async (e) => {
    clearTimeout(longT);
    if (!g || g.id !== e.pointerId) return;
    const st = g; g = null;
    if (st.annot) {
      if (settings().inputDebug) dbg(`${e.type === 'pointercancel' ? 'CANCEL' : 'up'} ${e.pointerType}#${e.pointerId} after ${st.moves} moves${A.isDrawing() ? '' : ' (stroke already ended)'}`);
      A.pointerUp(e); disarmLive(st.tile); return;
    }
    if (e.type === 'pointercancel') return;
    const dx = e.clientX - st.x, dy = e.clientY - st.y;
    const dt = performance.now() - st.t;
    const W = stage.clientWidth;
    // Swipe
    if (settings().swipeTurns && !A.anno.active && Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5 && dt < 600) {
      if (dx < 0) next(); else prev();
      return;
    }
    if (Math.hypot(dx, dy) > 12 || dt > 500) return;
    // Tap
    if (V.mode !== 'read' && st.tile) {
      const [nx, ny] = st.tile.toNorm(e.clientX, e.clientY);
      if (await handleModeTap(st.tile, nx, ny)) return;
    }
    if (A.anno.active && !(settings().pencilOnly && e.pointerType === 'touch')) return;
    const r = stage.getBoundingClientRect();
    const fx = (e.clientX - r.left) / W;
    const zone = settings().tapZone;
    if (V.performance) { if (fx < Math.min(zone, 0.3)) prev(); else next(); return; }
    if (A.anno.active) return; // finger taps in pencil-only annotation don't turn
    if (fx < zone) prev();
    else if (fx > 1 - zone) next();
    else chromeToggler();
  };
  stage.addEventListener('pointerup', end);
  // Only the stroke's own pointer can cancel it (iPadOS cancels palm touches).
  stage.addEventListener('pointercancel', (e) => {
    if (g?.annot && g.id === e.pointerId) A.cancelDrawing();
    else if (settings().inputDebug) dbg(`cancel ${e.pointerType}#${e.pointerId} (other pointer, ignored)`);
    end(e);
  });
  // iPadOS runs its own gesture recognisers (scroll, magnifier loupe, text
  // selection, Scribble) on touches; if one claims an Apple Pencil stroke the
  // page gets pointercancel and the stroke vanishes. Claim those touches first.
  const claim = (e) => {
    if (e.target.closest?.('.mark, button, a, input')) return;
    const stylus = Array.from(e.touches).some(tc => tc.touchType === 'stylus');
    if (g?.annot || A.anno.active || stylus) e.preventDefault();
  };
  stage.addEventListener('touchstart', claim, { passive: false });
  stage.addEventListener('touchmove', claim, { passive: false });
  // Prevent iOS long-press callouts / double-tap zoom on the score.
  stage.addEventListener('contextmenu', e => e.preventDefault());
  stage.addEventListener('dblclick', e => e.preventDefault());
}

// -------------------------- performance mode --------------------------
let perfExit = null;
export function setPerformance(on) {
  V.performance = on;
  document.body.classList.toggle('performance', on);
  if (on) toast('Performance mode: tap left to go back, anywhere else to go forward. Press and hold to exit.', 3500);
  notify();
}
function performanceExitPrompt() {
  perfExit?.remove();
  perfExit = h('div', { class: 'perf-exit' },
    btn('Exit performance mode', () => { perfExit.remove(); setPerformance(false); }, { class: 'primary' }),
    btn('Stay', () => perfExit.remove()));
  document.body.append(perfExit);
  setTimeout(() => perfExit?.remove(), 4000);
}

// -------------------------- thumbnails strip --------------------------
export function buildScrubber(container) {
  clear(container);
  if (!V.score) return;
  const strip = h('div', { class: 'thumbs', role: 'listbox', 'aria-label': 'Pages' });
  const io = new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      const el = en.target;
      io.unobserve(el);
      thumbnail(V.score.fileId, Number(el.dataset.src)).then(url => { el.querySelector('img').src = url; }).catch(() => {});
    }
  }, { root: strip, rootMargin: '200px' });
  V.order.forEach((src, i) => {
    const cell = h('button', {
      type: 'button', class: 'thumb' + (i === V.index || (isTwoUp() && i === V.index + 1) ? ' current' : ''), role: 'option',
      dataset: { src: String(src), index: String(i) }, 'aria-label': 'Page ' + (i + 1),
      onClick: () => goto(i, { remember: true }),
    }, h('img', { alt: '', decoding: 'async' }), h('span', { class: 'thumb-n' }, String(i + 1)));
    strip.append(cell);
    io.observe(cell);
  });
  container.append(strip);
  requestAnimationFrame(() => strip.querySelector('.current')?.scrollIntoView({ inline: 'center', block: 'nearest' }));
  return { strip, io };
}

export function syncScrubber(container) {
  const strip = container.querySelector('.thumbs');
  if (!strip) return;
  for (const el of strip.children) {
    const i = Number(el.dataset.index);
    el.classList.toggle('current', i === V.index || (isTwoUp() && i === V.index + 1) || (V.half && i === V.index + 1));
  }
  strip.querySelector('.current')?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
}

export function visibleSrcs() { return V.tiles.map(t => t.src); }
export function currentSrc() { return V.order[V.index]; }
