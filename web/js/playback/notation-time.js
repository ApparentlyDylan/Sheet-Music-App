// Quarter-note position → seconds, for a piecewise tempo function.
//
//  segs:      contiguous [{ q0, q1, b0, b1 }] covering [0, end): quarter-note
//             bpm interpolating linearly from b0 to b1 (b0 === b1 = constant).
//  stretches: non-overlapping [{ q0, q1, f }]: time in this span lasts f× longer
//             (fermatas).
//  pauses:    [{ q, sec }]: extra silence inserted at q (caesura). An onset at
//             exactly q comes after the pause; a note *ending* at q before it.
//
// Integral of 60/bpm over a linear bpm ramp is 60·L/(b1−b0)·ln(b1/b0), so the
// mapping is exact (no numeric integration).
export class TimeMap {
  constructor(segs, stretches = [], pauses = []) {
    if (!segs.length) segs = [{ q0: 0, q1: 1, b0: 120, b1: 120 }];
    this.firstBpm = segs[0].b0;
    const bounds = new Set();
    for (const s of segs) { bounds.add(s.q0); bounds.add(s.q1); }
    for (const s of stretches) { bounds.add(s.q0); bounds.add(s.q1); }
    const pts = [...bounds].filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
    const segAt = (q) => {
      let lo = 0, hi = segs.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (segs[mid].q0 <= q) lo = mid; else hi = mid - 1;
      }
      return segs[lo];
    };
    const bpmAt = (s, q) => (s.q1 > s.q0 ? s.b0 + ((s.b1 - s.b0) * (q - s.q0)) / (s.q1 - s.q0) : s.b0);
    const stretchAt = (q) => {
      for (const s of stretches) if (q >= s.q0 && q < s.q1) return s.f;
      return 1;
    };
    this.iv = [];
    let cum = 0;
    for (let k = 0; k + 1 < pts.length; k++) {
      const a = pts[k], b = pts[k + 1];
      if (b - a < 1e-12) continue;
      const mid = (a + b) / 2;
      const s = segAt(mid);
      const piece = { a, b, b0: bpmAt(s, a), b1: bpmAt(s, b), f: stretchAt(mid), cum };
      piece.len = this._integral(piece, b);
      cum += piece.len;
      this.iv.push(piece);
    }
    if (!this.iv.length) this.iv.push({ a: 0, b: 1, b0: this.firstBpm, b1: this.firstBpm, f: 1, cum: 0, len: 60 / this.firstBpm });
    const last = this.iv[this.iv.length - 1];
    this.endQ = last.b;
    this.endSec = last.cum + last.len;
    this.endBpm = last.b1;
    this.pauses = [...pauses].sort((x, y) => x.q - y.q);
  }

  _integral(p, x) {
    const L = p.b - p.a;
    const db = p.b1 - p.b0;
    if (Math.abs(db) < 1e-9) return (p.f * 60 * (x - p.a)) / p.b0;
    const k = db / L;
    return ((p.f * 60) / k) * Math.log((p.b0 + k * (x - p.a)) / p.b0);
  }

  // Seconds at quarter position q. isEnd: q is the end of a note (pauses at
  // exactly q are not included).
  sec(q, isEnd = false) {
    let t;
    const iv = this.iv;
    if (q <= iv[0].a) t = ((q - iv[0].a) * 60) / iv[0].b0;
    else if (q >= this.endQ) t = this.endSec + ((q - this.endQ) * 60) / this.endBpm;
    else {
      let lo = 0, hi = iv.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (iv[mid].a <= q) lo = mid; else hi = mid - 1;
      }
      const p = iv[lo];
      t = p.cum + this._integral(p, q);
    }
    for (const p of this.pauses) {
      if (p.q < q - 1e-9 || (!isEnd && Math.abs(p.q - q) <= 1e-9)) t += p.sec;
      else if (p.q > q) break;
    }
    return t;
  }
}
