// Vector annotation engine. Items are stored in normalized page coordinates
// (0..1 of the full, uncropped page), so they stay sharp at any zoom/crop/layout.
import { db, uid } from './db.js';
import { state, saveSettings, saveScore } from './store.js';
import { drawStamp, STAMPS, stampPreview } from './stamps.js';
import { h, icon, iconBtn, clear, promptDialog, toast, openPanel, btn, confirmDialog } from './ui.js';

const DEFAULT_PRESETS = [
  { id: 'p1', tool: 'pen', color: '#1b1b1f', w: 0.0025, a: 1 },
  { id: 'p2', tool: 'pen', color: '#d12f2f', w: 0.0025, a: 1 },
  { id: 'p3', tool: 'pen', color: '#2459d6', w: 0.0025, a: 1 },
  { id: 'p4', tool: 'pen', color: '#7a7a80', w: 0.0016, a: 0.8 },
  { id: 'p5', tool: 'hl', color: '#ffe14d', w: 0.018, a: 0.5 },
  { id: 'p6', tool: 'hl', color: '#7ee08a', w: 0.018, a: 0.45 },
  { id: 'p7', tool: 'hl', color: '#ff9ec7', w: 0.018, a: 0.45 },
];

export const TOOLS = [
  ['pen', 'Pen'], ['hl', 'Highlighter'], ['eraser', 'Eraser'], ['line', 'Line'],
  ['rect', 'Box'], ['ellipse', 'Circle'], ['text', 'Text'], ['stamp', 'Stamp'],
];

const cache = new Map();      // pageKey -> items[]
const saveTimers = new Map();
let undoStack = [];
let redoStack = [];

export const anno = {
  active: false,
  tool: 'pen',
  color: '#1b1b1f',
  w: 0.0025,
  a: 1,
  stamp: 'p',
  stampSize: 0.035,
  textSize: 0.022,
  presetId: 'p1',
  score: null,
  onChange: null,   // (pageKey) => void  — viewer redraws
  onExit: null,
};

export function presets() {
  return state.settings.presets || DEFAULT_PRESETS;
}

export function pageKey(scoreId, src) { return scoreId + ':' + src; }

export async function loadItems(key) {
  if (cache.has(key)) return cache.get(key);
  const rec = await db.get('annotations', key);
  const items = rec?.items || [];
  cache.set(key, items);
  return items;
}
export function cachedItems(key) { return cache.get(key); }

function persist(key) {
  clearTimeout(saveTimers.get(key));
  saveTimers.set(key, setTimeout(() => {
    saveTimers.delete(key);
    const items = cache.get(key) || [];
    if (items.length) db.put('annotations', { key, items }).catch(e => toast('Could not save annotation: ' + e.message));
    else db.delete('annotations', key).catch(() => {});
  }, 350));
}

export async function flushAll() {
  const keys = [...saveTimers.keys()];
  for (const k of keys) {
    clearTimeout(saveTimers.get(k)); saveTimers.delete(k);
    const items = cache.get(k) || [];
    if (items.length) await db.put('annotations', { key: k, items });
    else await db.delete('annotations', k);
  }
}

export function resetHistory() { undoStack = []; redoStack = []; }
export function forgetScore(scoreId) {
  for (const k of [...cache.keys()]) if (k.startsWith(scoreId + ':')) cache.delete(k);
}

function commit(op) {
  undoStack.push(op);
  if (undoStack.length > 200) undoStack.shift();
  redoStack = [];
  apply(op, false);
}
function apply(op, inverse) {
  const items = cache.get(op.key) || [];
  const add = inverse ? op.type === 'remove' : op.type === 'add';
  if (op.type === 'replace') {
    const [from, to] = inverse ? [op.after, op.before] : [op.before, op.after];
    for (let i = 0; i < from.length; i++) {
      const idx = items.findIndex(x => x.id === from[i].id);
      if (idx >= 0) items[idx] = to[i];
    }
  } else if (add) {
    for (const it of op.items) items.push(it);
  } else {
    const ids = new Set(op.items.map(i => i.id));
    for (let i = items.length - 1; i >= 0; i--) if (ids.has(items[i].id)) items.splice(i, 1);
  }
  cache.set(op.key, items);
  persist(op.key);
  anno.onChange?.(op.key);
}
export function undo() { const op = undoStack.pop(); if (op) { apply(op, true); redoStack.push(op); } else toast('Nothing to undo'); }
export function redo() { const op = redoStack.pop(); if (op) { apply(op, false); undoStack.push(op); } }
export function canUndo() { return undoStack.length > 0; }

export async function clearPage(key) {
  const items = await loadItems(key);
  const vis = visibleLayerSet();
  const victims = items.filter(i => vis.has(i.layer || 'l1'));
  if (victims.length) commit({ key, type: 'remove', items: victims });
}

function visibleLayerSet() {
  return new Set((anno.score?.layers || [{ id: 'l1', visible: true }]).filter(l => l.visible).map(l => l.id));
}

// ------------------------- Rendering -------------------------
// geom: { fullW, fullH, offX, offY, w, h }
export function drawItems(ctx, items, geom, dpr, layers) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.setTransform(dpr, 0, 0, dpr, -geom.offX * dpr, -geom.offY * dpr);
  const visible = new Set((layers || []).filter(l => l.visible).map(l => l.id));
  for (const it of items) {
    if (layers && !visible.has(it.layer || 'l1')) continue;
    drawItem(ctx, it, geom.fullW, geom.fullH);
  }
}

export function drawItem(ctx, it, W, H) {
  ctx.save();
  ctx.globalAlpha = it.a ?? 1;
  ctx.strokeStyle = it.color; ctx.fillStyle = it.color;
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  switch (it.t) {
    case 'pen': drawPen(ctx, it, W, H); break;
    case 'hl': {
      ctx.lineWidth = it.w * W; ctx.lineCap = 'butt';
      ctx.beginPath();
      const p = it.pts;
      ctx.moveTo(p[0] * W, p[1] * H);
      for (let i = 3; i < p.length; i += 3) ctx.lineTo(p[i] * W, p[i + 1] * H);
      if (p.length === 3) ctx.lineTo(p[0] * W + 0.5, p[1] * H);
      ctx.stroke();
      break;
    }
    case 'line': case 'rect': case 'ellipse': {
      ctx.lineWidth = Math.max(0.6, it.w * W);
      const x1 = it.x1 * W, y1 = it.y1 * H, x2 = it.x2 * W, y2 = it.y2 * H;
      ctx.beginPath();
      if (it.t === 'line') { ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); }
      else if (it.t === 'rect') ctx.rect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
      else ctx.ellipse((x1 + x2) / 2, (y1 + y2) / 2, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }
    case 'text': {
      const size = it.size * W;
      ctx.font = `${it.bold ? 'bold ' : ''}${size}px -apple-system, "Helvetica Neue", Arial, sans-serif`;
      ctx.textBaseline = 'top';
      String(it.text).split('\n').forEach((line, i) => ctx.fillText(line, it.x * W, it.y * H + i * size * 1.2));
      break;
    }
    case 'stamp': drawStamp(ctx, it.sid, it.x * W, it.y * H, it.size * W, it.color); break;
  }
  ctx.restore();
}

function drawPen(ctx, it, W, H) {
  const p = it.pts;
  const base = it.w * W;
  if (p.length < 6) {
    ctx.beginPath(); ctx.arc(p[0] * W, p[1] * H, Math.max(0.5, base * (0.5 + p[2] * 0.5) / 2), 0, Math.PI * 2); ctx.fill();
    return;
  }
  // Variable-width stroke: quadratic segments through midpoints, width from pressure.
  let px = p[0] * W, py = p[1] * H;
  let mx = px, my = py;
  for (let i = 3; i < p.length; i += 3) {
    const x = p[i] * W, y = p[i + 1] * H;
    const nmx = (px + x) / 2, nmy = (py + y) / 2;
    ctx.lineWidth = Math.max(0.5, base * (0.45 + p[i + 2] * 0.9));
    ctx.beginPath();
    ctx.moveTo(mx, my);
    ctx.quadraticCurveTo(px, py, nmx, nmy);
    ctx.stroke();
    mx = nmx; my = nmy; px = x; py = y;
  }
  ctx.beginPath(); ctx.moveTo(mx, my); ctx.lineTo(px, py); ctx.stroke();
}

// ------------------------- Input -------------------------
// The viewer calls these with a "target": { key, geom, ink (canvas), live (canvas), dpr, toNorm(clientX, clientY) }
let drawing = null;

export function pointerDown(target, e) {
  const tool = anno.tool;
  const [x, y] = target.toNorm(e.clientX, e.clientY);
  const layer = anno.score?.activeLayer || 'l1';
  if (tool === 'text') { placeText(target, x, y); return false; }
  if (tool === 'stamp') {
    commit({ key: target.key, type: 'add', items: [{ id: uid(), t: 'stamp', layer, x, y, size: anno.stampSize, color: anno.color, a: 1, sid: anno.stamp }] });
    rememberStamp(anno.stamp);
    return false;
  }
  drawing = { target, tool, layer, x0: x, y0: y, pts: [x, y, pressure(e)], erased: [] };
  if (tool === 'eraser') eraseAt(target, x, y);
  drawLive();
  return true;
}

export function pointerMove(e) {
  if (!drawing) return;
  const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
  for (const ev of (evs.length ? evs : [e])) {
    const [x, y] = drawing.target.toNorm(ev.clientX, ev.clientY);
    if (drawing.tool === 'eraser') { eraseAt(drawing.target, x, y); continue; }
    const p = drawing.pts;
    const lx = p[p.length - 3], ly = p[p.length - 2];
    if (Math.abs(x - lx) + Math.abs(y - ly) < 0.0006) continue;
    p.push(x, y, pressure(ev));
  }
  drawLive();
}

export function pointerUp() {
  if (!drawing) return;
  const d = drawing; drawing = null;
  const live = d.target.live;
  live.getContext('2d').clearRect(0, 0, live.width, live.height);
  if (d.tool === 'eraser') {
    if (d.erased.length) {
      undoStack.push({ key: d.target.key, type: 'remove', items: d.erased });
      redoStack = [];
      persist(d.target.key);
    }
    return;
  }
  const item = buildItem(d);
  if (item) commit({ key: d.target.key, type: 'add', items: [item] });
}

export function cancelDrawing() {
  if (!drawing) return;
  const live = drawing.target.live;
  live.getContext('2d').clearRect(0, 0, live.width, live.height);
  drawing = null;
}

export function isDrawing() { return !!drawing; }

function pressure(e) {
  if (e.pointerType === 'pen') return e.pressure > 0 ? Math.min(1, e.pressure) : 0.5;
  return 0.5;
}

function buildItem(d) {
  const base = { id: uid(), layer: d.layer, color: anno.color, w: anno.w, a: anno.a };
  const p = d.pts;
  const lx = p[p.length - 3], ly = p[p.length - 2];
  switch (d.tool) {
    case 'pen': return { ...base, t: 'pen', pts: roundPts(p) };
    case 'hl': return { ...base, t: 'hl', pts: roundPts(straightenHl(p)) };
    case 'line': case 'rect': case 'ellipse':
      if (Math.abs(lx - d.x0) + Math.abs(ly - d.y0) < 0.003) return null;
      return { ...base, t: d.tool, x1: d.x0, y1: d.y0, x2: lx, y2: ly };
  }
  return null;
}

// Highlighter strokes that are nearly horizontal snap flat, like a ruler.
function straightenHl(p) {
  if (p.length < 6) return p;
  const x0 = p[0], y0 = p[1], x1 = p[p.length - 3], y1 = p[p.length - 2];
  let maxDev = 0;
  for (let i = 0; i < p.length; i += 3) maxDev = Math.max(maxDev, Math.abs(p[i + 1] - y0));
  if (Math.abs(x1 - x0) > 0.05 && maxDev < 0.006) {
    const y = (y0 + y1) / 2;
    return [x0, y, 0.5, x1, y, 0.5];
  }
  return p;
}

function roundPts(p) { return p.map(v => Math.round(v * 100000) / 100000); }

function drawLive() {
  const d = drawing;
  if (!d || d.tool === 'eraser') return;
  const { live, geom, dpr } = d.target;
  const ctx = live.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, live.width, live.height);
  ctx.setTransform(dpr, 0, 0, dpr, -geom.offX * dpr, -geom.offY * dpr);
  const it = buildItem({ ...d, pts: d.pts.length >= 3 ? d.pts : [d.x0, d.y0, 0.5] });
  if (it) drawItem(ctx, it, geom.fullW, geom.fullH);
  else if (d.tool === 'pen' || d.tool === 'hl') drawItem(ctx, { t: d.tool, pts: d.pts, color: anno.color, w: anno.w, a: anno.a }, geom.fullW, geom.fullH);
}

function eraseAt(target, x, y) {
  const items = cache.get(target.key) || [];
  const W = target.geom.fullW, H = target.geom.fullH;
  const r = 14; // px tolerance
  const vis = visibleLayerSet();
  const hit = [];
  for (const it of items) {
    if (!vis.has(it.layer || 'l1')) continue;
    if (hitTest(it, x * W, y * H, W, H, r)) hit.push(it);
  }
  if (!hit.length) return;
  const ids = new Set(hit.map(i => i.id));
  for (let i = items.length - 1; i >= 0; i--) if (ids.has(items[i].id)) items.splice(i, 1);
  drawing.erased.push(...hit);
  anno.onChange?.(target.key);
}

function distSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function hitTest(it, px, py, W, H, r) {
  switch (it.t) {
    case 'pen': case 'hl': {
      const p = it.pts; const rr = r + (it.w * W) / 2;
      if (p.length === 3) return Math.hypot(px - p[0] * W, py - p[1] * H) < rr;
      for (let i = 3; i < p.length; i += 3) if (distSeg(px, py, p[i - 3] * W, p[i - 2] * H, p[i] * W, p[i + 1] * H) < rr) return true;
      return false;
    }
    case 'line': return distSeg(px, py, it.x1 * W, it.y1 * H, it.x2 * W, it.y2 * H) < r;
    case 'rect': case 'ellipse': {
      const x1 = Math.min(it.x1, it.x2) * W - r, x2 = Math.max(it.x1, it.x2) * W + r;
      const y1 = Math.min(it.y1, it.y2) * H - r, y2 = Math.max(it.y1, it.y2) * H + r;
      return px > x1 && px < x2 && py > y1 && py < y2;
    }
    case 'text': {
      const size = it.size * W;
      const lines = String(it.text).split('\n');
      const w = Math.max(...lines.map(l => l.length)) * size * 0.6;
      return px > it.x * W - r && px < it.x * W + w + r && py > it.y * H - r && py < it.y * H + lines.length * size * 1.2 + r;
    }
    case 'stamp': return Math.hypot(px - it.x * W, py - it.y * H) < it.size * W * 0.7 + r;
  }
  return false;
}

async function placeText(target, x, y) {
  const items = cache.get(target.key) || [];
  const W = target.geom.fullW, H = target.geom.fullH;
  const existing = items.find(it => it.t === 'text' && hitTest(it, x * W, y * H, W, H, 4));
  const text = await promptDialog(existing ? 'Edit text' : 'Add text', existing?.text || '', { ok: existing ? 'Save' : 'Add', placeholder: 'e.g. breathe, watch conductor' });
  if (text == null) return;
  if (existing) {
    if (!text) commit({ key: target.key, type: 'remove', items: [existing] });
    else commit({ key: target.key, type: 'replace', before: [existing], after: [{ ...existing, text }] });
    return;
  }
  if (!text) return;
  commit({ key: target.key, type: 'add', items: [{ id: uid(), t: 'text', layer: anno.score?.activeLayer || 'l1', x, y, text, size: anno.textSize, color: anno.color, a: 1 }] });
}

function rememberStamp(id) {
  const recent = [id, ...(state.settings.recentStamps || []).filter(s => s !== id)].slice(0, 8);
  saveSettings({ recentStamps: recent });
}

// ------------------------- Toolbar -------------------------
let barEl = null;

export function buildToolbar(container, { onDone, onLayers }) {
  barEl = container;
  paintToolbar(onDone, onLayers);
}

export function refreshToolbar() {
  if (barEl && barEl._args) paintToolbar(...barEl._args);
}

function selectPreset(p) {
  anno.presetId = p.id; anno.tool = p.tool; anno.color = p.color; anno.w = p.w; anno.a = p.a;
}

function paintToolbar(onDone, onLayers) {
  const bar = barEl;
  bar._args = [onDone, onLayers];
  clear(bar);
  const tools = h('div', { class: 'anno-tools', role: 'toolbar', 'aria-label': 'Annotation tools' });
  for (const [id, label] of TOOLS) {
    const b = iconBtn('tool-' + id, label, () => {
      const wasHl = anno.tool === 'hl';
      anno.tool = id;
      if (wasHl && id !== 'hl' && id !== 'eraser') {
        // Stamps, text and shapes shouldn't inherit a translucent highlighter color.
        const pen = presets().find(x => x.tool === 'pen');
        if (pen) { anno.color = pen.color; anno.a = 1; anno.w = pen.w; anno.presetId = pen.id; }
      }
      if (id === 'pen' || id === 'hl') {
        const p = presets().find(x => x.tool === id && x.id === anno.presetId) || presets().find(x => x.tool === id);
        if (p) selectPreset(p);
      }
      if (id === 'stamp') openStampPicker();
      paintToolbar(onDone, onLayers);
    }, anno.tool === id ? 'on' : '');
    b.setAttribute('aria-pressed', String(anno.tool === id));
    tools.append(b);
  }

  const pre = h('div', { class: 'anno-presets' });
  for (const p of presets()) {
    const sw = h('button', {
      type: 'button', class: 'preset' + (anno.presetId === p.id && (anno.tool === p.tool) ? ' on' : ''),
      title: (p.tool === 'hl' ? 'Highlighter' : 'Pen') + ' preset', 'aria-label': (p.tool === 'hl' ? 'Highlighter' : 'Pen') + ' preset',
      onClick: () => {
        if (anno.presetId === p.id && anno.tool === p.tool) { editPreset(p, () => paintToolbar(onDone, onLayers)); return; }
        selectPreset(p); paintToolbar(onDone, onLayers);
      },
    });
    const dot = h('span', { class: 'preset-dot ' + p.tool });
    dot.style.background = p.color;
    dot.style.opacity = String(p.tool === 'hl' ? Math.max(0.5, p.a) : p.a);
    dot.style.height = Math.max(4, Math.min(16, p.w * 2000)) + 'px';
    sw.append(dot);
    pre.append(sw);
  }
  pre.append(iconBtn('plus', 'Save current as preset', () => {
    const list = [...presets(), { id: uid(), tool: anno.tool === 'hl' ? 'hl' : 'pen', color: anno.color, w: anno.w, a: anno.a }];
    saveSettings({ presets: list }); paintToolbar(onDone, onLayers);
  }, 'small'));

  const color = h('input', { type: 'color', class: 'color-well', value: anno.color, title: 'Color', 'aria-label': 'Color', onInput: (e) => { anno.color = e.target.value; } });
  const width = h('input', {
    type: 'range', class: 'range', min: '0.0008', max: anno.tool === 'hl' ? '0.04' : '0.012', step: '0.0002', value: String(anno.w),
    title: 'Thickness', 'aria-label': 'Thickness', onInput: (e) => { anno.w = Number(e.target.value); },
  });
  const opacity = h('input', { type: 'range', class: 'range', min: '0.1', max: '1', step: '0.05', value: String(anno.a), title: 'Opacity', 'aria-label': 'Opacity', onInput: (e) => { anno.a = Number(e.target.value); } });

  const extra = h('div', { class: 'anno-extra' });
  if (anno.tool === 'stamp') {
    extra.append(h('button', { type: 'button', class: 'stamp-current', title: 'Choose stamp', onClick: openStampPicker }, stampPreview(anno.stamp, 30, document.documentElement.dataset.theme === 'light' ? '#111' : '#f2f2f5')));
    extra.append(h('label', { class: 'mini-label' }, 'Size', h('input', { type: 'range', class: 'range', min: '0.015', max: '0.09', step: '0.005', value: String(anno.stampSize), onInput: (e) => { anno.stampSize = Number(e.target.value); } })));
  } else if (anno.tool === 'text') {
    extra.append(h('label', { class: 'mini-label' }, 'Size', h('input', { type: 'range', class: 'range', min: '0.012', max: '0.06', step: '0.002', value: String(anno.textSize), onInput: (e) => { anno.textSize = Number(e.target.value); } })));
  } else if (anno.tool !== 'eraser') {
    extra.append(h('label', { class: 'mini-label' }, 'Size', width), h('label', { class: 'mini-label' }, 'Opacity', opacity));
  }

  const actions = h('div', { class: 'anno-actions' },
    color,
    iconBtn('undo', 'Undo', undo),
    iconBtn('redo', 'Redo', redo),
    iconBtn('layers', 'Layers', onLayers),
    btn('Done', onDone, { class: 'primary done' }));

  bar.append(tools, pre, extra, actions);
}

function editPreset(p, repaint) {
  openPanel({
    title: 'Edit preset',
    render: (nav) => {
      const color = h('input', { type: 'color', class: 'color-well big', value: p.color });
      const w = h('input', { type: 'range', class: 'range', min: '0.0008', max: p.tool === 'hl' ? '0.04' : '0.012', step: '0.0002', value: String(p.w) });
      const a = h('input', { type: 'range', class: 'range', min: '0.1', max: '1', step: '0.05', value: String(p.a) });
      const save = (list) => { saveSettings({ presets: list }); repaint(); nav.close(); };
      return h('div', { class: 'form' },
        h('label', { class: 'form-row' }, h('span', { class: 'form-label' }, 'Tool'), h('span', null, p.tool === 'hl' ? 'Highlighter' : 'Pen')),
        h('label', { class: 'form-row' }, h('span', { class: 'form-label' }, 'Color'), color),
        h('label', { class: 'form-row' }, h('span', { class: 'form-label' }, 'Thickness'), w),
        h('label', { class: 'form-row' }, h('span', { class: 'form-label' }, 'Opacity'), a),
        h('div', { class: 'form-actions' },
          btn('Delete', () => save(presets().filter(x => x.id !== p.id)), { class: 'danger' }),
          btn('Duplicate', () => save([...presets(), { ...p, id: uid() }])),
          btn('Save', () => {
            const np = { ...p, color: color.value, w: Number(w.value), a: Number(a.value) };
            selectPreset(np);
            save(presets().map(x => x.id === p.id ? np : x));
          }, { class: 'primary' })));
    },
  }, { id: 'preset', side: 'right' });
}

export function openStampPicker() {
  openPanel({
    title: 'Stamps',
    render: (nav) => {
      const wrap = h('div', { class: 'stamp-picker' });
      const recent = state.settings.recentStamps || [];
      const groups = new Map();
      if (recent.length) groups.set('Recent', recent.map(id => STAMPS.find(s => s.id === id)).filter(Boolean));
      for (const s of STAMPS) { if (!groups.has(s.group)) groups.set(s.group, []); groups.get(s.group).push(s); }
      const dark = document.documentElement.dataset.theme !== 'light';
      for (const [g, list] of groups) {
        wrap.append(h('h3', { class: 'section-title' }, g));
        const grid = h('div', { class: 'stamp-grid' });
        for (const s of list) {
          grid.append(h('button', {
            type: 'button', class: 'stamp-cell' + (anno.stamp === s.id ? ' on' : ''), title: s.id, 'aria-label': 'Stamp ' + s.id,
            onClick: () => { anno.stamp = s.id; anno.tool = 'stamp'; refreshToolbar(); nav.close(); },
          }, stampPreview(s.id, 36, dark ? '#f2f2f5' : '#111')));
        }
        wrap.append(grid);
      }
      return wrap;
    },
  }, { id: 'stamps', side: 'right' });
}

// ------------------------- Layers -------------------------
export function openLayers(score, onChanged) {
  openPanel({
    title: 'Layers',
    actions: (nav) => iconBtn('plus', 'Add layer', async () => {
      const name = await promptDialog('Layer name', `Layer ${score.layers.length + 1}`);
      if (!name) return;
      const l = { id: uid(), name, visible: true };
      score.layers.push(l); score.activeLayer = l.id;
      await saveScore(score); onChanged(); nav.refresh();
    }),
    render: (nav) => {
      const list = h('div', { class: 'list' });
      for (const l of score.layers) {
        const vis = h('input', { type: 'checkbox', class: 'switch', checked: l.visible, 'aria-label': 'Show ' + l.name, onChange: async () => { l.visible = vis.checked; await saveScore(score); onChanged(); } });
        list.append(h('div', { class: 'list-row' + (score.activeLayer === l.id ? ' selected' : '') },
          h('button', { type: 'button', class: 'list-main', onClick: async () => { score.activeLayer = l.id; l.visible = true; await saveScore(score); onChanged(); nav.refresh(); } },
            h('span', { class: 'row-title' }, l.name),
            h('span', { class: 'row-sub' }, score.activeLayer === l.id ? 'Drawing on this layer' : 'Tap to draw on this layer')),
          vis,
          iconBtn('more', 'Rename or delete layer', async () => {
            const name = await promptDialog('Rename layer (clear the name to delete it)', l.name, { ok: 'Save' });
            if (name == null) return;
            if (name === '') {
              if (score.layers.length === 1) { toast('A score needs at least one layer'); return; }
              if (!await confirmDialog(`Delete “${l.name}” and all of its annotations?`, { ok: 'Delete', danger: true })) return;
              await deleteLayer(score, l.id);
            } else l.name = name;
            await saveScore(score); onChanged(); nav.refresh();
          })));
      }
      return h('div', null, list, h('p', { class: 'hint' }, 'Hidden layers are kept but not shown or exported. New marks go on the highlighted layer.'));
    },
  }, { id: 'layers', side: 'right' });
}

async function deleteLayer(score, layerId) {
  score.layers = score.layers.filter(l => l.id !== layerId);
  if (score.activeLayer === layerId) score.activeLayer = score.layers[0].id;
  const recs = await db.getPrefix('annotations', score.id + ':');
  for (const r of recs) {
    const items = r.items.filter(i => (i.layer || 'l1') !== layerId);
    cache.set(r.key, items);
    if (items.length) await db.put('annotations', { key: r.key, items });
    else await db.delete('annotations', r.key);
  }
}
