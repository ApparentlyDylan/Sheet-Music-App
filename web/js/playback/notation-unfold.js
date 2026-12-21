// Repeat / volta / D.C. / D.S. / coda / fine unfolding.
//
// Input: source measures from notation-musicxml.js. Output: performance order
// [{ index, pass, truncate? }] where `pass` is the repeat pass (1-based, used
// for time-only and volta numbers) and `truncate` (quarters) cuts a measure
// short at a mid-measure Fine.
//
// Conventions (standard engraving practice):
//  • A backward repeat without a matching forward repeat goes back to the end
//    of the previous repeated section, the nearest double/final bar line, or
//    the start of the piece.
//  • `times` = total number of plays; inside volta brackets the repeat is
//    taken until the highest ending number has been reached.
//  • After a D.C./D.S. jump, repeats are NOT taken again (unless
//    after-jump="yes") and only the last ending of each volta group is played.
//  • Fine and To Coda only apply after a jump. Each jump is taken once.

export function resolveJumpText(ms) {
  // Fallback for files that print jump instructions only as text/symbols,
  // without <sound> playback attributes. Only used per category when no
  // measure carries the corresponding <sound> attribute.
  const has = (f) => ms.some(f);
  const anySound = has((m) => m.dacapo || m.dalsegno || m.tocoda || m.coda || m.segno || m.fine != null);
  if (anySound) return;
  const re = {
    dc: /\b(d\.\s?c\.|da capo)/i,
    ds: /\b(d\.\s?s\.|dal segno)/i,
    fine: /^\s*fine\.?\s*$/i,
    tocoda: /\bto\s+coda\b/i,
    coda: /^\s*coda\s*$/i,
  };
  for (const m of ms) {
    for (const w of m.words) {
      if (re.dc.test(w.text)) m.dacapo = true;
      else if (re.ds.test(w.text)) m.dalsegno = 'segno';
      else if (re.fine.test(w.text)) m.fine = m.fine == null ? w.off : Math.min(m.fine, w.off);
      else if (re.tocoda.test(w.text)) m.tocoda = 'coda';
      else if (re.coda.test(w.text)) m.coda = 'coda';
    }
  }
  if (!has((m) => m.segno)) for (const m of ms) if (m.segnoSymbol) { m.segno = 'segno'; break; }
  const jumps = has((m) => m.dacapo || m.dalsegno);
  if (jumps) {
    const codaSyms = ms.filter((m) => m.codaSymbol).map((m) => m.index);
    // Two coda signs: the first marks "to coda", the last is the coda itself.
    if (!has((m) => m.tocoda) && codaSyms.length >= 2) ms[codaSyms[0]].tocoda = 'coda';
    if (!has((m) => m.coda) && codaSyms.length >= 1) {
      const last = codaSyms[codaSyms.length - 1];
      const tocodaIdx = ms.findIndex((m) => m.tocoda);
      if (last > tocodaIdx) ms[last].coda = 'coda';
    }
  }
  // "Fine" printed without any D.C./D.S. is just the end: harmless.
}

export function unfold(ms) {
  const N = ms.length;
  // Volta spans and groups.
  const endInfo = new Array(N).fill(null);
  for (let i = 0; i < N; i++) {
    if (!ms[i].endingStart) continue;
    let e = i;
    for (let j = i; j < N; j++) {
      if (ms[j].endingStop || ms[j].repeatBackward) { e = j; break; }
      if (j + 1 >= N || ms[j + 1].endingStart || ms[j + 1].repeatForward) { e = j; break; }
    }
    endInfo[i] = { start: i, end: e, numbers: ms[i].endingStart };
  }
  // Chain consecutive endings into groups.
  for (let i = 0; i < N; i++) {
    const info = endInfo[i];
    if (!info || info.group) continue;
    const group = { members: [info], max: Math.max(...info.numbers), all: new Set(info.numbers), afterJump: false };
    info.group = group;
    let cur = info;
    while (cur.end + 1 < N && endInfo[cur.end + 1] && !endInfo[cur.end + 1].group) {
      cur = endInfo[cur.end + 1];
      cur.group = group;
      group.members.push(cur);
      group.max = Math.max(group.max, ...cur.numbers);
      cur.numbers.forEach((n) => group.all.add(n));
    }
    for (const mem of group.members) {
      for (let k = mem.start; k <= mem.end; k++) if (ms[k].repeatBackward && ms[k].repeatBackward.afterJump) group.afterJump = true;
    }
    group.last = group.members[group.members.length - 1];
  }
  // Which ending (if any) contains measure k.
  const inEnding = new Array(N).fill(null);
  for (const info of endInfo) if (info) for (let k = info.start; k <= info.end; k++) inEnding[k] = info;

  const findTarget = (pred, from) => {
    for (let k = from; k < N; k++) if (pred(ms[k])) return k;
    for (let k = 0; k < from; k++) if (pred(ms[k])) return k;
    return -1;
  };

  const out = [];
  const LIMIT = Math.min(50000, N * 16 + 64);
  const used = new Set();
  let i = 0, pass = 1, sectionStart = 0, jumped = false, cameBack = false;
  let explicitStart = false; // section start set by a forward repeat sign
  while (i >= 0 && i < N && out.length < LIMIT) {
    const m = ms[i];
    if (m.repeatForward && !cameBack) { sectionStart = i; pass = 1; explicitStart = true; }
    cameBack = false;

    const info = endInfo[i];
    if (info) {
      const g = info.group;
      let play;
      if (jumped && !g.afterJump) play = info === g.last;
      // A pass number with no bracket of its own (e.g. times="3" over endings
      // 1 and 2) takes the last bracket; a lone "1." bracket is just skipped.
      else play = info.numbers.includes(pass) || (info === g.last && g.members.length > 1 && pass > g.max);
      if (!play) { i = info.end + 1; continue; }
    }

    out.push({ index: i, pass });

    const rb = m.repeatBackward;
    if (rb && (!jumped || rb.afterJump)) {
      let limit = rb.times ?? 2;
      const ei = inEnding[i];
      // Inside a volta: keep repeating until the highest ending is reached.
      if (ei) limit = Math.max(limit, ei.group.max);
      if (pass < limit) {
        pass++;
        i = sectionStart;
        cameBack = true;
        continue;
      }
      pass = 1;
      sectionStart = i + 1;
      explicitStart = false;
    } else if (rb) {
      sectionStart = i + 1; // repeat suppressed after a jump
      explicitStart = false;
    } else if (inEnding[i] && inEnding[i].end === i) {
      // Leaving a volta without a repeat: the volta group is finished.
      pass = 1;
      sectionStart = i + 1;
      explicitStart = false;
    } else if (m.sectionEnd && pass === 1 && !explicitStart) {
      sectionStart = i + 1;
    }

    if (jumped && m.fine != null) {
      if (m.fine > 1e-6 && m.fine < m.length - 1e-6) out[out.length - 1].truncate = m.fine;
      break;
    }
    if (jumped && m.tocoda && !used.has(`c${i}`)) {
      used.add(`c${i}`);
      let t = findTarget((x) => x.coda === m.tocoda && x.index > i, i + 1);
      if (t < 0) t = findTarget((x) => x.coda != null && x.index > i, i + 1);
      if (t > i) { i = t; pass = 1; sectionStart = t; explicitStart = false; continue; }
    }
    if (m.dacapo && !used.has(`j${i}`)) {
      used.add(`j${i}`);
      jumped = true;
      i = 0; pass = 1; sectionStart = 0; explicitStart = false;
      continue;
    }
    if (m.dalsegno && !used.has(`j${i}`)) {
      used.add(`j${i}`);
      let t = findTarget((x) => x.segno === m.dalsegno, 0);
      if (t < 0) t = findTarget((x) => x.segno != null, 0);
      if (t < 0) t = findTarget((x) => x.segnoSymbol, 0);
      if (t >= 0) {
        jumped = true;
        i = t; pass = 1; sectionStart = t; explicitStart = false;
        continue;
      }
    }
    i++;
  }
  return out;
}
