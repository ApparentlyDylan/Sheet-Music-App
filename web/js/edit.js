// Score editing: Rearrange (reorder/duplicate/delete/extract pages), Crop, Export.
import { h, clear, openPanel, btn, iconBtn, toast, confirmDialog, promptDialog, shareOrDownload, safeFilename } from './ui.js';
import { state, saveScore, pageOrder, newScore } from './store.js';
import { thumbnail, renderToCanvas, purgeAllCanvases } from './pdf.js';
import { db } from './db.js';
import * as A from './annotate.js';
import { STAMP_MAP } from './stamps.js';

// ---------------- Rearrange ----------------
export function openRearrange(score, onDone) {
  let order = [...pageOrder(score)];
  const selected = new Set();
  openPanel({
    title: 'Rearrange',
    actions: () => btn('Save', async () => {
      if (!order.length) { toast('A score needs at least one page'); return; }
      score.pageOrder = order;
      score.lastPage = Math.min(score.lastPage || 0, order.length - 1);
      await saveScore(score);
      purgeAllCanvases();
      toast('Pages rearranged');
      onDone?.();
      document.querySelector('.panel .close')?.click();
    }, { class: 'primary small' }),
    render: (nav) => {
      const grid = h('div', { class: 'rearrange-grid' });
      const paint = () => {
        clear(grid);
        order.forEach((src, i) => {
          const img = h('img', { alt: '', draggable: 'false' });
          thumbnail(score.fileId, src).then(u => { img.src = u; }).catch(() => {});
          const cell = h('div', { class: 'ra-cell' + (selected.has(i) ? ' selected' : ''), dataset: { i: String(i) }, role: 'button', 'aria-label': `Page ${i + 1} (original ${src + 1})`, tabindex: '0' },
            img, h('span', { class: 'ra-n' }, String(i + 1)), src !== i ? h('span', { class: 'ra-src' }, 'orig. ' + (src + 1)) : null);
          grid.append(cell);
        });
      };
      // Drag to reorder (pointer-based, works with touch & Pencil). Tap toggles selection.
      let drag = null;
      grid.addEventListener('pointerdown', (e) => {
        const cell = e.target.closest('.ra-cell'); if (!cell) return;
        drag = { from: Number(cell.dataset.i), x: e.clientX, y: e.clientY, moved: false, cell, id: e.pointerId, timer: null };
        grid.setPointerCapture(e.pointerId);
      });
      grid.addEventListener('pointermove', (e) => {
        if (!drag) return;
        if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 10) return;
        drag.moved = true;
        drag.cell.classList.add('dragging');
        drag.cell.style.transform = `translate(${e.clientX - drag.x}px, ${e.clientY - drag.y}px)`;
        const over = document.elementsFromPoint(e.clientX, e.clientY).find(el => el.classList?.contains('ra-cell') && el !== drag.cell);
        for (const c of grid.children) c.classList.remove('drop-target');
        over?.classList.add('drop-target');
        drag.to = over ? Number(over.dataset.i) : null;
        // autoscroll
        const body = grid.closest('.panel-body'); const r = body.getBoundingClientRect();
        if (e.clientY > r.bottom - 60) body.scrollTop += 12; else if (e.clientY < r.top + 60) body.scrollTop -= 12;
      });
      grid.addEventListener('pointerup', () => {
        if (!drag) return;
        const d = drag; drag = null;
        if (!d.moved) { selected.has(d.from) ? selected.delete(d.from) : selected.add(d.from); paint(); bar(); return; }
        if (d.to != null && d.to !== d.from) {
          const [m] = order.splice(d.from, 1);
          order.splice(d.to, 0, m);
          selected.clear();
        }
        paint(); bar();
      });
      grid.addEventListener('pointercancel', () => { drag = null; paint(); });

      const tools = h('div', { class: 'ra-tools' });
      const bar = () => {
        clear(tools);
        const n = selected.size;
        const sel = [...selected].sort((a, b) => a - b);
        tools.append(h('span', { class: 'mini' }, n ? `${n} selected` : 'Tap pages to select · drag to move'),
          btn('Duplicate', () => { const copies = sel.map(i => order[i]); order.splice(sel[sel.length - 1] + 1, 0, ...copies); selected.clear(); paint(); bar(); }, { disabled: !n, class: 'small' }),
          btn('Delete', () => { order = order.filter((_, i) => !selected.has(i)); selected.clear(); paint(); bar(); }, { disabled: !n, class: 'small danger' }),
          btn('Extract to new score', async () => {
            const title = await promptDialog('New score title', score.title + ' (excerpt)', { ok: 'Create' });
            if (!title) return;
            const s2 = newScore({ title, fileId: score.fileId, pageCount: score.pageCount, pageOrder: sel.map(i => order[i]), composers: [...score.composers], genres: [...score.genres], education: [...(score.education || [])], tags: [...score.tags] });
            await saveScore(s2);
            toast('Created “' + title + '”');
          }, { disabled: !n, class: 'small' }),
          btn('Reset', () => { order = Array.from({ length: score.pageCount }, (_, i) => i); selected.clear(); paint(); bar(); }, { class: 'small' }));
      };
      paint(); bar();
      return h('div', null, tools, grid, h('p', { class: 'hint' }, 'Annotations stay attached to their pages. Your original PDF is never modified; “Reset” restores the original order.'));
    },
  }, { id: 'rearrange', side: 'center', width: 'min(900px, 100vw)', modal: true });
}

// ---------------- Crop ----------------
export async function openCrop(score, src, onDone) {
  const canvas = await renderToCanvas(score.fileId, src, 900);
  const crop = { ...(score.crop?.pages?.[src] || score.crop?.all || { t: 0, r: 0, b: 0, l: 0 }) };
  openPanel({
    title: 'Crop margins',
    render: (nav) => {
      canvas.className = 'crop-canvas';
      const stage = h('div', { class: 'crop-stage' }, canvas);
      const box = h('div', { class: 'crop-box' });
      const shade = ['t', 'r', 'b', 'l'].map(k => h('div', { class: 'crop-shade ' + k }));
      const handles = ['nw', 'ne', 'sw', 'se', 'n', 's', 'e', 'w'].map(k => h('div', { class: 'crop-handle ' + k, dataset: { k } }));
      box.append(...handles);
      stage.append(...shade, box);
      const place = () => {
        Object.assign(box.style, { left: crop.l * 100 + '%', top: crop.t * 100 + '%', right: crop.r * 100 + '%', bottom: crop.b * 100 + '%' });
        Object.assign(shade[0].style, { left: 0, right: 0, top: 0, height: crop.t * 100 + '%' });
        Object.assign(shade[2].style, { left: 0, right: 0, bottom: 0, height: crop.b * 100 + '%' });
        Object.assign(shade[3].style, { left: 0, top: crop.t * 100 + '%', bottom: crop.b * 100 + '%', width: crop.l * 100 + '%' });
        Object.assign(shade[1].style, { right: 0, top: crop.t * 100 + '%', bottom: crop.b * 100 + '%', width: crop.r * 100 + '%' });
      };
      place();
      let drag = null;
      stage.addEventListener('pointerdown', (e) => { const k = e.target.dataset?.k; if (!k) return; drag = k; stage.setPointerCapture(e.pointerId); e.preventDefault(); });
      stage.addEventListener('pointermove', (e) => {
        if (!drag) return;
        const r = canvas.getBoundingClientRect();
        const x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
        const y = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
        if (drag.includes('w')) crop.l = Math.min(x, 0.9 - crop.r);
        if (drag.includes('e')) crop.r = Math.min(1 - x, 0.9 - crop.l);
        if (drag.includes('n')) crop.t = Math.min(y, 0.9 - crop.b);
        if (drag.includes('s')) crop.b = Math.min(1 - y, 0.9 - crop.t);
        place();
      });
      stage.addEventListener('pointerup', () => { drag = null; });
      const save = async (all) => {
        score.crop = score.crop || { all: null, pages: {} };
        const c = { t: +crop.t.toFixed(4), r: +crop.r.toFixed(4), b: +crop.b.toFixed(4), l: +crop.l.toFixed(4) };
        if (all) { score.crop.all = c; score.crop.pages = {}; }
        else score.crop.pages = { ...score.crop.pages, [src]: c };
        await saveScore(score);
        purgeAllCanvases();
        nav.close(); onDone?.();
      };
      return h('div', null, stage,
        h('div', { class: 'form-actions' },
          btn('Auto-detect', () => { Object.assign(crop, autoCrop(canvas)); place(); }, { class: 'small' }),
          btn('Remove crop', async () => {
            score.crop = { all: null, pages: {} }; await saveScore(score); purgeAllCanvases(); nav.close(); onDone?.();
          }, { class: 'small' }),
          btn('This page', () => save(false), { class: 'small' }),
          btn('All pages', () => save(true), { class: 'primary' })));
    },
  }, { id: 'crop', side: 'center', width: 'min(720px, 100vw)', modal: true });
}

// Find the bounding box of non-white content, with a small margin.
function autoCrop(canvas) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const { width: w, height: hh } = canvas;
  const d = ctx.getImageData(0, 0, w, hh).data;
  let minX = w, minY = hh, maxX = 0, maxY = 0;
  for (let y = 0; y < hh; y += 2) {
    for (let x = 0; x < w; x += 2) {
      const i = (y * w + x) * 4;
      if (d[i] + d[i + 1] + d[i + 2] < 600) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
    }
  }
  if (maxX <= minX || maxY <= minY) return { t: 0, r: 0, b: 0, l: 0 };
  const m = 0.012;
  return {
    l: Math.max(0, minX / w - m), r: Math.max(0, 1 - maxX / w - m),
    t: Math.max(0, minY / hh - m), b: Math.max(0, 1 - maxY / hh - m),
  };
}

// ---------------- Export ----------------
export async function exportScore(score, { annotations = true, range = null } = {}) {
  toast('Preparing PDF…', 6000);
  const { PDFDocument } = await import('../vendor/pdflib/pdf-lib.esm.min.js');
  const rec = await db.get('files', score.fileId);
  const srcBytes = new Uint8Array(await rec.blob.arrayBuffer());
  const srcDoc = await PDFDocument.load(srcBytes, { ignoreEncryption: true, updateMetadata: false });
  const out = await PDFDocument.create();
  let order = pageOrder(score);
  if (range) order = order.slice(range.start, range.end + 1);
  const copied = await out.copyPages(srcDoc, order);
  const visible = new Set(score.layers.filter(l => l.visible).map(l => l.id));
  for (let i = 0; i < copied.length; i++) {
    const page = out.addPage(copied[i]);
    if (!annotations) continue;
    const items = (await A.loadItems(A.pageKey(score.id, order[i]))).filter(it => visible.has(it.layer || 'l1'));
    if (!items.length) continue;
    const { width, height } = page.getSize();
    const rot = page.getRotation().angle % 360;
    const vw = rot % 180 ? height : width, vh = rot % 180 ? width : height;
    const scale = 3; // overlay resolution
    const c = document.createElement('canvas');
    c.width = Math.round(vw * scale); c.height = Math.round(vh * scale);
    const ctx = c.getContext('2d');
    for (const it of items) A.drawItem(ctx, it, c.width, c.height);
    const png = await out.embedPng(new Uint8Array(await (await new Promise(r => c.toBlob(r, 'image/png'))).arrayBuffer()));
    c.width = 0; c.height = 0;
    // Map the visual (rotated) overlay into the page's unrotated coordinate space.
    const opts = rot === 90 ? { x: width, y: 0, width: vw, height: vh, rotate: deg(90) }
      : rot === 180 ? { x: width, y: height, width: vw, height: vh, rotate: deg(180) }
        : rot === 270 ? { x: 0, y: height, width: vw, height: vh, rotate: deg(270) }
          : { x: 0, y: 0, width, height };
    page.drawImage(png, opts);
  }
  out.setTitle(score.title || 'Score');
  if (score.composers?.length) out.setAuthor(score.composers.join(', '));
  out.setProducer('Stave');
  const bytes = await out.save();
  const blob = new Blob([bytes], { type: 'application/pdf' });
  await shareOrDownload(blob, safeFilename(score.title) + '.pdf');
}

function deg(n) { return { type: 'degrees', angle: n }; }

export async function exportOriginal(score) {
  const rec = await db.get('files', score.fileId);
  await shareOrDownload(new Blob([rec.blob], { type: 'application/pdf' }), safeFilename(score.title) + '.pdf');
}

export { STAMP_MAP };
