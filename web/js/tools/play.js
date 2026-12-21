// Score playback: plays a score's attached MusicXML/MIDI with the sampled grand
// piano and turns the PDF's pages along with the music.
//
// The notes come from the notation file, not from the PDF: reading notes from a
// scanned image is not reliable enough to play "correctly". Engine and parser
// live in ../playback/ and are loaded only when playback is first used.
import { audioCtx } from './audio.js';
import { db, uid } from '../db.js';
import { state, saveScore, saveSettings, pageOrder } from '../store.js';
import { viewer, goto, visibleSrcs, onViewerChange } from '../viewer.js';
import { h, clear, btn, toast, toggle, row, pickFiles, confirmDialog, fmtDuration } from '../ui.js';

export const MANIFEST_URL = './audio/piano/manifest.json';
export const PIANO_CACHE = 'piano-samples-v1'; // kept across app updates (see sw.js)
const NOTATION_EXT = /\.(musicxml|mxl|xml|mid|midi)$/i;
export const isNotationName = (name) => NOTATION_EXT.test(name || '');

// Shared playback state (one score at a time).
export const play = {
  scoreId: null,
  perf: null,
  measure: 0,      // index into perf.measures (performance order)
  t: 0,            // performance seconds (written tempo)
  loading: null,   // null | { loaded, total } while piano sounds load
  started: false,  // a performance was started for the current score (shows the mini player)
};
const listeners = new Set();
export function onPlay(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit() { for (const fn of listeners) fn(play); }

let piano = null, player = null, connected = false;
let parse = null;

async function parser() {
  if (!parse) parse = (await import('../playback/notation.js')).parseNotation;
  return parse;
}

async function engine() {
  const ctx = audioCtx();
  if (!piano) {
    const [{ Piano }, { Player }] = await Promise.all([import('../playback/piano.js'), import('../playback/player.js')]);
    // Slightly shorter sample tails than the engine default (10 s bass → 4 s treble)
    // keep decoded audio within iPad Safari's memory budget for dense pieces.
    piano = new Piano(ctx, MANIFEST_URL, { maxSeconds: (midi) => 8 * Math.pow(3.5 / 8, Math.min(1, Math.max(0, (midi - 21) / 87))) });
    await piano.init();
    player = new Player(ctx, piano);
    player.onposition = onPosition;
    player.onend = () => { play.measure = 0; play.t = 0; emit(); };
  }
  if (!connected) { piano.output.connect(ctx.destination); connected = true; }
  piano.volume = state.settings.playVolume ?? 0.85;
  return { piano, player };
}

export const isPlaying = () => !!player?.playing;

// ---------------------------------------------------------------- notation files
export async function attachNotation(score, file) {
  const bytes = await file.arrayBuffer();
  const parseNotation = await parser();
  const perf = await parseNotation(bytes, file.name); // validates before anything is saved
  if (!perf.notes.length) throw new Error(`${file.name} has no notes to play`);
  const id = uid();
  await db.put('files', { id, kind: 'notation', name: file.name, size: bytes.byteLength, type: file.type || '', blob: new Blob([bytes]) });
  const old = score.notation?.fileId;
  score.notation = { fileId: id, name: file.name };
  delete score.playAnchors; // page timing belonged to the old file
  await saveScore(score);
  if (old) await dropFileIfUnused(old);
  if (play.scoreId === score.id) unload();
  play.scoreId = score.id; play.perf = perf; play.measure = 0; play.t = 0;
  emit();
  return perf;
}

export async function removeNotation(score) {
  if (play.scoreId === score.id) unload();
  const old = score.notation?.fileId;
  delete score.notation; delete score.playAnchors;
  await saveScore(score);
  if (old) await dropFileIfUnused(old);
  emit();
}

async function dropFileIfUnused(fileId) {
  if ([...state.scores.values()].some(s => s.notation?.fileId === fileId || s.fileId === fileId)) return;
  await db.delete('files', fileId);
}

async function loadPerf(score) {
  if (play.scoreId === score.id && play.perf) return play.perf;
  unload();
  const rec = await db.get('files', score.notation.fileId);
  if (!rec) throw new Error('The attached notation file is missing. Attach it again.');
  const parseNotation = await parser();
  play.perf = await parseNotation(await rec.blob.arrayBuffer(), rec.name);
  play.scoreId = score.id; play.measure = 0; play.t = 0;
  return play.perf;
}

function unload() {
  if (player?.playing) player.stop();
  piano?.evict?.();
  play.perf = null; play.scoreId = null; play.started = false; play.loading = null;
  prepared = null;
}

// ---------------------------------------------------------------- transport
let prepared = null; // perf whose sounds are loaded
let lastTarget = null;

// Call from a tap: iOS only lets audio start inside a user gesture.
export async function togglePlayback() {
  if (isPlaying()) { pausePlayback(); return; }
  await startPlayback();
}

export async function startPlayback(fromMeasure = null) {
  const score = viewer.score;
  if (!score?.notation) { toast('Attach a MusicXML or MIDI file in Tools ▸ Play first'); return; }
  audioCtx(); // create/resume inside the gesture
  try {
    const perf = await loadPerf(score);
    const { piano, player } = await engine();
    if (prepared !== perf) {
      play.loading = { loaded: 0, total: 1 }; emit();
      player.load(perf);
      player.tempo = state.settings.playTempo || 1;
      await player.prepare((loaded, total) => { play.loading = { loaded, total }; emit(); });
      prepared = perf;
      play.loading = null;
    }
    if (fromMeasure != null) play.t = perf.measures[fromMeasure]?.t ?? 0;
    lastTarget = null;
    play.started = true;
    const ok = await player.play(play.t >= perf.duration - 0.05 ? 0 : play.t);
    if (!ok && !player.playing) toast('Tap Play again to start the sound');
    emit();
  } catch (e) {
    play.loading = null; emit();
    console.error(e);
    toast(/fetch|network|load/i.test(e.message) ? 'Piano sounds could not be loaded. Connect to the internet once to download them.' : (e.message || 'Playback failed'), 5000);
  }
}

export function pausePlayback() {
  if (!player) return;
  player.pause();
  play.t = player.position;
  emit();
}

export function stopPlayback() {
  player?.stop();
  play.t = 0; play.measure = 0; play.started = false;
  emit();
}

export function seekMeasure(i) {
  if (!play.perf) return;
  const m = play.perf.measures[Math.max(0, Math.min(play.perf.measures.length - 1, i))];
  if (!m) return;
  play.t = m.t; play.measure = play.perf.measures.indexOf(m);
  lastTarget = null;
  if (player && prepared === play.perf) player.seek(m.t);
  followPage(true);
  emit();
}

export function setTempo(f) {
  saveSettings({ playTempo: f });
  if (player) player.tempo = f;
  emit();
}

export function setVolume(v) {
  saveSettings({ playVolume: v });
  if (piano) piano.volume = v;
}

function onPosition({ t, measure }) {
  play.t = t;
  if (measure !== play.measure) { play.measure = measure; emit(); }
  followPage(false);
}

// ---------------------------------------------------------------- page following
// Which display page (index into the score's page order) holds a source measure.
// Boundaries come from, in order of trust: the user's "page starts here" marks,
// the notation file's own page breaks (when its page count matches the PDF),
// and otherwise an even spread of measures over the pages.
function pageStarts(score, perf) {
  const order = pageOrder(score);
  const n = order.length;
  const total = Math.max(1, ...perf.measures.map(m => m.index + 1));
  const known = new Map([[0, 0], [n, total]]);
  if (perf.pageCount && perf.pageCount === score.pageCount) {
    for (const m of perf.measures) {
      if (m.page == null) continue;
      const k = order.indexOf(m.page);
      if (k >= 0 && !known.has(k)) known.set(k, m.index);
      else if (k >= 0) known.set(k, Math.min(known.get(k), m.index));
    }
  }
  for (const a of score.playAnchors || []) { const k = order.indexOf(a.src); if (k >= 0) known.set(k, a.m); }
  const keys = [...known.keys()].sort((a, b) => a - b);
  const starts = new Array(n).fill(0);
  for (let j = 0; j < keys.length - 1; j++) {
    const k0 = keys[j], k1 = keys[j + 1], m0 = known.get(k0), m1 = known.get(k1);
    for (let k = k0; k < k1; k++) starts[k] = Math.round(m0 + (m1 - m0) * (k - k0) / (k1 - k0));
  }
  for (let k = 1; k < n; k++) starts[k] = Math.max(starts[k], starts[k - 1]); // monotonic
  return { order, starts };
}

function displayIndexForMeasure(score, perf, measureIdx) {
  const m = perf.measures[measureIdx];
  if (!m) return null;
  const { starts } = pageStarts(score, perf);
  let k = 0;
  for (let i = 0; i < starts.length; i++) if (starts[i] <= m.index) k = i;
  return k;
}

function measureAt(perf, t) {
  const ms = perf.measures;
  let lo = 0, hi = ms.length - 1, ans = 0;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (ms[mid].t <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
  return ans;
}

function followPage(force) {
  const score = viewer.score;
  const perf = play.perf;
  if (!score || !perf || score.id !== play.scoreId || state.settings.playFollow === false) return;
  // Turn a little early so the next page is up before its first bar.
  const lead = 1.2 * (player?.tempo || 1);
  const k = displayIndexForMeasure(score, perf, measureAt(perf, play.t + lead));
  if (k == null || (!force && k === lastTarget)) return;
  lastTarget = k;
  const src = pageOrder(score)[k];
  if (!visibleSrcs().includes(src)) goto(k);
}

// "This page starts at the current bar": calibrates page turning.
export async function markPageStart() {
  const score = viewer.score, perf = play.perf;
  if (!score || !perf) return;
  const src = visibleSrcs()[0];
  const m = perf.measures[play.measure];
  score.playAnchors = (score.playAnchors || []).filter(a => a.src !== src).concat({ src, m: m.index });
  await saveScore(score);
  toast(`Page ${pageOrder(score).indexOf(src) + 1} now starts at bar ${m.number}`);
  emit();
}

export async function clearPageMarks() {
  const score = viewer.score;
  if (!score) return;
  delete score.playAnchors;
  await saveScore(score);
  emit();
}

// Stop when another score is opened.
onViewerChange((V) => {
  if (play.scoreId && V.score?.id !== play.scoreId) { if (isPlaying()) stopPlayback(); unload(); emit(); }
});

// ---------------------------------------------------------------- offline sounds
export async function pianoCacheInfo() {
  try {
    const manifest = await (await fetch(MANIFEST_URL)).json();
    const files = [...Object.values(manifest.samples).flat(), ...Object.values(manifest.release)];
    const cache = await caches.open(PIANO_CACHE);
    const have = (await cache.keys()).length;
    return { total: files.length, have: Math.min(have, files.length), manifest };
  } catch { return null; }
}

export async function downloadAllPiano(onProgress) {
  const manifest = await (await fetch(MANIFEST_URL)).json();
  const base = new URL(MANIFEST_URL, location.href);
  const files = [...new Set([...Object.values(manifest.samples).flat(), ...Object.values(manifest.release)])];
  const cache = await caches.open(PIANO_CACHE);
  let done = 0;
  const queue = [...files];
  const worker = async () => {
    while (queue.length) {
      const url = new URL(queue.shift(), base).href;
      if (!(await cache.match(url))) {
        const r = await fetch(url, { cache: 'reload' });
        if (!r.ok) throw new Error('Download failed: ' + r.status);
        await cache.put(url, r);
      }
      onProgress?.(++done, files.length);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
}

export async function removePianoDownloads() {
  await caches.delete(PIANO_CACHE);
  piano?.evict?.(); prepared = null;
}

// ---------------------------------------------------------------- Tools ▸ Play tab
export function buildPlay(root, nav) {
  const score = viewer.score;
  if (!score) {
    root.append(h('p', { class: 'hint' }, 'Open a score to play it.'));
    return null;
  }
  if (!score.notation) {
    root.append(
      h('div', { class: 'card' },
        h('h3', { class: 'section-title' }, 'Play this score'),
        h('p', { class: 'hint' }, 'Stave plays scores with a recorded concert grand piano and turns the pages as it goes. It needs the score’s notation file: MusicXML (.musicxml, .mxl) or MIDI (.mid). MuseScore, Sibelius, Finale and Dorico export MusicXML, and many free scores offer it for download.'),
        h('div', { class: 'btn-row' }, btn('Attach MusicXML or MIDI…', () => pickAndAttach(score, nav), { class: 'primary' }))),
      h('p', { class: 'mini' }, 'A PDF on its own is a picture of the music, so the notes can’t be played from it reliably.'));
    return null;
  }

  const status = h('div', { class: 'play-status' });
  const playBtn = btn('', () => togglePlayback(), { class: 'primary big-btn' });
  const stopBtn = btn('Stop', () => stopPlayback(), { class: 'big-btn' });
  const pos = h('input', { type: 'range', class: 'range wide', min: '0', max: '0', step: '1', value: '0', 'aria-label': 'Position (bar)', onChange: (e) => seekMeasure(Number(e.target.value)) });
  const tempoVal = h('span', { class: 'mini' });
  const tempo = h('input', { type: 'range', class: 'range wide', min: '0.25', max: '1.5', step: '0.05', value: String(state.settings.playTempo || 1), 'aria-label': 'Tempo', onInput: (e) => { setTempo(Number(e.target.value)); paint(); } });
  const vol = h('input', { type: 'range', class: 'range wide', min: '0', max: '1', step: '0.05', value: String(state.settings.playVolume ?? 0.85), 'aria-label': 'Volume', onInput: (e) => setVolume(Number(e.target.value)) });

  const paint = () => {
    const perf = play.scoreId === score.id ? play.perf : null;
    playBtn.textContent = play.loading ? `Loading piano… ${Math.round(100 * play.loading.loaded / Math.max(1, play.loading.total))}%` : isPlaying() ? 'Pause' : 'Play';
    playBtn.disabled = !!play.loading;
    const f = state.settings.playTempo || 1;
    const bpm = perf?.tempos?.[0]?.bpm;
    tempoVal.textContent = `${Math.round(f * 100)}%` + (bpm ? ` · ♩ = ${Math.round(bpm * f)}` : '');
    if (perf) {
      const m = perf.measures[play.measure];
      status.textContent = `Bar ${m?.number ?? '–'} · ${fmtDuration(play.t / f)} / ${fmtDuration(perf.duration / f)}`;
      pos.max = String(Math.max(0, perf.measures.length - 1));
      if (document.activeElement !== pos) pos.value = String(play.measure);
    } else status.textContent = 'Ready';
  };
  const off = onPlay(paint);
  paint();
  // Parse now so the bar count and tempo show before pressing Play.
  loadPerf(score).then(paint).catch(e => { status.textContent = e.message; });

  root.append(
    h('div', { class: 'play-file' }, h('span', { class: 'mini' }, score.notation.name),
      h('span', { class: 'row-actions' },
        btn('Replace…', () => pickAndAttach(score, nav), { class: 'small ghost' }),
        btn('Remove', async () => { if (await confirmDialog('Remove the notation file from this score?', { ok: 'Remove', danger: true })) { await removeNotation(score); nav.refresh(); } }, { class: 'small ghost danger' }))),
    status,
    h('div', { class: 'btn-row' }, playBtn, stopBtn),
    h('div', { class: 'form' },
      row('Position', pos),
      row(h('span', null, 'Tempo ', tempoVal), tempo),
      row('Volume', vol),
      row('Turn pages with the music', toggle(state.settings.playFollow !== false, (v) => saveSettings({ playFollow: v }))),
      h('div', { class: 'btn-row' },
        btn('This page starts at the current bar', () => markPageStart(), { class: 'small' }),
        score.playAnchors?.length ? btn('Reset page timing', async () => { await clearPageMarks(); nav.refresh(); }, { class: 'small ghost' }) : null),
      h('p', { class: 'hint' }, 'If pages turn at the wrong moment, pause on the first bar of a page while that page is showing and tap “This page starts at the current bar”.')),
    h('p', { class: 'mini center' }, 'Piano: Salamander Grand Piano V3 by Alexander Holm (CC BY 3.0)'));
  return () => off();
}

async function pickAndAttach(score, nav) {
  const [f] = await pickFiles('', false); // any file: iPadOS doesn't know the MusicXML types
  if (!f) return;
  try {
    const perf = await attachNotation(score, f);
    toast(`Attached ${f.name}: ${perf.measures.length} bars`);
    nav?.refresh();
  } catch (e) { toast(e.message || 'Could not read that file', 5000); }
}
