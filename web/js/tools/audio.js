// Shared Web Audio context (iOS requires it to be resumed from a user gesture).
let ctx = null;
export function audioCtx() {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

export const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

export function midiToFreq(m, a4 = 440) { return a4 * Math.pow(2, (m - 69) / 12); }
export function freqToMidi(f, a4 = 440) { return 69 + 12 * Math.log2(f / a4); }
export function noteName(m) { return NOTE_NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1); }

// A soft, organ-like tone built from a few harmonics.
export function playTone(freq, { duration = null, type = 'pipe', gain = 0.22 } = {}) {
  const ac = audioCtx();
  const out = ac.createGain();
  out.gain.value = 0;
  out.connect(ac.destination);
  const oscs = [];
  const partials = type === 'pipe' ? [[1, 1], [2, 0.35], [3, 0.12], [4, 0.05]]
    : type === 'piano' ? [[1, 1], [2, 0.5], [3, 0.22], [4, 0.12], [5, 0.06]]
      : [[1, 1]];
  for (const [mult, amp] of partials) {
    const o = ac.createOscillator();
    o.type = 'sine';
    o.frequency.value = freq * mult;
    const g = ac.createGain(); g.gain.value = amp / partials.length * 1.6;
    o.connect(g); g.connect(out);
    o.start();
    oscs.push(o);
  }
  const now = ac.currentTime;
  out.gain.setValueAtTime(0, now);
  if (type === 'piano') {
    out.gain.linearRampToValueAtTime(gain, now + 0.008);
    out.gain.exponentialRampToValueAtTime(gain * 0.35, now + 0.35);
    out.gain.exponentialRampToValueAtTime(0.0008, now + (duration || 2.2));
  } else {
    out.gain.linearRampToValueAtTime(gain, now + 0.04);
  }
  const stop = (fade = 0.08) => {
    const t = ac.currentTime;
    out.gain.cancelScheduledValues(t);
    out.gain.setValueAtTime(out.gain.value, t);
    out.gain.linearRampToValueAtTime(0, t + fade);
    for (const o of oscs) o.stop(t + fade + 0.02);
    setTimeout(() => out.disconnect(), (fade + 0.1) * 1000);
  };
  if (duration) setTimeout(() => stop(0.05), duration * 1000);
  return { stop };
}
