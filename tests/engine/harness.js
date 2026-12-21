// In-browser half of the engine tests: renders scenarios with
// OfflineAudioContext and measures them. Driven by tests/engine/run.mjs.
import { Piano, damperTau } from '../../web/js/playback/piano.js';
import { Player } from '../../web/js/playback/player.js';

const SR = 48000;
let M = null, MURL = null, shared = null;

// ------------------------------------------------------------------ helpers
async function setup(url) {
  MURL = new URL(url, location.href).href;
  M = await (await fetch(MURL)).json();
  shared = new Piano(new OfflineAudioContext(2, SR, SR), MURL);
  await shared.init();
  return { name: M.name, notes: M.notes.length, layers: M.layers.length, centers: M.layers.map((l) => l.velocity) };
}

async function ensure(notes) { await shared.prepare(notes); }

function mk(ctx, opts = {}) {
  const p = new Piano(ctx, MURL, opts);
  p._setManifest(M);
  p._ready = Promise.resolve();
  p._buffers = shared._buffers;
  p._release = shared._release;
  p._rho = shared._rho;
  return p;
}

// tap: 'bus' (voices only), 'out' (full chain), 'pre' (limiter input)
async function render(dur, fn, { tap = 'bus', opts = {}, after } = {}) {
  const ctx = new OfflineAudioContext(2, Math.ceil(dur * SR), SR);
  const p = mk(ctx, { releaseNoise: false, ...opts });
  if (tap === 'bus') p.bus.connect(ctx.destination);
  else if (tap === 'pre') { p._dry.connect(ctx.destination); p._reverb.output.connect(ctx.destination); } else p.output.connect(ctx.destination);
  const extra = await fn(ctx, p);
  const buf = await ctx.startRendering();
  const L = buf.getChannelData(0), R = buf.getChannelData(1);
  const mono = new Float32Array(L.length);
  for (let i = 0; i < L.length; i++) mono[i] = 0.5 * (L[i] + R[i]);
  if (after) after(p);
  return { L, R, mono, p, extra };
}

const sub = (a, b) => { const o = new Float32Array(a.length); for (let i = 0; i < a.length; i++) o[i] = a[i] - b[i]; return o; };
const db = (x) => 20 * Math.log10(Math.max(x, 1e-12));
function peak(x, a = 0, b = x.length) { let m = 0; for (let i = Math.max(0, a | 0); i < Math.min(x.length, b | 0); i++) { const v = Math.abs(x[i]); if (v > m) m = v; } return m; }
function rms(x, a = 0, b = x.length) { a = Math.max(0, a | 0); b = Math.min(x.length, b | 0); let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return Math.sqrt(s / Math.max(1, b - a)); }
function maxDiff(x, a, b) { let m = 0; for (let i = Math.max(1, a | 0); i < Math.min(x.length, b | 0); i++) { const v = Math.abs(x[i] - x[i - 1]); if (v > m) m = v; } return m; }

// Attack time: first sample above -30 dB of the note's early peak (sub-sample by interpolation).
function onsetOf(x, from, to, peakTo, relDb = -30) {
  const pk = peak(x, from, peakTo);
  const th = pk * Math.pow(10, relDb / 20);
  for (let i = Math.max(1, from); i < to; i++) {
    if (Math.abs(x[i]) >= th) { const a = Math.abs(x[i - 1]), b = Math.abs(x[i]); return i - 1 + (th - a) / Math.max(1e-12, b - a); }
  }
  return NaN;
}

// Fundamental: scan a windowed DFT magnitude around the expected frequency.
function fundamental(x, a, n, fExp) {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = x[a + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1)));
  const mag = (f) => { let re = 0, im = 0; const k = 2 * Math.PI * f / SR; for (let i = 0; i < n; i++) { re += w[i] * Math.cos(k * i); im -= w[i] * Math.sin(k * i); } return Math.hypot(re, im); };
  let best = fExp, bm = -1;
  const lo = fExp * Math.pow(2, -0.6 / 12), hi = fExp * Math.pow(2, 0.6 / 12), step = fExp * 0.0004;
  for (let f = lo; f <= hi; f += step) { const m = mag(f); if (m > bm) { bm = m; best = f; } }
  // golden-section refine
  let l = best - step, r = best + step;
  for (let k = 0; k < 40; k++) { const m1 = l + (r - l) * 0.382, m2 = l + (r - l) * 0.618; if (mag(m1) > mag(m2)) r = m2; else l = m1; }
  return (l + r) / 2;
}

function b64(f32) {
  const u8 = new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength);
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
function interleave(L, R) { const o = new Float32Array(L.length * 2); for (let i = 0; i < L.length; i++) { o[2 * i] = L[i]; o[2 * i + 1] = R[i]; } return o; }

// ------------------------------------------------------------------ 1 timing
async function timing() {
  const pitches = [60, 61, 62, 46, 76, 88, 33, 100, 69, 75, 52, 84, 40, 95, 23, 106];
  const vels = [70, 40, 100, 55, 90, 64, 110, 80, 30, 120, 76, 50, 95, 60, 85, 66];
  const seq = [];
  let t = 0.25;
  pitches.forEach((midi, i) => {
    seq.push({ t: t + i * 0.0000137, midi, v: vels[i], d: 0.12 + (i % 4) * 0.1 });
    t += 0.17 + (i % 3) * 0.06;
  });
  await ensure(seq);
  const dur = t + 1.0;
  const play = (skip) => (ctx, p) => { seq.forEach((n, i) => { if (i === skip) return; const id = p.noteOn(n.midi, n.v, n.t); p.noteOff(id, n.t + n.d); }); };
  const res = [];
  for (const tap of ['bus', 'out']) {
    const full = (await render(dur, play(-1), { tap })).mono;
    for (let i = 0; i < seq.length; i++) {
      const iso = sub(full, (await render(dur, play(i), { tap })).mono);
      const n = seq[i];
      const e = n.t * SR;
      const on = onsetOf(iso, Math.round(e - 0.03 * SR), Math.round(e + 0.04 * SR), Math.round(e + 0.12 * SR));
      // Ideal reference: the same layers at the same gains and playback rate,
      // each placed with its manifest onset exactly at t = 0 (index `pre`).
      // The same detector on it gives the detector's own bias for this sound.
      const map = shared._map[n.midi];
      const parts = shared._layersFor(map.s, n.v);
      const pre = Math.round(0.03 * SR), len = Math.round(0.16 * SR);
      const ref = new Float32Array(len);
      for (const part of parts) {
        const raw = shared._buffers.get(`${map.s}:${part.layer}`);
        const r0 = raw.getChannelData(0), r1 = raw.getChannelData(raw.numberOfChannels > 1 ? 1 : 0);
        const ons = (M.onsets[map.s][part.layer] + (part.shift || 0)) * SR;
        for (let k = 0; k < len; k++) {
          const pos = ons + (k - pre) * map.rate, i0 = Math.floor(pos), fr = pos - i0;
          if (i0 < 0 || i0 + 1 >= r0.length) continue;
          ref[k] += part.gain * 0.5 * ((r0[i0] + r1[i0]) * (1 - fr) + (r0[i0 + 1] + r1[i0 + 1]) * fr);
        }
      }
      const refOn = onsetOf(ref, 1, Math.round(pre + 0.04 * SR), Math.round(pre + 0.12 * SR));
      const bias = refOn - pre;
      res.push({ tap, midi: n.midi, v: n.v, rate: +map.rate.toFixed(4), expected: n.t, errMs: (on - e - bias) / SR * 1000, rawBiasMs: bias / SR * 1000 });
    }
  }
  return { results: res };
}

// ------------------------------------------------------------------ 2 pitch
async function pitch() {
  const cases = [69, 61, 62, 75, 76, 46, 45, 60, 63, 88, 33];
  await ensure(cases.map((midi) => ({ midi, v: 80 })));
  const out = [];
  for (const midi of cases) {
    const { mono } = await render(1.8, (ctx, p) => { const id = p.noteOn(midi, 80, 0.05); p.noteOff(id, 1.7); });
    const fExp = 440 * Math.pow(2, (midi - 69) / 12);
    const n = Math.round(Math.max(1.0, 12 / fExp) * SR * (midi < 40 ? 1.5 : 1));
    const f = fundamental(mono, Math.round(0.15 * SR), Math.min(n, mono.length - Math.round(0.15 * SR)), fExp);
    const map = shared._map[midi];
    out.push({ midi, sample: map.s, rate: map.rate, f, fExp, errPct: (f / fExp - 1) * 100, cents: 1200 * Math.log2(f / fExp) });
  }
  // shifted vs its own unshifted source: the ratio must be exactly 2^(±1/12)
  const byMidi = Object.fromEntries(out.map((o) => [o.midi, o]));
  const ratios = [];
  for (const o of out) {
    if (o.rate !== 1 && byMidi[o.sample]) ratios.push({ midi: o.midi, sample: o.sample, ratio: o.f / byMidi[o.sample].f, expected: o.rate, errCents: 1200 * Math.log2((o.f / byMidi[o.sample].f) / o.rate) });
  }
  return { results: out, ratios };
}

// ------------------------------------------------------------------ 3 velocity
async function velocity() {
  const pitches = [36, 48, 60, 61, 72, 84];
  const vels = [];
  for (let v = 4; v <= 124; v += 4) vels.push(v);
  vels.push(127);
  await ensure(pitches.flatMap((midi) => vels.map((v) => ({ midi, v }))));
  const out = [];
  for (const midi of pitches) {
    const row = [];
    for (const v of vels) {
      const { L, R } = await render(0.5, (ctx, p) => { p.noteOn(midi, v, 0.02); });
      const pk = Math.max(peak(L, 0, 0.4 * SR), peak(R, 0, 0.4 * SR));
      const pw = Math.hypot(rms(L, 0.02 * SR, 0.32 * SR), rms(R, 0.02 * SR, 0.32 * SR)) / Math.SQRT2;
      row.push({ v, peakDb: db(pk), rmsDb: db(pw) });
    }
    let maxStep = 0, minStep = Infinity, maxStepR = 0, minStepR = Infinity, at = null;
    for (let i = 1; i < row.length; i++) {
      const d = row[i].peakDb - row[i - 1].peakDb, dr = row[i].rmsDb - row[i - 1].rmsDb;
      if (row[i].v - row[i - 1].v !== 4) continue;
      if (d > maxStep) { maxStep = d; at = row[i].v; }
      minStep = Math.min(minStep, d); maxStepR = Math.max(maxStepR, dr); minStepR = Math.min(minStepR, dr);
    }
    out.push({ midi, range: row[row.length - 1].peakDb - row[0].peakDb, maxStep, at, minStep, maxStepR, minStepR, row });
  }
  return { results: out };
}

// ------------------------------------------------------------------ 4 clicks
function clickRatio(x, tEv, preMs = 25) {
  const i = Math.round(tEv * SR);
  const pre = maxDiff(x, i - preMs / 1000 * SR, i);
  const post = maxDiff(x, i, x.length);
  return { pre, post, ratio: post / pre, levelDb: db(rms(x, i - 0.02 * SR, i)) };
}

async function clicks() {
  const R = [];
  // a) damper on key release, pedal up, across the keyboard (incl. undamped treble)
  for (const midi of [24, 33, 45, 60, 72, 84, 88, 96, 105]) {
    await ensure([{ midi, v: 90 }]);
    const { mono } = await render(2.5, (ctx, p) => { const id = p.noteOn(midi, 90, 0.05); p.noteOff(id, 0.5); });
    R.push({ case: `noteOff ${midi}`, ...clickRatio(mono, 0.5) });
  }
  // b) re-strike: old voice isolated = full − (second strike alone)
  await ensure([{ midi: 60, v: 100 }, { midi: 60, v: 70 }, { midi: 40, v: 100 }, { midi: 40, v: 70 }]);
  for (const midi of [60, 40]) {
    for (const mode of ['pedal-up', 'pedal-down', 'overlap']) {
      const second = (ctx, p) => { if (mode === 'pedal-down') p.pedal(true, 0.0); const id = p.noteOn(midi, 70, 0.6); p.noteOff(id, 1.2); };
      const both = (ctx, p) => {
        if (mode === 'pedal-down') p.pedal(true, 0.0);
        const a = p.noteOn(midi, 100, 0.05);
        if (mode === 'pedal-up') p.noteOff(a, 0.55);
        if (mode === 'pedal-down') p.noteOff(a, 0.3);
        const b = p.noteOn(midi, 70, 0.6); p.noteOff(b, 1.2);
        if (mode === 'overlap') p.noteOff(a, 0.9);
      };
      const iso = sub((await render(2.0, both)).mono, (await render(2.0, second)).mono);
      R.push({ case: `restrike ${midi} ${mode}`, ...clickRatio(iso, 0.6, 20) });
    }
  }
  // c) pedal up over a held chord
  const chord = [36, 48, 55, 60, 64, 67, 72];
  await ensure(chord.map((midi) => ({ midi, v: 95 })));
  {
    const { mono } = await render(3.0, (ctx, p) => { p.pedal(true, 0); const ids = chord.map((m) => p.noteOn(m, 95, 0.05)); ids.forEach((id) => p.noteOff(id, 0.3)); p.pedal(false, 1.2); });
    R.push({ case: 'pedal up chord', ...clickRatio(mono, 1.2) });
  }
  // d) voice stealing (cap 14 sources): old voices isolated = full − new notes alone
  const old = [48, 52, 55, 60, 64, 67], neu = [72, 76, 79, 84, 86];
  await ensure([...old, ...neu].map((midi) => ({ midi, v: 81 })));
  {
    let stolen = 0;
    const newOnly = (ctx, p) => { p.pedal(true, 0); neu.forEach((m) => p.noteOn(m, 81, 1.0)); };
    const full = (ctx, p) => { p.pedal(true, 0); old.forEach((m) => p.noteOn(m, 81, 0.05)); neu.forEach((m) => p.noteOn(m, 81, 1.0)); stolen = [...p._voices.values()].filter((v) => v.state === 'cut').length; };
    const a = (await render(2.5, full, { opts: { maxVoices: 14 } })).mono;
    const b = (await render(2.5, newOnly, { opts: { maxVoices: 14 } })).mono;
    R.push({ case: `voice steal (${stolen} stolen)`, stolen, ...clickRatio(sub(a, b), 1.0) });
  }
  // e) allNotesOff(fast) — pause/seek
  {
    const { mono } = await render(2.0, (ctx, p) => { p.pedal(true, 0); chord.forEach((m) => p.noteOn(m, 95, 0.05)); p.allNotesOff(0.8, true); });
    const i = 0.8 * SR;
    R.push({ case: 'allNotesOff fast', ...clickRatio(mono, 0.8), after40msDb: db(rms(mono, i + 0.04 * SR, i + 0.06 * SR)) - db(rms(mono, i - 0.02 * SR, i)) });
  }
  // f) release noise itself (enabled) must start smoothly: ratio of its first 5 ms
  {
    await ensure([{ midi: 60, v: 100 }]);
    const a = (await render(1.5, (ctx, p) => { const id = p.noteOn(60, 100, 0.05); p.noteOff(id, 0.5); }, { opts: { releaseNoise: true } })).mono;
    const b = (await render(1.5, (ctx, p) => { const id = p.noteOn(60, 100, 0.05); p.noteOff(id, 0.5); }, { opts: { releaseNoise: false } })).mono;
    const noise = sub(a, b);
    const i = 0.5 * SR;
    R.push({ case: 'release noise onset', firstSampleJump: maxDiff(noise, i - 10, i + 3), peakOfNoise: peak(noise), noiseVsNoteDb: db(peak(noise)) - db(peak(b, 0.05 * SR, 0.5 * SR)) });
  }
  return { results: R };
}

// ------------------------------------------------------------------ 5 pedal
async function pedal() {
  const out = [];
  for (const midi of [40, 60, 79]) {
    await ensure([{ midi, v: 80 }]);
    const ped = (await render(3.5, (ctx, p) => { p.pedal(true, 0); const id = p.noteOn(midi, 80, 0.05); p.noteOff(id, 0.3); p.pedal(false, 1.5); })).mono;
    const held = (await render(3.5, (ctx, p) => { const id = p.noteOn(midi, 80, 0.05); p.noteOff(id, 1.5); })).mono;
    const dry = (await render(3.5, (ctx, p) => { const id = p.noteOn(midi, 80, 0.05); p.noteOff(id, 0.3); })).mono;
    const w = (a, b, x) => db(rms(x, a * SR, b * SR));
    out.push({
      midi,
      sustainedVsHeldDb: w(0.6, 1.4, ped) - w(0.6, 1.4, held),        // ≈ 0: pedal sustains like a held key
      unpedalledDropDb: w(0.6, 1.4, dry) - w(0.6, 1.4, held),          // ≪ 0: damper without pedal
      afterPedalUpDb: w(1.5 + 8 * damperTau(midi), 1.6 + 8 * damperTau(midi), ped) - w(1.3, 1.5, ped), // ≪ 0
      tau: damperTau(midi),
    });
  }
  return { results: out };
}

// ------------------------------------------------------------------ 6 loudness / limiter
function passage(kind) {
  const notes = [], pedals = [];
  if (kind === 'ff') {
    const chords = [[24, 36, 43, 48, 52, 55, 60, 64, 67, 72, 76, 84], [29, 41, 48, 53, 57, 60, 65, 69, 72, 77, 81, 89], [31, 43, 50, 55, 59, 62, 67, 71, 74, 79, 83, 91], [24, 36, 43, 48, 52, 55, 60, 64, 67, 72, 76, 84, 88, 96]];
    for (let k = 0; k < 8; k++) {
      const t = 0.1 + k * 0.5;
      if (k % 2 === 0) { pedals.push({ t: t + 0.03, down: false }, { t: t + 0.08, down: true }); }
      for (const m of chords[k % 4]) notes.push({ t, midi: m, v: 127, d: 0.45 });
    }
  } else {
    // mf chorale-like texture: 4 voices + bass octave, v≈64
    const prog = [[48, 60, 64, 67, 72], [45, 57, 64, 69, 72], [41, 53, 65, 69, 72], [43, 55, 62, 67, 71], [48, 60, 64, 67, 72], [53, 57, 65, 69, 74], [55, 59, 62, 67, 74], [48, 55, 64, 67, 72]];
    prog.forEach((ch, k) => {
      const t = 0.1 + k * 0.7;
      pedals.push({ t: t + 0.03, down: false }, { t: t + 0.1, down: true });
      ch.forEach((m, j) => notes.push({ t, midi: m, v: j === ch.length - 1 ? 72 : 62, d: 0.68 }));
      notes.push({ t: t + 0.35, midi: ch[ch.length - 1] + 2, v: 68, d: 0.33 });
    });
  }
  pedals.sort((a, b) => a.t - b.t);
  return { notes, pedals };
}

function schedule(p, { notes, pedals }) {
  const ev = [];
  notes.forEach((n) => { ev.push({ t: n.t, k: 3, n }); ev.push({ t: n.t + n.d, k: 0, n }); });
  pedals.forEach((q) => ev.push({ t: q.t, k: q.down ? 2 : 1, q }));
  ev.sort((a, b) => a.t - b.t || a.k - b.k);
  for (const e of ev) {
    if (e.k === 3) e.n.id = p.noteOn(e.n.midi, e.n.v, e.t);
    else if (e.k === 0) p.noteOff(e.n.id, e.t);
    else p.pedal(e.q.down, e.t);
  }
}

async function loudness() {
  const out = {};
  for (const kind of ['ff', 'mf']) {
    const ps = passage(kind);
    await ensure(ps.notes);
    const dur = kind === 'ff' ? 6 : 7.5;
    const o = await render(dur, (ctx, p) => schedule(p, ps), { tap: 'out', opts: { releaseNoise: true } });
    const pre = await render(dur, (ctx, p) => schedule(p, ps), { tap: 'pre', opts: { releaseNoise: true } });
    const outPk = Math.max(peak(o.L), peak(o.R));
    const prePk = Math.max(peak(pre.L), peak(pre.R));
    // Gain reduction per 10 ms block (output vs limiter input, minus the
    // compressor's constant make-up gain measured in the quietest loud-enough block)
    const blk = 480, lag = Math.round(0.006 * SR);
    const grs = [];
    for (let i = 0; i + blk + lag < o.mono.length; i += blk) {
      const a = rms(pre.mono, i, i + blk), b = rms(o.mono, i + lag, i + lag + blk);
      if (a > 1e-3) grs.push(db(b) - db(a));
    }
    grs.sort((x, y) => y - x);
    const makeup = grs[0];
    const gr = grs.map((g) => makeup - g);
    const over1 = gr.filter((g) => g > 1).length / gr.length;
    out[kind] = { outPeakDb: db(outPk), outPeak: outPk, prePeakDb: db(prePk), makeupDb: makeup, maxGainReductionDb: Math.max(...gr), blocksOver1dB: over1, outRmsDb: db(rms(o.mono)) };
    if (kind === 'mf') out.mfWav = b64(interleave(o.L, o.R));
  }
  return out;
}

// ------------------------------------------------------------------ 7 player
async function player() {
  const notes = [];
  for (let i = 0; i < 32; i++) notes.push({ t: 0.25 * i, d: 0.2, midi: 60 + (i % 24), v: 0.55, part: 0, staff: 0, voice: 0, measure: Math.floor(i / 4) });
  const perf = { notes, pedal: [{ t: 2.0, down: true }, { t: 3.0, down: false }], measures: Array.from({ length: 8 }, (_, k) => ({ t: k, number: k + 1, index: k, page: 0, system: 0 })), duration: 8, tempos: [{ t: 0, bpm: 240 }] };
  const dur = 16;
  const ctx = new OfflineAudioContext(2, dur * SR, SR);
  const p = mk(ctx, { releaseNoise: false });
  p.bus.connect(ctx.destination);
  const pl = new Player(ctx, p);
  pl.lookahead = 0.2;
  pl.load(perf);
  const calls = [];
  const on = p.noteOn.bind(p), off = p.noteOff.bind(p), ped = p.pedal.bind(p), all = p.allNotesOff.bind(p);
  p.noteOn = (m, v, w) => { calls.push({ k: 'on', m, v, w, at: ctx.currentTime }); return on(m, v, w); };
  p.noteOff = (id, w) => { calls.push({ k: 'off', id, w, at: ctx.currentTime }); return off(id, w); };
  p.pedal = (d, w) => { calls.push({ k: 'pedal', d, w, at: ctx.currentTime }); return ped(d, w); };
  p.allNotesOff = (w, f) => { calls.push({ k: 'all', w, f, at: ctx.currentTime }); return all(w, f); };
  await pl.play(0);
  const log = [];
  const actions = [
    [1.4, () => { log.push({ a: 'tempo0.5', at: ctx.currentTime, horizon: pl._schedPerf, pos: pl.position }); pl.tempo = 0.5; log[log.length - 1].seg = { ...pl._segs[pl._segs.length - 1] }; }],
    [4.0, () => { log.push({ a: 'tempo2', at: ctx.currentTime, horizon: pl._schedPerf, pos: pl.position }); pl.tempo = 2; log[log.length - 1].seg = { ...pl._segs[pl._segs.length - 1] }; }],
    [5.0, () => { log.push({ a: 'pause', at: ctx.currentTime, pos: pl.position }); pl.pause(); }],
    [5.5, async () => { log.push({ a: 'play', at: ctx.currentTime, pos: pl.position }); await pl.play(); }],
    [6.0, () => { log.push({ a: 'seek1', at: ctx.currentTime, pos: pl.position }); pl.seek(1.0); }],
  ];
  const q = 1280 / SR;
  const positions = [];
  let ai = 0;
  for (let k = 1; k * q < dur - 0.05; k++) {
    const T = k * q;
    ctx.suspend(T).then(async () => {
      while (ai < actions.length && actions[ai][0] <= ctx.currentTime + 1e-9) { await actions[ai][1](); ai++; }
      positions.push({ c: ctx.currentTime, pos: pl.position, playing: pl.playing });
      pl._tick();
      ctx.resume();
    });
  }
  const buf = await ctx.startRendering();
  const mono = buf.getChannelData(0);
  const voicesLeft = [...p._voices.values()].filter((v) => v.end > dur).length;
  const levelDb = (a, b) => db(rms(mono, a * SR, b * SR));
  return {
    calls, log, positions,
    segs: pl._segs,
    voicesLeft,
    pausedLevelDb: levelDb(5.06, 5.45),
    beforePauseDb: levelDb(4.8, 5.0),
    tailDb: levelDb(dur - 1.0, dur),
    finalPos: pl.position,
  };
}

// ------------------------------------------------------------------ 8 realtime smoke (run from a click)
async function realtime() {
  const ctx = new AudioContext({ sampleRate: SR, latencyHint: 'interactive' });
  const p = mk(ctx, {});
  p.output.connect(ctx.destination);
  const pl = new Player(ctx, p);
  const notes = [];
  for (let i = 0; i < 40; i++) notes.push({ t: 0.125 * i, d: 0.1, midi: 60 + (i % 12), v: 70 });
  pl.load({ notes, pedal: [], measures: [{ t: 0, index: 0 }, { t: 2, index: 1 }, { t: 4, index: 2 }], duration: 5 });
  let frames = 0, lastPos = -1, backwards = 0, ended = false;
  pl.onposition = ({ t }) => { frames++; if (t < lastPos - 1e-6) backwards++; lastPos = t; };
  pl.onend = () => { ended = true; };
  const started = pl.play(0);
  const ok = await started;
  const t0 = performance.now();
  await new Promise((r) => setTimeout(r, 1000));
  const pos1 = pl.position, el1 = (performance.now() - t0) / 1000;
  pl.tempo = 2;
  await new Promise((r) => setTimeout(r, 1000));
  const pos2 = pl.position;
  pl.pause();
  const pausedAt = pl.position;
  await new Promise((r) => setTimeout(r, 300));
  const voices = p.activeVoices;
  const pausedStill = pl.position === pausedAt;
  await pl.play();
  await new Promise((r) => setTimeout(r, 2500));
  const res = { ok, state: ctx.state, frames, backwards, pos1, el1, pos2, pausedAt, pausedStill, voicesAfterPause: voices, ended, finalPos: pl.position };
  await ctx.close();
  return res;
}

// ------------------------------------------------------------------ chorale for the reviewer
function chorale() {
  const beat = 60 / 72;
  // SATB, G major. [soprano, alto, tenor, bass], beats
  const ch = [
    [[71, 67, 62, 43], 1], [[69, 66, 62, 42], 1], [[67, 64, 59, 40], 1], [[67, 64, 60, 36], 1],
    [[69, 66, 62, 38], 1], [[71, 67, 62, 35], 1], [[72, 64, 57, 33], 1], [[69, 66, 62, 38], 1],
    [[71, 67, 62, 43], 1], [[72, 67, 64, 48], 1], [[74, 66, 62, 47], 1], [[76, 67, 64, 48], 1],
    [[74, 67, 59, 50], 1], [[72, 66, 60, 50], 1], [[71, 67, 62, 43], 4],
  ];
  const dyn = [56, 60, 64, 62, 66, 70, 72, 62, 64, 70, 76, 84, 78, 68, 58];
  const notes = [], pedal = [];
  let t = 0.3;
  ch.forEach(([v, b], k) => {
    const d = b * beat;
    pedal.push({ t: t + 0.03, down: false }, { t: t + 0.13, down: true });
    v.forEach((m, j) => notes.push({ t, d: d * 0.97, midi: m, v: dyn[k] + (j === 0 ? 10 : j === 3 ? 2 : -8) }));
    t += d;
  });
  pedal.push({ t: t - 0.2, down: false });
  return { notes, pedal, measures: [{ t: 0.3, index: 0 }], duration: t };
}

async function excerpt(kind) {
  const perf = kind === 'chorale' ? chorale() : (() => {
    // dynamics sweep: repeated C4/E4/G4 broken chord from ppp to fff and back
    const notes = []; let t = 0.2;
    for (let i = 0; i < 64; i++) { const v = Math.round(6 + 118 * Math.sin(Math.PI * i / 63)); notes.push({ t, d: 0.2, midi: [48, 55, 60, 64, 67, 72][i % 6], v }); t += 0.16; }
    return { notes, pedal: [], measures: [{ t: 0, index: 0 }], duration: t };
  })();
  await ensure(perf.notes.map((n) => ({ midi: n.midi, v: n.v })));
  const dur = perf.duration + 3;
  const ctx = new OfflineAudioContext(2, Math.ceil(dur * SR), SR);
  const p = mk(ctx, { releaseNoise: true });
  p.output.connect(ctx.destination);
  const pl = new Player(ctx, p);
  pl.load(perf);
  await pl.play(0);
  const buf = await ctx.startRendering();
  const L = buf.getChannelData(0), R = buf.getChannelData(1);
  return { wav: b64(interleave(L, R)), peakDb: db(Math.max(peak(L), peak(R))), rmsDb: db(rms(L)), seconds: dur };
}

async function memory() {
  let bytes = 0, n = 0, secs = 0;
  for (const b of shared._buffers.values()) { bytes += b.length * b.numberOfChannels * 4; n++; secs += b.duration; }
  for (const b of shared._release.values()) { bytes += b.length * b.numberOfChannels * 4; n++; }
  return { buffers: n, MB: bytes / 1048576, avgSeconds: secs / Math.max(1, shared._buffers.size) };
}

window.T = { setup, timing, pitch, velocity, clicks, pedal, loudness, player, realtime, excerpt, memory };
document.getElementById('go').addEventListener('click', () => { window.__rt = null; realtime().then((r) => { window.__rt = r; }, (e) => { window.__rt = { error: String(e && e.stack || e) }; }); });
window.__ready = true;
