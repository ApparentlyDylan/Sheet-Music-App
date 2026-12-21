// Library panels: Scores (search/sort/browse), Info editor, Bookmarks, Setlists.
import { h, clear, openPanel, closePanel, btn, iconBtn, menu, toast, confirmDialog, promptDialog, choiceDialog,
  ratingInput, tokenField, row, fmtDuration, parseDuration, select, segmented, pickFiles } from './ui.js';
import { state, saveScore, deleteScore, sortScores, searchScores, facetValues, allValues, saveSettings,
  saveBookmark, deleteBookmark, saveSetlist, deleteSetlist, compare, pageOrder } from './store.js';
import { uid } from './db.js';
import { openScore, viewer, showPlaceholder } from './viewer.js';
import { importFiles } from './importer.js';
import { openDarkroom } from './darkroom.js';
import { COMPOSERS } from './composers.js';
import { EDUCATION, TAGS } from './catalogs.js';
import { openRearrange, exportScore, exportOriginal } from './edit.js';

const FACETS = [
  ['composers', 'Composers', 'person'],
  ['genres', 'Genres', 'genre'],
  ['education', 'Education', 'education'],
  ['tags', 'Tags', 'tag'],
  ['labels', 'Labels', 'label'],
  ['key', 'Keys', 'key'],
];

const SORTS = [['title', 'Title'], ['composer', 'Composer'], ['added', 'Date added'], ['recent', 'Recently opened'], ['rating', 'Rating'], ['difficulty', 'Difficulty'], ['key', 'Key']];

export const KEYS = ['C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯', 'F', 'B♭', 'E♭', 'A♭', 'D♭', 'G♭', 'C♭',
  'A minor', 'E minor', 'B minor', 'F♯ minor', 'C♯ minor', 'G♯ minor', 'D♯ minor', 'D minor', 'G minor', 'C minor', 'F minor', 'B♭ minor', 'E♭ minor'];

// ---------------------------------------------------------------- Scores
let query = '';

export function openLibrary({ focusSearch = false } = {}) {
  const nav = openPanel(scoresView({ title: 'Scores', root: true }), { id: 'library', side: 'left', width: 'min(420px, 100vw)' });
  if (nav && focusSearch) setTimeout(() => nav.body.querySelector('input[type=search]')?.focus(), 250);
  return nav;
}

function scoresView({ title, filter, root }) {
  return {
    title,
    actions: (nav) => root ? h('div', { class: 'row-actions' },
      iconBtn('plus', 'Import', (e) => importMenu(e.currentTarget, nav))) : null,
    render: (nav) => {
      const wrap = h('div', { class: 'library' });
      const search = h('input', { type: 'search', class: 'field search', placeholder: 'Search title, composer, tag…', value: root ? query : '', autocomplete: 'off', 'aria-label': 'Search scores' });
      const list = h('div', { class: 'list', role: 'list' });
      const sortSel = select(SORTS, state.settings.sort, (v) => { saveSettings({ sort: v }); paint(); });
      sortSel.setAttribute('aria-label', 'Sort by');
      const paint = () => {
        let items = filter ? [...state.scores.values()].filter(filter) : [...state.scores.values()];
        items = searchScores(search.value, items);
        items = sortScores(items, state.settings.sort);
        clear(list);
        if (!items.length) {
          list.append(h('div', { class: 'empty-list' }, state.scores.size ? 'No matching scores.' : 'Your library is empty.',
            !state.scores.size ? h('div', { class: 'btn-row center' }, btn('Import PDFs', () => doImport(nav), { class: 'primary', icon: 'plus' }), btn('Darkroom', () => openDarkroom([], (s) => openScore(s.id)), { icon: 'camera' })) : null));
          return;
        }
        const frag = document.createDocumentFragment();
        for (const s of items) frag.append(scoreRow(s, nav, paint));
        list.append(frag);
      };
      let t;
      search.addEventListener('input', () => { if (root) query = search.value; clearTimeout(t); t = setTimeout(paint, 60); });
      wrap.append(h('div', { class: 'lib-top' }, search, h('label', { class: 'sort' }, h('span', { class: 'mini' }, 'Sort'), sortSel)));
      if (root && !search.value) {
        const browse = h('div', { class: 'browse' });
        for (const [field, label, ic] of FACETS) {
          const n = facetValues(field).length;
          browse.append(h('button', { type: 'button', class: 'browse-btn', onClick: () => nav.push(facetView(field, label)) }, h('span', { class: 'browse-ic' }, icon2(ic)), h('span', null, label), h('span', { class: 'count' }, String(n))));
        }
        browse.append(h('button', { type: 'button', class: 'browse-btn', onClick: () => nav.push(allBookmarksView()) }, h('span', { class: 'browse-ic' }, icon2('bookmark')), h('span', null, 'Bookmarks'), h('span', { class: 'count' }, String(state.bookmarks.size))));
        wrap.append(browse);
      }
      wrap.append(list);
      paint();
      return wrap;
    },
  };
}

function icon2(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}

function scoreRow(s, nav, repaint) {
  const isOpen = viewer.score?.id === s.id;
  const sub = [s.composers?.join(', '), s.key, s.pageCount ? (pageOrder(s).length + ' p') : null].filter(Boolean).join(' · ');
  return h('div', { class: 'list-row' + (isOpen ? ' selected' : ''), role: 'listitem' },
    h('button', { type: 'button', class: 'list-main', onClick: () => { openScore(s.id); closePanel(); } },
      h('span', { class: 'row-title' }, s.title || 'Untitled'),
      h('span', { class: 'row-sub' }, sub || '—'),
      (s.rating || s.labels?.length) ? h('span', { class: 'row-meta' },
        s.rating ? h('span', { class: 'stars' }, '★'.repeat(s.rating)) : null,
        ...(s.labels || []).slice(0, 3).map(l => h('span', { class: 'chip small' }, l))) : null),
    iconBtn('more', 'Score options', (e) => scoreMenu(e.currentTarget, s, nav, repaint)));
}

function scoreMenu(anchor, s, nav, repaint) {
  menu(anchor, [
    { label: 'Edit info', icon: 'info', action: () => nav.push(infoView(s)) },
    { label: 'Add to setlist', icon: 'setlist', action: () => addToSetlistFlow({ type: 'score', refId: s.id }) },
    { label: 'Rearrange pages', icon: 'grid', action: () => openRearrange(s, () => { if (viewer.score?.id === s.id) openScore(s.id, { page: 0 }); }) },
    { label: 'Export with annotations', icon: 'share', action: () => exportScore(s).catch(e => toast('Export failed: ' + e.message)) },
    { label: 'Export original PDF', icon: 'share', action: () => exportOriginal(s) },
    '-',
    { label: 'Delete', icon: 'trash', danger: true, action: async () => {
      if (!await confirmDialog(`Delete “${s.title}”?`, { ok: 'Delete', danger: true, detail: 'Its annotations, bookmarks and linked audio are deleted too. This can’t be undone.' })) return;
      if (viewer.score?.id === s.id) { const { closeScore } = await import('./viewer.js'); closeScore(); }
      await deleteScore(s.id); repaint?.(); toast('Deleted');
    } },
  ]);
}

function importMenu(anchor, nav) {
  menu(anchor, [
    { label: 'Import PDF files', icon: 'file', action: () => doImport(nav) },
    { label: 'Darkroom (camera or photos)', icon: 'camera', action: () => openDarkroom([], (s) => openScore(s.id)) },
  ]);
}

export async function doImport(nav) {
  const files = await pickFiles('application/pdf,.pdf,.mid,.midi,audio/midi,.musicxml,.mxl', true);
  if (!files.length) return;
  await handleIncomingFiles(files);
  nav?.refresh();
}

export async function handleIncomingFiles(files) {
  const { scores, images } = await importFiles(files, (i, n, name) => { if (n > 1) toast(`Importing ${i} of ${n}: ${name}`, 1500); });
  if (scores.length === 1) { toast(`Imported “${scores[0].title}”`); openScore(scores[0].id, { page: 0 }); }
  else if (scores.length) { toast(`Imported ${scores.length} scores`); openScore(scores[0].id, { page: 0 }); }
  if (images.length) openDarkroom(images, (s) => openScore(s.id));
}

function facetView(field, label) {
  return {
    title: label,
    render: (nav) => {
      const list = h('div', { class: 'list' });
      const vals = facetValues(field);
      if (!vals.length) list.append(h('p', { class: 'empty-list' }, `No ${label.toLowerCase()} yet. Add them from a score’s info.`));
      for (const { value, count } of vals) {
        list.append(h('div', { class: 'list-row' },
          h('button', { type: 'button', class: 'list-main', onClick: () => nav.push(scoresView({ title: value, filter: (s) => Array.isArray(s[field]) ? s[field].includes(value) : s[field] === value })) },
            h('span', { class: 'row-title' }, value)),
          h('span', { class: 'count' }, String(count)),
          field !== 'key' ? iconBtn('more', 'Rename', async () => {
            const nv = await promptDialog(`Rename “${value}” in all scores`, value, { ok: 'Rename' });
            if (!nv || nv === value) return;
            for (const s of state.scores.values()) {
              if (s[field]?.includes(value)) { s[field] = [...new Set(s[field].map(x => x === value ? nv : x))]; await saveScore(s); }
            }
            nav.refresh();
          }) : null));
      }
      return list;
    },
  };
}

// ---------------------------------------------------------------- Info editor
export function infoView(s) {
  return {
    title: 'Score info',
    render: (nav) => {
      const save = () => saveScore(s);
      const title = h('input', { class: 'field', value: s.title, 'aria-label': 'Title', onChange: (e) => { s.title = e.target.value.trim() || 'Untitled'; save(); } });
      const keySel = h('input', { class: 'field', value: s.key, list: 'key-list', placeholder: 'e.g. B♭ or D minor', onChange: (e) => { s.key = e.target.value.trim(); save(); } });
      const keyList = h('datalist', { id: 'key-list' }, ...KEYS.map(k => h('option', { value: k })));
      const dur = h('input', { class: 'field small', value: s.duration ? fmtDuration(s.duration) : '', placeholder: 'm:ss', inputmode: 'numeric', onChange: (e) => { s.duration = parseDuration(e.target.value); save(); } });
      const tempo = h('input', { class: 'field small', type: 'number', min: '0', max: '320', value: s.tempo || '', placeholder: 'BPM', onChange: (e) => { s.tempo = Number(e.target.value) || 0; save(); } });
      const ts = h('input', { class: 'field small', value: s.timeSig || '', placeholder: '4/4', onChange: (e) => { s.timeSig = e.target.value.trim(); save(); } });
      const ref = h('input', { class: 'field', value: s.reference || '', placeholder: 'Catalog no., hymn no., book & page…', onChange: (e) => { s.reference = e.target.value.trim(); save(); } });
      const notes = h('textarea', { class: 'field', rows: '3', placeholder: 'Practice notes', onChange: (e) => { s.notes = e.target.value; save(); } }, s.notes || '');
      return h('div', { class: 'form' },
        row('Title', title),
        row('Composers', tokenField(s.composers, allValues('composers'), (v) => { s.composers = v; save(); }, 'Add composer', { catalog: COMPOSERS, catalogLabel: 'Composers' })),
        row('Genres', tokenField(s.genres, allValues('genres'), (v) => { s.genres = v; save(); }, 'Add genre')),
        row('Education', tokenField(s.education || [], allValues('education'), (v) => { s.education = v; save(); }, 'Add level, grade or use', { catalog: EDUCATION, catalogLabel: 'Common' })),
        row('Tags', tokenField(s.tags, allValues('tags'), (v) => { s.tags = v; save(); }, 'Add tag', { catalog: TAGS, catalogLabel: 'Common tags' })),
        row('Labels', tokenField(s.labels, allValues('labels'), (v) => { s.labels = v; save(); }, 'Add label')),
        row('Key', h('div', null, keySel, keyList)),
        h('div', { class: 'form-grid' }, row('Duration', dur), row('Tempo', tempo), row('Time', ts)),
        row('Rating', ratingInput(s.rating || 0, 5, (v) => { s.rating = v; save(); })),
        row('Difficulty', ratingInput(s.difficulty || 0, 3, (v) => { s.difficulty = v; save(); }, '●', '○')),
        row('Reference', ref),
        row('Notes', notes),
        h('p', { class: 'hint' }, `${pageOrder(s).length} pages · added ${new Date(s.added).toLocaleDateString()}`));
    },
  };
}

export function openInfo(s) {
  openPanel(infoView(s), { id: 'info', side: 'right', width: 'min(460px, 100vw)' });
}

// ---------------------------------------------------------------- Bookmarks
export function openBookmarks() {
  openPanel(bookmarksView(), { id: 'bookmarks', side: 'left', width: 'min(400px, 100vw)' });
}

function bookmarksView() {
  const s = viewer.score;
  return {
    title: s ? 'Bookmarks' : 'All bookmarks',
    actions: (nav) => s ? iconBtn('plus', 'Add bookmark', async () => { await addBookmarkFlow(s); nav.refresh(); }) : null,
    render: (nav) => {
      const list = h('div', { class: 'list' });
      const items = [...state.bookmarks.values()].filter(b => !s || b.scoreId === s.id).sort((a, b) => a.start - b.start || compare(a.title, b.title));
      if (!items.length) list.append(h('p', { class: 'empty-list' }, s ? 'No bookmarks in this score. Add one for each movement, song or section — bookmarks can go in setlists on their own.' : 'No bookmarks yet.'));
      for (const b of items) list.append(bookmarkRow(b, nav));
      return list;
    },
  };
}

function allBookmarksView() {
  return {
    title: 'Bookmarks',
    render: (nav) => {
      const list = h('div', { class: 'list' });
      const items = [...state.bookmarks.values()].sort((a, b) => compare(a.title, b.title));
      if (!items.length) list.append(h('p', { class: 'empty-list' }, 'No bookmarks yet. Open a score and use the bookmark button to mark movements or songs.'));
      for (const b of items) list.append(bookmarkRow(b, nav, true));
      return list;
    },
  };
}

function bookmarkRow(b, nav, showScore) {
  const score = state.scores.get(b.scoreId);
  return h('div', { class: 'list-row' },
    h('button', { type: 'button', class: 'list-main', onClick: () => { openScore(b.scoreId, { page: b.start }); closePanel(); } },
      h('span', { class: 'row-title' }, b.title),
      h('span', { class: 'row-sub' }, (showScore && score ? score.title + ' · ' : '') + (b.end > b.start ? `pages ${b.start + 1}–${b.end + 1}` : `page ${b.start + 1}`))),
    iconBtn('more', 'Bookmark options', (e) => menu(e.currentTarget, [
      { label: 'Rename', icon: 'edit', action: async () => { const t = await promptDialog('Bookmark name', b.title); if (t) { b.title = t; await saveBookmark(b); nav.refresh(); } } },
      { label: 'Change pages', icon: 'grid', action: async () => {
        const v = await promptDialog('Pages (e.g. 3-5)', `${b.start + 1}-${b.end + 1}`);
        const m = /^(\d+)\s*(?:-\s*(\d+))?$/.exec(v || '');
        if (!m) return;
        const max = score ? pageOrder(score).length : 9999;
        b.start = Math.max(0, Math.min(max - 1, Number(m[1]) - 1)); b.end = Math.max(b.start, Math.min(max - 1, Number(m[2] || m[1]) - 1));
        await saveBookmark(b); nav.refresh();
      } },
      { label: 'Add to setlist', icon: 'setlist', action: () => addToSetlistFlow({ type: 'bookmark', refId: b.id }) },
      { label: 'Delete', icon: 'trash', danger: true, action: async () => { await deleteBookmark(b.id); nav.refresh(); } },
    ])));
}

export async function addBookmarkFlow(s) {
  const page = viewer.score?.id === s.id ? viewer.index : 0;
  const title = await promptDialog(`Bookmark page ${page + 1}`, '', { ok: 'Add', placeholder: 'Movement, song or section name' });
  if (!title) return;
  const pages = await promptDialog('Last page of this bookmark', String(page + 1), { ok: 'Save', type: 'number' });
  const total = pageOrder(s).length;
  const end = Math.max(page, Math.min(total - 1, (Number(pages) || page + 1) - 1));
  await saveBookmark({ id: uid(), scoreId: s.id, title, start: page, end, created: Date.now() });
  toast('Bookmark added');
}

// ---------------------------------------------------------------- Setlists
export function openSetlists() {
  openPanel(setlistsView(), { id: 'setlists', side: 'left', width: 'min(420px, 100vw)' });
}

function setlistsView() {
  return {
    title: 'Setlists',
    actions: (nav) => iconBtn('plus', 'New setlist', async () => {
      const name = await promptDialog('New setlist', '', { ok: 'Create', placeholder: 'e.g. Spring concert' });
      if (!name) return;
      const sl = { id: uid(), name, items: [], created: Date.now() };
      await saveSetlist(sl);
      nav.push(setlistView(sl));
    }),
    render: (nav) => {
      const list = h('div', { class: 'list' });
      const items = [...state.setlists.values()].sort((a, b) => (b.modified || b.created) - (a.modified || a.created));
      if (!items.length) list.append(h('p', { class: 'empty-list' }, 'Setlists keep pieces in performance order. Page turns flow straight from one piece into the next.'));
      for (const sl of items) {
        list.append(h('div', { class: 'list-row' + (viewer.setlist?.id === sl.id ? ' selected' : '') },
          h('button', { type: 'button', class: 'list-main', onClick: () => nav.push(setlistView(sl)) },
            h('span', { class: 'row-title' }, sl.name),
            h('span', { class: 'row-sub' }, `${sl.items.length} item${sl.items.length === 1 ? '' : 's'} · ${fmtDuration(setlistDuration(sl))}`)),
          iconBtn('more', 'Setlist options', (e) => menu(e.currentTarget, [
            { label: 'Rename', icon: 'edit', action: async () => { const n = await promptDialog('Setlist name', sl.name); if (n) { sl.name = n; await saveSetlist(sl); nav.refresh(); } } },
            { label: 'Duplicate', icon: 'copy', action: async () => { await saveSetlist({ ...sl, id: uid(), name: sl.name + ' copy', items: sl.items.map(i => ({ ...i, id: uid() })), created: Date.now() }); nav.refresh(); } },
            { label: 'Delete', icon: 'trash', danger: true, action: async () => { if (await confirmDialog(`Delete setlist “${sl.name}”?`, { ok: 'Delete', danger: true, detail: 'Scores are not deleted.' })) { await deleteSetlist(sl.id); nav.refresh(); } } },
          ]))));
      }
      return list;
    },
  };
}

function setlistDuration(sl) {
  let t = 0;
  for (const it of sl.items) {
    if (it.type === 'score') t += state.scores.get(it.refId)?.duration || 0;
  }
  return t;
}

function itemTitle(it) {
  if (it.type === 'score') return state.scores.get(it.refId)?.title || '(missing score)';
  if (it.type === 'bookmark') return state.bookmarks.get(it.refId)?.title || '(missing bookmark)';
  return it.title || 'Placeholder';
}
function itemSub(it) {
  if (it.type === 'score') { const s = state.scores.get(it.refId); return s?.composers?.join(', ') || 'Score'; }
  if (it.type === 'bookmark') { const b = state.bookmarks.get(it.refId); const s = b && state.scores.get(b.scoreId); return 'Bookmark' + (s ? ' in ' + s.title : ''); }
  return 'Placeholder';
}

function setlistView(sl) {
  let editing = false;
  return {
    title: sl.name,
    actions: (nav) => h('div', { class: 'row-actions' },
      btn(editing ? 'Done' : 'Edit', () => { editing = !editing; nav.refresh(); }, { class: 'small' }),
      iconBtn('plus', 'Add to setlist', () => nav.push(pickForSetlist(sl)))),
    render: (nav) => {
      const list = h('div', { class: 'list setlist-items' + (editing ? ' editing' : '') });
      if (!sl.items.length) list.append(h('p', { class: 'empty-list' }, 'Tap + to add scores, bookmarks or placeholders.'));
      sl.items.forEach((it, i) => {
        const r = h('div', { class: 'list-row' + (viewer.setlist?.id === sl.id && viewer.setlist.index === i ? ' selected' : ''), dataset: { i: String(i) } },
          h('span', { class: 'idx' }, String(i + 1)),
          h('button', { type: 'button', class: 'list-main', onClick: () => { if (!editing) { openSetlistItem(sl, i); closePanel(); } } },
            h('span', { class: 'row-title' }, itemTitle(it)), h('span', { class: 'row-sub' }, itemSub(it))),
          editing ? h('div', { class: 'row-actions' },
            iconBtn('up', 'Move up', async () => { if (i > 0) { [sl.items[i - 1], sl.items[i]] = [sl.items[i], sl.items[i - 1]]; await saveSetlist(sl); nav.refresh(); } }),
            iconBtn('down', 'Move down', async () => { if (i < sl.items.length - 1) { [sl.items[i + 1], sl.items[i]] = [sl.items[i], sl.items[i + 1]]; await saveSetlist(sl); nav.refresh(); } }),
            iconBtn('trash', 'Remove', async () => { sl.items.splice(i, 1); await saveSetlist(sl); nav.refresh(); }, 'danger')) : h('span', { class: 'drag-handle', 'aria-hidden': 'true' }, '≡'));
        list.append(r);
      });
      if (!editing) enableDragSort(list, sl, nav);
      return h('div', null,
        sl.items.length ? h('div', { class: 'btn-row' }, btn('Play from start', () => { openSetlistItem(sl, 0); closePanel(); }, { class: 'primary', icon: 'play' }),
          h('span', { class: 'mini' }, `${sl.items.length} items · ${fmtDuration(setlistDuration(sl))}`)) : null,
        list);
    },
  };
}

// Long-press-free drag sort on the ≡ handle.
function enableDragSort(list, sl, nav) {
  let drag = null;
  list.addEventListener('pointerdown', (e) => {
    const handle = e.target.closest('.drag-handle'); if (!handle) return;
    const rowEl = handle.closest('.list-row');
    drag = { from: Number(rowEl.dataset.i), row: rowEl, y: e.clientY };
    list.setPointerCapture(e.pointerId); e.preventDefault();
    rowEl.classList.add('dragging');
  });
  list.addEventListener('pointermove', (e) => {
    if (!drag) return;
    drag.row.style.transform = `translateY(${e.clientY - drag.y}px)`;
    const over = document.elementsFromPoint(e.clientX, e.clientY).map(el => el.closest?.('.list-row')).find(el => el && el !== drag.row && el.parentElement === list);
    for (const c of list.children) c.classList.remove('drop-target');
    over?.classList.add('drop-target');
    drag.to = over ? Number(over.dataset.i) : null;
  });
  list.addEventListener('pointerup', async () => {
    if (!drag) return;
    const d = drag; drag = null;
    if (d.to != null && d.to !== d.from) {
      const [m] = sl.items.splice(d.from, 1);
      sl.items.splice(d.to, 0, m);
      await saveSetlist(sl);
    }
    nav.refresh();
  });
}

function pickForSetlist(sl) {
  return {
    title: 'Add to ' + sl.name,
    render: (nav) => {
      let mode = 'scores';
      const wrap = h('div');
      const search = h('input', { type: 'search', class: 'field search', placeholder: 'Search…', 'aria-label': 'Search' });
      const list = h('div', { class: 'list' });
      const paint = () => {
        clear(list);
        if (mode === 'scores') {
          for (const s of sortScores(searchScores(search.value), 'title')) {
            list.append(pickRow(s.title, s.composers?.join(', '), async () => { sl.items.push({ id: uid(), type: 'score', refId: s.id }); await saveSetlist(sl); toast(`Added “${s.title}”`); }));
          }
        } else {
          const q = search.value.toLowerCase();
          for (const b of [...state.bookmarks.values()].filter(b => b.title.toLowerCase().includes(q)).sort((a, b) => compare(a.title, b.title))) {
            list.append(pickRow(b.title, state.scores.get(b.scoreId)?.title, async () => { sl.items.push({ id: uid(), type: 'bookmark', refId: b.id }); await saveSetlist(sl); toast(`Added “${b.title}”`); }));
          }
        }
        if (!list.children.length) list.append(h('p', { class: 'empty-list' }, 'Nothing found.'));
      };
      search.addEventListener('input', paint);
      wrap.append(
        segmented([['scores', 'Scores'], ['bookmarks', 'Bookmarks']], mode, (v) => { mode = v; paint(); }),
        search,
        h('div', { class: 'btn-row' }, btn('Add placeholder', async () => {
          const t = await promptDialog('Placeholder title', '', { ok: 'Add', placeholder: 'e.g. Intermission, Piece to be decided' });
          if (!t) return;
          sl.items.push({ id: uid(), type: 'placeholder', title: t }); await saveSetlist(sl); toast('Placeholder added');
        }, { class: 'small', icon: 'plus' })),
        list);
      paint();
      return wrap;
    },
  };
}

function pickRow(title, sub, onAdd) {
  const b = iconBtn('plus', 'Add', async () => { await onAdd(); b.classList.add('done'); }, 'add');
  return h('div', { class: 'list-row' }, h('div', { class: 'list-main static' }, h('span', { class: 'row-title' }, title), h('span', { class: 'row-sub' }, sub || '')), b);
}

export async function addToSetlistFlow(item) {
  const lists = [...state.setlists.values()];
  const choice = await choiceDialog('Add to which setlist?', [
    ...lists.map(l => ({ label: l.name, value: l.id })),
    { label: 'New setlist…', value: '__new', primary: true },
  ]);
  if (!choice) return;
  let sl;
  if (choice === '__new') {
    const name = await promptDialog('New setlist', '', { ok: 'Create' });
    if (!name) return;
    sl = { id: uid(), name, items: [], created: Date.now() };
  } else sl = state.setlists.get(choice);
  sl.items.push({ id: uid(), ...item });
  await saveSetlist(sl);
  toast(`Added to “${sl.name}”`);
}

export async function openSetlistItem(sl, index, atEnd = false) {
  const it = sl.items[index];
  if (!it) return;
  const ctx = { id: sl.id, index };
  if (it.type === 'score') {
    if (!state.scores.has(it.refId)) { toast('Missing score — skipped'); return; }
    await openScore(it.refId, { page: 0, setlist: ctx, atEnd });
  } else if (it.type === 'bookmark') {
    const b = state.bookmarks.get(it.refId);
    if (!b) { toast('Missing bookmark — skipped'); return; }
    await openScore(b.scoreId, { setlist: ctx, range: { start: b.start, end: b.end }, atEnd });
  } else {
    showPlaceholder(it.title, ctx);
  }
}

export function setlistItemTitle(sl, i) { return sl?.items[i] ? itemTitle(sl.items[i]) : ''; }
