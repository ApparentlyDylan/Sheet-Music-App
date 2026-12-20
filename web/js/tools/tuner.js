// Chromatic tuner: microphone -> YIN-style autocorrelation pitch detection.
// Audio is processed in memory only; nothing is recorded or sent anywhere.
import { audioCtx, freqToMidi, noteName } from './audio.js';

let stream = null, analyser = null, raf = 0, buf = null;

export async function startTuner(onPitch, a4 = 440) {
  stopTuner();
  const ac = audioCtx();
  stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  const src = ac.createMediaStreamSource(stream);
  analyser = ac.createAnalyser();
  analyser.fftSize = 2048;
  src.connect(analyser);
  buf = new Float32Array(analyser.fftSize);
  let smooth = null;
  let last = 0;
  const loop = (now) => {
    raf = requestAnimationFrame(loop);
    if (now - last < 45) return; // ~20 Hz is plenty for a tuner and saves battery
    last = now;
    analyser.getFloatTimeDomainData(buf);
    const f = detect(buf, ac.sampleRate);
    if (!f) { onPitch(null); smooth = null; return; }
    smooth = smooth ? smooth * 0.7 + f * 0.3 : f;
    if (Math.abs(smooth - f) / f > 0.03) smooth = f; // jumped notes
    const m = freqToMidi(smooth, a4);
    const nearest = Math.round(m);
    onPitch({ freq: smooth, note: noteName(nearest), cents: Math.round((m - nearest) * 100), midi: nearest });
  };
  raf = requestAnimationFrame(loop);
}

export function stopTuner() {
  cancelAnimationFrame(raf);
  if (stream) for (const t of stream.getTracks()) t.stop();
  stream = null; analyser = null;
}

// YIN difference function with parabolic interpolation.
function detect(data, sr) {
  let rms = 0;
  for (let i = 0; i < data.length; i++) rms += data[i] * data[i];
  rms = Math.sqrt(rms / data.length);
  if (rms < 0.008) return null;
  const half = Math.floor(data.length / 2);
  const minTau = Math.floor(sr / 2000), maxTau = Math.min(half, Math.floor(sr / 50));
  const d = new Float32Array(maxTau + 1);
  for (let tau = 1; tau <= maxTau; tau++) {
    let sum = 0;
    for (let i = 0; i < half; i++) { const diff = data[i] - data[i + tau]; sum += diff * diff; }
    d[tau] = sum;
  }
  // cumulative mean normalized difference
  let running = 0;
  const cmnd = new Float32Array(maxTau + 1);
  for (let tau = 1; tau <= maxTau; tau++) {
    running += d[tau];
    cmnd[tau] = (d[tau] * tau) / (running || 1);
  }
  let tau = -1;
  for (let t = minTau; t <= maxTau; t++) {
    if (cmnd[t] < 0.12) {
      while (t + 1 <= maxTau && cmnd[t + 1] < cmnd[t]) t++;
      tau = t; break;
    }
  }
  if (tau < 0) return null;
  const x0 = cmnd[tau - 1] ?? cmnd[tau], x2 = cmnd[tau + 1] ?? cmnd[tau];
  const denom = 2 * (2 * cmnd[tau] - x2 - x0);
  const better = denom ? tau + (x2 - x0) / denom : tau;
  return sr / better;
}
