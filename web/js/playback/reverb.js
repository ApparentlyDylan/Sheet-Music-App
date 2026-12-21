// Concert-room reverb for the piano, built entirely in code (no IR files to
// download). The impulse response is stereo, decorrelated between channels,
// with a short pre-delay, a cluster of early reflections and an exponentially
// decaying diffuse tail whose high frequencies die away faster than the lows —
// the way a real wooden hall sounds around a grand piano.

// Small deterministic PRNG so the room sounds identical on every load.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// One-pole low-pass coefficient for cutoff fc at sample rate sr.
const onePole = (fc, sr) => 1 - Math.exp(-2 * Math.PI * fc / sr);

/**
 * Builds the impulse response.
 * @param {BaseAudioContext} ctx
 * @param {object} [o]
 * @param {number} [o.rt60=2.0]      reverb time of the mid band (s)
 * @param {number} [o.preDelay=0.02] gap before the first reflection (s)
 * @param {number} [o.seed=1]
 * @returns {AudioBuffer} stereo, energy-normalised (sum of squares = 1 per channel)
 */
export function makeImpulseResponse(ctx, o = {}) {
  const sr = ctx.sampleRate;
  const rt60 = o.rt60 ?? 2.0;
  const preDelay = o.preDelay ?? 0.02;
  const k = rt60 / 2.0;
  // Band edges (Hz) and their reverb times: warm lows, faster-dying highs.
  const edges = [250, 1500, 5000];
  const rts = [2.3 * k, 2.0 * k, 1.45 * k, 0.75 * k];
  const tailLen = Math.ceil(rts[0] * 1.15 * sr);
  const pre = Math.round(preDelay * sr);
  const length = pre + tailLen;
  const buf = ctx.createBuffer(2, length, sr);
  const a = edges.map((f) => onePole(f, sr));
  const decay = rts.map((rt) => Math.exp(-6.907755 / (rt * sr))); // per-sample -60 dB/rt
  const air = onePole(7000, sr);
  const hp = onePole(70, sr);

  for (let ch = 0; ch < 2; ch++) {
    const rnd = mulberry32((o.seed ?? 1) * 7919 + ch * 104729);
    const out = buf.getChannelData(ch);

    // Early reflections: sparse taps 2..80 ms after the pre-delay, different
    // per channel (this is most of what makes the stereo image wide).
    const er = new Float32Array(Math.ceil(0.1 * sr));
    const taps = 14;
    for (let i = 0; i < taps; i++) {
      const t = 0.002 + 0.078 * Math.pow((i + rnd()) / taps, 1.4);
      const n = Math.min(er.length - 1, Math.round(t * sr));
      const amp = 0.55 * Math.exp(-t / 0.045) * (0.55 + 0.45 * rnd());
      er[n] += rnd() < 0.5 ? -amp : amp;
    }

    // Diffuse tail: white noise split into 4 complementary bands, each with its
    // own decay rate, plus a gentle build-up over the first ~40 ms.
    const lp = [0, 0, 0];
    const env = [1, 1, 1, 1];
    let erLp = 0, hpState = 0;
    const build = 0.04 * sr;
    for (let n = 0; n < tailLen; n++) {
      const x = (rnd() * 2 - 1) + (rnd() * 2 - 1); // triangular-ish, zero mean
      lp[0] += a[0] * (x - lp[0]);
      const r1 = x - lp[0];
      lp[1] += a[1] * (r1 - lp[1]);
      const r2 = r1 - lp[1];
      lp[2] += a[2] * (r2 - lp[2]);
      const b3 = r2 - lp[2];
      let y = lp[0] * env[0] + lp[1] * env[1] + lp[2] * env[2] + b3 * env[3];
      for (let b = 0; b < 4; b++) env[b] *= decay[b];
      // smooth build-up of diffuse energy after the early reflections
      const u = n < build ? n / build : 1;
      y *= 0.35 * u * u * (3 - 2 * u);
      if (n < er.length) { erLp += air * (er[n] - erLp); y += erLp * 10; }
      // remove sub-bass rumble
      hpState += hp * (y - hpState);
      out[pre + n] = y - hpState;
    }
    // Fade the last 10% so the IR ends smoothly.
    const fade = Math.round(tailLen * 0.1);
    for (let i = 0; i < fade; i++) {
      const g = 0.5 + 0.5 * Math.cos(Math.PI * (i + 1) / fade);
      out[length - fade + i] *= g;
    }
  }
  // Energy normalise both channels together (keeps the L/R balance).
  let e = 0;
  for (let ch = 0; ch < 2; ch++) { const d = buf.getChannelData(ch); for (let i = 0; i < d.length; i++) e += d[i] * d[i]; }
  const s = 1 / Math.sqrt(e / 2 || 1);
  for (let ch = 0; ch < 2; ch++) { const d = buf.getChannelData(ch); for (let i = 0; i < d.length; i++) d[i] *= s; }
  return buf;
}

/**
 * Creates the reverb: input → high-pass (keeps the bass clean) → convolver → output.
 * The wet level is set by the caller on `output.gain`.
 */
export function createReverb(ctx, o = {}) {
  const input = ctx.createGain();
  const lowCut = ctx.createBiquadFilter();
  lowCut.type = 'highpass';
  lowCut.frequency.value = o.lowCut ?? 110;
  lowCut.Q.value = 0.6;
  const conv = ctx.createConvolver();
  conv.normalize = false; // the IR is already energy-normalised
  conv.buffer = makeImpulseResponse(ctx, o);
  const output = ctx.createGain();
  output.gain.value = 1;
  input.connect(lowCut);
  lowCut.connect(conv);
  conv.connect(output);
  return { input, output, convolver: conv };
}
