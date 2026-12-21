// Sampled grand piano for score playback.
//
// Signal chain
//   per layer: AudioBufferSource → layer gain (crossfade × residual level)
//   per note:  → envelope gain (attack pre-roll, damper / re-strike / steal fades)
//   → bus (manifest globalGainDb + headroom) → low-shelf → high-shelf ─┬→ dry ─┐
//                                                                     └→ reverb send → convolver ─┤
//   → DynamicsCompressor (transparent safety limiter) → soft clip guard → master (volume) = output
//
// Velocity is rendered with two adjacent multisample layers crossfaded with an
// equal-power law, and a small residual gain that makes the overall level a
// smooth, monotonic interpolation of the recorded layer levels (taken from the
// manifest's per-file peaks), so loudness never double-counts and never jumps
// at a layer boundary.

import { createReverb } from './reverb.js';

const dbToGain = (db) => Math.pow(10, db / 20);
const gainToDb = (g) => 20 * Math.log10(Math.max(g, 1e-9));
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

export const PIANO_DEFAULTS = {
  maxVoices: 96,          // sources (a crossfaded note uses 2)
  maxReleaseVoices: 16,   // concurrent release (damper) noises
  headroomDb: -4,         // extra bus attenuation so chords don't slam the limiter
  reverbWetDb: -14,
  reverbRt60: 2.0,
  reverbPreDelay: 0.02,
  topDampedKey: 88,       // E6 — strings above have no dampers on a grand
  restrikeTau: 0.02,      // re-striking a sounding key: ~60 ms fade of the old voice
  stealTau: 0.012,        // voice stealing fade
  fastTau: 0.007,         // allNotesOff(fast): ~30 ms
  minNoteSeconds: 0.04,   // a key is never damped sooner than this after the hammer
  preRoll: 0.001,         // start each sample this much before its measured onset
  layerCorrelation: 0.5,  // assumed correlation of adjacent layers when crossfading
  concurrency: 6,
  releaseNoise: true,     // play the damper/key release samples
  // Longest stretch of each sample kept in memory after decoding (s); the tail
  // past this is faded out (A0 10 s … C4 6.6 s … C8 4 s). Bass rings longest.
  maxSeconds: (midi) => 10 * Math.pow(4 / 10, clamp((midi - 21) / 87, 0, 1)),
  dynamicRangeDb: 30,     // velocity 1 vs 127
  velocityCurve: 1.4,     // shape of the dynamics curve (see dynamics())
};

// Damper time constant (s) for setTargetAtTime: bass dampers are slow, treble fast.
export function damperTau(midi) {
  const x = clamp((midi - 21) / 87, 0, 1);
  return 0.35 * Math.pow(0.08 / 0.35, x);
}
// Rough natural amplitude decay time constant (s) of a struck string, only used
// to rank voices for stealing.
function naturalTau(midi) {
  const x = clamp((midi - 21) / 87, 0, 1);
  return 6 * Math.pow(0.5 / 6, x);
}

// Soft-clip curve: identity below 0.8, smoothly saturating to < 1 above.
function softClipCurve(n = 8193) {
  const c = new Float32Array(n);
  const knee = 0.8, room = 0.195;
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    const ax = Math.abs(x);
    const y = ax <= knee ? ax : knee + room * Math.tanh((ax - knee) / room);
    c[i] = Math.sign(x) * y;
  }
  return c;
}

function decode(ctx, ab) {
  return new Promise((resolve, reject) => {
    let done = false;
    const ok = (b) => { if (!done) { done = true; resolve(b); } };
    const bad = (e) => { if (!done) { done = true; reject(e || new Error('decode failed')); } };
    try {
      const p = ctx.decodeAudioData(ab, ok, bad);
      if (p && typeof p.then === 'function') p.then(ok, bad);
    } catch (e) { bad(e); }
  });
}

function newBuffer(ctx, channels, length, sampleRate) {
  try { return new AudioBuffer({ numberOfChannels: channels, length, sampleRate }); } catch { return ctx.createBuffer(channels, length, sampleRate); }
}

export class Piano {
  constructor(ctx, manifestUrl, options = {}) {
    this.ctx = ctx;
    this.opts = { ...PIANO_DEFAULTS, ...options };
    const base = (typeof location !== 'undefined' && location.href) || undefined;
    this.manifestUrl = new URL(manifestUrl, base).href;
    this.manifest = null;
    this._ready = null;

    this._buffers = new Map();   // `${sampleNote}:${layer}` → AudioBuffer
    this._release = new Map();   // midi → AudioBuffer
    this._loading = new Map();   // url → Promise<AudioBuffer|null>
    this._rho = new Map();       // `${s}:${a}:${b}` → layer energies / cross term
    this._voices = new Map();    // id → voice
    this._relVoices = [];
    this._nextId = 1;
    this._pedal = false;
    this._volume = 1;

    // ---- output chain ----
    this.bus = ctx.createGain();
    this.bus.gain.value = dbToGain(this.opts.headroomDb);
    const low = ctx.createBiquadFilter();
    low.type = 'lowshelf'; low.frequency.value = 160; low.gain.value = 0.8;
    const high = ctx.createBiquadFilter();
    high.type = 'highshelf'; high.frequency.value = 9000; high.gain.value = -0.8;
    this._dry = ctx.createGain();
    this._send = ctx.createGain();
    this._send.gain.value = 1;
    this._reverb = createReverb(ctx, { rt60: this.opts.reverbRt60, preDelay: this.opts.reverbPreDelay });
    this._reverb.output.gain.value = dbToGain(this.opts.reverbWetDb);
    const lim = ctx.createDynamicsCompressor();
    lim.threshold.value = -4;
    lim.knee.value = 2;
    lim.ratio.value = 20;
    lim.attack.value = 0.002;
    lim.release.value = 0.12;
    this._limiter = lim;
    this._clip = ctx.createWaveShaper();
    this._clip.curve = softClipCurve();
    this._clip.oversample = 'none';
    this._master = ctx.createGain();
    this._master.gain.value = 1;

    this.bus.connect(low); low.connect(high);
    high.connect(this._dry); this._dry.connect(lim);
    high.connect(this._send); this._send.connect(this._reverb.input); this._reverb.output.connect(lim);
    lim.connect(this._clip); this._clip.connect(this._master);
    this._eq = { low, high };
  }

  get output() { return this._master; }

  set volume(v) {
    this._volume = clamp(Number(v) || 0, 0, 1);
    const g = this._volume * this._volume; // perceptual taper
    const p = this._master.gain;
    const t = this.ctx.currentTime;
    p.cancelScheduledValues(t);
    p.setTargetAtTime(g, t, 0.015);
  }
  get volume() { return this._volume; }

  get pedalDown() { return this._pedal; }
  get activeVoices() { let n = 0; for (const v of this._voices.values()) if (v.end > this.ctx.currentTime) n += v.sources.length; return n; }

  // ------------------------------------------------------------------ manifest
  init() {
    if (!this._ready) {
      this._ready = (async () => {
        const res = await fetch(this.manifestUrl);
        if (!res.ok) throw new Error(`piano manifest: HTTP ${res.status}`);
        this._setManifest(await res.json());
      })();
      this._ready.catch(() => { this._ready = null; });
    }
    return this._ready;
  }

  _setManifest(m) {
    this.manifest = m;
    const notes = [...m.notes].map(Number).sort((a, b) => a - b);
    this._notes = notes;
    this._layers = m.layers.map((l) => ({ ...l }));
    this._centers = this._layers.map((l) => l.velocity ?? (l.velLo + l.velHi) / 2);
    this._onsets = m.onsets || {};
    this.bus.gain.value = dbToGain((m.globalGainDb ?? 0) + this.opts.headroomDb);

    // Pitch map: nearest sampled note, ties to the lower sample.
    this._map = [];
    for (let midi = 0; midi < 128; midi++) {
      let best = notes[0];
      for (const s of notes) {
        const d = Math.abs(midi - s), bd = Math.abs(midi - best);
        if (d < bd) best = s;
      }
      this._map[midi] = { s: best, rate: Math.pow(2, (midi - best) / 12) };
    }

    // Level table per sample note: the recorded peak of each layer (dB), and a
    // reference level for the note — the loudest layer, smoothed over the
    // neighbouring sampled pitches so one odd recording can't skew a note.
    const nL = this._layers.length;
    const P = new Map();
    for (const s of notes) {
      const pk = m.peaks?.[s];
      const row = [];
      for (let i = 0; i < nL; i++) {
        let v = pk && pk[i] > 0 ? gainToDb(pk[i]) : null;
        if (v == null) v = this.dynamics(this._centers[i]) - 3; // no peaks: assume layers follow the curve
        row.push(v);
      }
      P.set(s, row);
    }
    this._levels = new Map();
    notes.forEach((s, k) => {
      const near = [notes[k - 1], s, notes[k + 1]].filter((x) => x != null).map((x) => P.get(x)[nL - 1]).sort((x, y) => x - y);
      const ref = near.length === 3 ? near[1] : (near[0] + near[near.length - 1]) / 2;
      this._levels.set(s, { P: P.get(s), ref });
    });
  }

  /**
   * Loudness of MIDI velocity v relative to the loudest layer (dB, ≤ 0): the
   * piano's dynamic range curve. Steepest at the soft end but never more than
   * ~0.33 dB per velocity step, so dynamics change smoothly.
   */
  dynamics(v) {
    const x = clamp(v / 127, 0, 1);
    return -this.opts.dynamicRangeDb * Math.pow(1 - x, this.opts.velocityCurve);
  }

  // Which layers (and gains) play sample note s at MIDI velocity vel.
  // The two layers bracketing vel are crossfaded with an equal-power law (they
  // supply the timbre); a residual gain then puts the mix exactly on the
  // dynamics curve, so loudness never double-counts and never jumps at a
  // layer boundary (and an unusually quiet or loud recording is evened out).
  _layersFor(s, vel) {
    const c = this._centers, n = c.length;
    const { P, ref } = this._levels.get(s);
    const target = ref + this.dynamics(vel);
    let a, b, f;
    if (vel <= c[0]) { a = b = 0; f = 0; } else if (vel >= c[n - 1]) { a = b = n - 1; f = 0; } else {
      a = 0;
      while (a < n - 2 && vel > c[a + 1]) a++;
      b = a + 1;
      f = (vel - c[a]) / (c[b] - c[a]);
    }
    if (a === b || f < 0.01 || f > 0.99) {
      const i = a === b ? a : (f < 0.5 ? a : b);
      return [{ layer: i, gain: dbToGain(target - P[i]), level: target, shift: 0 }];
    }
    const gA = Math.cos(f * Math.PI / 2), gB = Math.sin(f * Math.PI / 2);
    const t = dbToGain(target);
    // Each layer alone would be scaled by k to sit on the curve.
    const kA = t / dbToGain(P[a]), kB = t / dbToGain(P[b]);
    const e = this._energies(s, a, b);
    let r, sign = 1, half = 0;
    if (e) {
      sign = e.sign; half = e.lag / 2;
      // Exact: the mix's energy (with the measured cross term) is made the
      // geometric interpolation of the two single-layer energies, so loudness
      // moves smoothly from one layer to the next.
      const S = gA * gA * kA * kA * e.ea + gB * gB * kB * kB * e.eb + 2 * gA * gB * kA * kB * e.ab;
      const want = Math.pow(kA * kA * e.ea, 1 - f) * Math.pow(kB * kB * e.eb, f);
      r = S > 0 ? Math.sqrt(want / S) : 1;
    } else {
      // Buffers not decoded yet (only used for planning): assume partly coherent layers.
      const rho = this.opts.layerCorrelation;
      r = 1 / Math.sqrt(gA * gA + gB * gB + 2 * rho * gA * gB);
    }
    return [
      { layer: a, gain: r * gA * kA, level: target, shift: -half },
      { layer: b, gain: sign * r * gB * kB, level: target, shift: half },
    ];
  }

  // Two adjacent velocity layers are separate recordings: their partials can
  // be offset by a fraction of a millisecond, and some takes are even of
  // opposite polarity, so a plain crossfade could partly cancel (a hollow,
  // phasey middle). Once per pair, find the small time offset (≤ 1 ms, split
  // between the two) and polarity that make them add coherently, and measure
  // their energies and cross term there for the level model.
  _energies(s, a, b) {
    const key = `${s}:${a}:${b}`;
    const known = this._rho.get(key);
    if (known) return known;
    const A = this._buffers.get(`${s}:${a}`), B = this._buffers.get(`${s}:${b}`);
    if (!A || !B) return null;
    const sr = A.sampleRate;
    const chs = Math.min(A.numberOfChannels, B.numberOfChannels);
    const maxLag = Math.round(0.001 * sr);
    const oa = Math.round((this._onsets[s]?.[a] || 0) * sr), ob = Math.round((this._onsets[s]?.[b] || 0) * sr);
    const cross = (la, lb, n) => { // Σ A[oa+la+i]·B[ob+lb+i], plus energies
      let ab = 0, ea = 0, eb = 0;
      for (let c = 0; c < chs; c++) {
        const x = A.getChannelData(c), y = B.getChannelData(c);
        const i0 = Math.max(0, -(oa + la), -(ob + lb));
        const i1 = Math.min(n, x.length - oa - la, y.length - ob - lb);
        for (let i = i0; i < i1; i++) { const u = x[oa + la + i], v = y[ob + lb + i]; ab += u * v; ea += u * u; eb += v * v; }
      }
      return { ab, ea, eb };
    };
    // Lag search on the attack and early decay (100 ms); prefer the smallest
    // shift among near-equal maxima so the attacks stay together.
    const nS = Math.round(0.1 * sr);
    const scores = [];
    let best = 0;
    for (let L = -maxLag; L <= maxLag; L++) {
      const { ab } = cross(-(L >> 1), L - (L >> 1), nS);
      scores.push([L, ab]);
      best = Math.max(best, Math.abs(ab));
    }
    let lag = 0, abL = 0, pick = Infinity;
    for (const [L, ab] of scores) if (Math.abs(ab) >= 0.97 * best && Math.abs(L) < pick) { pick = Math.abs(L); lag = L; abL = ab; }
    const sign = abL < 0 ? -1 : 1;
    const { ab, ea, eb } = cross(-(lag >> 1), lag - (lag >> 1), Math.round(0.3 * sr));
    if (!(ea > 0 && eb > 0)) return null;
    // Never let near-cancellation demand a big boost.
    const res = { ea, eb, ab: Math.max(sign * ab, -0.5 * Math.sqrt(ea * eb)), sign, lag: lag / sr };
    this._rho.set(key, res);
    return res;
  }

  _url(file) { return new URL(file, this.manifestUrl).href; }

  // ------------------------------------------------------------------ loading
  /**
   * Fetches and decodes only the (sample, layer) pairs these notes need, plus
   * their release noises. notes: [{midi, v}] with v = MIDI velocity 1..127.
   */
  async prepare(notes, onProgress) {
    await this.init();
    const m = this.manifest;
    const jobs = new Map(); // key → () => Promise
    for (const n of notes || []) {
      const midi = Math.round(n.midi);
      const map = this._map[midi];
      if (!map) continue;
      const vel = clamp(n.v ?? n.velocity ?? 80, 1, 127);
      for (const p of this._layersFor(map.s, vel)) {
        const key = `${map.s}:${p.layer}`;
        if (!this._buffers.has(key) && !jobs.has(key)) jobs.set(key, () => this._loadLayer(map.s, p.layer));
      }
      if (m.release && midi <= this.opts.topDampedKey) {
        const rk = this._releaseKey(midi);
        if (rk != null && !this._release.has(rk) && !jobs.has('r' + rk)) jobs.set('r' + rk, () => this._loadRelease(rk));
      }
    }
    const list = [...jobs.values()];
    const total = list.length;
    let loaded = 0, next = 0;
    onProgress?.(0, total);
    const worker = async () => {
      while (next < list.length) {
        const job = list[next++];
        try { await job(); } catch (e) { console.warn('[piano]', e && e.message || e); }
        loaded++;
        onProgress?.(loaded, total);
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.opts.concurrency, total) }, worker));
    return { loaded: total };
  }

  _releaseKey(midi) {
    const r = this.manifest.release;
    if (!r) return null;
    if (r[midi]) return midi;
    let best = null;
    for (const k of Object.keys(r)) { const x = Number(k); if (best == null || Math.abs(x - midi) < Math.abs(best - midi)) best = x; }
    return best;
  }

  async _fetchDecode(url, maxSeconds) {
    if (this._loading.has(url)) return this._loading.get(url);
    const p = (async () => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
      const buf = await decode(this.ctx, await res.arrayBuffer());
      return maxSeconds ? this._trim(buf, maxSeconds) : buf;
    })();
    this._loading.set(url, p);
    try { return await p; } finally { this._loading.delete(url); }
  }

  async _loadLayer(s, layer) {
    const file = this.manifest.samples?.[s]?.[layer];
    if (!file) return null;
    const keep = this.opts.maxSeconds(s) + (this._onsets[s]?.[layer] || 0);
    const buf = await this._fetchDecode(this._url(file), keep);
    this._buffers.set(`${s}:${layer}`, buf);
    return buf;
  }

  async _loadRelease(midi) {
    const file = this.manifest.release[midi];
    const buf = await this._fetchDecode(this._url(file), 4);
    this._release.set(midi, buf);
    return buf;
  }

  // Shorten a decoded buffer to `seconds`, with a raised-cosine fade over the
  // last 1.5 s (saves memory: decoded audio is 32-bit float).
  _trim(buf, seconds) {
    const len = Math.round(seconds * buf.sampleRate);
    if (buf.length <= len + buf.sampleRate * 0.25) return buf;
    const out = newBuffer(this.ctx, buf.numberOfChannels, len, buf.sampleRate);
    const fade = Math.min(len, Math.round(1.5 * buf.sampleRate));
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const d = out.getChannelData(c);
      d.set(buf.getChannelData(c).subarray(0, len));
      for (let i = 0; i < fade; i++) d[len - fade + i] *= 0.5 + 0.5 * Math.cos(Math.PI * (i + 1) / fade);
    }
    return out;
  }

  /** Drops every decoded buffer (sounding voices keep theirs until they end). */
  evict() {
    this._buffers.clear();
    this._rho.clear();
    this._release.clear();
  }

  get loadedBufferCount() { return this._buffers.size + this._release.size; }

  // Best available buffer for (s, layer): the layer itself or the nearest loaded one.
  _bufferFor(s, layer) {
    const exact = this._buffers.get(`${s}:${layer}`);
    if (exact) return { buf: exact, layer };
    const n = this._layers.length;
    for (let d = 1; d < n; d++) {
      for (const l of [layer - d, layer + d]) {
        if (l < 0 || l >= n) continue;
        const b = this._buffers.get(`${s}:${l}`);
        if (b) return { buf: b, layer: l };
      }
    }
    return null;
  }

  // ------------------------------------------------------------------ playing
  /** Starts a note. velocity: MIDI 1..127. Returns a voice id (or null if silent). */
  noteOn(midi, velocity, when) {
    if (!this.manifest) return null;
    const ctx = this.ctx, o = this.opts;
    const now = ctx.currentTime;
    when = Math.max(Number.isFinite(when) ? when : now, now);
    midi = Math.round(midi);
    const vel = clamp(Number(velocity) || 0, 0, 127);
    if (vel < 0.5 || midi < 0 || midi > 127) return null;
    let { s, rate } = this._map[midi];
    let parts = this._layersFor(s, vel);
    // Missing sample for this pitch (not prepared): try a neighbouring sampled
    // pitch that is loaded rather than staying silent.
    const resolve = (sn, ps) => ps.map((p) => {
      const got = this._bufferFor(sn, p.layer);
      if (!got) return null;
      if (got.layer === p.layer) return { ...p, buf: got.buf };
      // Fallback layer: rescale so its recorded level lands where the wanted one would.
      const P = this._levels.get(sn).P;
      return { ...p, buf: got.buf, layer: got.layer, shift: 0, gain: Math.abs(p.gain) * dbToGain(P[p.layer] - P[got.layer]) };
    }).filter(Boolean);
    let resolved = resolve(s, parts);
    if (!resolved.length) {
      const near = this._notes.filter((x) => x !== s && Math.abs(x - midi) <= 4).sort((x, y) => Math.abs(x - midi) - Math.abs(y - midi));
      for (const alt of near) {
        const ps = resolve(alt, this._layersFor(alt, vel));
        if (ps.length) { s = alt; rate = Math.pow(2, (midi - alt) / 12); resolved = ps; break; }
      }
      if (!resolved.length) return null;
    }
    // Two parts that fell back to the same buffer → use one at the summed gain.
    if (resolved.length === 2 && resolved[0].buf === resolved[1].buf) {
      resolved = [{ ...resolved[0], gain: Math.abs(resolved[0].gain) + Math.abs(resolved[1].gain), shift: 0 }];
    }

    this._sweep(now);
    // Re-striking a key that is still sounding: the hammer hits the same
    // string, so the old voice fades quickly under the new attack.
    for (const v of this._voices.values()) {
      if (v.midi === midi && v.state !== 'cut' && v.end > when) this._fade(v, when, o.restrikeTau);
    }
    this._makeRoom(resolved.length, when);

    const env = ctx.createGain();
    env.gain.value = 0;
    env.connect(this.bus);
    const pre = Math.min(o.preRoll / rate, when - now);
    const startAt = when - pre;
    const sources = [], gains = [];
    let end = startAt;
    for (const p of resolved) {
      const onset = (this._onsets[s]?.[p.layer] || 0) + (p.shift || 0);
      const offset = Math.max(0, onset - pre * rate);
      const src = ctx.createBufferSource();
      src.buffer = p.buf;
      src.playbackRate.value = rate;
      const g = ctx.createGain();
      g.gain.value = p.gain;
      src.connect(g); g.connect(env);
      src.start(startAt, offset);
      sources.push(src); gains.push(g);
      end = Math.max(end, startAt + (p.buf.duration - offset) / rate);
    }
    if (pre > 0) { env.gain.setValueAtTime(0, startAt); env.gain.linearRampToValueAtTime(1, when); } else env.gain.setValueAtTime(1, when);

    const id = this._nextId++;
    const voice = {
      id, midi, vel, s, rate, start: when, startAt, end, env, sources, gains,
      level: dbToGain(resolved[0].level), state: 'on', relAt: null, relTau: null,
    };
    let pending = sources.length;
    for (const src of sources) src.onended = () => { if (--pending === 0) this._cleanup(voice); };
    this._voices.set(id, voice);
    return id;
  }

  /** Key up. With the pedal down the damper stays off until pedal(false). */
  noteOff(id, when) {
    const v = this._voices.get(id);
    if (!v || v.state !== 'on') return;
    const now = this.ctx.currentTime;
    when = Math.max(Number.isFinite(when) ? when : now, now, v.start + this.opts.minNoteSeconds);
    v.keyOff = when;
    if (this._pedal) { v.state = 'sustained'; return; }
    this._damp(v, when, 1);
  }

  /** Sustain pedal. Calls must come in time order (the Player guarantees it). */
  pedal(down, when) {
    down = !!down;
    if (down === this._pedal) return;
    const now = this.ctx.currentTime;
    when = Math.max(Number.isFinite(when) ? when : now, now);
    this._pedal = down;
    if (down) return;
    // Dampers fall on every key that is no longer held.
    const held = [...this._voices.values()].filter((v) => v.state === 'sustained');
    // Release noises: the pedal thump is many dampers landing at once; keep it
    // modest by playing the noise only for the loudest few.
    held.sort((a, b) => this._estLevel(b, when) - this._estLevel(a, when));
    held.forEach((v, i) => this._damp(v, Math.max(when, v.keyOff ?? when), i < 8 ? 0.7 : 0));
  }

  /** Releases every voice. fast: ~30 ms fade (pause/seek); otherwise dampers. */
  allNotesOff(when, fast = false) {
    const now = this.ctx.currentTime;
    when = Math.max(Number.isFinite(when) ? when : now, now);
    this._pedal = false;
    for (const v of this._voices.values()) {
      if (v.end <= when) continue;
      // A voice already fading (re-strike/steal) may have its fade scheduled
      // later than `when`: a fast stop overrides it.
      if (fast) { if (v.state !== 'cut' || v.end > when + 12 * this.opts.fastTau) this._fade(v, when, this.opts.fastTau); } else if (v.state === 'cut') continue;
      else if (v.state === 'on' || v.state === 'sustained') this._damp(v, Math.max(when, v.start + this.opts.minNoteSeconds), 0);
      else if (v.state === 'undamped') this._fade(v, when, 0.3);
    }
    if (fast) {
      for (const r of this._relVoices) this._fadeRel(r, when, this.opts.fastTau);
    }
  }

  _ramp(param, when, tau) {
    param.cancelScheduledValues(when);
    param.setTargetAtTime(0, when, tau);
  }

  _stopAt(v, t) {
    v.end = t;
    for (const src of v.sources) { try { src.stop(t); } catch { /* already stopped */ } }
  }

  // Damper falls on the string(s) of voice v at `when`.
  _damp(v, when, noise) {
    if (v.midi > this.opts.topDampedKey) { v.state = 'undamped'; return; }
    const tau = damperTau(v.midi);
    this._ramp(v.env.gain, when, tau);
    v.state = 'released'; v.relAt = when; v.relTau = tau;
    this._stopAt(v, Math.min(v.end, when + tau * 9.5 + 0.02));
    if (noise > 0 && this.opts.releaseNoise) this._releaseNoise(v, when, noise);
  }

  // Quick, click-free removal (re-strike, stealing, pause).
  _fade(v, when, tau) {
    if (v.startAt >= when) { // scheduled but not started yet: never sounds
      v.state = 'cut';
      this._stopAt(v, when);
      return;
    }
    this._ramp(v.env.gain, when, tau);
    v.state = 'cut';
    this._stopAt(v, Math.min(v.end, when + tau * 10 + 0.005));
  }

  _releaseNoise(v, when, scale) {
    const rk = this._releaseKey(v.midi);
    const buf = rk != null && this._release.get(rk);
    if (!buf) return;
    const ctx = this.ctx;
    const held = Math.max(0, when - v.start);
    // As the instrument's SFZ: level tracks note velocity (amp_veltrack 82 %)
    // and drops 2 dB per second the key was held (rt_decay 2).
    const g = dbToGain((this.manifest.releaseGainDb ?? -37) - 2 * Math.min(held, 20)) * scale
      * Math.pow(v.vel / 127, 2 * 0.82);
    if (g < 1e-4) return;
    this._relVoices = this._relVoices.filter((r) => r.end > ctx.currentTime);
    const live = this._relVoices.filter((r) => r.end > when && !r.cut);
    if (live.length >= this.opts.maxReleaseVoices) this._fadeRel(live[0], when, this.opts.stealTau);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = Math.pow(2, (v.midi - rk) / 12);
    const gain = ctx.createGain();
    gain.gain.value = 0;
    gain.gain.setValueAtTime(0, when);
    gain.gain.linearRampToValueAtTime(g, when + 0.004);
    src.connect(gain); gain.connect(this.bus);
    src.start(when);
    const r = { src, gain, start: when, end: when + buf.duration / src.playbackRate.value, cut: false };
    src.onended = () => { try { gain.disconnect(); } catch { /* */ } };
    this._relVoices.push(r);
  }

  _fadeRel(r, when, tau) {
    if (r.cut) return;
    r.cut = true;
    if (r.start >= when) { try { r.src.stop(when); } catch { /* */ } r.end = when; return; }
    r.gain.gain.cancelScheduledValues(when);
    r.gain.gain.setTargetAtTime(0, when, tau);
    r.end = Math.min(r.end, when + tau * 10 + 0.005);
    try { r.src.stop(r.end); } catch { /* */ }
  }

  // Estimated amplitude of voice v at time t (for stealing / ordering only).
  _estLevel(v, t) {
    let a = v.level * Math.exp(-Math.max(0, t - v.start) / naturalTau(v.midi));
    if (v.relAt != null && t > v.relAt) a *= Math.exp(-(t - v.relAt) / v.relTau);
    return a;
  }

  _makeRoom(need, when) {
    const max = this.opts.maxVoices;
    let live = [];
    let count = 0;
    for (const v of this._voices.values()) {
      if (v.state === 'cut' || v.end <= when) continue;
      live.push(v); count += v.sources.length;
    }
    if (count + need <= max) return;
    // Quietest first; released voices count as quieter than held ones.
    live = live.map((v) => ({ v, score: this._estLevel(v, when) * (v.state === 'released' ? 0.5 : 1) }))
      .sort((a, b) => a.score - b.score || a.v.start - b.v.start);
    for (const { v } of live) {
      if (count + need <= max) break;
      this._fade(v, when, this.opts.stealTau);
      count -= v.sources.length;
    }
  }

  _sweep(now) {
    for (const v of this._voices.values()) if (v.end < now - 0.05) this._cleanup(v);
  }

  _cleanup(v) {
    if (!this._voices.has(v.id)) return;
    this._voices.delete(v.id);
    try { v.env.disconnect(); } catch { /* */ }
    for (const g of v.gains) { try { g.disconnect(); } catch { /* */ } }
  }

  dispose() {
    this.allNotesOff(this.ctx.currentTime, true);
    try { this._master.disconnect(); } catch { /* */ }
    this.evict();
  }
}
