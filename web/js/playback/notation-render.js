// Source score + performance order → Performance (seconds).
//
// Pass 1 walks the unfolded measures and collects, in performance quarter
// positions: sounding notes (ties merged), grace groups, tempo/fermata/pause
// events, dynamics, wedges and pedal marks. Pass 2 builds the tempo map and
// dynamic curves. Pass 3 turns everything into timed notes, applying
// articulation, ornaments, grace notes and arpeggios.
import { TimeMap } from './notation-time.js';

const EPS = 1e-6;
const DEFAULT_BPM = 120;
const DEFAULT_LEVEL = 80; // mf
const FERMATA_FACTOR = 1.7;
const CAESURA_SEC = 0.35;
const LEGATO_OVERLAP = 0.02; // seconds a slurred note overlaps the next one
const GRACE_OVERLAP = 0.015;
const PEDAL_GAP = 0.04; // seconds between pedal up and down on a "change"
const ARPEGGIO_STEP = 0.03;
const TRILL_RATE = 8; // notes per second
const MELODY_LEAD = 1.05;

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

export function render(score, order) {
  const src = score.measures;

  // Performance measures.
  const pm = [];
  let Q = 0;
  for (const o of order) {
    const m = src[o.index];
    const len = o.truncate ?? m.length;
    pm.push({ q: Q, len, index: o.index, pass: o.pass, truncated: o.truncate != null, m });
    Q += len;
  }
  const totalQ = Q;

  // ---------------------------------------------------------------- pass 1
  const raw = [];
  const graceSets = [];
  const tempoEv = [];
  const stretches = [];
  const pauses = [];
  const dynEv = [];
  const wedgeEv = [];
  const dashStops = [];
  const pedalEv = [];
  const ties = new Map(); // `${part}:${midi}` → open (tie-started) raw notes
  const slurs = new Map(); // voice key → Set of open slur numbers
  const pending = new Map(); // voice key → [{ g, q }] grace groups waiting for a principal
  const prevGroup = new Map(); // voice key → { q0, q1, trill }

  const flushGraces = (key, k) => {
    const list = pending.get(key);
    if (!list) return;
    graceSets.push({ graces: list, principal: null, prev: prevGroup.get(key), k });
    pending.delete(key);
  };

  pm.forEach((P, k) => {
    const m = P.m;
    for (const ev of m.events) {
      if (ev.timeOnly && ev.timeOnly.length && !ev.timeOnly.includes(P.pass)) continue;
      if (P.truncated && ev.off >= P.len - EPS) continue;
      const q = P.q + ev.off;
      switch (ev.kind) {
        case 'group': {
          const key = `${ev.part}|${ev.voice ?? `s${ev.staff}`}`;
          let open = slurs.get(key);
          if (!open) slurs.set(key, (open = new Set()));
          if (ev.grace) {
            // Slurs may start or end on grace notes: keep the state in step.
            for (const n of ev.slurStop) open.delete(n);
            for (const n of ev.slurStart) open.add(n);
            if (!pending.has(key)) pending.set(key, []);
            pending.get(key).push({ g: ev, q });
            break;
          }
          const legato = ev.slurStart.length > 0 || [...open].some((n) => !ev.slurStop.includes(n));
          for (const n of ev.slurStop) open.delete(n);
          for (const n of ev.slurStart) open.add(n);

          if (ev.fermata) stretches.push({ q0: q, q1: q + ev.dur });
          if (ev.caesura) pauses.push({ q: q + ev.dur, sec: CAESURA_SEC });
          for (const d of ev.dyns) dynEv.push({ q, part: ev.part, staff: ev.staff, value: d });

          const created = [];
          for (const n of ev.notes) {
            const tk = `${ev.part}:${n.midi}`;
            let open = ties.get(tk);
            if (!open) ties.set(tk, (open = []));
            // Drop ties that ended before the previous measure: they can no
            // longer continue. (Within a measure, voices are not in time order.)
            const keepFrom = k > 0 ? pm[k - 1].q : P.q;
            for (let j = open.length - 1; j >= 0; j--) if (open[j].q1 < keepFrom - 1e-4) open.splice(j, 1);
            if (n.tieStop) {
              // Continuation of a tie: the open note ending where this one
              // starts (same voice preferred) is extended — no new attack.
              // Encodings where the tied note ends early (a short chord
              // member) are bridged within the same voice.
              const cands = open.filter((t) => Math.abs(t.q1 - q) < 1e-4);
              let tie = cands.find((t) => t.voice === ev.voice) || cands[0];
              if (!tie) {
                tie = open.filter((t) => t.voice === ev.voice && t.q1 < q && t.q0 < q).sort((a, b) => b.q1 - a.q1)[0];
              }
              if (tie) {
                tie.q1 = Math.max(tie.q1, q + n.dur);
                tie.lastQ0 = q;
                tie.endGroup = ev;
                tie.endLegato = legato;
                if (!n.tieStart) open.splice(open.indexOf(tie), 1);
                continue;
              }
            }
            const r = {
              q0: q, q1: q + n.dur, lastQ0: q, midi: n.midi, part: ev.part, staff: n.staff, voice: ev.voice, k,
              group: ev, endGroup: ev, legato, endLegato: legato, vAttr: n.vAttr,
              orn: ev.orn && ev.orn.target === n ? ev.orn : null, shift: 0,
            };
            if (n.tieStart) open.push(r);
            raw.push(r);
            created.push(r);
          }
          const graces = pending.get(key);
          if (graces) {
            graceSets.push({ graces, principal: { q, dur: ev.dur, notes: created }, prev: prevGroup.get(key), k });
            pending.delete(key);
          }
          prevGroup.set(key, { q0: q, q1: q + ev.dur, trill: !!(ev.orn && ev.orn.type === 'trill-mark') });
          break;
        }
        case 'rest': {
          const key = `${ev.part}|${ev.voice ?? `s${ev.staff}`}`;
          flushGraces(key, k);
          prevGroup.set(key, { q0: q, q1: q + ev.dur, trill: false });
          break;
        }
        case 'fermata': stretches.push({ q0: q, q1: q + ev.dur }); break;
        case 'tempo': tempoEv.push({ q, type: 'set', bpm: ev.bpm, k }); break;
        case 'tempoWord': tempoEv.push({ q, type: ev.type, factor: ev.factor, dash: ev.dash, part: ev.part, k }); break;
        case 'tempoTerm': tempoEv.push({ q, type: 'term', bpm: ev.beatBpm * m.beatQ, k }); break;
        case 'dyn': dynEv.push({ q, part: ev.part, staff: ev.staff, value: ev.value }); break;
        case 'wedge': wedgeEv.push({ q, part: ev.part, staff: ev.staff, type: ev.type, number: ev.number }); break;
        case 'dynWord':
          wedgeEv.push({ q, part: ev.part, staff: ev.staff, type: ev.dir > 0 ? 'crescendo' : 'diminuendo', word: true, dash: ev.dash });
          break;
        case 'dashStop': dashStops.push({ q, part: ev.part, number: ev.number }); break;
        case 'pedal': pedalEv.push({ q, type: ev.type }); break;
        default: break;
      }
    }
    // Grace notes with no principal in their voice (after-graces at the end
    // of a measure) are played just before the following beat.
    for (const key of [...pending.keys()]) flushGraces(key, k);
  });

  // ---------------------------------------------------------------- pass 2
  const pickup = pm.length > 0 && pm[0].len < pm[0].m.nominal - EPS;
  const { segs } = buildTempo(tempoEv, dashStops, totalQ, pickup);
  const tm = new TimeMap(segs, mergeStretches(stretches), pauses);
  // A part's first dynamic, if it appears in the opening measure (or the
  // first full measure after a pickup), also governs the notes before it.
  const earlyQ = pm.length > 1 ? pm[1].q + (pickup ? pm[1].len : 0) : totalQ;
  const dyn = buildDynamics(dynEv, wedgeEv, dashStops, earlyQ);

  // ---------------------------------------------------------------- pass 3
  const notes = [];
  const levelFor = (part, staff, q) => dyn.level(part, staff, q);

  // Grace notes first: on-beat graces delay their principal (r.shift).
  for (const gs of graceSets) emitGraces(gs, tm, levelFor, notes);

  const measureStarts = pm.map((P) => tm.sec(P.q));
  const measureAt = (t) => {
    let lo = 0, hi = measureStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (measureStarts[mid] <= t + 1e-9) lo = mid; else hi = mid - 1;
    }
    return lo;
  };
  const arpeggios = new Map();
  for (const r of raw) {
    const S = tm.sec(r.q0) + r.shift;
    const E = tm.sec(r.q1, true);
    const span = Math.max(0.01, E - S);
    // Release articulation applies to the last written note of a tie chain.
    const lastS = r.lastQ0 > r.q0 ? tm.sec(r.lastQ0) : S;
    const held = lastS - S;
    const last = Math.max(0.01, E - lastS);
    const a = r.endGroup.artic;
    const legato = r.endLegato;
    let d;
    if (a.staccatissimo) d = held + last * 0.3;
    else if (a.spiccato) d = held + last * 0.35;
    else if (a.staccato) d = held + last * (legato ? 0.75 : 0.5); // slurred staccato = portato
    else if (a['detached-legato']) d = held + last * 0.75;
    else if (legato) d = span + LEGATO_OVERLAP;
    else if (a.tenuto) d = span;
    else d = span - Math.min(span * 0.05, 0.1); // ≈95 %, gap at most 100 ms
    if (r.endGroup.breath) d = Math.min(d, held + last * 0.8);

    let v;
    if (r.vAttr != null) v = r.vAttr * 0.9;
    else {
      v = levelFor(r.part, r.staff, r.q0);
      const ga = r.group.artic;
      if (ga['strong-accent']) v *= 1.2;
      else if (ga.accent) v *= 1.12;
      else if (ga['soft-accent']) v *= 1.06;
      if (ga.unstress) v *= 0.9;
      v = dyn.accent(r.part, r.staff, r.q0, v);
    }
    const g = r.group;
    if (g.notes.length > 1 && r.staff === 1 && (score.partStaves[r.part] || []).length > 1
      && r.midi === Math.max(...g.notes.map((n) => n.midi))) v *= MELODY_LEAD;
    v = clamp(Math.round(v), 1, 127);

    const base = { midi: r.midi, part: r.part, staff: r.staff, voice: r.voice, measure: r.k };
    if (r.orn) {
      // A trill on a tied note runs through the whole tie, possibly across
      // barlines: attribute each ornament note to the measure it sounds in.
      const from = notes.length;
      emitOrnament(r, S, span, d, v, base, notes);
      for (let j = from; j < notes.length; j++) notes[j].measure = measureAt(notes[j].t);
    }
    else if (g.tremolo) {
      const subQ = 0.5 / Math.pow(2, Math.min(g.tremolo, 3) - 1);
      const count = Math.max(1, Math.round((r.q1 - r.q0) / subQ));
      for (let j = 0; j < count; j++) {
        const t0 = tm.sec(r.q0 + j * subQ) + (j === 0 ? r.shift : 0);
        const t1 = tm.sec(r.q0 + (j + 1) * subQ, true);
        notes.push({ ...base, t: t0, d: Math.max(0.02, (t1 - t0) * 0.85), v: j ? clamp(Math.round(v * 0.94), 1, 127) : v, measure: measureAt(t0) });
      }
    } else {
      const n = { ...base, t: S, d, v };
      notes.push(n);
      if (g.arpeggiate) {
        const key = `${r.part}|${r.q0.toFixed(6)}|${g.arpeggiate.number ?? ''}`;
        if (!arpeggios.has(key)) arpeggios.set(key, { down: g.arpeggiate.down, notes: [] });
        arpeggios.get(key).notes.push(n);
      }
    }
  }

  // Roll arpeggiated chords: bottom → top (or top → bottom), keeping the
  // release times, starting on the beat.
  for (const { down, notes: chord } of arpeggios.values()) {
    if (chord.length < 2) continue;
    chord.sort((x, y) => (down ? y.midi - x.midi : x.midi - y.midi));
    const shortest = Math.min(...chord.map((n) => n.d));
    const step = Math.min(ARPEGGIO_STEP, (shortest * 0.5) / (chord.length - 1));
    chord.forEach((n, j) => {
      const delay = step * j;
      n.t += delay;
      n.d = Math.max(0.02, n.d - delay);
    });
  }

  // Pedal.
  const pedal = [];
  for (const e of pedalEv) {
    const t = tm.sec(e.q);
    if (e.type === 'start') pedal.push({ t, down: true });
    else if (e.type === 'stop') pedal.push({ t, down: false });
    else if (e.type === 'change') { pedal.push({ t, down: false }); pedal.push({ t: t + PEDAL_GAP, down: true }); }
  }
  pedal.sort((a, b) => a.t - b.t || a.down - b.down);
  const pedalOut = [];
  let isDown = false;
  let lastUp = -Infinity;
  for (const p of pedal) {
    if (p.down) {
      if (isDown) {
        // Pedal pressed again while down: a re-pedal (change).
        pedalOut.push({ t: p.t, down: false });
        lastUp = p.t;
      }
      const t = p.t - lastUp < PEDAL_GAP ? lastUp + PEDAL_GAP : p.t;
      pedalOut.push({ t, down: true });
      isDown = true;
    } else if (isDown) {
      pedalOut.push({ t: p.t, down: false });
      lastUp = p.t;
      isDown = false;
    }
  }
  pedalOut.sort((a, b) => a.t - b.t);

  // Tempo list (quarter bpm) in seconds; ramps sampled every quarter note.
  const tempos = [];
  for (const s of segs) {
    if (s.q1 - s.q0 < EPS && tempos.length) continue;
    if (Math.abs(s.b1 - s.b0) < 1e-9) tempos.push({ t: tm.sec(s.q0), bpm: s.b0 });
    else {
      for (let q = s.q0; q < s.q1 - EPS; q += 1) {
        tempos.push({ t: tm.sec(q), bpm: s.b0 + ((s.b1 - s.b0) * (q - s.q0)) / (s.q1 - s.q0) });
      }
    }
  }
  const temposOut = [];
  for (const t of tempos) {
    const last = temposOut[temposOut.length - 1];
    if (last && Math.abs(last.bpm - t.bpm) < 1e-6) continue;
    if (last && Math.abs(last.t - t.t) < 1e-9) { last.bpm = t.bpm; continue; }
    temposOut.push({ t: t.t, bpm: Math.round(t.bpm * 1000) / 1000 });
  }

  const measures = pm.map((P, k) => ({
    t: measureStarts[k],
    number: P.m.number,
    index: P.index,
    page: P.m.page,
    system: P.m.system,
  }));

  return {
    title: score.meta.title,
    composer: score.meta.composer,
    notes,
    pedal: pedalOut,
    measures,
    pageCount: score.pageCount,
    tempos: temposOut,
    endTime: tm.sec(totalQ, true),
  };
}

// ------------------------------------------------------------------ tempo
function buildTempo(tempoEv, dashStops, totalQ, pickup) {
  // Tempo terms ("Allegro") only count where no explicit value was given.
  const explicit = new Set(tempoEv.filter((e) => e.type === 'set').map((e) => e.k));
  const evs = tempoEv
    .filter((e) => e.type !== 'term' || !explicit.has(e.k))
    .map((e) => (e.type === 'term' ? { ...e, type: 'set' } : { ...e }));
  evs.sort((a, b) => a.q - b.q || gradual(a) - gradual(b));
  // The first tempo mark governs from the start if it sits in the first
  // measure (or the first full measure after a pickup).
  const first = evs.find((e) => e.type === 'set');
  if (first && (first.k === 0 || (first.k === 1 && pickup)) && !evs.some((e) => e !== first && e.q < first.q && e.type !== 'set')) first.q = 0;
  evs.sort((a, b) => a.q - b.q || gradual(a) - gradual(b));

  const segs = [];
  let pos = 0;
  let cur = DEFAULT_BPM;
  let firstBpm = null;
  let before = null; // tempo before a rit./accel./meno mosso (for "a tempo")
  let ramp = null;
  const rampBpm = (q) => ramp.b0 + ((ramp.b1 - ramp.b0) * (Math.min(q, ramp.q1) - ramp.q0)) / (ramp.q1 - ramp.q0);
  const advance = (q) => {
    if (q <= pos + 1e-12) return;
    if (ramp) {
      const rEnd = Math.min(q, ramp.q1);
      if (rEnd > pos) segs.push({ q0: pos, q1: rEnd, b0: rampBpm(pos), b1: rampBpm(rEnd) });
      if (q >= ramp.q1) {
        cur = ramp.b1;
        ramp = null;
        if (q > rEnd) segs.push({ q0: rEnd, q1: q, b0: cur, b1: cur });
      }
    } else segs.push({ q0: pos, q1: q, b0: cur, b1: cur });
    pos = q;
  };
  evs.forEach((e, idx) => {
    advance(e.q);
    const now = ramp ? rampBpm(e.q) : cur;
    if (ramp) { cur = now; ramp = null; }
    switch (e.type) {
      case 'set': cur = e.bpm; if (firstBpm == null) firstBpm = e.bpm; before = null; break;
      case 'rel': if (before == null) before = now; cur = now * e.factor; break;
      case 'atempo': cur = before ?? now; before = null; break;
      case 'tempoI': cur = firstBpm ?? DEFAULT_BPM; before = null; break;
      case 'rit':
      case 'accel': {
        if (before == null) before = now;
        const target = clamp(now * e.factor, before * 0.5, before * 1.5);
        let end = totalQ;
        for (let j = idx + 1; j < evs.length; j++) if (evs[j].q > e.q + EPS) { end = Math.min(end, evs[j].q); break; }
        let dashEnd = null;
        if (e.dash != null) {
          const ds = dashStops.find((d) => d.part === e.part && d.number === e.dash && d.q > e.q + EPS);
          if (ds) dashEnd = ds.q;
        }
        end = Math.min(end, dashEnd != null ? Math.min(dashEnd, e.q + 32) : e.q + 8);
        if (end - e.q > EPS) ramp = { q0: e.q, q1: end, b0: now, b1: target };
        cur = now;
        break;
      }
      default: break;
    }
  });
  advance(Math.max(totalQ, pos + EPS));
  return { segs };
}
function gradual(e) { return e.type === 'rit' || e.type === 'accel' ? 1 : 0; }

function mergeStretches(list) {
  const s = list.filter((x) => x.q1 - x.q0 > EPS).sort((a, b) => a.q0 - b.q0);
  const out = [];
  for (const x of s) {
    const last = out[out.length - 1];
    if (last && x.q0 <= last.q1 + EPS) last.q1 = Math.max(last.q1, x.q1);
    else out.push({ q0: x.q0, q1: x.q1, f: FERMATA_FACTOR });
  }
  return out;
}

// --------------------------------------------------------------- dynamics
// A dynamic (or hairpin) applies to every staff of its part, unless another
// staff of the part has its own marking at the same moment — then each
// marking applies to its own staff only.
function buildDynamics(dynEv, wedgeEv, dashStops, earlyQ) {
  const levelSets = []; // { q, part, staff, level }
  const accents = []; // { q, part, staff, kind, value }
  for (const e of dynEv) {
    const v = e.value;
    if (v.level != null) levelSets.push({ q: e.q, part: e.part, staff: e.staff, level: v.level });
    else if (v.accent) {
      const a = v.accent;
      if (a === 'fp' || a === 'sfp' || a === 'sfzp' || a === 'sfpp' || a === 'pf') {
        const attack = a === 'fp' ? 96 : a === 'pf' ? 49 : 104;
        const after = a === 'sfpp' ? 33 : a === 'pf' ? 96 : 49;
        accents.push({ q: e.q, part: e.part, staff: e.staff, abs: attack });
        levelSets.push({ q: e.q, part: e.part, staff: e.staff, level: after });
      } else {
        const delta = a === 'sffz' ? 34 : a === 'rf' || a === 'rfz' ? 18 : 24;
        accents.push({ q: e.q, part: e.part, staff: e.staff, delta });
      }
    }
  }
  const firstQ = new Map();
  for (const e of levelSets) if (!(firstQ.get(e.part) <= e.q)) firstQ.set(e.part, e.q);
  for (const [part, q] of firstQ) {
    if (q > EPS && q <= earlyQ + EPS) {
      for (const e of levelSets.filter((x) => x.part === part && Math.abs(x.q - q) < EPS)) levelSets.push({ ...e, q: 0 });
    }
  }
  // Pair wedges with their stops.
  const ramps = [];
  const used = new Set();
  for (const w of wedgeEv) {
    if (w.type === 'stop') continue;
    let end = null;
    if (!w.word) {
      const stop = wedgeEv.find((x) => x.type === 'stop' && !used.has(x) && x.part === w.part && x.number === w.number && x.q >= w.q - EPS);
      if (stop) { used.add(stop); end = stop.q; }
    } else if (w.dash != null) {
      const ds = dashStops.find((d) => d.part === w.part && d.number === w.dash && d.q > w.q + EPS);
      if (ds) end = ds.q;
    }
    if (end == null) {
      const next = levelSets.filter((s) => s.part === w.part && s.q > w.q + EPS && s.q <= w.q + 16).sort((a, b) => a.q - b.q)[0];
      end = next ? next.q : w.q + (w.word ? 8 : 4);
    }
    if (end - w.q < EPS) end = w.q + 1;
    ramps.push({ q: w.q, q1: end, part: w.part, staff: w.staff, dir: w.type === 'crescendo' ? 1 : -1 });
  }

  const scoped = (list, part, staff) => list.filter((e) => {
    if (e.part !== part) return false;
    if (e.staff == null || e.staff === staff) return true;
    // Marking on another staff: applies here unless this staff has its own at that moment.
    return !list.some((o) => o !== e && o.part === part && o.staff === staff && Math.abs(o.q - e.q) < EPS);
  });

  const fns = new Map();
  const accentCache = new Map();
  const fnFor = (part, staff) => {
    const key = `${part}|${staff}`;
    if (fns.has(key)) return fns.get(key);
    const sets = scoped(levelSets, part, staff).sort((a, b) => a.q - b.q);
    const rs = scoped(ramps, part, staff);
    const items = [...sets.map((s) => ({ ...s, kind: 0 })), ...rs.map((r) => ({ ...r, kind: 1 }))]
      .sort((a, b) => a.q - b.q || a.kind - b.kind);
    const segs = [];
    const at = (q) => evalSegs(segs, q);
    for (const it of items) {
      if (it.kind === 0) { segs.push({ q0: it.q, q1: it.q, v0: it.level, v1: it.level }); continue; }
      const v0 = at(it.q);
      let q1 = it.q1;
      let v1 = null;
      const target = sets.find((s) => s.q > it.q + EPS && s.q <= q1 + 2);
      if (target) {
        if (target.q < q1) q1 = target.q;
        if ((it.dir > 0 && target.level > v0) || (it.dir < 0 && target.level < v0)) v1 = target.level;
      }
      if (v1 == null) v1 = clamp(v0 + 15 * it.dir, 1, 127);
      segs.push({ q0: it.q, q1, v0, v1 });
    }
    const fn = (q) => evalSegs(segs, q);
    fns.set(key, fn);
    return fn;
  };
  return {
    level: (part, staff, q) => fnFor(part, staff)(q),
    accent: (part, staff, q, v) => {
      const key = `${part}|${staff}`;
      if (!accentCache.has(key)) accentCache.set(key, scoped(accents, part, staff));
      for (const a of accentCache.get(key)) {
        if (Math.abs(a.q - q) > EPS) continue;
        if (a.abs != null) v = a.abs;
        else v = v + a.delta;
      }
      return v;
    },
  };
}

function evalSegs(segs, q) {
  let lo = 0, hi = segs.length - 1, idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segs[mid].q0 <= q + EPS) { idx = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (idx < 0) return DEFAULT_LEVEL;
  const s = segs[idx];
  if (s.q1 > s.q0 && q < s.q1) return s.v0 + ((s.v1 - s.v0) * (q - s.q0)) / (s.q1 - s.q0);
  return s.v1;
}

// ----------------------------------------------------------------- graces
function emitGraces(gs, tm, levelFor, out) {
  const P = gs.principal;
  const groups = gs.graces;
  const qP = P ? P.q : groups[groups.length - 1].q;
  const SP = tm.sec(qP);
  const first = groups[0].g.grace;
  const n = groups.length;
  let mode;
  if (first.stealFollow != null && P) mode = 'follow';
  else if (first.stealPrev != null) mode = 'prev';
  else if (!P || (gs.prev && gs.prev.trill && Math.abs(gs.prev.q1 - qP) < EPS)) mode = 'short'; // after-graces / trill ending
  else if (first.slash) mode = 'short';
  else mode = 'appog';

  let lens;
  let onBeat;
  const pSpan = P ? tm.sec(P.q + P.dur, true) - SP : 0;
  if (mode === 'follow') {
    lens = groups.map((x) => ((x.g.grace.stealFollow ?? first.stealFollow) / 100) * pSpan);
    onBeat = true;
  } else if (mode === 'prev') {
    const prevSpan = gs.prev ? tm.sec(gs.prev.q1, true) - tm.sec(gs.prev.q0) : 0.25;
    lens = groups.map((x) => ((x.g.grace.stealPrev ?? first.stealPrev) / 100) * prevSpan);
    onBeat = false;
  } else if (mode === 'short') {
    // About a 32nd note, kept within a natural-sounding range.
    const g32 = SP - tm.sec(qP - 0.125);
    const g = n >= 3 ? clamp(g32, 0.035, 0.07) : clamp(g32, 0.045, 0.085);
    lens = groups.map(() => g);
    onBeat = false;
  } else {
    // Appoggiatura: on the beat, written value, at most half the principal.
    const sumQ = groups.reduce((s, x) => s + x.g.grace.typeQ, 0);
    const scale = Math.min(1, (P.dur / 2) / sumQ);
    let cq = 0;
    lens = groups.map((x) => {
      const a = tm.sec(qP + cq * scale);
      cq += x.g.grace.typeQ;
      return tm.sec(qP + cq * scale) - a;
    });
    onBeat = true;
  }
  lens = lens.map((l) => Math.max(0.02, l));
  let total = lens.reduce((s, l) => s + l, 0);
  if (!onBeat && SP - total < 0) onBeat = !!P; // no room before the very start
  if (onBeat && P && total > pSpan * 0.9) {
    const f = (pSpan * 0.9) / total;
    lens = lens.map((l) => l * f);
    total = pSpan * 0.9;
  }
  let t = onBeat ? SP : Math.max(0, SP - total);
  groups.forEach((x, j) => {
    for (const note of x.g.notes) {
      const level = levelFor(x.g.part, note.staff, qP);
      out.push({
        t, d: lens[j] + GRACE_OVERLAP, midi: note.midi, v: clamp(Math.round(level * (onBeat ? 1 : 0.85)), 1, 127),
        part: x.g.part, staff: note.staff, voice: x.g.voice, measure: gs.k,
      });
    }
    t += lens[j];
  });
  if (onBeat && P) for (const r of P.notes) r.shift = Math.max(r.shift, total);
}

// -------------------------------------------------------------- ornaments
function emitOrnament(r, S, span, d, v, base, out) {
  const o = r.orn;
  const main = r.midi;
  const soft = clamp(Math.round(v * 0.85), 1, 127);
  const push = (midi, t, dur, vel) => out.push({ ...base, midi, t, d: Math.max(0.02, dur), v: vel });
  const tail = (t) => Math.max(0.03, S + d - t); // last note keeps the articulation
  let type = o.type;
  if (type === 'trill-mark' && span < 0.2) type = 'inverted-mordent';
  if (type === 'trill-mark') {
    let count = Math.max(3, Math.round(span * TRILL_RATE));
    // Always end on the main note.
    if (o.startUpper ? count % 2 === 1 : count % 2 === 0) count += 1;
    const sub = span / count;
    for (let j = 0; j < count; j++) {
      const upperNow = o.startUpper ? j % 2 === 0 : j % 2 === 1;
      const t = S + j * sub;
      push(upperNow ? o.upper : main, t, j === count - 1 ? Math.max(sub, tail(t)) : sub, j === 0 ? v : soft);
    }
    return;
  }
  if (type === 'inverted-mordent' || type === 'mordent') {
    const aux = type === 'mordent' ? o.lower : o.upper;
    const g = Math.min(0.07, span / 4);
    push(main, S, g, v);
    push(aux, S + g, g, soft);
    push(main, S + 2 * g, tail(S + 2 * g), soft);
    return;
  }
  const inverted = type === 'inverted-turn' || type === 'delayed-inverted-turn';
  const first = inverted ? o.lower : o.upper;
  const third = inverted ? o.upper : o.lower;
  if (type === 'delayed-turn' || type === 'delayed-inverted-turn') {
    const g = Math.min(0.08, span / 8);
    const t0 = S + span - 4 * g;
    push(main, S, t0 - S, v);
    push(first, t0, g, soft);
    push(main, t0 + g, g, soft);
    push(third, t0 + 2 * g, g, soft);
    push(main, t0 + 3 * g, tail(t0 + 3 * g), soft);
    return;
  }
  // turn / inverted-turn on the beat
  const g = Math.min(0.08, span / 4);
  push(first, S, g, v);
  push(main, S + g, g, soft);
  push(third, S + 2 * g, g, soft);
  push(main, S + 3 * g, tail(S + 3 * g), soft);
}
