// In-memory library state backed by IndexedDB. Metadata is small, so it is
// loaded once at startup; large blobs (PDFs, audio, thumbnails) stay in IDB.
import { db, uid } from './db.js';

const listeners = new Map();
export function on(evt, fn) {
  if (!listeners.has(evt)) listeners.set(evt, new Set());
  listeners.get(evt).add(fn);
  return () => listeners.get(evt).delete(fn);
}
export function emit(evt, data) {
  for (const fn of listeners.get(evt) || []) {
    try { fn(data); } catch (e) { console.error(e); }
  }
}

export const state = {
  scores: new Map(),
  bookmarks: new Map(),
  setlists: new Map(),
  settings: null,
};

export const DEFAULT_SETTINGS = {
  theme: 'auto',            // auto | light | dark
  pageTone: 'normal',       // normal | sepia | night
  twoUp: 'landscape',       // never | landscape | always
  halfTurns: false,
  halfSplit: 0.5,
  tapZone: 0.33,            // width fraction of each edge zone
  swipeTurns: true,
  turnAnimation: 'fade',    // none | fade | slide
  pencilOnly: false,        // finger never draws in annotation mode
  pencilOnlyChosen: false,  // user set pencilOnly themselves (no auto-switch)
  inputDebug: false,        // on-screen readout of pointer/touch input
  playTempo: 1,             // score playback speed (1 = written tempo)
  playVolume: 0.85,
  playFollow: true,         // turn pages with the music
  pencilAutoAnnotate: true, // drawing with Pencil enters annotation mode
  renderQuality: 'high',    // standard | high
  a4: 440,
  metronomeSound: 'click',  // click | wood | beep
  metronomeFlash: true,
  sort: 'title',
  showPageNumber: true,
  libraryView: 'list',
  presets: null,
  recentStamps: [],
  keyMap: {
    next: ['ArrowRight', 'ArrowDown', 'PageDown', ' '],
    prev: ['ArrowLeft', 'ArrowUp', 'PageUp'],
  },
};

export async function loadAll() {
  const [scores, bookmarks, setlists, settings] = await Promise.all([
    db.getAll('scores'), db.getAll('bookmarks'), db.getAll('setlists'), db.get('kv', 'settings'),
  ]);
  state.scores = new Map(scores.map(s => [s.id, s]));
  state.bookmarks = new Map(bookmarks.map(b => [b.id, b]));
  state.setlists = new Map(setlists.map(s => [s.id, s]));
  state.settings = { ...DEFAULT_SETTINGS, ...(settings?.value || {}) };
  state.settings.keyMap = { ...DEFAULT_SETTINGS.keyMap, ...(settings?.value?.keyMap || {}) };
}

export async function saveSettings(patch) {
  Object.assign(state.settings, patch);
  await db.put('kv', { key: 'settings', value: state.settings });
  emit('settings', state.settings);
}

export function newScore(fields) {
  return {
    id: uid(),
    title: 'Untitled',
    composers: [], genres: [], education: [], tags: [], labels: [],
    key: '', rating: 0, difficulty: 0, duration: 0, tempo: 0, timeSig: '4/4',
    reference: '', notes: '',
    fileId: null, pageCount: 0, pageOrder: null,
    crop: { all: null, pages: {} },
    layers: [{ id: 'l1', name: 'Layer 1', visible: true }],
    activeLayer: 'l1',
    links: [], buttons: [],
    added: Date.now(), opened: 0, lastPage: 0,
    ...fields,
  };
}

export async function saveScore(score) {
  score.modified = Date.now();
  state.scores.set(score.id, score);
  await db.put('scores', score);
  emit('library', { type: 'score', id: score.id });
}

export function pageOrder(score) {
  if (score.pageOrder && score.pageOrder.length) return score.pageOrder;
  return Array.from({ length: score.pageCount }, (_, i) => i);
}

export async function deleteScore(id) {
  const score = state.scores.get(id);
  if (!score) return;
  state.scores.delete(id);
  await db.delete('scores', id);
  // Only remove the file if no other score shares it (extracted scores share files).
  const shared = [...state.scores.values()].some(s => s.fileId === score.fileId);
  if (!shared && score.fileId) {
    await db.delete('files', score.fileId);
    await db.deletePrefix('thumbs', score.fileId + ':');
  }
  const nf = score.notation?.fileId;
  if (nf && ![...state.scores.values()].some(s => s.notation?.fileId === nf)) await db.delete('files', nf);
  await db.deletePrefix('annotations', id + ':');
  const audio = (await db.getAll('audio')).filter(a => a.scoreId === id);
  if (audio.length) await db.deleteMany('audio', audio.map(a => a.id));
  for (const b of [...state.bookmarks.values()]) {
    if (b.scoreId === id) { state.bookmarks.delete(b.id); await db.delete('bookmarks', b.id); }
  }
  for (const sl of state.setlists.values()) {
    const before = sl.items.length;
    sl.items = sl.items.filter(it => it.refId !== id && !(it.type === 'bookmark' && !state.bookmarks.has(it.refId)));
    if (sl.items.length !== before) await db.put('setlists', sl);
  }
  emit('library', { type: 'delete', id });
}

export async function saveBookmark(b) {
  state.bookmarks.set(b.id, b);
  await db.put('bookmarks', b);
  emit('library', { type: 'bookmark', id: b.id });
}
export async function deleteBookmark(id) {
  state.bookmarks.delete(id);
  await db.delete('bookmarks', id);
  for (const sl of state.setlists.values()) {
    const before = sl.items.length;
    sl.items = sl.items.filter(it => it.refId !== id);
    if (sl.items.length !== before) await db.put('setlists', sl);
  }
  emit('library', { type: 'bookmark', id });
}

export async function saveSetlist(sl) {
  sl.modified = Date.now();
  state.setlists.set(sl.id, sl);
  await db.put('setlists', sl);
  emit('setlists', sl);
}
export async function deleteSetlist(id) {
  state.setlists.delete(id);
  await db.delete('setlists', id);
  emit('setlists', null);
}

// ---- helpers for library browsing ----
export function lastNameKey(name) {
  const parts = String(name).trim().split(/\s+/);
  return (parts.length > 1 ? parts[parts.length - 1] + ' ' + parts.slice(0, -1).join(' ') : name).toLowerCase();
}

export function primaryComposer(s) { return s.composers?.[0] || ''; }

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
export const compare = (a, b) => collator.compare(a, b);

export function sortScores(list, by) {
  const arr = [...list];
  const t = (s) => s.title || '';
  switch (by) {
    case 'composer': arr.sort((a, b) => compare(lastNameKey(primaryComposer(a)), lastNameKey(primaryComposer(b))) || compare(t(a), t(b))); break;
    case 'added': arr.sort((a, b) => b.added - a.added); break;
    case 'recent': arr.sort((a, b) => (b.opened || 0) - (a.opened || 0)); break;
    case 'rating': arr.sort((a, b) => (b.rating || 0) - (a.rating || 0) || compare(t(a), t(b))); break;
    case 'difficulty': arr.sort((a, b) => (b.difficulty || 0) - (a.difficulty || 0) || compare(t(a), t(b))); break;
    case 'key': arr.sort((a, b) => compare(a.key || '~', b.key || '~') || compare(t(a), t(b))); break;
    default: arr.sort((a, b) => compare(t(a), t(b)));
  }
  return arr;
}

function norm(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

export function searchScores(query, list = state.scores.values()) {
  const terms = norm(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return [...list];
  const out = [];
  for (const s of list) {
    const hay = norm([s.title, ...(s.composers || []), ...(s.genres || []), ...(s.education || []), ...(s.tags || []), ...(s.labels || []), s.key, s.reference].join(' '));
    if (terms.every(t => hay.includes(t))) out.push(s);
  }
  return out;
}

export function facetValues(field) {
  const counts = new Map();
  for (const s of state.scores.values()) {
    const vals = Array.isArray(s[field]) ? s[field] : (s[field] ? [s[field]] : []);
    for (const v of vals) counts.set(v, (counts.get(v) || 0) + 1);
  }
  const arr = [...counts.entries()].map(([value, count]) => ({ value, count }));
  arr.sort((a, b) => field === 'composers' ? compare(lastNameKey(a.value), lastNameKey(b.value)) : compare(a.value, b.value));
  return arr;
}

export function allValues(field) {
  return facetValues(field).map(f => f.value);
}
