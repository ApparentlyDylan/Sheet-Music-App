// Offline support: app shell is precached; everything else same-origin is cached on first use.
// User data never passes through here — it lives in IndexedDB on the device.
// The version is written here (not only imported) because Safari decides whether
// there is an update by comparing this file's bytes alone. It must equal
// js/version.js; the deploy workflow refuses to publish if they differ.
const STAVE_VERSION = '1.4.0';
const VERSION = 'stave-' + STAVE_VERSION;
// Piano samples are large and versioned by name, so they live in their own cache
// that app updates leave alone (must match PIANO_CACHE in js/tools/play.js).
const PIANO_CACHE = 'piano-samples-v1';
const CORE = [
  './', './index.html', './manifest.webmanifest', './css/app.css',
  './js/version.js', './js/app.js', './js/store.js', './js/db.js', './js/ui.js', './js/pdf.js', './js/viewer.js', './js/annotate.js',
  './js/stamps.js', './js/composers.js', './js/catalogs.js', './js/library.js', './js/importer.js', './js/darkroom.js', './js/edit.js', './js/backup.js', './js/settings.js',
  './js/tools/audio.js', './js/tools/metronome.js', './js/tools/tuner.js', './js/tools/media.js', './js/tools/panel.js', './js/tools/play.js',
  './js/playback/notation-midi.js', './js/playback/notation-musicxml.js', './js/playback/notation-render.js', './js/playback/notation-time.js', './js/playback/notation-unfold.js', './js/playback/notation-unzip.js', './js/playback/notation.js', './js/playback/piano.js', './js/playback/player.js', './js/playback/reverb.js',
  './vendor/pdfjs/pdf.min.mjs', './vendor/pdfjs/pdf.worker.min.mjs', './vendor/pdflib/pdf-lib.esm.min.js',
  './icons/icon-192.png', './icons/apple-touch-icon.png',
];
// Decoders & fallback fonts for unusual PDFs; cached best-effort so a missing one never blocks install.
const EXTRA = [
  './vendor/pdfjs/standard_fonts/FoxitDingbats.pfb',
  './vendor/pdfjs/standard_fonts/FoxitFixed.pfb',
  './vendor/pdfjs/standard_fonts/FoxitFixedBold.pfb',
  './vendor/pdfjs/standard_fonts/FoxitFixedBoldItalic.pfb',
  './vendor/pdfjs/standard_fonts/FoxitFixedItalic.pfb',
  './vendor/pdfjs/standard_fonts/FoxitSerif.pfb',
  './vendor/pdfjs/standard_fonts/FoxitSerifBold.pfb',
  './vendor/pdfjs/standard_fonts/FoxitSerifBoldItalic.pfb',
  './vendor/pdfjs/standard_fonts/FoxitSerifItalic.pfb',
  './vendor/pdfjs/standard_fonts/FoxitSymbol.pfb',
  './vendor/pdfjs/standard_fonts/LiberationSans-Bold.ttf',
  './vendor/pdfjs/standard_fonts/LiberationSans-BoldItalic.ttf',
  './vendor/pdfjs/standard_fonts/LiberationSans-Italic.ttf',
  './vendor/pdfjs/standard_fonts/LiberationSans-Regular.ttf',
  './vendor/pdfjs/wasm/jbig2.wasm',
  './vendor/pdfjs/wasm/jbig2_nowasm_fallback.js',
  './vendor/pdfjs/wasm/openjpeg.wasm',
  './vendor/pdfjs/wasm/openjpeg_nowasm_fallback.js',
  './vendor/pdfjs/wasm/qcms_bg.wasm',
  './vendor/pdfjs/iccs/CGATS001Compat-v2-micro.icc',
  './icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(VERSION);
    // cache: 'reload' skips the browser's HTTP cache, so a new version never stores stale files.
    const fresh = (u) => new Request(u, { cache: 'reload' });
    await c.addAll(CORE.map(fresh));
    await Promise.all(EXTRA.map(u => c.add(fresh(u)).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSION && k !== PIANO_CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // never touch cross-origin requests
  if (url.searchParams.has('fresh')) return; // version checks go straight to the server
  if (url.pathname.includes('/audio/piano/')) { e.respondWith(pianoFetch(e, req, url)); return; }
  if (req.mode === 'navigate') {
    // Cache first: Stave opens instantly, even with no or bad Wi-Fi. New versions arrive through
    // the service worker update check (js/version.js) and the page reloads into them.
    e.respondWith(caches.match('./index.html').then(r => r || fetch(req)));
    return;
  }
  e.respondWith((async () => {
    const cached = await caches.match(req, { ignoreSearch: true });
    // Files are versioned as a set (see js/version.js), so a cache hit is always consistent.
    if (cached) return cached;
    const res = await fetch(req);
    if (res.ok && res.type === 'basic') { const copy = res.clone(); e.waitUntil(caches.open(VERSION).then(c => c.put(req, copy))); }
    return res;
  })());
});

// Piano sounds: cache-first (they never change under the same name); the manifest
// is network-first so a rebuilt sample set is noticed, with the cache as fallback.
async function pianoFetch(e, req, url) {
  const cache = await caches.open(PIANO_CACHE);
  if (url.pathname.endsWith('manifest.json')) {
    try {
      const res = await fetch(req, { cache: 'no-cache' });
      if (res.ok) e.waitUntil(cache.put(req, res.clone()));
      return res;
    } catch {
      const hit = await cache.match(req);
      if (hit) return hit;
      throw new Error('offline');
    }
  }
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok && res.type === 'basic') e.waitUntil(cache.put(req, res.clone()));
  return res;
}
