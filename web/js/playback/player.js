// Score playback: turns a Performance ({notes, pedal, measures, duration}) into
// Piano calls with a look-ahead scheduler, keeping a piecewise-linear map
// between AudioContext time and performance time so tempo changes, seeks,
// loops and the on-screen cursor all stay sample-consistent.
//
// Scheduling: a timer runs every ~25 ms and hands the piano every event that
// falls inside the next ~200 ms of audio time, at its exact AudioContext time.
// Notes, note-offs and pedal moves are separate events, so a note-off or pedal
// change that lies beyond the window is only committed once it comes inside it
// — at the tempo in force then.
//
// Tempo changes create a new map segment that starts where scheduling has got
// to (≤ 200 ms ahead): everything already handed to the piano keeps its time,
// everything after follows the new tempo. No note is rescheduled or cut.
//
// Backgrounding: when the page becomes hidden playback pauses (Safari throttles
// timers in hidden pages, and a Home Screen app is suspended soon after, which
// would leave gaps or a half-played chord); the user resumes with Play. An
// AudioContext that leaves the 'running' state ('interrupted' by a phone call,
// 'suspended' by the system) also pauses playback.

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const ORDER = { off: 0, pedalUp: 1, pedalDown: 2, on: 3 };

export class Player {
  constructor(ctx, piano) {
    this.ctx = ctx;
    this.piano = piano;
    this.offline = typeof ctx.startRendering === 'function';
    // An OfflineAudioContext does not advance until it renders, so by default
    // everything is scheduled at once there; tests drive _tick() via suspend().
    this.lookahead = this.offline ? Infinity : 0.2;
    this.interval = 25;
    this.startDelay = this.offline ? 0 : 0.05;
    // The limiter (DynamicsCompressorNode) delays its output by a fixed 6 ms
    // look-ahead; the cursor follows what is heard.
    this.chainDelay = 0.006;
    this.onposition = null;
    this.onend = null;
    this.onprogress = null; // (loaded, total) while samples load on first play

    this._perf = null;
    this._events = [];
    this._measureT = [];
    this._duration = 0;
    this._next = 0;
    this._playing = false;
    this._pos = 0;
    this._tempo = 1;
    this._segs = [];
    this._schedPerf = 0;
    this._voiceOf = new Map();
    this._loop = null;
    this._token = 0;
    this._prepared = null;
    this._timer = null;
    this._raf = null;
    this._lastNow = -Infinity;

    this._onState = () => { if (this._playing && ctx.state !== 'running') this.pause(); };
    if (ctx.addEventListener) ctx.addEventListener('statechange', this._onState);
    this._onVis = () => { if (document.hidden && this._playing) this.pause(); };
    if (typeof document !== 'undefined' && !this.offline) document.addEventListener('visibilitychange', this._onVis);
  }

  // ------------------------------------------------------------------ loading
  load(performance) {
    this._halt();
    this._token++;
    const perf = performance || { notes: [] };
    const raw = (perf.notes || []).filter((n) => Number.isFinite(n.t) && Number.isFinite(n.midi) && n.midi >= 0 && n.midi <= 127);
    // Velocity may arrive as 0..1 or MIDI 1..127.
    const maxV = raw.reduce((m, n) => Math.max(m, Number(n.v) || 0), 0);
    const scale = maxV > 0 && maxV <= 1 ? 127 : 1;
    let notes = raw.map((n) => ({
      t: Math.max(0, n.t),
      end: Math.max(0, n.t) + Math.max(0, Number(n.d) || 0),
      midi: Math.round(n.midi),
      v: clamp(Math.round((Number.isFinite(n.v) ? n.v : 80 / scale) * scale), 1, 127),
      measure: n.measure,
    })).sort((a, b) => a.t - b.t || a.midi - b.midi);

    // Same key struck twice at once (unisons between voices/parts): one strike.
    // Same key still held by another voice: hold the key until both are up.
    const byKey = new Map();
    const kept = [];
    for (const n of notes) {
      const prev = byKey.get(n.midi);
      if (prev && n.t - prev.t < 0.005) { prev.v = Math.max(prev.v, n.v); prev.end = Math.max(prev.end, n.end); continue; }
      if (prev && prev.end > n.t) n.end = Math.max(n.end, prev.end);
      byKey.set(n.midi, n);
      kept.push(n);
    }
    notes = kept;

    const ev = [];
    notes.forEach((n, i) => {
      ev.push({ t: n.t, type: 'on', i });
      ev.push({ t: n.end, type: 'off', i });
    });
    for (const p of perf.pedal || []) {
      if (!Number.isFinite(p.t)) continue;
      ev.push({ t: Math.max(0, p.t), type: p.down ? 'pedalDown' : 'pedalUp', down: !!p.down });
    }
    ev.sort((a, b) => a.t - b.t || ORDER[a.type] - ORDER[b.type]);

    this._perf = perf;
    this._notes = notes;
    this._events = ev;
    this._pedals = ev.filter((e) => e.type === 'pedalDown' || e.type === 'pedalUp');
    this._measures = perf.measures || [];
    this._measureT = this._measures.map((m) => m.t);
    const lastEnd = notes.reduce((m, n) => Math.max(m, n.end), 0);
    this._duration = Math.max(Number(perf.duration) || 0, lastEnd);
    this._pos = 0;
    this._loop = null;
    this._prepared = null;
    // Unique (pitch, velocity) pairs for the piano to load.
    const uniq = new Map();
    for (const n of notes) uniq.set(n.midi * 128 + n.v, { midi: n.midi, v: n.v });
    this._prepareList = [...uniq.values()];
  }

  /** Loads the samples the loaded performance needs (play() does this too). */
  async prepare(onProgress) {
    if (!this._perf) return;
    if (this._prepared === this._perf) return;
    const perf = this._perf;
    await this.piano.prepare(this._prepareList, onProgress || this.onprogress);
    if (this._perf === perf) this._prepared = perf;
  }

  get duration() { return this._duration; }
  get measures() { return this._measures || []; }

  // ------------------------------------------------------------------ transport
  async play(fromSeconds) {
    if (!this._perf) return false;
    if (this._playing) return true;
    const ctx = this.ctx;
    const token = ++this._token;
    // Must happen synchronously inside the user gesture on iOS.
    let resumed = null;
    if (!this.offline && ctx.state !== 'running' && ctx.resume) resumed = ctx.resume().catch(() => {});
    let from = fromSeconds ?? this._pos;
    if (!(from >= 0) || from >= this._duration - 1e-3) from = 0;
    await this.prepare();
    if (resumed) await Promise.race([resumed, new Promise((r) => setTimeout(r, 2000))]);
    if (token !== this._token) return false; // paused / stopped / reloaded meanwhile
    if (!this.offline && ctx.state !== 'running') return false;
    this._start(from);
    return true;
  }

  pause() {
    this._token++;
    if (!this._playing) return;
    this._pos = this.position;
    this._halt();
    this._emit();
  }

  stop() {
    this._token++;
    this._halt();
    this._pos = 0;
    this._emit();
  }

  seek(seconds) {
    const s = clamp(Number(seconds) || 0, 0, this._duration);
    if (!this._playing) { this._pos = s; this._emit(); return; }
    const now = this.ctx.currentTime;
    this.piano.allNotesOff(now, true);
    this._voiceOf.clear();
    this._begin(s, now + Math.max(this.startDelay, 0.03));
    this._tick();
  }

  /** Repeats measures [startMeasure..endMeasure] (indices into measures); loop(null) clears. */
  loop(startMeasure, endMeasure) {
    if (startMeasure == null || !this._measures?.length) { this._loop = null; return; }
    const m = this._measures;
    const a = clamp(startMeasure, 0, m.length - 1);
    const b = clamp(endMeasure ?? a, a, m.length - 1);
    const start = m[a].t;
    const end = b + 1 < m.length ? m[b + 1].t : this._duration;
    this._loop = end > start + 0.05 ? { start, end } : null;
  }

  set tempo(f) {
    f = clamp(Number(f) || 1, 0.25, 2);
    if (f === this._tempo) return;
    this._tempo = f;
    if (!this._playing || !this._segs.length) return;
    // New segment starts exactly where scheduling has got to, so everything
    // already handed to the piano keeps its time.
    const ctx0 = Math.max(this._ctxAt(this._schedPerf), this.ctx.currentTime);
    const perf0 = this._perfAtSched(ctx0);
    this._segs.push({ ctx0, perf0, rate: f });
    this._prune();
  }
  get tempo() { return this._tempo; }

  get playing() { return this._playing; }

  get position() {
    if (!this._playing || !this._segs.length) return this._pos;
    let now = this._nowCtx();
    if (now < this._lastNow) now = this._lastNow; // never run backwards
    this._lastNow = now;
    return clamp(this._perfAt(now), 0, this._duration);
  }

  /** AudioContext time at which performance time t will sound (while playing). */
  ctxTimeAt(t) { return this._ctxAt(t); }

  measureAt(t) {
    const a = this._measureT;
    if (!a.length) return 0;
    let lo = 0, hi = a.length - 1;
    if (t < a[0]) return 0;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (a[mid] <= t + 1e-6) lo = mid; else hi = mid - 1; }
    return lo;
  }

  dispose() {
    this._halt();
    if (this.ctx.removeEventListener) this.ctx.removeEventListener('statechange', this._onState);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this._onVis);
  }

  // ------------------------------------------------------------------ internals
  _start(from) {
    this._playing = true;
    this._pos = from;
    this._voiceOf.clear();
    this._begin(from, this.ctx.currentTime + this.startDelay);
    this._tick();
    if (!this.offline) {
      this._timer = setInterval(() => this._tick(), this.interval);
      const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null;
      if (raf && typeof document !== 'undefined') {
        const frame = () => { if (!this._playing) return; this._emit(); this._raf = raf(frame); };
        this._raf = raf(frame);
      } else {
        this._posTimer = setInterval(() => this._emit(), 16);
      }
    }
  }

  // (Re)anchor the time map so performance time `from` sounds at ctx time t0.
  _begin(from, t0) {
    this._segs = [{ ctx0: t0, perf0: from, rate: this._tempo }];
    this._next = this._eventIndexAt(from);
    this._schedPerf = from;
    this._lastNow = -Infinity;
    if (this._pedalAt(from)) this.piano.pedal(true, t0);
  }

  _halt() {
    const was = this._playing;
    this._playing = false;
    if (this._timer) { clearInterval(this._timer); this._timer = null; }
    if (this._posTimer) { clearInterval(this._posTimer); this._posTimer = null; }
    if (this._raf != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this._raf);
    this._raf = null;
    if (was) this.piano.allNotesOff(this.ctx.currentTime, true);
    this._voiceOf.clear();
  }

  _emit() {
    if (!this.onposition) return;
    const t = this.position;
    try { this.onposition({ t, measure: this.measureAt(t) }); } catch (e) { console.error(e); }
  }

  _finish() {
    const now = this.ctx.currentTime;
    this._playing = false;
    if (this._timer) { clearInterval(this._timer); this._timer = null; }
    if (this._posTimer) { clearInterval(this._posTimer); this._posTimer = null; }
    if (this._raf != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this._raf);
    this._raf = null;
    this.piano.allNotesOff(now, false); // let the last chord release naturally
    this._voiceOf.clear();
    this._pos = this._duration;
    this._emit();
    try { this.onend?.(); } catch (e) { console.error(e); }
  }

  _nowCtx() {
    const ctx = this.ctx;
    const ct = ctx.currentTime;
    if (this.offline) return ct;
    // Time of the sample now leaving the speaker, extrapolated smoothly
    // between the (coarse) audio clock updates.
    if (typeof ctx.getOutputTimestamp === 'function' && typeof performance !== 'undefined') {
      const ts = ctx.getOutputTimestamp();
      if (ts && ts.contextTime > 0 && ts.performanceTime > 0) {
        const t = ts.contextTime + (performance.now() - ts.performanceTime) / 1000;
        if (Math.abs(t - ct) < 0.5) return t - this.chainDelay;
      }
    }
    return ct - (ctx.outputLatency || ctx.baseLatency || 0) - this.chainDelay;
  }

  _ctxAt(t) {
    const s = this._segs[this._segs.length - 1];
    return s.ctx0 + (t - s.perf0) / s.rate;
  }

  _perfAt(c) {
    const segs = this._segs;
    for (let i = segs.length - 1; i >= 0; i--) {
      const s = segs[i];
      if (c >= s.ctx0 || i === 0) return s.perf0 + Math.max(0, c - s.ctx0) * s.rate;
    }
    return this._pos;
  }

  // Performance time of ctx time c on the scheduling (last) segment.
  _perfAtSched(c) {
    const s = this._segs[this._segs.length - 1];
    return s.perf0 + (c - s.ctx0) * s.rate;
  }

  _prune() {
    const now = this.ctx.currentTime;
    while (this._segs.length > 1 && this._segs[1].ctx0 < now - 2) this._segs.shift();
  }

  _eventIndexAt(t) {
    const ev = this._events;
    let lo = 0, hi = ev.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (ev[mid].t < t - 1e-6) lo = mid + 1; else hi = mid; }
    return lo;
  }

  _pedalAt(t) {
    let down = false;
    for (const p of this._pedals) { if (p.t < t - 1e-6) down = p.down; else break; }
    return down;
  }

  _dispatch(ev, when) {
    const p = this.piano;
    if (ev.type === 'on') {
      const n = this._notes[ev.i];
      const id = p.noteOn(n.midi, n.v, when);
      if (id != null) this._voiceOf.set(ev.i, id);
    } else if (ev.type === 'off') {
      const id = this._voiceOf.get(ev.i);
      if (id != null) { p.noteOff(id, when); this._voiceOf.delete(ev.i); }
    } else {
      p.pedal(ev.down, when);
    }
  }

  _tick() {
    if (!this._playing) return;
    const now = this.ctx.currentTime;
    const ev = this._events;
    // Fell behind (timer starved, e.g. a long main-thread stall): re-anchor
    // rather than firing a burst of late notes.
    if (!this.offline && this._next < ev.length && this._ctxAt(Math.max(ev[this._next].t, this._schedPerf)) < now - 0.06) {
      const s = this._segs[this._segs.length - 1];
      this._segs.push({ ctx0: now + 0.03, perf0: Math.max(ev[this._next].t, this._schedPerf), rate: s.rate });
      this._prune();
    }
    const horizonCtx = now + this.lookahead;
    for (let guard = 0; guard < 8; guard++) {
      const horizon = this.lookahead === Infinity ? Infinity : this._perfAtSched(horizonCtx);
      const loopEnd = this._loop ? this._loop.end : Infinity;
      const limit = Math.min(horizon, loopEnd);
      while (this._next < ev.length && ev[this._next].t < limit) {
        const e = ev[this._next++];
        this._dispatch(e, Math.max(this._ctxAt(e.t), now));
      }
      if (limit !== Infinity) this._schedPerf = Math.max(this._schedPerf, limit);
      else if (ev.length) this._schedPerf = Math.max(this._schedPerf, ev[ev.length - 1].t);
      if (this._loop && horizon >= loopEnd) {
        // Wrap: keys up at the loop end, continue at the loop start.
        const wrap = Math.max(this._ctxAt(loopEnd), now);
        for (const id of this._voiceOf.values()) this.piano.noteOff(id, wrap);
        this._voiceOf.clear();
        this.piano.pedal(false, wrap);
        this._segs.push({ ctx0: wrap, perf0: this._loop.start, rate: this._segs[this._segs.length - 1].rate });
        this._next = this._eventIndexAt(this._loop.start);
        this._schedPerf = this._loop.start;
        if (this._pedalAt(this._loop.start)) this.piano.pedal(true, wrap);
        this._prune();
        if (this.lookahead === Infinity) break;
        continue;
      }
      break;
    }
    if (!this._loop && this._next >= ev.length && !this.offline && now >= this._ctxAt(this._duration)) this._finish();
  }
}
