// Score parser for playback: MusicXML (.musicxml/.xml, compressed .mxl,
// partwise or timewise) and Standard MIDI Files → a timed Performance.
//
//   parseNotation(arrayBuffer, filename) → Promise<Performance>
//   isNotationFile(filename) → boolean
//
// Performance = {
//   title, composer,
//   notes:    [{ t, d, midi, v, part, staff, voice, measure }]  sorted by t, midi
//   pedal:    [{ t, down }]
//   measures: [{ t, number, index, page, system }]   performance (unfolded) order
//   pageCount, duration, tempos: [{ t, bpm }]
// }
// Times are seconds at the written tempo, repeats unfolded. `measure` indexes
// measures[]. `system` counts systems within the page (0 = top system).
// The format is detected from the file content, not only the extension.
import { decodeXml, parseXmlDocument, readScore } from './notation-musicxml.js';
import { resolveJumpText, unfold } from './notation-unfold.js';
import { render } from './notation-render.js';
import { isZip, extractMusicXml } from './notation-unzip.js';
import { isMidi, unwrapRmid, parseMidi } from './notation-midi.js';

const EXT = /\.(musicxml|xml|mxl|midi?)$/i;

export function isNotationFile(filename) {
  return typeof filename === 'string' && EXT.test(filename.trim());
}

export async function parseNotation(data, filename = '') {
  if (!data) throw new Error('No file data');
  const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
  if (!bytes.length) throw new Error('This file is empty');
  const name = String(filename || '').toLowerCase();

  let perf;
  const rmid = unwrapRmid(bytes);
  if (isMidi(bytes) || rmid) {
    perf = parseMidi(rmid || bytes);
  } else {
    let xmlBytes = bytes;
    if (isZip(bytes)) xmlBytes = await extractMusicXml(bytes);
    const text = decodeXml(xmlBytes);
    if (!/<(score-partwise|score-timewise|opus)[\s>/]/.test(text)) {
      if (/\.midi?$/.test(name)) throw new Error('This MIDI file is damaged (it has no MIDI header)');
      if (/\.mxl$/.test(name)) throw new Error('This .mxl file is damaged or is not compressed MusicXML');
      if (/^\s*</.test(text)) throw new Error('This XML file is not a MusicXML score');
      throw new Error('This file is not MusicXML or MIDI');
    }
    const score = readScore(parseXmlDocument(text));
    resolveJumpText(score.measures);
    perf = render(score, unfold(score.measures));
    perf.kind = 'musicxml';
  }
  return finalize(perf);
}

// Shared clean-up: valid ranges, one sounding note per key at a time (a piano
// cannot strike a key that is already down: an overlapping earlier note is
// released when the key is struck again; simultaneous duplicates merge),
// rounding, sorting and the overall duration.
function finalize(perf) {
  let notes = [];
  for (const n of perf.notes) {
    const midi = Math.round(n.midi);
    if (!(midi >= 0 && midi <= 127) || !Number.isFinite(n.t) || !Number.isFinite(n.d)) continue;
    notes.push({
      t: Math.max(0, n.t),
      d: Math.max(0.005, n.d),
      midi,
      v: Math.max(1, Math.min(127, Math.round(n.v) || 1)),
      part: n.part ?? 0,
      staff: n.staff ?? 1,
      voice: n.voice == null ? null : String(n.voice),
      measure: n.measure ?? 0,
    });
  }
  notes.sort((a, b) => a.midi - b.midi || a.t - b.t || b.d - a.d);
  const kept = [];
  let prev = null;
  for (const n of notes) {
    if (prev && prev.midi === n.midi) {
      if (n.t - prev.t < 0.001) { // same key struck twice at once: keep one
        prev.d = Math.max(prev.d, n.d);
        prev.v = Math.max(prev.v, n.v);
        continue;
      }
      if (prev.t + prev.d > n.t) prev.d = n.t - prev.t;
    }
    kept.push(n);
    prev = n;
  }
  const r6 = (x) => Math.round(x * 1e6) / 1e6;
  for (const n of kept) { n.t = r6(n.t); n.d = r6(n.d); }
  notes = kept.sort((a, b) => a.t - b.t || a.midi - b.midi);
  if (!notes.length) {
    throw new Error(perf.kind === 'midi' ? 'This MIDI file has no notes' : 'This MusicXML file has no notes');
  }

  const pedal = [];
  let down = false;
  for (const p of [...perf.pedal].sort((a, b) => a.t - b.t)) {
    if (!!p.down === down) continue;
    down = !!p.down;
    pedal.push({ t: r6(Math.max(0, p.t)), down });
  }

  const duration = r6(notes.reduce((m, n) => Math.max(m, n.t + n.d), 0));
  const measures = perf.measures.map((m) => ({
    t: r6(m.t), number: String(m.number), index: m.index, page: m.page ?? null, system: m.system ?? null,
  }));
  const tempos = (perf.tempos.length ? perf.tempos : [{ t: 0, bpm: 120 }]).map((x) => ({ t: r6(x.t), bpm: x.bpm }));
  return {
    title: perf.title || null,
    composer: perf.composer || null,
    notes,
    pedal,
    measures,
    pageCount: perf.pageCount ?? null,
    duration,
    tempos,
  };
}
