// Settings panel: display, page turning, Pencil, storage & backup.
import { h, openPanel, row, toggle, select, segmented, btn, toast, confirmDialog, choiceDialog, pickFiles, downloadBlob } from './ui.js';
import { state, saveSettings } from './store.js';
import { storageEstimate, requestPersistence, db } from './db.js';
import { createBackup, restoreBackup } from './backup.js';
import { layout, redrawAllInk, refreshInputHud } from './viewer.js';
import { purgeAllCanvases } from './pdf.js';
import { pianoCacheInfo, downloadAllPiano, removePianoDownloads } from './tools/play.js';

export function applyTheme() {
  const t = state.settings.theme;
  const dark = t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#111214' : '#f4f2ee');
}

export function openSettings() {
  openPanel({
    title: 'Settings',
    render: (nav) => {
      const s = state.settings;
      const set = async (patch, relayout) => {
        await saveSettings(patch);
        if ('theme' in patch) applyTheme();
        if ('inputDebug' in patch) refreshInputHud();
        if (relayout) { purgeAllCanvases(); await layout(); }
      };
      const usage = h('span', { class: 'mini' }, 'Calculating…');
      // Update just this line (re-rendering the whole panel disturbs scrolling on iPad).
      const showUsage = () => storageEstimate().then(async (e) => {
        const persisted = await navigator.storage?.persisted?.().catch(() => false);
        usage.textContent = e ? `${(e.usage / 1048576).toFixed(1)} MB used${persisted ? ' · protected from automatic cleanup' : ''}` : 'Unavailable';
      });
      showUsage();
      return h('div', { class: 'form' },
        h('h3', { class: 'section-title' }, 'Appearance'),
        row('Theme', segmented([['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']], s.theme, (v) => set({ theme: v }))),
        row('Page color', segmented([['normal', 'Paper'], ['sepia', 'Warm'], ['night', 'Night']], s.pageTone, (v) => set({ pageTone: v }, true)), 'Night inverts pages for dark stages.'),
        row('Render quality', segmented([['standard', 'Faster'], ['high', 'Sharpest']], s.renderQuality, (v) => set({ renderQuality: v }, true))),

        h('h3', { class: 'section-title' }, 'Page turning'),
        row('Two pages side by side', select([['never', 'Never'], ['landscape', 'In landscape'], ['always', 'Always']], s.twoUp, (v) => set({ twoUp: v }, true))),
        row('Half-page turns', toggle(s.halfTurns, (v) => set({ halfTurns: v }, true)), 'In single-page view, the top of the next page appears first so you can read ahead.'),
        row('Half-page split', h('input', { type: 'range', class: 'range', min: '0.3', max: '0.7', step: '0.05', value: String(s.halfSplit), onChange: (e) => set({ halfSplit: Number(e.target.value) }) })),
        row('Tap zone width', h('input', { type: 'range', class: 'range', min: '0.2', max: '0.45', step: '0.01', value: String(s.tapZone), onChange: (e) => set({ tapZone: Number(e.target.value) }) }), 'Taps on the left/right edges turn pages; the middle shows the controls.'),
        row('Swipe to turn', toggle(s.swipeTurns, (v) => set({ swipeTurns: v }))),
        row('Turn animation', segmented([['none', 'None'], ['fade', 'Fade'], ['slide', 'Slide']], s.turnAnimation, (v) => set({ turnAnimation: v }))),
        h('p', { class: 'hint' }, 'Bluetooth page-turner pedals work out of the box: they send arrow, Page Up/Down or Space keys.'),

        h('h3', { class: 'section-title' }, 'Apple Pencil'),
        row('Draw with Pencil anytime', toggle(s.pencilAutoAnnotate, (v) => set({ pencilAutoAnnotate: v })), 'Start writing on the page with Pencil to annotate instantly.'),
        row('Only Pencil draws', toggle(s.pencilOnly, (v) => set({ pencilOnly: v, pencilOnlyChosen: true })), 'Your hand can rest on the screen and fingers won\u2019t draw. Needs Apple Pencil or another stylus the iPad recognises as a pencil (e.g. Logitech Crayon); other styluses count as fingers. Turns on by itself the first time a Pencil is used.'),
        row('Show input diagnostics', toggle(s.inputDebug, (v) => set({ inputDebug: v })), 'Shows what the screen receives while you draw, for troubleshooting.'),

        h('h3', { class: 'section-title' }, 'Piano sounds'),
        pianoSection(),

        h('h3', { class: 'section-title' }, 'Storage & backup'),
        row('Library size', usage),
        h('div', { class: 'btn-row two-col' },
          btn('Back up library', async (e) => {
            const b = e.currentTarget; b.disabled = true;
            try {
              const blob = await createBackup((m) => toast(m));
              const name = `Stave backup ${new Date().toISOString().slice(0, 10)}.zip`;
              const file = new File([blob], name, { type: 'application/zip' });
              if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file] }); } catch { /* cancelled */ } }
              else downloadBlob(blob, name);
            } catch (err) { toast('Backup failed: ' + err.message, 4000); }
            b.disabled = false;
          }, { icon: 'share' }),
          btn('Restore…', async () => {
            const [f] = await pickFiles('.zip,application/zip', false);
            if (!f) return;
            const mode = await choiceDialog('Restore this backup?', [
              { label: 'Merge into my library', value: 'merge', primary: true },
              { label: 'Replace my library', value: 'replace', danger: true },
            ]);
            if (!mode) return;
            try {
              const r = await restoreBackup(f, { replace: mode === 'replace' });
              toast(`Restored ${r.scores} scores`);
              nav.refresh();
            } catch (err) { toast('Restore failed: ' + err.message, 5000); }
          }),
          btn('Protect storage', async () => {
            const ok = await requestPersistence();
            toast(ok ? 'Storage protected from automatic cleanup' : 'The browser declined — add Stave to your Home Screen for durable storage', 4000);
            showUsage();
          }),
          btn('Clear thumbnail cache', async () => { await db.clear('thumbs'); toast('Cache cleared'); showUsage(); })),
        h('p', { class: 'hint' }, 'Everything stays on this iPad: no accounts, no servers, no tracking. Back up regularly (to Files or iCloud Drive) — a backup is your only copy if the app’s data is ever removed.'),
        h('div', { class: 'btn-row' }, btn('Erase everything…', async () => {
          if (!await confirmDialog('Erase all scores, annotations, setlists and settings?', { ok: 'Erase', danger: true, detail: 'This cannot be undone. Make a backup first.' })) return;
          for (const st of ['scores', 'files', 'annotations', 'bookmarks', 'setlists', 'audio', 'thumbs', 'kv']) await db.clear(st);
          location.reload();
        }, { class: 'danger small' })),

        h('h3', { class: 'section-title' }, 'Keyboard shortcuts'),
        h('div', { class: 'shortcuts' }, ...[
          ['→ ↓ Space PgDn', 'Next page'], ['← ↑ PgUp', 'Previous page'], ['L', 'Scores'], ['/', 'Search'], ['S', 'Setlists'], ['B', 'Bookmarks'],
          ['A', 'Annotate'], ['M', 'Start/stop metronome'], ['T', 'Tools'], ['P', 'Performance mode'], ['⌘Z / ⇧⌘Z', 'Undo / Redo'], ['Esc', 'Close panel'],
        ].map(([k, d]) => h('div', { class: 'shortcut' }, h('kbd', null, k), h('span', null, d)))),
        h('div', { class: 'btn-row center' }, btn('Check for updates', async () => {
          const { checkForUpdate } = await import('./app.js');
          toast('Checking…');
          const r = await checkForUpdate();
          toast({
            latest: `You have the latest version (${self.STAVE_VERSION})`,
            updating: 'Updating — Stave will reload in a moment',
            busy: 'Finish annotating or performing, then check again',
            offline: 'Could not reach the server. Try again when online.',
          }[r], 3500);
        }, { class: 'small' })),
        h('p', { class: 'hint center' }, `Stave ${self.STAVE_VERSION || ''} · an offline sheet music reader`));
    },
  }, { id: 'settings', side: 'right', width: 'min(460px, 100vw)', onClose: () => redrawAllInk() });
}

// Score playback downloads only the piano notes a piece needs; this fetches the
// whole set so any score plays offline.
function pianoSection() {
  const info = h('span', { class: 'mini' }, 'Checking…');
  let busy = false;
  const refresh = () => pianoCacheInfo().then((i) => {
    info.textContent = !i ? 'Unavailable (connect to the internet once)' : i.have >= i.total ? `All ${i.total} sounds saved for offline use` : `${i.have} of ${i.total} sounds saved on this iPad`;
  });
  refresh();
  const dl = btn('Download all for offline use', async () => {
    if (busy) return;
    busy = true; dl.disabled = true;
    try {
      await downloadAllPiano((done, total) => { info.textContent = `Downloading ${done} of ${total}…`; });
      toast('Piano sounds saved for offline use');
    } catch { toast('Download stopped. Check the connection and try again.', 4000); }
    busy = false; dl.disabled = false; refresh();
  }, { class: 'small' });
  const rm = btn('Remove', async () => {
    if (!await confirmDialog('Remove downloaded piano sounds?', { ok: 'Remove', detail: 'They download again when a score is played.' })) return;
    await removePianoDownloads(); refresh();
  }, { class: 'small ghost' });
  return h('div', null, row('Concert grand (Salamander Grand Piano V3)', info, 'Recorded Yamaha C5 by Alexander Holm, CC BY 3.0. Sounds download as scores need them.'), h('div', { class: 'btn-row' }, dl, rm));
}
