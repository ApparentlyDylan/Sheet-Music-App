// Darkroom: turn photos/scans into a clean PDF score (rotate, crop, B&W filter).
import { h, clear, openPanel, btn, iconBtn, segmented, toast, pickFiles, promptDialog } from './ui.js';
import { importPdfBytes } from './importer.js';

const MAX_EDGE = 2200;

export function openDarkroom(initialFiles = [], onDone) {
  const pages = [];
  let sel = 0;
  const addFiles = async (files) => {
    for (const f of files) {
      if (!f.type.startsWith('image/')) continue;
      try {
        const bmp = await createImageBitmap(f, { imageOrientation: 'from-image' });
        pages.push({ bmp, rot: 0, filter: 'enhance', threshold: 0.55, crop: { l: 0, t: 0, r: 1, b: 1 } });
      } catch { toast('Could not read ' + f.name); }
    }
  };

  const nav = openPanel({
    title: 'Darkroom',
    render: (nav) => {
      const root = h('div', { class: 'darkroom' });
      const strip = h('div', { class: 'dr-strip' });
      pages.forEach((p, i) => {
        const c = preview(p, 90);
        strip.append(h('button', { type: 'button', class: 'dr-thumb' + (i === sel ? ' on' : ''), 'aria-label': 'Page ' + (i + 1), onClick: () => { sel = i; nav.refresh(); } }, c, h('span', null, String(i + 1))));
      });
      strip.append(h('div', { class: 'dr-add' },
        btn('Camera', async () => { await addFiles(await pickFiles('image/*', false, 'environment')); sel = pages.length - 1; nav.refresh(); }, { icon: 'camera', class: 'small' }),
        btn('Photos', async () => { await addFiles(await pickFiles('image/*', true)); sel = Math.max(0, pages.length - 1); nav.refresh(); }, { icon: 'image', class: 'small' })));
      root.append(strip);

      const p = pages[sel];
      if (!p) {
        root.append(h('p', { class: 'hint center' }, 'Take photos of your sheet music or choose them from your library. Each photo becomes a page.'));
        return root;
      }
      const editor = buildEditor(p, () => nav.refresh());
      root.append(editor,
        h('div', { class: 'btn-row' },
          segmented([['original', 'Original'], ['gray', 'Gray'], ['enhance', 'Enhance'], ['bw', 'B&W']], p.filter, (v) => { p.filter = v; nav.refresh(); }),
        ),
        p.filter === 'bw' ? h('label', { class: 'mini-label' }, 'Threshold', h('input', { type: 'range', class: 'range wide', min: '0.3', max: '0.8', step: '0.01', value: String(p.threshold), onChange: (e) => { p.threshold = Number(e.target.value); nav.refresh(); } })) : "",
        h('div', { class: 'btn-row' },
          iconBtn('rotate', 'Rotate', () => { p.rot = (p.rot + 90) % 360; p.crop = { l: 0, t: 0, r: 1, b: 1 }; nav.refresh(); }),
          btn('Reset crop', () => { p.crop = { l: 0, t: 0, r: 1, b: 1 }; nav.refresh(); }, { class: 'small' }),
          iconBtn('left', 'Move earlier', () => { if (sel > 0) { [pages[sel - 1], pages[sel]] = [pages[sel], pages[sel - 1]]; sel--; nav.refresh(); } }),
          iconBtn('right', 'Move later', () => { if (sel < pages.length - 1) { [pages[sel + 1], pages[sel]] = [pages[sel], pages[sel + 1]]; sel++; nav.refresh(); } }),
          iconBtn('trash', 'Remove page', () => { pages.splice(sel, 1); sel = Math.max(0, sel - 1); nav.refresh(); })),
        h('div', { class: 'form-actions' },
          btn(`Create score (${pages.length} page${pages.length === 1 ? '' : 's'})`, async (e) => {
            const title = await promptDialog('Score title', 'Scanned score', { ok: 'Create' });
            if (title == null) return;
            e.target.closest('button').disabled = true;
            try {
              toast('Creating PDF…');
              const bytes = await buildPdf(pages);
              const score = await importPdfBytes(bytes, title + '.pdf', { title: title || 'Scanned score' });
              toast('Score created');
              nav.close();
              onDone?.(score);
            } catch (err) { toast('Could not create PDF: ' + err.message, 4000); e.target.closest('button').disabled = false; }
          }, { class: 'primary' })));
      return root;
    },
  }, { id: 'darkroom', side: 'center', width: 'min(760px, 100vw)', modal: true });
  if (initialFiles.length) addFiles(initialFiles).then(() => nav?.refresh());
}

// Draw the processed page (rotation + crop + filter) into a canvas.
function processed(p, maxEdge) {
  const rotated = p.rot % 180 !== 0;
  const sw = rotated ? p.bmp.height : p.bmp.width;
  const sh = rotated ? p.bmp.width : p.bmp.height;
  const cw = (p.crop.r - p.crop.l) * sw, ch = (p.crop.b - p.crop.t) * sh;
  const scale = Math.min(1, maxEdge / Math.max(cw, ch));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(cw * scale)); c.height = Math.max(1, Math.round(ch * scale));
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.scale(scale, scale);
  ctx.translate(-p.crop.l * sw, -p.crop.t * sh);
  ctx.translate(sw / 2, sh / 2);
  ctx.rotate((p.rot * Math.PI) / 180);
  ctx.drawImage(p.bmp, -p.bmp.width / 2, -p.bmp.height / 2);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  applyFilter(ctx, c.width, c.height, p.filter, p.threshold);
  return c;
}

function applyFilter(ctx, w, h, filter, threshold) {
  if (filter === 'original') return;
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  // luminance histogram for auto-levels
  let lo = 255, hi = 0;
  if (filter === 'enhance' || filter === 'bw') {
    const hist = new Uint32Array(256);
    for (let i = 0; i < d.length; i += 16) hist[(d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0]++;
    const total = d.length / 16; let acc = 0;
    for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc > total * 0.01) { lo = i; break; } }
    acc = 0;
    for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc > total * 0.08) { hi = i; break; } }
    if (hi - lo < 30) { lo = 0; hi = 255; }
  }
  const t = threshold * 255;
  for (let i = 0; i < d.length; i += 4) {
    let y = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
    if (filter === 'enhance' || filter === 'bw') y = Math.max(0, Math.min(255, ((y - lo) / (hi - lo)) * 255));
    if (filter === 'enhance') y = y > 200 ? 255 : y < 60 ? y * 0.7 : y;
    if (filter === 'bw') y = y > t ? 255 : 0;
    d[i] = d[i + 1] = d[i + 2] = y;
  }
  ctx.putImageData(img, 0, 0);
}

function preview(p, px) {
  const c = processed({ ...p, filter: 'original' }, px * 2);
  c.className = 'dr-prev';
  return c;
}

function buildEditor(p, onChange) {
  const c = processed(p, 1100);
  c.className = 'dr-canvas';
  const wrap = h('div', { class: 'dr-editor' });
  const stage = h('div', { class: 'dr-stage' }, c);
  // Crop handles operate on normalized coordinates of the rotated full image.
  const box = h('div', { class: 'dr-crop' });
  const handles = ['nw', 'ne', 'sw', 'se'].map(k => h('div', { class: 'dr-handle ' + k, dataset: { k } }));
  box.append(...handles);
  // Show the full (uncropped) image under the crop box while editing.
  const full = processed({ ...p, crop: { l: 0, t: 0, r: 1, b: 1 } }, 1100);
  full.className = 'dr-canvas';
  clear(stage); stage.append(full, box);
  const place = () => {
    Object.assign(box.style, { left: p.crop.l * 100 + '%', top: p.crop.t * 100 + '%', width: (p.crop.r - p.crop.l) * 100 + '%', height: (p.crop.b - p.crop.t) * 100 + '%' });
  };
  place();
  let drag = null;
  stage.addEventListener('pointerdown', (e) => {
    const k = e.target.dataset?.k;
    if (!k) return;
    stage.setPointerCapture(e.pointerId);
    drag = k; e.preventDefault();
  });
  stage.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const r = full.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    const y = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
    if (drag.includes('w')) p.crop.l = Math.min(x, p.crop.r - 0.05);
    if (drag.includes('e')) p.crop.r = Math.max(x, p.crop.l + 0.05);
    if (drag.includes('n')) p.crop.t = Math.min(y, p.crop.b - 0.05);
    if (drag.includes('s')) p.crop.b = Math.max(y, p.crop.t + 0.05);
    place();
  });
  stage.addEventListener('pointerup', () => { if (drag) { drag = null; onChange(); } });
  wrap.append(stage, h('div', { class: 'dr-result' }, h('div', { class: 'mini' }, 'Result'), c));
  return wrap;
}

async function buildPdf(pages) {
  const { PDFDocument } = await import('../vendor/pdflib/pdf-lib.esm.min.js');
  const pdf = await PDFDocument.create();
  for (const p of pages) {
    const c = processed(p, MAX_EDGE);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', p.filter === 'bw' ? 0.85 : 0.82));
    const jpg = await pdf.embedJpg(new Uint8Array(await blob.arrayBuffer()));
    // Letter-width page (612pt), height from aspect ratio.
    const w = 612, hh = (c.height / c.width) * w;
    const page = pdf.addPage([w, hh]);
    page.drawImage(jpg, { x: 0, y: 0, width: w, height: hh });
    c.width = 0; c.height = 0;
  }
  pdf.setProducer('Stave Darkroom');
  return pdf.save();
}
