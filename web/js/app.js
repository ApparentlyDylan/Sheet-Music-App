// App shell: chrome (top/bottom bars), keyboard, file drops, service worker.
import { loadAll, state, on, saveScore } from './store.js';
import { requestPersistence } from './db.js';
import { h, clear, iconBtn, btn, menu, toast, openPanel, closePanel, isPanelOpen, currentPanelId, select, row } from './ui.js';
import * as V from './viewer.js';
import * as A from './annotate.js';
import { openLibrary, openBookmarks, openSetlists, openInfo, handleIncomingFiles, doImport, addBookmarkFlow, addToSetlistFlow, openSetlistItem, setlistItemTitle } from './library.js';
import { openSettings, applyTheme } from './settings.js';
import { openTools, loadScoreTempo } from './tools/panel.js';
import { toggleMetronome, metro } from './tools/metronome.js';
import { onPlay, play, isPlaying, togglePlayback } from './tools/play.js';
import { openRearrange, openCrop, exportScore } from './edit.js';
import { openDarkroom } from './darkroom.js';
import { tracksFor, playTrack, togglePlay, player } from './tools/media.js';

const $ = (id) => document.getElementById(id);
let chromeVisible = true;
let chromeTimer = null;

async function boot() {
  await loadAll();
  applyTheme();
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
  V.initViewer($('stage'));
  V.setChromeToggler(() => setChrome(!chromeVisible));
  // Like turning a real page: the controls step aside so the music is unobstructed.
  V.setTurnHook(() => { if (chromeVisible && !isPanelOpen() && V.viewer.mode === 'read') setChrome(false); });
  V.setAnnotateRequest((on) => setAnnotate(on));
  V.setSetlistOpener((sl, i, atEnd) => openSetlistItem(sl, i, atEnd));
  V.setButtonHandler(onPageButton);
  V.onViewerChange(paintChrome);
  on('library', () => { if (V.viewer.score && !state.scores.has(V.viewer.score.id)) V.closeScore(); paintChrome(); });
  on('opened', (s) => { loadScoreTempo(s); scrubberFor = null; });
  document.addEventListener('metronome', paintMetroPill);
  onPlay(paintPlayPill);
  buildTopbar();
  setupKeyboard();
  setupDrops();
  paintChrome();

  // Re-open the last score.
  const last = [...state.scores.values()].sort((a, b) => (b.opened || 0) - (a.opened || 0))[0];
  try { if (last?.opened) await V.openScore(last.id); }
  finally { document.body.classList.remove('booting'); }

  // Launch with files (iPadOS "Open in…" via File Handling / share target isn't available to web apps; drag & drop and the picker are).
  if ('launchQueue' in window) {
    window.launchQueue.setConsumer(async (params) => {
      const files = await Promise.all((params.files || []).map(fh => fh.getFile()));
      if (files.length) handleIncomingFiles(files);
    });
  }
  // Ask for durable storage once the user has a library (silently).
  if (state.scores.size) requestPersistence();
  registerSW();
}

// ------------------------------------------------------------ chrome
function buildTopbar() {
  const top = $('topbar');
  clear(top);
  top.append(
    h('div', { class: 'tb-group' },
      iconBtn('library', 'Scores (L)', () => openLibrary()),
      iconBtn('bookmark', 'Bookmarks (B)', () => openBookmarks()),
      iconBtn('setlist', 'Setlists (S)', () => openSetlists())),
    h('div', { class: 'tb-title' }, h('div', { id: 'tb-title', class: 'title' }), h('div', { id: 'tb-sub', class: 'sub' })),
    h('div', { class: 'tb-group' },
      iconBtn('pencil', 'Annotate (A)', () => setAnnotate(!A.anno.active), 'annotate-btn'),
      iconBtn('metronome', 'Tools (T)', () => openTools()),
      iconBtn('info', 'Score info', () => V.viewer.score && openInfo(V.viewer.score)),
      iconBtn('more', 'More', (e) => moreMenu(e.currentTarget)),
      iconBtn('gear', 'Settings', () => openSettings())));
}

function moreMenu(anchor) {
  const s = V.viewer.score;
  menu(anchor, [
    { label: 'Import PDFs', icon: 'file', action: () => doImport() },
    { label: 'Darkroom', icon: 'camera', action: () => openDarkroom([], (sc) => V.openScore(sc.id, { page: 0 })) },
    '-',
    { label: 'Add bookmark', icon: 'bookmark', disabled: !s, action: () => addBookmarkFlow(s) },
    { label: 'Add to setlist', icon: 'setlist', disabled: !s, action: () => addToSetlistFlow({ type: 'score', refId: s.id }) },
    { label: V.viewer.mode === 'link' ? 'Finish editing links' : 'Links (repeats & jumps)', icon: 'link', disabled: !s, action: () => toggleMode('link') },
    { label: V.viewer.mode === 'button' ? 'Finish editing buttons' : 'Buttons', icon: 'button', disabled: !s, action: () => toggleMode('button') },
    { label: 'Crop margins', icon: 'crop', disabled: !s, action: () => openCrop(s, V.currentSrc(), () => V.layout()) },
    { label: 'Rearrange pages', icon: 'grid', disabled: !s, action: () => openRearrange(s, () => V.openScore(s.id, { page: 0 })) },
    { label: 'Layers', icon: 'layers', disabled: !s, action: () => A.openLayers(s, () => V.redrawAllInk()) },
    { label: 'Export / share PDF', icon: 'share', disabled: !s, action: () => exportScore(s).catch(e => toast('Export failed: ' + e.message)) },
    '-',
    { label: 'Performance mode', icon: 'perform', disabled: !s && V.viewer.placeholder == null, hint: 'P', action: () => { setChrome(false); V.setPerformance(true); } },
  ]);
}

function toggleMode(mode) {
  if (A.anno.active) setAnnotate(false);
  const next = V.viewer.mode === mode ? 'read' : mode;
  V.setMode(next);
  if (next === 'link') toast('Links: tap a spot (e.g. a repeat sign), then tap where the music continues. Tap a link to delete it.', 5000);
  if (next === 'button') toast('Buttons: tap the page to place a button. Tap a button to edit it.', 4000);
  paintModeBanner();
}

function paintModeBanner() {
  const el = $('mode-banner');
  const m = V.viewer.mode;
  el.hidden = m === 'read';
  clear(el);
  if (m === 'read') return;
  el.append(h('span', null, m === 'link' ? (V.viewer.pendingLink ? 'Go to the destination and tap where the music continues' : 'Editing links — tap where a jump starts') : 'Editing buttons — tap to place, tap a button to edit'),
    btn('Done', () => toggleMode(m), { class: 'primary small' }));
}

export function setChrome(visible) {
  if (V.viewer.performance) visible = false;
  chromeVisible = visible;
  document.body.classList.toggle('chrome-hidden', !visible);
  clearTimeout(chromeTimer);
}

let scrubberFor = null;
function paintChrome() {
  const v = V.viewer;
  const s = v.score;
  document.body.classList.toggle('has-score', !!s || v.placeholder != null);
  $('empty').hidden = !!s || v.placeholder != null;
  const sl = v.setlist ? state.setlists.get(v.setlist.id) : null;
  $('tb-title').textContent = s ? s.title : (v.placeholder != null ? v.placeholder : 'Stave');
  const pageInfo = s ? (V.isTwoUp() && v.index + 1 < v.order.length ? `Pages ${v.index + 1}–${v.index + 2} of ${v.order.length}` : `Page ${v.index + 1}${v.half ? '½' : ''} of ${v.order.length}`) : '';
  $('tb-sub').textContent = [s?.composers?.join(', '), pageInfo, sl ? `${sl.name} ${v.setlist.index + 1}/${sl.items.length}` : null].filter(Boolean).join(' · ');
  document.querySelector('.annotate-btn')?.classList.toggle('on', A.anno.active);
  // page number badge (visible even when chrome hidden)
  const badge = $('page-badge');
  badge.hidden = !s || !state.settings.showPageNumber;
  if (s) badge.textContent = `${v.index + 1}${v.half ? '½' : ''} / ${v.order.length}`;
  // setlist nav
  const sln = $('setlist-nav');
  clear(sln);
  sln.hidden = !sl;
  if (sl) {
    const prevT = setlistItemTitle(sl, v.setlist.index - 1), nextT = setlistItemTitle(sl, v.setlist.index + 1);
    sln.append(
      btn(prevT ? '‹ ' + prevT : 'Start', () => openSetlistItem(sl, v.setlist.index - 1), { class: 'small ghost', disabled: !prevT }),
      h('span', { class: 'sl-name' }, `${sl.name} · ${v.setlist.index + 1} of ${sl.items.length}`),
      btn(nextT ? nextT + ' ›' : 'End', () => openSetlistItem(sl, v.setlist.index + 1), { class: 'small ghost', disabled: !nextT }));
  }
  // scrubber
  const bb = $('scrubber');
  const key = s ? s.id + ':' + v.order.length + ':' + (s.modified || 0) : null;
  if (key !== scrubberFor) { scrubberFor = key; if (s) V.buildScrubber(bb); else clear(bb); }
  else if (s) V.syncScrubber(bb);
  // link return pill
  const ret = $('return-pill');
  ret.hidden = !v.returnStack.length;
  paintModeBanner();
  paintMetroPill();
  paintPlayPill();
}

// Mini player: shown once a score has been played, so playback can be paused
// with the Tools panel closed.
function paintPlayPill() {
  const el = $('play-pill');
  const on = play.started && play.perf && play.scoreId === V.viewer.score?.id && !V.viewer.performance;
  el.hidden = !on;
  if (!on) return;
  const m = play.perf.measures[play.measure];
  el.textContent = `${isPlaying() ? '❚❚' : '▶\uFE0E'}  Bar ${m?.number ?? 1}`;
  el.setAttribute('aria-label', (isPlaying() ? 'Pause' : 'Play') + ', bar ' + (m?.number ?? 1));
}

function paintMetroPill() {
  const el = $('metro-pill');
  el.hidden = !metro.running;
  el.textContent = `♩ = ${metro.bpm}`;
}

// ------------------------------------------------------------ annotation
function setAnnotate(on) {
  if (on && !V.viewer.score) { toast('Open a score to annotate'); return; }
  if (on && V.viewer.mode !== 'read') V.setMode('read');
  A.anno.active = on;
  document.body.classList.toggle('annotating', on);
  const bar = $('annobar');
  bar.hidden = !on;
  if (on) {
    A.buildToolbar(bar, { onDone: () => setAnnotate(false), onLayers: () => A.openLayers(V.viewer.score, () => V.redrawAllInk()) });
    setChrome(false);
  } else {
    A.flushAll();
    setChrome(true);
  }
  paintChrome();
}

// ------------------------------------------------------------ page buttons
const BUTTON_ACTIONS = [['page', 'Go to page'], ['metronome', 'Start/stop metronome'], ['audio', 'Play/pause first audio track'], ['next', 'Next setlist item'], ['back', 'Return from jump']];

async function onPageButton(B, mode) {
  const s = V.viewer.score;
  if (mode === 'run') {
    switch (B.action) {
      case 'page': return V.goto((Number(B.arg) || 1) - 1, { remember: true });
      case 'metronome': return toggleMetronome();
      case 'audio': {
        if (player.track?.scoreId === s.id) return togglePlay();
        const [t] = await tracksFor(s.id);
        if (t) playTrack(t); else toast('No audio linked to this score');
        return;
      }
      case 'next': return V.next();
      case 'back': return V.goBack();
    }
    return;
  }
  // new / edit
  const isNew = mode === 'new';
  const draft = { ...B };
  openPanel({
    title: isNew ? 'New button' : 'Edit button',
    render: (nav) => {
      const label = h('input', { class: 'field', value: draft.label || '', placeholder: 'Label (optional, e.g. “Coda”)', maxlength: '24' });
      const argIn = h('input', { class: 'field small', type: 'number', min: '1', max: String(V.viewer.order.length), value: String(draft.arg || 1) });
      const argRow = row('Page', argIn);
      const act = select(BUTTON_ACTIONS, draft.action, (v) => { draft.action = v; argRow.hidden = v !== 'page'; });
      argRow.hidden = draft.action !== 'page';
      return h('div', { class: 'form' },
        row('Action', act), argRow, row('Label', label),
        h('div', { class: 'form-actions' },
          !isNew ? btn('Delete', async () => { s.buttons = s.buttons.filter(x => x.id !== B.id); await saveScore(s); nav.close(); V.layout(); }, { class: 'danger' }) : null,
          btn('Save', async () => {
            draft.label = label.value.trim(); draft.arg = Number(argIn.value) || 1;
            s.buttons = [...(s.buttons || []).filter(x => x.id !== draft.id), draft];
            await saveScore(s); nav.close(); V.layout();
          }, { class: 'primary' })));
    },
  }, { id: 'button-edit', side: 'right' });
}

// ------------------------------------------------------------ keyboard & pedals
function setupKeyboard() {
  document.addEventListener('keydown', (e) => {
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) {
      if (e.key !== 'Escape') return;
      e.target.blur(); // then fall through so Escape also closes the panel
    }
    if (document.querySelector('.dialog-wrap, .menu-wrap')) { if (e.key === 'Escape') document.querySelector('.menu-wrap')?.remove(); return; }
    const km = state.settings.keyMap;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? A.redo() : A.undo(); return; }
    if (e.key === 'Escape') {
      if (isPanelOpen()) closePanel();
      else if (A.anno.active) setAnnotate(false);
      else if (V.viewer.mode !== 'read') toggleMode(V.viewer.mode);
      else if (V.viewer.performance) V.setPerformance(false);
      else setChrome(!chromeVisible);
      return;
    }
    if (mod || e.altKey) return;
    // Page turns work even with a panel open on the side (common with pedals).
    if (km.next.includes(e.key)) { e.preventDefault(); V.next(); return; }
    if (km.prev.includes(e.key)) { e.preventDefault(); V.prev(); return; }
    if (e.key === 'Enter' && V.viewer.performance) { V.next(); return; }
    if (isPanelOpen() && currentPanelId() !== 'tools') return;
    const k = e.key.toLowerCase();
    const actions = {
      l: () => openLibrary(), '/': () => openLibrary({ focusSearch: true }), s: () => openSetlists(), b: () => openBookmarks(),
      a: () => setAnnotate(!A.anno.active), m: () => toggleMetronome(), t: () => openTools(),
      p: () => { if (V.viewer.score) { setChrome(false); V.setPerformance(!V.viewer.performance); } },
      home: () => V.goto(0), end: () => V.goto(V.viewer.order.length - 1),
    };
    const fn = actions[k];
    if (fn) { e.preventDefault(); fn(); }
  });
}

// ------------------------------------------------------------ drag & drop
function setupDrops() {
  const app = document.body;
  app.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); app.classList.add('dropping'); } });
  app.addEventListener('dragleave', (e) => { if (!e.relatedTarget) app.classList.remove('dropping'); });
  app.addEventListener('drop', (e) => {
    e.preventDefault(); app.classList.remove('dropping');
    const files = [...(e.dataTransfer?.files || [])];
    if (files.length) handleIncomingFiles(files);
  });
}

// ------------------------------------------------------------ misc wiring
function wireStatic() {
  $('empty-import').addEventListener('click', () => doImport());
  $('empty-darkroom').addEventListener('click', () => openDarkroom([], (s) => V.openScore(s.id, { page: 0 })));
  $('empty-library').addEventListener('click', () => openLibrary());
  $('return-pill').addEventListener('click', () => V.goBack());
  $('metro-pill').addEventListener('click', () => toggleMetronome());
  $('play-pill').addEventListener('click', () => togglePlayback());
  document.addEventListener('panelclose', () => { if (A.anno.active) A.refreshToolbar(); });
}

export let swReg = null;
const busyPerforming = () => V.viewer.performance || A.anno.active || A.isDrawing();
async function saveAndReload() {
  await A.flushAll();
  if (V.viewer.score) await saveScore(V.viewer.score);
  location.reload();
}

// Ask the server which version is current, bypassing every cache.
async function serverVersion() {
  try {
    const r = await fetch('./js/version.js?fresh=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) return null;
    return /STAVE_VERSION\s*=\s*'([^']+)'/.exec(await r.text())?.[1] || null;
  } catch { return null; }
}

// Compare the running version with the server's and update if they differ.
// Returns 'latest', 'updating', 'busy' (would interrupt a performance) or 'offline'.
let lastCheck = 0;
export async function checkForUpdate({ auto = false } = {}) {
  if (auto && Date.now() - lastCheck < 60000) return 'latest';
  lastCheck = Date.now();
  const latest = await serverVersion();
  if (!latest) return 'offline';
  if (latest === self.STAVE_VERSION) return 'latest';
  try { await swReg?.update(); } catch { /* fall through to the clean refresh */ }
  if (swReg?.installing || swReg?.waiting) return 'updating'; // controllerchange reloads into it
  // The browser didn't take the new version: drop the offline copy of the app and
  // load it fresh. Scores, annotations and settings live in IndexedDB and are untouched.
  if (busyPerforming()) return 'busy';
  const tried = sessionStorage.getItem('stave-forced');
  if (tried === latest) return 'latest'; // already tried this session; avoid a reload loop
  sessionStorage.setItem('stave-forced', latest);
  for (const k of await caches.keys()) if (k.startsWith('stave-')) await caches.delete(k);
  await swReg?.unregister().catch(() => {});
  await saveAndReload();
  return 'updating';
}

function registerSW() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  const hadController = !!navigator.serviceWorker.controller;
  // updateViaCache 'none': always ask the server for a newer version, ignoring the HTTP cache.
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then((reg) => {
    swReg = reg;
    checkForUpdate({ auto: true });
  }).catch(() => {});
  // iPadOS keeps Home Screen apps alive in the background, so also check whenever Stave comes back.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkForUpdate({ auto: true });
  });
  // A new version took over: reload into it, unless that would interrupt a performance.
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', async () => {
    if (!hadController || reloading) return;
    if (busyPerforming()) {
      toast('Stave was updated — it will apply when you next open the app', 4000);
      return;
    }
    reloading = true;
    await saveAndReload();
  });
}

// Save annotations & position when the app is backgrounded (iPadOS may kill it).
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    A.flushAll();
    if (V.viewer.score) saveScore(V.viewer.score);
  }
});
window.addEventListener('pagehide', () => A.flushAll());

wireStatic();
boot().catch((e) => { document.body.classList.remove('booting'); console.error(e); toast('Failed to start: ' + e.message, 8000); });
