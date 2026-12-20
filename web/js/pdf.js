// PDF loading + rendering with an LRU canvas cache so page turns are instant.
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';
import { db } from './db.js';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;

const base = new URL('../vendor/pdfjs/', import.meta.url).href;
const docCache = new Map();   // fileId -> Promise<PDFDocumentProxy>
const MAX_DOCS = 4;

export async function loadPdfBytes(bytes) {
  // Used at import time to validate and count pages. Copy so the caller keeps its buffer.
  const task = pdfjs.getDocument({ ...docOptions(), data: bytes.slice(0) });
  const doc = await task.promise;
  return doc;
}

function docOptions() {
  return {
    cMapUrl: base + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: base + 'standard_fonts/',
    wasmUrl: base + 'wasm/',
    iccUrl: base + 'iccs/',
    enableXfa: false,
    isOffscreenCanvasSupported: true,
    // No scripting, no external links: we only rasterize.
  };
}

export function getDoc(fileId) {
  if (docCache.has(fileId)) {
    const p = docCache.get(fileId);
    docCache.delete(fileId); docCache.set(fileId, p); // LRU bump
    return p;
  }
  const p = (async () => {
    const rec = await db.get('files', fileId);
    if (!rec) throw new Error('File missing from library');
    const data = new Uint8Array(await rec.blob.arrayBuffer());
    return pdfjs.getDocument({ ...docOptions(), data }).promise;
  })();
  p.catch(() => docCache.delete(fileId));
  docCache.set(fileId, p);
  while (docCache.size > MAX_DOCS) {
    const [k, old] = docCache.entries().next().value;
    docCache.delete(k);
    old.then(d => d.loadingTask.destroy()).catch(() => {});
    purgeCanvases(k);
  }
  return p;
}

export async function closeDoc(fileId) {
  const p = docCache.get(fileId);
  docCache.delete(fileId);
  purgeCanvases(fileId);
  if (p) (await p.catch(() => null))?.loadingTask.destroy();
}

// Page size in PDF points (unrotated by us; includes intrinsic /Rotate).
const sizeCache = new Map();
export async function pageSize(fileId, srcIndex) {
  const key = fileId + ':' + srcIndex;
  if (sizeCache.has(key)) return sizeCache.get(key);
  const doc = await getDoc(fileId);
  const page = await doc.getPage(srcIndex + 1);
  const vp = page.getViewport({ scale: 1 });
  const s = { w: vp.width, h: vp.height };
  sizeCache.set(key, s);
  return s;
}

// ---- canvas LRU ----
const canvasCache = new Map(); // key -> {canvas, promise}
let MAX_CANVASES = 6;
export function setCanvasBudget(n) { MAX_CANVASES = n; }

function purgeCanvases(fileId) {
  for (const [k, v] of canvasCache) {
    if (k.startsWith(fileId + ':')) { release(v); canvasCache.delete(k); }
  }
}
function release(entry) {
  entry.dead = true;
  entry.task?.cancel?.();
  if (entry.canvas && !entry.canvas.isConnected) { entry.canvas.width = 0; entry.canvas.height = 0; }
  else if (entry.canvas) entry.canvas.dataset.orphan = '1'; // on screen: the viewer frees it when it leaves
}
export function purgeAllCanvases() {
  for (const [k, v] of canvasCache) { release(v); canvasCache.delete(k); }
}

// Serialize renders: one at a time, high-priority first, so the current page
// never waits behind prefetches.
const queue = [];
let running = false;
function enqueue(job, priority) {
  return new Promise((resolve, reject) => {
    queue.push({ job, priority, resolve, reject });
    queue.sort((a, b) => b.priority - a.priority);
    pump();
  });
}
async function pump() {
  if (running) return;
  const next = queue.shift();
  if (!next) return;
  running = true;
  try { next.resolve(await next.job()); } catch (e) { next.reject(e); }
  running = false;
  pump();
}

/**
 * Render a page region to a canvas.
 * geom: { fullW, fullH, offX, offY, w, h } in CSS px — full page size and the visible (cropped) region.
 */
export function renderPage(fileId, srcIndex, geom, dpr, { priority = 1, tone = 'normal' } = {}) {
  const key = `${fileId}:${srcIndex}:${Math.round(geom.fullW)}:${Math.round(geom.offX)}:${Math.round(geom.offY)}:${Math.round(geom.w)}x${Math.round(geom.h)}@${dpr}`;
  const hit = canvasCache.get(key);
  if (hit) {
    canvasCache.delete(key); canvasCache.set(key, hit);
    return hit.promise;
  }
  const entry = {};
  entry.promise = enqueue(async () => {
    if (entry.dead) throw new Error('cancelled');
    const doc = await getDoc(fileId);
    const page = await doc.getPage(srcIndex + 1);
    const vp1 = page.getViewport({ scale: 1 });
    const scale = (geom.fullW / vp1.width) * dpr;
    const viewport = page.getViewport({ scale, offsetX: -geom.offX * dpr, offsetY: -geom.offY * dpr });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(geom.w * dpr));
    canvas.height = Math.max(1, Math.round(geom.h * dpr));
    canvas.className = 'page-canvas';
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const task = page.render({ canvasContext: ctx, canvas, viewport, annotationMode: pdfjs.AnnotationMode.ENABLE, background: '#ffffff' });
    entry.task = task;
    await task.promise;
    entry.canvas = canvas;
    return canvas;
  }, priority);
  entry.promise.catch(() => canvasCache.delete(key));
  canvasCache.set(key, entry);
  while (canvasCache.size > MAX_CANVASES) {
    const [k, old] = canvasCache.entries().next().value;
    if (old.canvas?.isConnected) { // keep visible canvases; move to back
      canvasCache.delete(k); canvasCache.set(k, old);
      if ([...canvasCache.values()].every(v => v.canvas?.isConnected)) break;
      continue;
    }
    canvasCache.delete(k);
    release(old);
  }
  return entry.promise;
}

// Thumbnails: rendered small, cached as JPEG blobs in IDB per file+page.
const thumbMem = new Map();
export async function thumbnail(fileId, srcIndex, width = 160) {
  const key = `${fileId}:${srcIndex}:${width}`;
  if (thumbMem.has(key)) return thumbMem.get(key);
  const p = (async () => {
    const rec = await db.get('thumbs', key);
    if (rec) return URL.createObjectURL(rec.blob);
    const blob = await enqueue(async () => {
      const doc = await getDoc(fileId);
      const page = await doc.getPage(srcIndex + 1);
      const vp1 = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: (width * 2) / vp1.width });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(vp.width); canvas.height = Math.round(vp.height);
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, canvas, viewport: vp }).promise;
      const b = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.72));
      canvas.width = 0; canvas.height = 0;
      return b;
    }, 0);
    db.put('thumbs', { key, blob }).catch(() => {});
    return URL.createObjectURL(blob);
  })();
  thumbMem.set(key, p);
  p.catch(() => thumbMem.delete(key));
  return p;
}

// Render a full page to a canvas at a given pixel width (used by export, crop, rearrange).
export async function renderToCanvas(fileId, srcIndex, pixelWidth) {
  return enqueue(async () => {
    const doc = await getDoc(fileId);
    const page = await doc.getPage(srcIndex + 1);
    const vp1 = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: pixelWidth / vp1.width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(vp.width); canvas.height = Math.round(vp.height);
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, canvas, viewport: vp }).promise;
    return canvas;
  }, 2);
}

export async function pdfOutlineTitle(doc) {
  try {
    const meta = await doc.getMetadata();
    return meta?.info?.Title || '';
  } catch { return ''; }
}
