// Notation parser tests (run in the browser by tests/playback/run.mjs, or by
// opening tests/playback/test.html from a local server at the repo root).
import { parseNotation, isNotationFile } from '../../web/js/playback/notation.js';

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail: ok ? '' : detail });
const TOL = 0.001; // 1 ms
const near = (a, b, tol = TOL) => Math.abs(a - b) <= tol;

async function bytesOf(name) {
  const r = await fetch(`fixtures/${name}`);
  if (!r.ok) throw new Error(`fixture ${name}: HTTP ${r.status}`);
  return r.arrayBuffer();
}
async function load(name, filename = name) {
  return parseNotation(await bytesOf(name), filename);
}

// Compare notes field by field (numbers to 1 ms; v/midi/part exact).
function expectNotes(label, perf, exp) {
  const got = perf.notes;
  if (got.length !== exp.length) {
    check(`${label}: ${exp.length} notes`, false, `got ${got.length}: ${got.map((n) => `${n.midi}@${n.t}`).join(' ')}`);
    return;
  }
  const bad = [];
  exp.forEach((e, i) => {
    const a = got[i];
    for (const [k, want] of Object.entries(e)) {
      const ok = k === 't' || k === 'd' ? near(a[k], want) : a[k] === want;
      if (!ok) bad.push(`#${i} ${k}: got ${a[k]} want ${want}`);
    }
  });
  check(`${label}: notes exact (${exp.length})`, !bad.length, bad.slice(0, 6).join('; '));
}
function expectList(label, got, want, tol = TOL) {
  const ok = got.length === want.length && got.every((g, i) => (typeof want[i] === 'number' ? near(g, want[i], tol) : g === want[i]));
  check(label, ok, `got [${got.join(', ')}] want [${want.join(', ')}]`);
}

// Invariants every Performance must satisfy.
function sanity(label, p) {
  const errs = [];
  if (!Array.isArray(p.notes) || !p.notes.length) errs.push('no notes');
  p.notes.forEach((n, i) => {
    if (![n.t, n.d, n.midi, n.v].every(Number.isFinite)) errs.push(`#${i} non-finite`);
    if (!(n.d > 0)) errs.push(`#${i} d=${n.d}`);
    if (!Number.isInteger(n.midi) || n.midi < 21 || n.midi > 108) errs.push(`#${i} midi ${n.midi} outside piano range`);
    if (!Number.isInteger(n.v) || n.v < 1 || n.v > 127) errs.push(`#${i} v=${n.v}`);
    if (n.t < 0) errs.push(`#${i} t<0`);
    if (!Number.isInteger(n.measure) || !p.measures[n.measure]) errs.push(`#${i} measure ${n.measure}`);
    else {
      const m = p.measures[n.measure];
      const next = p.measures[n.measure + 1];
      if (n.t < m.t - 0.25 || (next && n.t > next.t + 0.001)) errs.push(`#${i} t=${n.t} outside its measure ${m.t}..${next?.t}`);
    }
    const prev = p.notes[i - 1];
    if (prev && (prev.t > n.t || (prev.t === n.t && prev.midi > n.midi))) errs.push(`#${i} not sorted`);
    if (prev && prev.t === n.t && prev.midi === n.midi) errs.push(`#${i} duplicate`);
    if (n.t + n.d > p.duration + 1e-6) errs.push(`#${i} ends after duration`);
  });
  p.measures.forEach((m, i) => {
    if (!Number.isFinite(m.t) || (i && m.t < p.measures[i - 1].t)) errs.push(`measure ${i} t=${m.t}`);
    if (typeof m.number !== 'string' || !Number.isInteger(m.index)) errs.push(`measure ${i} fields`);
  });
  p.pedal.forEach((e, i) => {
    if (!Number.isFinite(e.t) || (i && e.t < p.pedal[i - 1].t) || (i && e.down === p.pedal[i - 1].down)) errs.push(`pedal ${i}`);
  });
  p.tempos.forEach((e, i) => {
    if (!(e.bpm > 0) || (i && e.t < p.tempos[i - 1].t)) errs.push(`tempo ${i}`);
  });
  if (!(p.duration > 0)) errs.push('duration');
  check(`${label}: sane`, !errs.length, errs.slice(0, 5).join('; '));
}

const seq = (n, f) => Array.from({ length: n }, (_, i) => f(i));

async function run() {
  // ------------------------------------------------------------ hand-built
  {
    const p = await load('scale.musicxml');
    sanity('scale', p);
    const midis = [60, 62, 64, 65, 67, 69, 71, 72, 61, 58, 62, 63];
    expectNotes('scale', p, midis.map((midi, i) => ({ t: i * 0.5, d: 0.475, midi, v: 80, part: 0, staff: 1, voice: '1', measure: Math.floor(i / 4) })));
    expectList('scale: measure times', p.measures.map((m) => m.t), [0, 2, 4]);
    expectList('scale: measure numbers', p.measures.map((m) => m.number), ['1', '2', '3']);
    check('scale: no layout → page/system/pageCount null', p.pageCount === null && p.measures.every((m) => m.page === null && m.system === null));
    check('scale: title/composer', p.title === 'Scale' && p.composer === 'Test Composer', `${p.title} / ${p.composer}`);
    check('scale: default tempo 120', p.tempos.length === 1 && p.tempos[0].bpm === 120 && p.tempos[0].t === 0, JSON.stringify(p.tempos));
    check('scale: duration', near(p.duration, 5.975), String(p.duration));
    check('scale: no pedal', p.pedal.length === 0);
    // Content detection beats the extension; .mxl (deflate + container.xml, and stored without container).
    const asMid = await load('scale.musicxml', 'wrong-name.mid');
    check('detect: MusicXML named .mid', JSON.stringify(asMid) === JSON.stringify(p));
    const mxl1 = await load('scale-deflate.mxl');
    check('mxl: deflate + container.xml rootfile', JSON.stringify(mxl1) === JSON.stringify(p));
    const mxl2 = await load('scale-stored.mxl');
    check('mxl: stored, no container (fallback)', JSON.stringify(mxl2) === JSON.stringify(p));
  }
  {
    const p = await load('chords-staves.musicxml');
    sanity('chords', p);
    expectNotes('chords+backup/forward, 2 staves, metronome 60', p, [
      { t: 0, d: 3.9, midi: 48, staff: 2, voice: '5', v: 80 },
      { t: 0, d: 1.9, midi: 72, staff: 1, voice: '1', v: 80 },
      { t: 0, d: 1.9, midi: 76, staff: 1, voice: '1', v: 84 }, // melody lead on top chord note
      { t: 2, d: 0.95, midi: 52, staff: 2, voice: '6' },
      { t: 2, d: 0.95, midi: 79, staff: 1 },
      { t: 3, d: 0.95, midi: 55, staff: 2 },
      { t: 4, d: 1.425, midi: 74, measure: 1 },
      { t: 5.5, d: 0.475, midi: 76, measure: 1 },
    ]);
    expectList('chords: measure times', p.measures.map((m) => m.t), [0, 4]);
  }
  {
    const p = await load('ties.musicxml');
    sanity('ties', p);
    expectNotes('ties across barlines (<tie> and <tied>)', p, [
      { t: 0, d: 2 / 3 - 1 / 30, midi: 60 },
      { t: 2 / 3, d: 1.9, midi: 64, measure: 0 },
      { t: 8 / 3, d: 1.9, midi: 67, measure: 1 },
      // Unison C5 tied in two voices: no re-attack at the barline; staccato
      // on the last tied note shortens only that note (2 s held + ⅓ s).
      { t: 6, d: 2 + 1 / 3, midi: 72, measure: 3 },
    ]);
  }
  {
    const p = await load('repeat-endings.musicxml');
    sanity('repeats', p);
    const order = [0, 1, 2, 3, 1, 2, 4, 5, 6, 7, 5, 6, 7, 5, 6, 7];
    const pitch = [60, 62, 64, 65, 67, 69, 71, 72];
    expectList('repeats: unfolded measure order', p.measures.map((m) => m.index), order);
    expectList('repeats: printed numbers', p.measures.map((m) => m.number), order.map((i) => String(i + 1)));
    expectNotes('repeats: notes', p, order.map((idx, k) => ({ t: k, d: 0.95, midi: pitch[idx], measure: k })));
  }
  for (const f of ['dc-al-fine.musicxml', 'dc-al-fine-text.musicxml']) {
    const p = await load(f);
    sanity(f, p);
    const order = [0, 1, 0, 1, 2, 3, 0, 1];
    expectList(`${f}: D.C. al Fine order (no repeat after D.C.)`, p.measures.map((m) => m.index), order);
    expectNotes(`${f}: notes`, p, order.map((idx, k) => ({ t: k, midi: [60, 62, 64, 65][idx] })));
  }
  {
    const p = await load('ds-al-coda.musicxml');
    sanity('ds', p);
    const order = [0, 1, 2, 3, 1, 2, 4, 5];
    expectList('D.S. al Coda order', p.measures.map((m) => m.index), order);
    expectNotes('D.S. al Coda notes', p, order.map((idx, k) => ({ t: k, midi: [60, 62, 64, 65, 67, 69][idx] })));
  }
  {
    const p = await load('tempo-change.musicxml');
    sanity('tempo', p);
    const g = 2 / 3 * 0.95;
    expectNotes('tempo changes (sound, mid-measure metronome, dotted beat-unit)', p, [
      { t: 0, d: 0.95, midi: 60 }, { t: 1, d: 0.95, midi: 62 },
      { t: 2, d: 0.475, midi: 64 }, { t: 2.5, d: 0.475, midi: 65 },
      { t: 3, d: g, midi: 67 }, { t: 3 + 2 / 3, d: g, midi: 69 }, { t: 3 + 4 / 3, d: g, midi: 71 }, { t: 5, d: g, midi: 72 },
      { t: 5 + 2 / 3, d: 3.9, midi: 74 },
    ]);
    expectList('tempo: tempos[].t', p.tempos.map((x) => x.t), [0, 2, 3, 5 + 2 / 3]);
    expectList('tempo: tempos[].bpm', p.tempos.map((x) => x.bpm), [60, 120, 90, 60]);
    expectList('tempo: measure times', p.measures.map((m) => m.t), [0, 3, 5 + 2 / 3]);
  }
  {
    const p = await load('rit.musicxml');
    sanity('rit', p);
    // 120 → 90 bpm linearly over measure 2: t(4+x) = 2 − 8·ln(1 − x/16).
    const r = (x) => 2 - 8 * Math.log(1 - x / 16);
    const ts = [0, 0.5, 1, 1.5, r(0), r(1), r(2), r(3), r(4), r(4) + 0.5, r(4) + 1, r(4) + 1.5];
    expectList('rit. ramp then a tempo: onsets', p.notes.map((n) => n.t), ts);
    check('rit.: first ramp note d = 0.95 × span', near(p.notes[4].d, (r(1) - r(0)) * 0.95));
    expectList('rit.: tempos bpm', p.tempos.map((x) => x.bpm), [120, 112.5, 105, 97.5, 120]);
  }
  {
    const p = await load('dynamics-wedge.musicxml');
    sanity('dynamics', p);
    expectList('dynamics: velocities (p, cresc → f, accent, sfz, pp@sound 50, dim −15)', p.notes.map((n) => n.v),
      [49, 49, 49, 49, 49, 61, 73, 84, 108, 120, 96, 45, 45, 38, 30, 30], 0);
  }
  {
    const p = await load('articulations.musicxml');
    sanity('articulations', p);
    expectList('articulations: durations', p.notes.map((n) => n.d),
      [0.5, 0.95, 1.0, 0.3, 1.02, 1.02, 0.95, 0.95, 0.75, 0.5, 0.75, 0.95]);
    expectList('articulations: velocities', p.notes.map((n) => n.v), [80, 90, 80, 80, 80, 80, 80, 80, 80, 80, 80, 96], 0);
  }
  {
    const p = await load('grace.musicxml');
    sanity('grace', p);
    expectNotes('grace notes (acciaccatura, appoggiatura, steal-time-previous/following)', p, [
      { t: 0, d: 0.95, midi: 64 },
      { t: 0.915, d: 0.1, midi: 74, v: 68, measure: 0 },
      { t: 1, d: 0.95, midi: 72 },
      { t: 2, d: 0.515, midi: 71, v: 80 },
      { t: 2.5, d: 1.425, midi: 69 },
      { t: 4, d: 0.95, midi: 76 },
      { t: 4.5, d: 0.515, midi: 74, v: 68 },
      { t: 5, d: 0.95, midi: 72 },
      { t: 6, d: 1.015, midi: 77 },
      { t: 7, d: 0.95, midi: 76 },
    ]);
  }
  {
    const p = await load('triplets.musicxml');
    sanity('triplets', p);
    const a = 0.95 / 6, b = 0.95 / 3;
    expectNotes('triplets', p, [
      { t: 0, d: a, midi: 60 }, { t: 1 / 6, d: a, midi: 62 }, { t: 1 / 3, d: a, midi: 64 }, { t: 0.5, d: 0.475, midi: 65 },
      { t: 1, d: b, midi: 67 }, { t: 4 / 3, d: b, midi: 69 }, { t: 5 / 3, d: b, midi: 71 },
    ]);
  }
  {
    const p = await load('pickup.musicxml');
    sanity('pickup', p);
    expectNotes('pickup measure', p, [{ t: 0, d: 0.475, midi: 67 }, { t: 0.5, d: 1.425, midi: 72 }, { t: 2, d: 0.95, midi: 76 }]);
    expectList('pickup: measure times', p.measures.map((m) => m.t), [0, 0.5, 2]);
    expectList('pickup: numbers', p.measures.map((m) => m.number), ['0', '1', '2']);
  }
  {
    const p = await load('transpose.musicxml');
    sanity('transpose', p);
    expectNotes('transposing parts (Bb clarinet, tenor sax), 8va not double-applied', p, [
      { t: 0, midi: 60, part: 1, d: 1.9 }, { t: 0, midi: 72, part: 0, d: 0.95 }, { t: 1, midi: 84, part: 0 },
    ]);
  }
  {
    const p = await load('pedal.musicxml');
    sanity('pedal', p);
    expectList('pedal: times', p.pedal.map((e) => e.t), [0, 2, 2.04, 4, 5, 7]);
    expectList('pedal: states', p.pedal.map((e) => e.down), [true, false, true, false, true, false]);
  }
  {
    const p = await load('pages.musicxml');
    sanity('pages', p);
    expectList('pages: page per measure', p.measures.map((m) => m.page), [0, 0, 0, 1, 1, 1]);
    expectList('pages: system within page', p.measures.map((m) => m.system), [0, 0, 1, 0, 0, 1]);
    check('pages: pageCount 2', p.pageCount === 2, String(p.pageCount));
  }
  {
    const p = await load('fermata.musicxml');
    sanity('fermata', p);
    expectNotes('fermata ×1.7', p, [{ t: 0, d: 0.95, midi: 60 }, { t: 1, d: 1.615, midi: 62 }, { t: 2.7, d: 1.9, midi: 64 }]);
  }
  {
    const p = await load('ornaments.musicxml');
    sanity('ornaments', p);
    const sub = 2 / 17;
    const trill = seq(17, (j) => ({ t: j * sub, midi: j % 2 ? 72 : 71, v: j ? 68 : 80 }));
    trill[16].d = sub;
    expectNotes('ornaments: trill (G major), mordents, turn, accidentals, arpeggio', p, [
      ...trill,
      { t: 2, d: 0.07, midi: 76 }, { t: 2.07, d: 0.07, midi: 78 }, { t: 2.14, d: 0.81, midi: 76 },
      { t: 3, midi: 69 }, { t: 3.07, midi: 68 }, { t: 3.14, midi: 69 },
      { t: 4, midi: 76 }, { t: 4.08, midi: 74 }, { t: 4.16, midi: 72 }, { t: 4.24, d: 0.71, midi: 74 },
      { t: 5, midi: 73 },
      { t: 6, midi: 71 }, { t: 6.07, midi: 73 }, { t: 6.14, midi: 71 },
      { t: 7, d: 0.95, midi: 60 }, { t: 7.03, d: 0.92, midi: 64 }, { t: 7.06, d: 0.89, midi: 67 },
    ]);
  }
  {
    const p = await load('timewise.musicxml');
    sanity('timewise', p);
    expectNotes('score-timewise (2 parts, different divisions)', p, [
      { t: 0, d: 1.9, midi: 48, part: 1 }, { t: 0, d: 0.95, midi: 76, part: 0 }, { t: 1, d: 0.95, midi: 74 },
      { t: 2, d: 0.95, midi: 43, part: 1 }, { t: 2, d: 1.9, midi: 72, part: 0 }, { t: 3, d: 0.95, midi: 48 },
    ]);
    check('timewise: title', p.title === 'Timewise Duet' && p.composer === null, `${p.title}/${p.composer}`);
  }
  {
    const p = await load('tempo-pedal.mid');
    sanity('midi', p);
    expectNotes('MIDI: running status, vel-0 off, FIFO overlaps, tempo change, drums ignored', p, [
      { t: 0, d: 0.5, midi: 60, v: 100, part: 0, measure: 0 },
      { t: 0.5, d: 0.5, midi: 62, v: 90 },
      { t: 1, d: 0.25, midi: 64, v: 80 },
      { t: 1.25, d: 0.5, midi: 64, v: 70 },
      { t: 2, d: 1, midi: 67, v: 110, measure: 1 },
      { t: 3, d: 1, midi: 69, v: 100, part: 1, measure: 1 },
    ]);
    expectList('MIDI: pedal', p.pedal.map((e) => `${e.t}:${e.down}`), ['0:true', '2:false']);
    expectList('MIDI: tempos', p.tempos.map((e) => `${e.t}:${e.bpm}`), ['0:120', '2:60']);
    expectList('MIDI: 3/4 measures', p.measures.map((m) => m.t), [0, 1.5]);
    check('MIDI: title, layout null', p.title === 'MIDI Test' && p.pageCount === null && p.measures[0].page === null);
    check('MIDI: duration', near(p.duration, 4));
    const asXml = await load('tempo-pedal.mid', 'misnamed.xml');
    check('detect: MIDI named .xml', JSON.stringify(asXml) === JSON.stringify(p));
  }

  // ------------------------------------------------------------ edge cases
  {
    const p = await load('voltas-123.musicxml');
    sanity('voltas', p);
    expectList('volta "1, 2" with times=3, then "3"', p.measures.map((m) => m.index), [0, 1, 0, 1, 0, 2, 3]);
  }
  {
    const p = await load('after-jump.musicxml');
    expectList('repeat after-jump="yes" is taken again after D.C.', p.measures.map((m) => m.index), [0, 1, 0, 1, 2, 0, 1, 0, 1, 2]);
  }
  {
    const p = await load('fine-mid-measure.musicxml');
    sanity('fine-mid', p);
    expectList('Fine mid-measure: order', p.measures.map((m) => m.index), [0, 1, 2, 0, 1]);
    expectNotes('Fine mid-measure: notes stop at Fine', p, [
      { t: 0, midi: 60 }, { t: 1, midi: 62 }, { t: 1.5, midi: 64 }, { t: 2, midi: 65 }, { t: 3, midi: 60 }, { t: 4, midi: 62, d: 0.475 },
    ]);
  }
  {
    const p = await load('time-only.musicxml');
    sanity('time-only', p);
    expectNotes('sound time-only="2"', p, [
      { t: 0, midi: 60 }, { t: 1, midi: 62, d: 0.95 }, { t: 2, midi: 60 }, { t: 3, midi: 62, d: 1.9 }, { t: 5, midi: 64, d: 1.9 },
    ]);
  }
  {
    const p = await load('measure-repeat.musicxml');
    expectNotes('measure-repeat (simile) plays the pattern', p, [60, 62, 60, 62, 64, 65].map((midi, i) => ({ t: i * 0.5, midi, d: 0.475 })));
  }
  {
    const p = await load('tremolo-chord.musicxml');
    sanity('tremolo', p);
    expectNotes('single tremolo (16ths) + staccato on one chord note applies to the chord', p, [
      ...seq(8, (j) => ({ t: j * 0.25, d: 0.2125, midi: 60, v: j ? 75 : 80 })),
      { t: 2, d: 0.5, midi: 72 }, { t: 2, d: 0.5, midi: 76 }, { t: 2, d: 0.5, midi: 79 },
    ]);
  }
  {
    const p = await load('pickup-tempo.musicxml');
    expectNotes('tempo and dynamic in first full measure also govern the pickup', p, [{ t: 0, d: 0.95, midi: 67, v: 49 }, { t: 1, d: 2.9, midi: 72, v: 49 }]);
  }
  for (const f of ['latin1.musicxml', 'utf16.musicxml']) {
    const p = await load(f);
    check(`encoding: ${f}`, p.title === 'Rêverie' && p.notes.length === 1 && p.notes[0].midi === 60, String(p.title));
  }
  {
    const p = await load('entities.musicxml');
    check('ISO entities from the DTD (&eacute;)', p.title === 'Prélude & Fugue' && p.notes.length === 12, String(p.title));
  }
  {
    const p = await load('pedal-restart.musicxml');
    expectList('pedal pressed again = change', p.pedal.map((e) => `${e.t}:${e.down}`), ['0:true', '2:false', '2.04:true', '4:false']);
  }
  {
    const p = await load('rit-dashes.musicxml');
    sanity('rit-dashes', p);
    // 120 → 90 over q4..q6 (dashes), then held at 90.
    const r = (x) => 2 - 4 * Math.log((120 - 15 * x) / 120);
    expectList('rit. with dashes: onsets', p.notes.map((n) => n.t), [0, 0.5, 1, 1.5, r(0), r(1), r(2), r(2) + 2 / 3]);
  }
  {
    const p = await load('dynamics-staves.musicxml');
    sanity('dynamics-staves', p);
    const by = (staff) => p.notes.filter((n) => n.staff === staff).map((n) => n.v);
    expectList('dynamics per staff: RH', by(1), [49, 96, 96, 96, 100, 104, 108, 112], 0);
    expectList('dynamics per staff: LH (shared p, own mp, shared hairpin to ff)', by(2), [49, 64, 64, 64, 76, 88, 100, 112], 0);
  }

  // ---------------------------------------------------------------- errors
  const throws = async (label, fn, re) => {
    try { await fn(); check(label, false, 'did not throw'); } catch (e) { check(label, re.test(e.message), e.message); }
  };
  const enc = (s) => new TextEncoder().encode(s).buffer;
  await throws('error: no notes', () => load('empty.musicxml'), /^This MusicXML file has no notes$/);
  await throws('error: not notation', () => parseNotation(enc('hello world'), 'x.txt'), /not MusicXML or MIDI/);
  await throws('error: broken XML', () => parseNotation(enc('<score-partwise><part id="P1"><measure>'), 'x.musicxml'), /damaged/);
  await throws('error: other XML', () => parseNotation(enc('<html><body/></html>'), 'x.xml'), /not a MusicXML score/);
  await throws('error: opus', () => parseNotation(enc('<opus><title>x</title></opus>'), 'x.xml'), /opus/i);
  await throws('error: empty file', () => parseNotation(new ArrayBuffer(0), 'x.mid'), /empty/);
  await throws('error: truncated MIDI', () => parseNotation(new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 1, 1, 0xe0, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 0]).buffer, 'x.mid'), /no notes|damaged/);
  check('isNotationFile', ['a.musicxml', 'b.XML', 'c.mxl', 'd.mid', 'e.MIDI'].every(isNotationFile)
    && !['a.pdf', 'b.mp3', 'mid', '', null].some(isNotationFile));

  // ------------------------------------------------------------ real world
  // Expected unfolded measure counts were derived by hand from each file's
  // repeat/jump markup (see the comments).
  const real = [
    ['bach-bwv66.6.mxl', 10, null], // no repeats
    ['mozart-k545-exposition.mxl', 12, null],
    ['schumann-dichterliebe-2.xml', 18, null], // has "ritard."
    // pickup + A(16, volta 1 only)×2 + B(16 + voltas)×2 + A' 16 + C×2 + D×2
    ['joplin-maple-leaf-rag.mxl', 1 + 32 + 32 + 16 + 32 + 32, 4],
    // 1–8 ×2, 9–20, 21–28 ×2 (back to the double bar), 29–40, D.C. 1–20 (Fine)
    ['clara-schumann-polonaise-op1-1.mxl', 16 + 12 + 16 + 12 + 20, null],
    // 54 measures, D.S. (segno m13) al Fine (m42)
    ['handel-lascia-chio-pianga.mxl', 54 + 30, null],
    // backward repeats at m10, m85, m101 without forward repeats
    ['beethoven-op18-1-scherzo.mxl', 20 + 150 + 32 + 44, null],
    ['beach-prayer-of-a-tired-child.mxl', 31, null], // rit. … a tempo, 5 staves
    ['schubert-lindenbaum.mxl', 82, 6],
    ['chopin-prelude-w3c.musicxml', 1, null],
    ['faure-apres-un-reve-w3c.musicxml', 4, null],
  ];
  for (const [file, count, pages] of real) {
    let p;
    const t0 = performance.now();
    try { p = await load(`real/${file}`); } catch (e) { check(`${file}: parses`, false, e.message); continue; }
    const ms = performance.now() - t0;
    sanity(file, p);
    check(`${file}: ${count} measures unfolded`, p.measures.length === count, `got ${p.measures.length}`);
    if (pages != null) check(`${file}: pageCount ${pages}`, p.pageCount === pages, String(p.pageCount));
    const lastM = p.measures[p.measures.length - 1];
    check(`${file}: duration plausible`, p.duration > lastM.t && p.duration < lastM.t + 30 && p.duration < 1800, `${p.duration} (last measure at ${lastM.t})`);
    console.log(`  ${file}: ${p.notes.length} notes, ${p.measures.length} measures, ${p.duration.toFixed(1)} s, title=${JSON.stringify(p.title)}, parsed in ${ms.toFixed(0)} ms`);
    window.__real = window.__real || {};
    window.__real[file] = { notes: p.notes.length, measures: p.measures.length, duration: p.duration, title: p.title, composer: p.composer, tempos: p.tempos.length, pedal: p.pedal.length, pageCount: p.pageCount };
  }
}

run().catch((e) => check('test harness', false, e.stack || e.message)).finally(() => {
  const failed = results.filter((r) => !r.ok);
  document.getElementById('out').textContent = results.map((r) => `${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? `  — ${r.detail}` : ''}`).join('\n')
    + `\n\n${results.length - failed.length}/${results.length} passed`;
  window.__results = { done: true, results, real: window.__real || {} };
});
