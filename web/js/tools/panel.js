// UI for the music tools: metronome, tuner, pitch pipe, piano, audio tracks & recorder.
import { h, clear, openPanel, segmented, btn, iconBtn, toast, fmtDuration, promptDialog, confirmDialog, select, pickFiles, shareOrDownload, safeFilename, menu } from '../ui.js';
import { state, saveScore, saveSettings } from '../store.js';
import { metro, startMetronome, stopMetronome, setBpm, tapTempo, tempoMark } from './metronome.js';
import { startTuner, stopTuner } from './tuner.js';
import { playTone, midiToFreq, NOTE_NAMES, audioCtx } from './audio.js';
import { tracksFor, addTrack, player, onPlayer, playTrack, togglePlay, loadTrack, startRecording, stopRecording, recorder, unloadPlayer } from './media.js';
import { db } from '../db.js';
import { viewer, next as nextPage } from '../viewer.js';
import { buildPlay } from './play.js';

let lastTab = 'metronome';

export function openTools(tab = lastTab) {
  lastTab = tab;
  let cleanup = null;
  openPanel({
    title: 'Tools',
    render: (nav) => {
      cleanup?.(); cleanup = null;
      const body = h('div', { class: 'tools' });
      const tabs = segmented([
        ['play', 'Play'], ['metronome', 'Metronome'], ['tuner', 'Tuner'], ['pitch', 'Pitch'], ['piano', 'Piano'], ['audio', 'Audio'],
      ], lastTab, (v) => { lastTab = v; nav.refresh(); });
      const content = h('div', { class: 'tool-content' });
      body.append(tabs, content);
      const builders = { play: buildPlay, metronome: buildMetronome, tuner: buildTuner, pitch: buildPitch, piano: buildPiano, audio: buildAudio };
      cleanup = builders[lastTab](content, nav) || null;
      return body;
    },
  }, { id: 'tools', side: 'right', width: 'min(440px, 100vw)', onClose: () => { cleanup?.(); cleanup = null; } });
}

// ---------------- Metronome ----------------
function buildMetronome(root) {
  const score = viewer.score;
  const bpmEl = h('div', { class: 'bpm-value', 'aria-live': 'polite' });
  const markEl = h('div', { class: 'bpm-mark' });
  const lights = h('div', { class: 'beat-lights' });
  const paintLights = () => {
    clear(lights);
    for (let i = 0; i < Math.max(1, metro.beats); i++) lights.append(h('span', { class: 'beat-light' + (i === 0 && metro.beats > 0 ? ' accent' : '') }));
  };
  const slider = h('input', { type: 'range', class: 'range wide', min: '20', max: '320', value: String(metro.bpm), 'aria-label': 'Tempo', onInput: (e) => setBpm(Number(e.target.value)) });
  const startBtn = btn('', () => { metro.running ? stopMetronome() : startMetronome(); }, { class: 'primary big-btn' });
  const paint = () => {
    bpmEl.textContent = String(metro.bpm);
    markEl.textContent = tempoMark(metro.bpm) + ' · ' + (metro.beats || '–') + ' beats';
    slider.value = String(metro.bpm);
    startBtn.textContent = metro.running ? 'Stop' : 'Start';
  };
  const onM = () => paint();
  document.addEventListener('metronome', onM);
  metro.onBeat = (b, accent) => {
    const ls = lights.children;
    for (const l of ls) l.classList.remove('on');
    ls[b % ls.length]?.classList.add('on');
    if (state.settings.metronomeFlash) flash(accent);
  };
  paintLights(); paint();
  root.append(
    h('div', { class: 'bpm-display' },
      iconBtn('minus', 'Slower', () => setBpm(metro.bpm - 1), 'round'),
      h('div', null, bpmEl, markEl),
      iconBtn('plus', 'Faster', () => setBpm(metro.bpm + 1), 'round')),
    slider, lights,
    h('div', { class: 'btn-row' },
      startBtn,
      btn('Tap', () => { tapTempo(); }, { class: 'big-btn' })),
    h('div', { class: 'form' },
      h('label', { class: 'form-row' }, h('span', { class: 'form-label' }, 'Beats per bar'),
        select([[0, 'None'], 1, 2, 3, 4, 5, 6, 7, 8, 9, 12], metro.beats, (v) => { metro.beats = Number(v); paintLights(); paint(); })),
      h('label', { class: 'form-row' }, h('span', { class: 'form-label' }, 'Subdivision'),
        select([[1, 'Quarter'], [2, 'Eighths'], [3, 'Triplets'], [4, 'Sixteenths']], metro.subdiv, (v) => { metro.subdiv = Number(v); })),
      h('label', { class: 'form-row' }, h('span', { class: 'form-label' }, 'Sound'),
        select([['click', 'Click'], ['wood', 'Wood block'], ['beep', 'Beep']], state.settings.metronomeSound, (v) => saveSettings({ metronomeSound: v }))),
      h('label', { class: 'form-row' }, h('span', { class: 'form-label' }, 'Volume'),
        h('input', { type: 'range', class: 'range', min: '0', max: '1', step: '0.05', value: String(metro.volume), onInput: (e) => { metro.volume = Number(e.target.value); } })),
      h('label', { class: 'form-row' }, h('span', { class: 'form-label' }, 'Silent (visual only)'),
        h('input', { type: 'checkbox', class: 'switch', checked: metro.silent, onChange: (e) => { metro.silent = e.target.checked; } })),
      h('label', { class: 'form-row' }, h('span', { class: 'form-label' }, 'Flash screen on beat'),
        h('input', { type: 'checkbox', class: 'switch', checked: state.settings.metronomeFlash, onChange: (e) => saveSettings({ metronomeFlash: e.target.checked }) }))),
    score ? h('div', { class: 'btn-row' },
      btn(`Save ${metro.bpm} BPM to “${score.title}”`, async () => {
        score.tempo = metro.bpm; score.timeSig = metro.beats ? `${metro.beats}/4` : score.timeSig;
        await saveScore(score); toast('Tempo saved to score');
      })) : '',
    buildAutoTurn(),
  );
  return () => { document.removeEventListener('metronome', onM); };
}

function flash(accent) {
  const el = document.getElementById('beat-flash');
  el.classList.remove('on', 'accent');
  void el.offsetWidth;
  el.classList.add('on');
  if (accent) el.classList.add('accent');
}

export function loadScoreTempo(score) {
  if (score?.tempo) setBpm(score.tempo);
  const m = /^(\d+)\//.exec(score?.timeSig || '');
  if (m) metro.beats = Number(m[1]);
}

// ---------------- Auto page turn ----------------
let autoTimer = null;
export const autoTurn = { running: false, seconds: 20 };
function buildAutoTurn() {
  const score = viewer.score;
  const pages = viewer.order.length;
  const suggested = score?.duration && pages ? Math.max(3, Math.round(score.duration / pages)) : autoTurn.seconds;
  const input = h('input', { type: 'number', class: 'field small', min: '2', max: '600', value: String(suggested), 'aria-label': 'Seconds per page' });
  const b = btn(autoTurn.running ? 'Stop auto-turn' : 'Start auto-turn', () => {
    if (autoTurn.running) stopAutoTurn();
    else startAutoTurn(Number(input.value) || 20);
    b.querySelector('span').textContent = autoTurn.running ? 'Stop auto-turn' : 'Start auto-turn';
  });
  return h('div', { class: 'card' },
    h('h3', { class: 'section-title' }, 'Auto page turn'),
    h('p', { class: 'hint' }, score?.duration ? `Suggested from this score's duration (${fmtDuration(score.duration)} over ${pages} pages).` : 'Turns pages on a timer. Set a duration in the score info to get a suggestion.'),
    h('div', { class: 'btn-row' }, h('label', { class: 'mini-label' }, 'Seconds per page', input), b));
}
export function startAutoTurn(sec) {
  stopAutoTurn();
  autoTurn.running = true; autoTurn.seconds = sec;
  autoTimer = setInterval(() => nextPage(), sec * 1000);
  toast(`Turning every ${sec}s`);
}
export function stopAutoTurn() { clearInterval(autoTimer); autoTurn.running = false; }

// ---------------- Tuner ----------------
function buildTuner(root) {
  const note = h('div', { class: 'tuner-note' }, '–');
  const freq = h('div', { class: 'tuner-freq' }, 'Play a note');
  const needle = h('div', { class: 'tuner-needle' });
  const cents = h('div', { class: 'tuner-cents' }, '');
  const gauge = h('div', { class: 'tuner-gauge' }, h('div', { class: 'tuner-scale' }, ...[-50, -25, 0, 25, 50].map(c => h('span', null, (c > 0 ? '+' : '') + c))), needle);
  const a4 = h('input', { type: 'number', class: 'field small', min: '415', max: '466', step: '1', value: String(state.settings.a4), 'aria-label': 'A4 reference' });
  const startB = btn('Start tuner', async () => {
    if (running) { stopTuner(); running = false; startB.querySelector('span').textContent = 'Start tuner'; return; }
    try {
      await startTuner(onPitch, state.settings.a4);
      running = true; startB.querySelector('span').textContent = 'Stop tuner';
    } catch (e) { toast('Microphone unavailable: ' + (e.message || e.name)); }
  }, { class: 'primary big-btn' });
  let running = false;
  function onPitch(p) {
    if (!p) { needle.style.opacity = '0.25'; return; }
    needle.style.opacity = '1';
    note.textContent = p.note;
    freq.textContent = p.freq.toFixed(1) + ' Hz';
    cents.textContent = (p.cents > 0 ? '+' : '') + p.cents + ' cents';
    const ok = Math.abs(p.cents) <= 5;
    gauge.classList.toggle('in-tune', ok);
    needle.style.transform = `translateX(-50%) rotate(${Math.max(-50, Math.min(50, p.cents)) * 0.9}deg)`;
  }
  a4.addEventListener('change', async () => {
    const v = Math.max(415, Math.min(466, Number(a4.value) || 440));
    await saveSettings({ a4: v });
    if (running) { await startTuner(onPitch, v); }
  });
  root.append(h('div', { class: 'tuner' }, note, freq, gauge, cents),
    h('div', { class: 'btn-row' }, startB),
    h('div', { class: 'form' }, h('label', { class: 'form-row' }, h('span', { class: 'form-label' }, 'Reference A4 (Hz)'), a4)),
    h('p', { class: 'hint' }, 'Listening happens on this device only. Nothing is recorded.'));
  return () => { stopTuner(); };
}

// ---------------- Pitch pipe ----------------
function buildPitch(root) {
  let octave = 4;
  let current = null; let currentBtn = null;
  const grid = h('div', { class: 'pitch-grid' });
  const stopCur = () => { current?.stop(); current = null; currentBtn?.classList.remove('on'); currentBtn = null; };
  const octLabel = h('span', { class: 'oct-label' });
  const paint = () => {
    clear(grid);
    octLabel.textContent = 'Octave ' + octave;
    NOTE_NAMES.forEach((n, i) => {
      const b = h('button', { type: 'button', class: 'pitch-key', 'aria-label': n + octave }, n);
      b.addEventListener('click', () => {
        if (currentBtn === b) { stopCur(); return; }
        stopCur();
        const midi = (octave + 1) * 12 + i;
        current = playTone(midiToFreq(midi, state.settings.a4), { type: 'pipe' });
        currentBtn = b; b.classList.add('on');
      });
      grid.append(b);
    });
  };
  paint();
  root.append(
    h('div', { class: 'btn-row center' },
      iconBtn('minus', 'Lower octave', () => { if (octave > 1) { octave--; stopCur(); paint(); } }, 'round'),
      octLabel,
      iconBtn('plus', 'Higher octave', () => { if (octave < 7) { octave++; stopCur(); paint(); } }, 'round')),
    grid,
    h('p', { class: 'hint' }, `Tap a note to sustain it, tap again to stop. Tuned to A4 = ${state.settings.a4} Hz (change in the Tuner tab).`));
  return stopCur;
}

// ---------------- Piano ----------------
function buildPiano(root) {
  let base = 48; // C3
  const kb = h('div', { class: 'piano' });
  const label = h('span', { class: 'oct-label' });
  const active = new Map();
  const paint = () => {
    clear(kb);
    label.textContent = `C${base / 12 - 1} – B${base / 12}`;
    const whites = [];
    for (let m = base; m < base + 24; m++) {
      const pc = m % 12;
      const black = [1, 3, 6, 8, 10].includes(pc);
      const key = h('div', { class: 'pkey ' + (black ? 'black' : 'white'), dataset: { midi: String(m) }, role: 'button', 'aria-label': NOTE_NAMES[pc] + (m / 12 - 1 | 0) });
      if (!black) { whites.push(key); kb.append(key); } else { key.style.left = `calc(${whites.length} * (100% / 14) - (100% / 14) * 0.3)`; kb.append(key); }
      if (pc === 0) key.append(h('span', { class: 'pkey-label' }, 'C' + (Math.floor(m / 12) - 1)));
    }
  };
  const down = (e) => {
    const key = e.target.closest('.pkey');
    if (!key) return;
    e.preventDefault();
    const m = Number(key.dataset.midi);
    audioCtx();
    const tone = playTone(midiToFreq(m, state.settings.a4), { type: 'piano', duration: 2.5, gain: 0.3 });
    active.set(e.pointerId, { tone, key });
    key.classList.add('down');
  };
  const up = (e) => {
    const a = active.get(e.pointerId);
    if (!a) return;
    active.delete(e.pointerId);
    a.key.classList.remove('down');
    a.tone.stop(0.25);
  };
  kb.addEventListener('pointerdown', down);
  kb.addEventListener('pointerup', up);
  kb.addEventListener('pointercancel', up);
  kb.addEventListener('pointerleave', up);
  paint();
  root.append(h('div', { class: 'btn-row center' },
    iconBtn('minus', 'Lower', () => { if (base > 24) { base -= 12; paint(); } }, 'round'), label,
    iconBtn('plus', 'Higher', () => { if (base < 84) { base += 12; paint(); } }, 'round')), kb,
    h('p', { class: 'hint' }, 'Multi-touch keyboard, two octaves.'));
  return () => { for (const a of active.values()) a.tone.stop(0.1); };
}

// ---------------- Audio tracks & recordings ----------------
function buildAudio(root, nav) {
  const score = viewer.score;
  if (!score) { root.append(h('p', { class: 'hint' }, 'Open a score to link audio tracks and recordings to it.')); return null; }
  const list = h('div', { class: 'list' });
  const playerBox = h('div', { class: 'player' });
  const recBox = h('div', { class: 'card' });

  const paintList = async () => {
    const tracks = await tracksFor(score.id);
    clear(list);
    if (!tracks.length) list.append(h('p', { class: 'hint' }, 'No audio yet. Add a reference recording, a backing track, or record yourself practicing.'));
    for (const t of tracks) {
      list.append(h('div', { class: 'list-row' + (player.track?.id === t.id ? ' selected' : '') },
        h('button', { type: 'button', class: 'list-main', onClick: () => { playTrack(t); paintList(); } },
          h('span', { class: 'row-title' }, t.name),
          h('span', { class: 'row-sub' }, (t.kind === 'recording' ? 'Recording · ' : 'Track · ') + new Date(t.created).toLocaleDateString())),
        iconBtn('more', 'Track options', async (e) => {
          menu(e.currentTarget, [
            { label: 'Rename', icon: 'edit', action: async () => { const n = await promptDialog('Track name', t.name); if (n) { t.name = n; await db.put('audio', t); paintList(); } } },
            { label: 'Share / Save', icon: 'share', action: () => shareOrDownload(t.blob, safeFilename(t.name) + extFor(t.type)) },
            { label: 'Delete', icon: 'trash', danger: true, action: async () => { if (await confirmDialog(`Delete “${t.name}”?`, { ok: 'Delete', danger: true })) { if (player.track?.id === t.id) unloadPlayer(); await db.delete('audio', t.id); paintList(); } } },
          ]);
        })));
    }
  };

  const time = h('span', { class: 'time' });
  const seek = h('input', { type: 'range', class: 'range wide', min: '0', max: '1', step: '0.001', value: '0', 'aria-label': 'Position' });
  const playB = iconBtn('play', 'Play/Pause', () => togglePlay(), 'round big');
  const rate = h('input', { type: 'range', class: 'range', min: '0.5', max: '1.5', step: '0.05', value: '1', 'aria-label': 'Speed' });
  const rateL = h('span', { class: 'mini' }, '1.00×');
  const loopB = btn('A–B loop: off', () => {
    const a = player.el; if (!a) return;
    if (player.loopA == null) { player.loopA = a.currentTime; }
    else if (player.loopB == null) { player.loopB = Math.max(player.loopA + 0.5, a.currentTime); a.currentTime = player.loopA; }
    else { player.loopA = player.loopB = null; }
    paintPlayer();
  }, { class: 'small' });
  let seeking = false;
  seek.addEventListener('input', () => { seeking = true; const a = player.el; if (a?.duration) time.textContent = fmtDuration(seek.value * a.duration) + ' / ' + fmtDuration(a.duration); });
  seek.addEventListener('change', () => { const a = player.el; if (a?.duration) a.currentTime = seek.value * a.duration; seeking = false; });
  rate.addEventListener('input', () => { if (player.el) player.el.playbackRate = Number(rate.value); rateL.textContent = Number(rate.value).toFixed(2) + '×'; });
  function paintPlayer() {
    const a = player.el;
    playerBox.classList.toggle('empty', !player.track);
    if (!a || !player.track) { time.textContent = 'Choose a track'; return; }
    if (!seeking && a.duration) seek.value = String(a.currentTime / a.duration);
    time.textContent = fmtDuration(a.currentTime) + ' / ' + fmtDuration(a.duration || 0);
    playB.querySelector('use').setAttribute('href', a.paused ? '#i-play' : '#i-pause');
    loopB.querySelector('span').textContent = player.loopA == null ? 'A–B loop: off' : player.loopB == null ? `A set (${fmtDuration(player.loopA)}) – tap for B` : `Looping ${fmtDuration(player.loopA)}–${fmtDuration(player.loopB)}`;
  }
  const off = onPlayer(paintPlayer);
  playerBox.append(h('div', { class: 'player-row' }, playB, h('div', { class: 'player-main' }, seek, time)),
    h('div', { class: 'player-row' }, h('label', { class: 'mini-label' }, 'Speed', rate, rateL), loopB));
  paintPlayer();

  const recLabel = h('span', { class: 'rec-time' }, '');
  let recTimer = null;
  const recB = btn(recorder.recording ? 'Stop recording' : 'Record', async () => {
    if (recorder.recording) {
      clearInterval(recTimer);
      const name = 'Recording ' + new Date().toLocaleString();
      await stopRecording(score.id, name);
      recB.querySelector('span').textContent = 'Record'; recB.classList.remove('recording'); recLabel.textContent = '';
      toast('Recording saved to this score');
      paintList();
      return;
    }
    try {
      await startRecording();
      recB.querySelector('span').textContent = 'Stop recording'; recB.classList.add('recording');
      recTimer = setInterval(() => { recLabel.textContent = '● ' + fmtDuration((Date.now() - recorder.started) / 1000); }, 500);
    } catch (e) { toast('Microphone unavailable: ' + (e.message || e.name)); }
  }, { class: 'big-btn' + (recorder.recording ? ' recording' : '') });
  recBox.append(h('h3', { class: 'section-title' }, 'Record'), h('div', { class: 'btn-row' }, recB, recLabel));

  root.append(playerBox,
    h('div', { class: 'section-head' }, h('h3', { class: 'section-title' }, `Audio for “${score.title}”`),
      btn('Add audio file', async () => {
        const files = await pickFiles('audio/*', true);
        for (const f of files) { try { await addTrack(score.id, f); } catch (e) { toast(e.message); } }
        paintList();
      }, { icon: 'plus', class: 'small' })),
    list, recBox);
  paintList();
  return () => { off(); clearInterval(recTimer); };
}

function extFor(type) {
  if (/mp4|m4a|aac/.test(type)) return '.m4a';
  if (/webm/.test(type)) return '.webm';
  if (/mpeg|mp3/.test(type)) return '.mp3';
  if (/wav/.test(type)) return '.wav';
  return '';
}

export { loadTrack };
