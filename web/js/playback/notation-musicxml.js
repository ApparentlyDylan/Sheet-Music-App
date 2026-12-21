// MusicXML reader: DOM → "source score" model (one entry per source measure,
// before repeats are unfolded). Timing inside a measure is kept in quarter
// notes (floats; divisions are converted on the fly so mid-piece <divisions>
// changes are harmless). Rendering to seconds happens in notation-render.js.
//
// Supports score-partwise and score-timewise (timewise is read through the
// same code path by treating each <measure><part> pair as a partwise measure).

const STEP = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const LETTERS = 'CDEFGAB';
const SHARP_ORDER = 'FCGDAEB';
const TYPE_Q = {
  maxima: 32, long: 16, breve: 8, whole: 4, half: 2, quarter: 1, eighth: 0.5,
  '16th': 0.25, '32nd': 0.125, '64th': 0.0625, '128th': 1 / 32, '256th': 1 / 64,
  '512th': 1 / 128, '1024th': 1 / 256,
};
const ACCIDENTAL_ALTER = {
  sharp: 1, natural: 0, flat: -1, 'double-sharp': 2, 'sharp-sharp': 2, 'flat-flat': -2,
  'double-flat': -2, 'natural-sharp': 1, 'natural-flat': -1, 'quarter-flat': -0.5,
  'quarter-sharp': 0.5, 'three-quarters-flat': -1.5, 'three-quarters-sharp': 1.5,
  'triple-sharp': 3, 'triple-flat': -3,
};

// MuseScore-like velocity levels (MIDI 1..127).
const DYNAMIC_LEVEL = {
  pppppp: 5, ppppp: 8, pppp: 12, ppp: 20, pp: 33, p: 49, mp: 64, mf: 80, f: 96,
  ff: 112, fff: 122, ffff: 126, fffff: 127, ffffff: 127, n: 5,
};
// Attack-only dynamics: velocity for the attacked notes only.
const ACCENT_DYNAMICS = new Set(['sf', 'sfz', 'sffz', 'fz', 'rf', 'rfz', 'sfzp', 'sfp', 'fp', 'pf', 'sfpp']);

const EPS = 1e-7;

// Semitone offset of an <alter>: microtones round to the nearest semitone,
// exact halves toward the written step (quarter-sharp D → D, 1.5 → +1).
export function roundAlter(a) {
  return Math.sign(a) * Math.round(Math.abs(a) - 1e-9);
}

// ---------------------------------------------------------------- DOM utils
function kid(el, name) {
  if (!el) return null;
  for (const c of el.children) if (c.localName === name) return c;
  return null;
}
function kids(el, name) {
  const out = [];
  if (!el) return out;
  for (const c of el.children) if (c.localName === name) out.push(c);
  return out;
}
function txt(el, name) {
  const c = kid(el, name);
  if (!c) return null;
  const s = c.textContent.trim();
  return s === '' ? null : s;
}
function numOf(s) {
  if (s == null) return null;
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
}
function num(el, name) { return numOf(txt(el, name)); }
function attrNum(el, name) { return el ? numOf(el.getAttribute(name)) : null; }
function yes(v) { return v === 'yes'; }

// "1, 2" / "1.,2." / "1-3" → [1,2,3]
export function parseNumberList(s) {
  const out = [];
  if (!s) return out;
  for (const part of String(s).split(/[,\s]+/)) {
    const p = part.replace(/\./g, '').trim();
    if (!p) continue;
    const range = p.match(/^(\d+)\s*-\s*(\d+)$/);
    if (range) {
      const a = +range[1], b = +range[2];
      for (let k = a; k <= b && k - a < 50; k++) out.push(k);
    } else if (/^\d+$/.test(p)) out.push(+p);
  }
  return out;
}

// ------------------------------------------------------------ XML decoding
export function decodeXml(bytes) {
  let enc = 'utf-8';
  let start = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
  else if (bytes[0] === 0xff && bytes[1] === 0xfe) enc = 'utf-16le';
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) enc = 'utf-16be';
  else if (bytes[0] === 0x3c && bytes[1] === 0x00) enc = 'utf-16le';
  else if (bytes[0] === 0x00 && bytes[1] === 0x3c) enc = 'utf-16be';
  else {
    // Honour <?xml encoding="..."?> (old Finale exports are often ISO-8859-1).
    const head = String.fromCharCode(...bytes.subarray(0, Math.min(200, bytes.length)));
    const m = head.match(/^\s*<\?xml[^>]*encoding\s*=\s*["']([A-Za-z0-9._-]+)["']/);
    if (m) enc = m[1].toLowerCase();
  }
  let dec;
  try { dec = new TextDecoder(enc); } catch { dec = new TextDecoder('utf-8'); }
  return dec.decode(bytes.subarray(start));
}

export function parseXmlDocument(text) {
  let doc = parseXml(text);
  // Older files use ISO entities (&eacute; …) declared only in the external
  // DTD, which browsers do not load: resolve them and try again.
  if (!doc && /&[A-Za-z][A-Za-z0-9]*;/.test(text)) doc = parseXml(resolveNamedEntities(text));
  if (!doc) throw new Error('This MusicXML file is damaged (it is not well-formed XML)');
  return doc;
}
function parseXml(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (!doc.documentElement || doc.getElementsByTagName('parsererror').length) return null;
  return doc;
}
const XML_ENTITIES = new Set(['amp', 'lt', 'gt', 'quot', 'apos']);
function resolveNamedEntities(text) {
  const cache = new Map();
  return text.replace(/&([A-Za-z][A-Za-z0-9]*);/g, (all, name) => {
    if (XML_ENTITIES.has(name)) return all;
    if (!cache.has(name)) {
      const decoded = new DOMParser().parseFromString(`<!doctype html><body>&${name};`, 'text/html').body.textContent;
      cache.set(name, decoded === `&${name};` ? '' : [...decoded].map((c) => `&#${c.codePointAt(0)};`).join(''));
    }
    return cache.get(name);
  });
}

// ------------------------------------------------------------------- meta
function readMeta(root) {
  const work = kid(root, 'work');
  const workTitle = txt(work, 'work-title');
  const movTitle = txt(root, 'movement-title');
  let title = null;
  if (workTitle && movTitle && workTitle !== movTitle) title = `${workTitle} — ${movTitle}`;
  else title = workTitle || movTitle;
  let composer = null;
  const ident = kid(root, 'identification');
  for (const c of kids(ident, 'creator')) {
    if ((c.getAttribute('type') || '').toLowerCase() === 'composer' && c.textContent.trim()) {
      composer = c.textContent.trim();
      break;
    }
  }
  for (const credit of kids(root, 'credit')) {
    const type = txt(credit, 'credit-type');
    const words = kids(credit, 'credit-words').map((w) => w.textContent.trim()).filter(Boolean).join(' ');
    if (!words) continue;
    if (!title && type === 'title') title = words;
    if (!composer && type === 'composer') composer = words;
  }
  const clean = (s) => (s ? s.replace(/\s+/g, ' ').trim() || null : null);
  return { title: clean(title), composer: clean(composer) };
}

// --------------------------------------------------------- part collection
// Returns [{ id, measures: [{ attrEl, contentEl }] }] for both score types.
function collectParts(root) {
  const order = [];
  for (const sp of kids(kid(root, 'part-list'), 'score-part')) order.push(sp.getAttribute('id'));
  if (root.localName === 'score-partwise') {
    const parts = kids(root, 'part').map((p) => ({
      id: p.getAttribute('id'),
      measures: kids(p, 'measure').map((m) => ({ attrEl: m, contentEl: m })),
    }));
    return parts;
  }
  // score-timewise: <measure><part id>…</part></measure>
  const byId = new Map();
  const ensure = (id) => {
    if (!byId.has(id)) byId.set(id, { id, measures: [] });
    return byId.get(id);
  };
  for (const id of order) ensure(id);
  const measures = kids(root, 'measure');
  measures.forEach((m, i) => {
    for (const p of kids(m, 'part')) {
      const part = ensure(p.getAttribute('id'));
      part.measures[i] = { attrEl: m, contentEl: p };
    }
  });
  for (const part of byId.values()) {
    for (let i = 0; i < measures.length; i++) {
      if (!part.measures[i]) part.measures[i] = { attrEl: measures[i], contentEl: null };
    }
  }
  return [...byId.values()];
}

function keyAltersFromKey(keyEl) {
  const alters = {};
  for (const l of LETTERS) alters[l] = 0;
  const fifths = num(keyEl, 'fifths');
  if (fifths != null) {
    const n = Math.max(-7, Math.min(7, Math.trunc(fifths)));
    if (n > 0) for (let k = 0; k < n; k++) alters[SHARP_ORDER[k]] = 1;
    else for (let k = 0; k < -n; k++) alters[SHARP_ORDER[6 - k]] = -1;
  } else {
    // Non-traditional key: <key-step>/<key-alter> pairs.
    const steps = kids(keyEl, 'key-step');
    const alts = kids(keyEl, 'key-alter');
    steps.forEach((s, k) => {
      const letter = s.textContent.trim().toUpperCase();
      const a = alts[k] ? numOf(alts[k].textContent) : 0;
      if (letter in alters && a != null) alters[letter] = a;
    });
  }
  return alters;
}

function newMeasure(index) {
  return {
    index,
    number: String(index + 1),
    implicit: false,
    length: 0,
    nominal: 4,
    beatQ: 1,
    repeatForward: false,
    repeatBackward: null, // { times|null, afterJump }
    endingStart: null, // number[]
    endingStop: false,
    segno: null, coda: null, tocoda: null, dalsegno: null, dacapo: false, fine: null,
    segnoSymbol: false, codaSymbol: false, sectionEnd: false,
    words: [], // [{ text, off }] for jump-text fallbacks
    print: null, // { newPage, newSystem, blank }
    hasPrint: false,
    events: [],
  };
}

// --------------------------------------------------------------- the reader
export function readScore(doc) {
  const root = doc.documentElement;
  const rootName = root.localName;
  if (rootName === 'opus') throw new Error('MusicXML opus files (collections of scores) are not supported — open one of the scores it lists instead');
  if (rootName !== 'score-partwise' && rootName !== 'score-timewise') {
    throw new Error('This XML file is not a MusicXML score');
  }
  const meta = readMeta(root);
  const parts = collectParts(root);
  const count = parts.reduce((n, p) => Math.max(n, p.measures.length), 0);
  if (!count) throw new Error('This MusicXML file has no measures');
  const measures = Array.from({ length: count }, (_, i) => newMeasure(i));
  const partStaves = [];
  parts.forEach((p, pi) => {
    partStaves[pi] = readPart(p, pi, measures);
  });

  // Page/system layout (from <print> in any part).
  const hasLayout = measures.some((m) => m.hasPrint);
  let page = 0, system = 0;
  measures.forEach((m, i) => {
    if (i > 0 && m.print) {
      if (m.print.newPage) { page += 1 + m.print.blank; system = 0; }
      else if (m.print.newSystem) system += 1;
    }
    m.page = hasLayout ? page : null;
    m.system = hasLayout ? system : null;
  });
  return { meta, measures, partCount: parts.length, partStaves, pageCount: hasLayout ? page + 1 : null };
}

function readPart(part, pi, measures) {
  let divisions = 1;
  const staffSet = new Set([1]);
  let keys = { all: keyAltersFromKey(null) };
  let transposes = { all: { chromatic: 0, octave: 0, double: 0 } };
  let time = { nominal: 4, beatQ: 1 };
  let mRepeat = null; // { n } while a <measure-repeat> is active

  const keyFor = (staff) => keys[staff] || keys.all;
  const transFor = (staff) => transposes[staff] || transposes.all;

  for (let i = 0; i < measures.length; i++) {
    const M = measures[i];
    const slot = part.measures[i];
    if (pi === 0 || !M._numbered) {
      if (slot && slot.attrEl) {
        const num = slot.attrEl.getAttribute('number');
        if (num != null && num.trim() !== '') M.number = num.trim();
        M.implicit = yes(slot.attrEl.getAttribute('implicit'));
        M._numbered = true;
      }
    }
    const content = slot && slot.contentEl;
    let cursor = 0, maxPos = 0, lastOnset = 0;
    let group = null; // current chord group
    let lastSkipped = false; // last chord head was skipped (cue/unpitched/rest)
    let accidentals = {}; // `${step}${octave}` → alter, within this measure
    let pitchedNotes = 0;
    const ornamentGroups = [];

    const finishGroup = () => {
      if (group && group.ornNote) ornamentGroups.push(group);
      group = null;
    };

    const pushDyn = (q, staff, value, timeOnly) => {
      M.events.push({ kind: 'dyn', part: pi, staff, off: q, value, timeOnly });
    };

    const readSound = (snd, q, staff, ctx) => {
      if (!snd) return;
      const timeOnly = snd.getAttribute('time-only') ? parseNumberList(snd.getAttribute('time-only')) : null;
      const tempo = attrNum(snd, 'tempo');
      if (tempo != null && tempo > 0) {
        M.events.push({ kind: 'tempo', off: q, bpm: tempo, timeOnly });
        if (ctx) ctx.hasTempo = true;
      }
      const dyn = attrNum(snd, 'dynamics');
      if (dyn != null && dyn >= 0 && !(ctx && ctx.skipSoundDynamics)) {
        pushDyn(q, staff, { level: Math.max(1, Math.min(127, Math.round(dyn * 0.9))) }, timeOnly);
      }
      const dp = snd.getAttribute('damper-pedal');
      if (dp != null && !(ctx && ctx.hasPedal)) {
        const n = numOf(dp);
        const down = dp === 'yes' || (n != null && n >= 50);
        M.events.push({ kind: 'pedal', part: pi, off: q, type: down ? 'start' : 'stop', timeOnly });
      }
      if (yes(snd.getAttribute('dacapo'))) M.dacapo = true;
      const ds = snd.getAttribute('dalsegno');
      if (ds != null) M.dalsegno = ds.trim() || 'segno';
      const sg = snd.getAttribute('segno');
      if (sg != null) M.segno = sg.trim() || 'segno';
      const cd = snd.getAttribute('coda');
      if (cd != null) M.coda = cd.trim() || 'coda';
      const tc = snd.getAttribute('tocoda');
      if (tc != null) M.tocoda = tc.trim() || 'coda';
      if (snd.getAttribute('fine') != null) M.fine = M.fine == null ? q : Math.min(M.fine, q);
    };

    if (content) for (const c of content.children) {
      switch (c.localName) {
        case 'attributes': {
          const d = num(c, 'divisions');
          if (d != null && d > 0) divisions = d;
          const st = num(c, 'staves');
          if (st != null && st > 0) for (let s = 1; s <= st; s++) staffSet.add(s);
          for (const k of kids(c, 'key')) {
            const n = k.getAttribute('number');
            if (n) keys[n] = keyAltersFromKey(k);
            else keys = { all: keyAltersFromKey(k) };
          }
          for (const t of kids(c, 'time')) {
            const beatsStr = txt(t, 'beats');
            const bt = num(t, 'beat-type');
            if (beatsStr && bt) {
              const beats = beatsStr.split('+').reduce((a, b) => a + (parseFloat(b) || 0), 0);
              if (beats > 0) {
                const compound = beats % 3 === 0 && beats > 3 && bt >= 8;
                time = { nominal: (beats * 4) / bt, beatQ: compound ? 12 / bt : 4 / bt };
              }
            }
            break; // first <time> wins (others are for other staves)
          }
          for (const tr of kids(c, 'transpose')) {
            const dbl = kid(tr, 'double');
            const t = {
              chromatic: Math.round(num(tr, 'chromatic') || 0),
              octave: Math.round(num(tr, 'octave-change') || 0),
              double: dbl ? (yes(dbl.getAttribute('above')) ? 12 : -12) : 0,
            };
            const n = tr.getAttribute('number');
            if (n) transposes[n] = t;
            else transposes = { all: t };
          }
          for (const ms of kids(c, 'measure-style')) {
            const mr = kid(ms, 'measure-repeat');
            if (mr) {
              if (mr.getAttribute('type') === 'start') mRepeat = { n: Math.max(1, parseInt(mr.textContent, 10) || 1) };
              else if (mr.getAttribute('type') === 'stop') mRepeat = null;
            }
          }
          break;
        }
        case 'backup': {
          cursor = Math.max(0, cursor - (num(c, 'duration') || 0) / divisions);
          finishGroup();
          break;
        }
        case 'forward': {
          cursor += (num(c, 'duration') || 0) / divisions;
          if (cursor > maxPos) maxPos = cursor;
          finishGroup();
          break;
        }
        case 'note': {
          const isGrace = !!kid(c, 'grace');
          const isChord = !!kid(c, 'chord');
          const isCue = !!kid(c, 'cue');
          const isRest = !!kid(c, 'rest');
          const pitchEl = kid(c, 'pitch');
          const typeQ = TYPE_Q[txt(c, 'type')] ?? null;
          let durQ = 0;
          if (!isGrace) {
            const d = num(c, 'duration');
            if (d != null) durQ = d / divisions;
            else if (typeQ != null) {
              const dots = kids(c, 'dot').length;
              durQ = typeQ * (2 - Math.pow(0.5, dots));
            }
          }
          const onset = isChord ? lastOnset : cursor;
          if (!isChord) lastOnset = cursor;
          if (!isGrace && !isChord) {
            cursor += durQ;
            if (cursor > maxPos) maxPos = cursor;
          }
          const voice = txt(c, 'voice');
          const staff = Math.max(1, Math.round(num(c, 'staff') || 1));
          staffSet.add(staff);
          const notations = kids(c, 'notations');

          if (isRest || isCue || !pitchEl) {
            if (!isChord) { finishGroup(); lastSkipped = true; }
            // A fermata on a rest still lengthens time.
            if (isRest && !isCue && !isGrace && notations.some((n) => kid(n, 'fermata'))) {
              M.events.push({ kind: 'fermata', off: onset, dur: durQ });
            }
            if (isRest && !isCue && !isGrace) {
              M.events.push({ kind: 'rest', part: pi, voice, staff, off: onset, dur: durQ });
            }
            break;
          }
          if (isChord && lastSkipped) break; // chord member of a skipped head
          lastSkipped = false;

          const step = (txt(pitchEl, 'step') || 'C').toUpperCase();
          const alter = num(pitchEl, 'alter') || 0;
          const octave = num(pitchEl, 'octave') ?? 4;
          if (!(step in STEP)) break;
          accidentals[`${step}${octave}`] = alter;
          const written = (octave + 1) * 12 + STEP[step] + roundAlter(alter);
          const tr = transFor(staff);
          const midi = written + tr.chromatic + 12 * tr.octave;
          pitchedNotes++;

          const note = {
            midi, dur: durQ, staff, step, octave, alter,
            tieStart: false, tieStop: false,
            vAttr: attrNum(c, 'dynamics'),
          };
          for (const t of kids(c, 'tie')) {
            const ty = t.getAttribute('type');
            if (ty === 'start') note.tieStart = true;
            else if (ty === 'stop') note.tieStop = true;
          }

          // Group (chord) bookkeeping.
          if (!(isChord && group && !!group.grace === isGrace)) {
            finishGroup();
            group = {
              kind: 'group', part: pi, voice, staff, off: onset, dur: durQ,
              grace: null, notes: [],
              artic: {}, orn: null, ornNote: null, accMarks: {},
              fermata: false, caesura: false, breath: false,
              arpeggiate: null, slurStart: [], slurStop: [], tremolo: 0,
              dyns: [], measure: i,
            };
            if (isGrace) {
              const g = kid(c, 'grace');
              group.grace = {
                slash: yes(g.getAttribute('slash')),
                stealPrev: attrNum(g, 'steal-time-previous'),
                stealFollow: attrNum(g, 'steal-time-following'),
                typeQ: typeQ ?? 0.25,
              };
            }
            M.events.push(group);
          }
          group.dur = Math.max(group.dur, durQ);
          group.notes.push(note);
          if (tr.double) group.notes.push({ ...note, midi: midi + tr.double, vAttr: note.vAttr });

          for (const n of notations) {
            for (const x of n.children) {
              switch (x.localName) {
                case 'tied': {
                  const ty = x.getAttribute('type');
                  if (ty === 'start' || ty === 'continue') note.tieStart = true;
                  if (ty === 'stop' || ty === 'continue') note.tieStop = true;
                  break;
                }
                case 'slur': {
                  const ty = x.getAttribute('type');
                  const nr = x.getAttribute('number') || '1';
                  if (ty === 'start') group.slurStart.push(nr);
                  else if (ty === 'stop') group.slurStop.push(nr);
                  break;
                }
                case 'fermata': group.fermata = true; break;
                case 'arpeggiate': {
                  group.arpeggiate = {
                    down: x.getAttribute('direction') === 'down',
                    number: x.getAttribute('number'),
                  };
                  break;
                }
                case 'articulations':
                  for (const a of x.children) {
                    const nm = a.localName;
                    if (nm === 'caesura') group.caesura = true;
                    else if (nm === 'breath-mark') group.breath = true;
                    else group.artic[nm] = true;
                  }
                  break;
                case 'ornaments':
                  for (const o of x.children) {
                    const nm = o.localName;
                    if (nm === 'trill-mark' || nm === 'shake' || nm === 'mordent' || nm === 'inverted-mordent'
                      || nm === 'turn' || nm === 'inverted-turn' || nm === 'delayed-turn'
                      || nm === 'delayed-inverted-turn' || nm === 'haydn') {
                      if (!group.orn) {
                        group.orn = {
                          type: nm === 'shake' ? 'trill-mark' : nm === 'haydn' ? 'turn' : nm,
                          startUpper: o.getAttribute('start-note') === 'upper',
                          long: yes(o.getAttribute('long')),
                          placementBelow: o.getAttribute('placement') === 'below',
                        };
                        group.ornNote = note;
                        // Accidentals in force at this point of the measure.
                        group.accSnap = { ...accidentals };
                      }
                    } else if (nm === 'accidental-mark') {
                      const a = ACCIDENTAL_ALTER[o.textContent.trim()];
                      if (a != null) group.accMarks[o.getAttribute('placement') === 'below' ? 'below' : 'above'] = a;
                    } else if (nm === 'tremolo') {
                      const ty = o.getAttribute('type') || 'single';
                      if (ty === 'single' || ty === 'unmeasured') {
                        const marks = parseInt(o.textContent, 10);
                        group.tremolo = ty === 'unmeasured' ? 4 : Math.max(1, Math.min(4, marks || 3));
                      }
                    }
                  }
                  break;
                case 'dynamics': {
                  const val = parseDynamicsElement(x);
                  if (val) group.dyns.push(val);
                  break;
                }
                default: break;
              }
            }
          }
          break;
        }
        case 'direction': {
          finishGroup();
          let q = cursor;
          const off = kid(c, 'offset');
          if (off && yes(off.getAttribute('sound'))) q = Math.max(0, cursor + (numOf(off.textContent) || 0) / divisions);
          const staffN = num(c, 'staff');
          const staff = staffN != null ? Math.round(staffN) : null;
          const snd = kid(c, 'sound');
          const ctx = { hasTempo: false, hasPedal: false, skipSoundDynamics: false };
          const words = [];
          let metronome = null;
          let dashes = null;
          const dynVals = [];
          for (const dt of kids(c, 'direction-type')) {
            for (const x of dt.children) {
              switch (x.localName) {
                case 'dynamics': {
                  const v = parseDynamicsElement(x);
                  if (v) dynVals.push(v);
                  break;
                }
                case 'wedge': {
                  const ty = x.getAttribute('type');
                  if (ty === 'crescendo' || ty === 'diminuendo' || ty === 'stop') {
                    M.events.push({ kind: 'wedge', part: pi, staff, off: q, type: ty, number: x.getAttribute('number') || '1' });
                  }
                  break;
                }
                case 'pedal': {
                  const ty = x.getAttribute('type');
                  if (ty === 'start' || ty === 'stop' || ty === 'change') {
                    M.events.push({ kind: 'pedal', part: pi, off: q, type: ty });
                  }
                  ctx.hasPedal = true;
                  break;
                }
                case 'words': {
                  const t = x.textContent.trim();
                  if (t) words.push(t);
                  break;
                }
                case 'metronome': metronome = x; break;
                case 'segno': M.segnoSymbol = true; break;
                case 'coda': M.codaSymbol = true; break;
                case 'dashes': {
                  const ty = x.getAttribute('type');
                  const nr = x.getAttribute('number') || '1';
                  if (ty === 'start') dashes = nr;
                  else if (ty === 'stop') M.events.push({ kind: 'dashStop', part: pi, off: q, number: nr });
                  break;
                }
                default: break;
              }
            }
          }
          // Dynamics: <sound dynamics> (explicit playback value) wins for level
          // dynamics; accent-type dynamics (sf, fp…) use our own handling.
          if (dynVals.length) {
            const soundDyn = snd ? attrNum(snd, 'dynamics') : null;
            for (const v of dynVals) {
              if (v.level != null && soundDyn != null) v.level = Math.max(1, Math.min(127, Math.round(soundDyn * 0.9)));
              pushDyn(q, staff, v, null);
            }
            ctx.skipSoundDynamics = true;
          }
          readSound(snd, q, staff, ctx);
          if (!ctx.hasTempo && metronome) {
            const bpm = parseMetronome(metronome);
            if (bpm) { M.events.push({ kind: 'tempo', off: q, bpm, timeOnly: null }); ctx.hasTempo = true; }
          }
          if (words.length) {
            const text = words.join(' ');
            M.words.push({ text, off: q });
            classifyWords(text, q, staff, pi, M, ctx, dashes);
          }
          break;
        }
        case 'sound': readSound(c, cursor, null, null); break;
        case 'barline': {
          finishGroup();
          const loc = c.getAttribute('location') || 'right';
          const rep = kid(c, 'repeat');
          if (rep) {
            const dir = rep.getAttribute('direction');
            if (dir === 'forward') {
              if (loc === 'right' && i + 1 < measures.length) measures[i + 1].repeatForward = true;
              else if (loc !== 'middle') M.repeatForward = true;
            } else if (dir === 'backward' && loc !== 'middle') {
              const target = loc === 'left' && i > 0 ? measures[i - 1] : M;
              const times = attrNum(rep, 'times');
              target.repeatBackward = {
                times: times != null && times >= 1 ? Math.round(times) : null,
                afterJump: yes(rep.getAttribute('after-jump')),
              };
            }
          }
          const end = kid(c, 'ending');
          if (end) {
            const ty = end.getAttribute('type');
            if (ty === 'start') {
              const nums = parseNumberList(end.getAttribute('number') || end.textContent);
              if (nums.length && !M.endingStart) M.endingStart = nums;
            } else if (ty === 'stop' || ty === 'discontinue') M.endingStop = true;
          }
          if (kid(c, 'segno')) M.segnoSymbol = true;
          if (kid(c, 'coda')) M.codaSymbol = true;
          // Double/final bar lines delimit sections (a repeat with no forward
          // repeat sign goes back to the nearest one), e.g. a Trio that starts
          // after a double bar without its own start-repeat sign.
          const style = txt(c, 'bar-style');
          if (!rep && (style === 'light-light' || style === 'light-heavy' || style === 'heavy-heavy' || style === 'heavy-light')) {
            if (loc === 'right') M.sectionEnd = true;
            else if (loc === 'left' && i > 0) measures[i - 1].sectionEnd = true;
          }
          break;
        }
        case 'print': {
          M.hasPrint = true;
          const np = yes(c.getAttribute('new-page'));
          const ns = yes(c.getAttribute('new-system'));
          if (np || ns) {
            const blank = Math.max(0, parseInt(c.getAttribute('blank-page') || '0', 10) || 0);
            M.print = M.print || { newPage: false, newSystem: false, blank: 0 };
            M.print.newPage ||= np;
            M.print.newSystem ||= ns;
            M.print.blank = Math.max(M.print.blank, blank);
          }
          break;
        }
        default: break;
      }
    }
    finishGroup();

    // Diatonic neighbours for ornaments (uses key + accidentals in force).
    for (const g of ornamentGroups) {
      // Ornament on a chord: apply it to the top note (it is printed above).
      let target = g.ornNote;
      if (g.notes.length > 1) target = g.notes.reduce((a, b) => (b.midi > a.midi ? b : a));
      // Transposition offset of this note (sounding − written).
      const shift = target.midi - ((target.octave + 1) * 12 + STEP[target.step] + roundAlter(target.alter));
      const neighbour = (dir) => {
        const li = LETTERS.indexOf(target.step);
        let ni = li + dir, oct = target.octave;
        if (ni > 6) { ni = 0; oct++; }
        if (ni < 0) { ni = 6; oct--; }
        const letter = LETTERS[ni];
        const mark = g.accMarks[dir > 0 ? 'above' : 'below'];
        const alt = mark ?? g.accSnap[`${letter}${oct}`] ?? keyFor(target.staff)[letter] ?? 0;
        let m = (oct + 1) * 12 + STEP[letter] + roundAlter(alt) + shift;
        const d = (m - target.midi) * dir;
        if (d < 1 || d > 3) m = target.midi + 2 * dir; // sanity for odd spellings
        return m;
      };
      g.orn.target = target;
      g.orn.upper = neighbour(1);
      g.orn.lower = neighbour(-1);
      delete g.ornNote;
      delete g.accSnap;
    }

    // Simile (measure-repeat) measures: copy notes from the pattern measure.
    if (mRepeat && pitchedNotes === 0 && i - mRepeat.n >= 0) {
      const src = measures[i - mRepeat.n];
      for (const ev of src.events) {
        if (ev.kind === 'group' && ev.part === pi) {
          M.events.push({ ...ev, measure: i, notes: ev.notes.map((n) => ({ ...n })) });
          maxPos = Math.max(maxPos, ev.off + ev.dur);
        }
      }
    }

    M.length = Math.max(M.length, maxPos);
    if (pi === 0 || !M._timed) { M.nominal = time.nominal; M.beatQ = time.beatQ; M._timed = true; }
  }
  // Empty measures (no content in any part) last a full bar.
  for (const M of measures) {
    if (M.length < EPS) M.length = M.nominal;
  }
  return [...staffSet].sort((a, b) => a - b);
}

// <dynamics><p/></dynamics> / <other-dynamics>mfp</other-dynamics>
function parseDynamicsElement(el) {
  for (const x of el.children) {
    let name = x.localName;
    if (name === 'other-dynamics') name = x.textContent.trim().toLowerCase();
    if (ACCENT_DYNAMICS.has(name)) return { accent: name };
    if (name in DYNAMIC_LEVEL) return { level: DYNAMIC_LEVEL[name] };
  }
  return null;
}

// Quarter-note bpm from <metronome>, e.g. dotted quarter = 60 → 90.
function parseMetronome(el) {
  const units = kids(el, 'beat-unit');
  const pm = txt(el, 'per-minute');
  if (!units.length || !pm) return null;
  const m = pm.match(/\d+(?:\.\d+)?/);
  if (!m) return null;
  const perMin = parseFloat(m[0]);
  const unitQ = TYPE_Q[units[0].textContent.trim()];
  if (!unitQ || !(perMin > 0)) return null;
  // Count <beat-unit-dot> elements that belong to the first beat-unit.
  let dots = 0;
  let seen = false;
  for (const c of el.children) {
    if (c.localName === 'beat-unit') { if (seen) break; seen = true; } else if (c.localName === 'beat-unit-dot' && seen) dots++;
  }
  return perMin * unitQ * (2 - Math.pow(0.5, dots));
}

// Beats per minute for common tempo words (Italian, German, English).
const TEMPO_TERMS = [
  ['prestissimo', 200], ['presto', 176], ['vivacissimo', 170], ['vivace', 150], ['allegro', 132],
  ['allegretto', 112], ['moderato', 104], ['andantino', 90], ['andante', 80], ['adagietto', 74],
  ['adagio', 66], ['larghetto', 60], ['lento', 52], ['largo', 48], ['grave', 40],
  ['sehr schnell', 168], ['schnell', 144], ['rasch', 144], ['lebhaft', 132], ['bewegt', 116],
  ['mässig', 96], ['mäßig', 96], ['massig', 96], ['gehend', 84], ['sehr langsam', 44], ['langsam', 56],
  ['very fast', 168], ['fast', 144], ['quickly', 144], ['lively', 132], ['moderately', 100],
  ['moderate', 100], ['slowly', 60], ['slow', 60],
];

// Text directions that affect playback: rit./accel./a tempo, cresc./dim.,
// and tempo terms (only used when no explicit metronome value is given).
function classifyWords(text, q, staff, pi, M, ctx, dashes) {
  const t = text.toLowerCase().replace(/\s+/g, ' ');
  const molto = /\bmolto\b|\bmolt\.|\bassai\b/.test(t);
  const poco = /\bpoco\b|\bun poco\b/.test(t) && !/poco a poco/.test(t);
  if (/\b(a tempo|in tempo|tempo (i|1|primo)|tempo giusto)\b/.test(t)) {
    M.events.push({ kind: 'tempoWord', off: q, type: /tempo (i|1|primo)\b/.test(t) ? 'tempoI' : 'atempo' });
  } else if (/\b(rit|ritard|ritardando|rall|rallentando|riten|ritenuto|allargando|slentando|calando|morendo|smorzando)\b/.test(t)) {
    const factor = molto ? 0.65 : poco ? 0.85 : 0.75;
    M.events.push({ kind: 'tempoWord', off: q, type: 'rit', factor, dash: dashes, part: pi });
  } else if (/\b(accel|accelerando|stringendo|affrettando|incalzando)\b/.test(t)) {
    const factor = molto ? 1.3 : poco ? 1.1 : 1.2;
    M.events.push({ kind: 'tempoWord', off: q, type: 'accel', factor, dash: dashes, part: pi });
  } else if (/\b(meno mosso|meno)\b/.test(t) && !ctx.hasTempo) {
    M.events.push({ kind: 'tempoWord', off: q, type: 'rel', factor: 0.85 });
  } else if (/\b(più mosso|piu mosso|più moto|piu moto)\b/.test(t) && !ctx.hasTempo) {
    M.events.push({ kind: 'tempoWord', off: q, type: 'rel', factor: 1.15 });
  } else if (!ctx.hasTempo) {
    for (const [term, bpm] of TEMPO_TERMS) {
      if (new RegExp(`^(tempo di |molto |un poco |poco |nicht zu |sehr |ziemlich |etwas )?${term}(?![a-zäöüß])`).test(t)) {
        M.events.push({ kind: 'tempoTerm', off: q, beatBpm: bpm });
        break;
      }
    }
  }
  if (/\b(cresc|crescendo)\b/.test(t)) {
    M.events.push({ kind: 'dynWord', part: pi, staff, off: q, dir: 1, dash: dashes });
  } else if (/\b(dim|dimin|diminuendo|decresc|decrescendo)\b/.test(t)) {
    M.events.push({ kind: 'dynWord', part: pi, staff, off: q, dir: -1, dash: dashes });
  }
}


