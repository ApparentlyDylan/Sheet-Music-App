// Standard MIDI File (format 0/1) → Performance.
// Exact tick → seconds conversion across the merged tempo map; running
// status; note-on velocity 0 = note-off; overlapping same-pitch notes are
// closed first-in-first-out; CC64 sustain (≥ 64 = down); channel 10 (drums)
// ignored. Parts are (track, channel) pairs in order of first note.

function readVlq(bytes, p) {
  let v = 0;
  for (let k = 0; k < 4; k++) {
    const b = bytes[p.i++];
    if (b === undefined) throw new Error('This MIDI file is damaged (truncated data)');
    v = (v << 7) | (b & 0x7f);
    if (!(b & 0x80)) return v;
  }
  return v;
}

export function isMidi(bytes) {
  return bytes.length >= 4 && bytes[0] === 0x4d && bytes[1] === 0x54 && bytes[2] === 0x68 && bytes[3] === 0x64;
}

// RIFF-wrapped MIDI (.rmi): return the embedded SMF bytes or null.
export function unwrapRmid(bytes) {
  if (bytes.length < 20) return null;
  const s = (o) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (s(0) !== 'RIFF' || s(8) !== 'RMID') return null;
  for (let p = 12; p + 8 <= bytes.length;) {
    const size = bytes[p + 4] | (bytes[p + 5] << 8) | (bytes[p + 6] << 16) | (bytes[p + 7] << 24);
    if (s(p) === 'data') return bytes.subarray(p + 8, p + 8 + size);
    p += 8 + size + (size & 1);
  }
  return null;
}

export function parseMidi(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const str = (o) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (!isMidi(bytes)) throw new Error('This MIDI file is damaged (missing header)');
  const hlen = dv.getUint32(4);
  const format = dv.getUint16(8);
  const ntrks = dv.getUint16(10);
  const division = dv.getUint16(12);
  if (format > 2) throw new Error('This MIDI file uses an unknown format');
  if (format === 2) throw new Error('MIDI format 2 (independent sequences) is not supported');

  let ppq;
  let smpteTickSec = null;
  if (division & 0x8000) {
    const fpsByte = (division >> 8) & 0xff;
    const fps = 256 - fpsByte;
    const tpf = division & 0xff;
    smpteTickSec = 1 / ((fps === 29 ? 29.97 : fps) * tpf);
    ppq = Math.round(0.5 / smpteTickSec); // nominal beat for measure numbering only
  } else ppq = division || 480;

  const tempoEv = []; // { tick, uspq }
  const timeSigs = []; // { tick, num, den }
  const raw = []; // notes { tick, endTick, midi, vel, part }
  const cc = []; // { tick, ch, down }
  const parts = new Map();
  let title = null;
  let lastTick = 0;

  let p = 8 + hlen;
  for (let tr = 0; tr < ntrks && p + 8 <= bytes.length; tr++) {
    // Skip unknown chunks.
    while (p + 8 <= bytes.length && str(p) !== 'MTrk') p += 8 + dv.getUint32(p + 4);
    if (p + 8 > bytes.length) break;
    const len = dv.getUint32(p + 4);
    const end = Math.min(bytes.length, p + 8 + len);
    const cur = { i: p + 8 };
    let tick = 0;
    let status = 0;
    const open = new Map(); // `${ch}:${pitch}` → [{ tick, vel }]
    while (cur.i < end) {
      tick += readVlq(bytes, cur);
      const b = bytes[cur.i];
      if (b & 0x80) { status = b; cur.i++; } else if (!status) throw new Error('This MIDI file is damaged (bad running status)');
      const type = status & 0xf0;
      const ch = status & 0x0f;
      if (status === 0xff) {
        status = 0; // meta events cancel running status
        const metaType = bytes[cur.i++];
        const mlen = readVlq(bytes, cur);
        const d = bytes.subarray(cur.i, cur.i + mlen);
        cur.i += mlen;
        if (metaType === 0x51 && mlen >= 3) tempoEv.push({ tick, uspq: (d[0] << 16) | (d[1] << 8) | d[2] });
        else if (metaType === 0x58 && mlen >= 2) timeSigs.push({ tick, num: d[0], den: Math.pow(2, d[1]) });
        else if (metaType === 0x03 && title == null && (tr === 0 || format === 0)) {
          const t = new TextDecoder('utf-8').decode(d).replace(/\0/g, '').trim();
          if (t) title = t;
        } else if (metaType === 0x2f) break;
        continue;
      }
      if (status === 0xf0 || status === 0xf7) {
        status = 0;
        const slen = readVlq(bytes, cur);
        cur.i += slen;
        continue;
      }
      if (type === 0xc0 || type === 0xd0) { cur.i += 1; continue; }
      const d1 = bytes[cur.i++];
      const d2 = bytes[cur.i++];
      if (type === 0x90 && d2 > 0) {
        if (ch === 9) continue;
        const key = `${ch}:${d1}`;
        if (!open.has(key)) open.set(key, []);
        open.get(key).push({ tick, vel: d2 });
        const pk = `${tr}:${ch}`;
        if (!parts.has(pk)) parts.set(pk, parts.size);
      } else if (type === 0x80 || type === 0x90) {
        if (ch === 9) continue;
        const list = open.get(`${ch}:${d1}`);
        if (list && list.length) {
          const on = list.shift();
          raw.push({ tick: on.tick, endTick: tick, midi: d1, vel: on.vel, part: parts.get(`${tr}:${ch}`) });
        }
      } else if (type === 0xb0 && d1 === 64) {
        cc.push({ tick, ch, down: d2 >= 64 });
      }
    }
    lastTick = Math.max(lastTick, tick);
    for (const [key, list] of open) {
      const [ch, midi] = key.split(':').map(Number);
      for (const on of list) raw.push({ tick: on.tick, endTick: tick, midi, vel: on.vel, part: parts.get(`${tr}:${ch}`) });
    }
    p = end;
  }

  // Tempo map: tick → seconds.
  tempoEv.sort((a, b) => a.tick - b.tick);
  const map = [{ tick: 0, sec: 0, uspq: 500000 }];
  for (const e of tempoEv) {
    const last = map[map.length - 1];
    const sec = last.sec + ((e.tick - last.tick) * last.uspq) / 1e6 / ppq;
    if (e.tick === last.tick) last.uspq = e.uspq;
    else map.push({ tick: e.tick, sec, uspq: e.uspq });
  }
  const toSec = (tick) => {
    if (smpteTickSec != null) return tick * smpteTickSec;
    let lo = 0, hi = map.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (map[mid].tick <= tick) lo = mid; else hi = mid - 1;
    }
    const m = map[lo];
    return m.sec + ((tick - m.tick) * m.uspq) / 1e6 / ppq;
  };

  const notes = raw.map((n) => ({
    t: toSec(n.tick),
    d: n.endTick > n.tick ? toSec(n.endTick) - toSec(n.tick) : 0.05, // zero-length → audible blip
    midi: n.midi,
    v: Math.max(1, Math.min(127, n.vel)),
    part: n.part ?? 0,
    staff: 1,
    voice: null,
    measure: 0,
    _tick: n.tick,
  }));

  // Sustain: pedal is down while any channel holds it down.
  cc.sort((a, b) => a.tick - b.tick);
  const chDown = new Set();
  const pedal = [];
  for (const e of cc) {
    const was = chDown.size > 0;
    if (e.down) chDown.add(e.ch); else chDown.delete(e.ch);
    const now = chDown.size > 0;
    if (now !== was) pedal.push({ t: toSec(e.tick), down: now });
  }

  // Measures from time signatures (default 4/4).
  timeSigs.sort((a, b) => a.tick - b.tick);
  const endTick = raw.reduce((m, n) => Math.max(m, n.endTick), Math.max(lastTick, 1));
  const measureTicks = [];
  let ts = { num: 4, den: 4 };
  let si = 0;
  while (si < timeSigs.length && timeSigs[si].tick <= 0) ts = timeSigs[si++];
  for (let t = 0; t < endTick && measureTicks.length < 100000;) {
    measureTicks.push(t);
    let next = t + Math.max(1, Math.round((ts.num * 4 * ppq) / ts.den));
    if (si < timeSigs.length && timeSigs[si].tick < next) {
      next = Math.max(t + 1, timeSigs[si].tick);
    }
    while (si < timeSigs.length && timeSigs[si].tick <= next) ts = timeSigs[si++];
    t = next;
  }
  if (!measureTicks.length) measureTicks.push(0);
  const measures = measureTicks.map((tick, k) => ({ t: toSec(tick), number: String(k + 1), index: k, page: null, system: null }));
  for (const n of notes) {
    let lo = 0, hi = measureTicks.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (measureTicks[mid] <= n._tick) lo = mid; else hi = mid - 1;
    }
    n.measure = lo;
    delete n._tick;
  }

  const tempos = smpteTickSec != null ? [{ t: 0, bpm: 120 }] : map.map((m) => ({ t: m.sec, bpm: Math.round((60e6 / m.uspq) * 1000) / 1000 }));

  return { kind: 'midi', title, composer: null, notes, pedal, measures, pageCount: null, tempos };
}
