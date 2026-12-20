// Sample-accurate metronome using a look-ahead scheduler on the audio clock.
import { audioCtx } from './audio.js';
import { state } from '../store.js';

export const metro = {
  bpm: 100,
  beats: 4,         // beats per bar (0 = no accent)
  subdiv: 1,        // 1 = quarter, 2 = eighths, 3 = triplets, 4 = sixteenths
  running: false,
  volume: 0.8,
  onBeat: null,     // (beatIndex, isAccent) => void
  silent: false,    // visual-only
};

let timer = null;
let nextTime = 0;
let tick = 0;
const LOOKAHEAD = 0.12;

function click(time, level) {
  const ac = audioCtx();
  const sound = state.settings.metronomeSound;
  const g = ac.createGain();
  g.connect(ac.destination);
  const vol = metro.volume * (level === 2 ? 1 : level === 1 ? 0.75 : 0.45);
  if (sound === 'wood') {
    const o = ac.createOscillator();
    o.type = 'triangle';
    o.frequency.setValueAtTime(level === 2 ? 1250 : 900, time);
    o.frequency.exponentialRampToValueAtTime(400, time + 0.04);
    g.gain.setValueAtTime(vol, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.06);
    o.connect(g); o.start(time); o.stop(time + 0.07);
  } else if (sound === 'beep') {
    const o = ac.createOscillator();
    o.type = 'sine';
    o.frequency.value = level === 2 ? 1760 : level === 1 ? 880 : 660;
    g.gain.setValueAtTime(0, time);
    g.gain.linearRampToValueAtTime(vol * 0.6, time + 0.003);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.09);
    o.connect(g); o.start(time); o.stop(time + 0.1);
  } else {
    // click: short filtered noise burst
    const len = Math.floor(ac.sampleRate * 0.03);
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 4);
    const src = ac.createBufferSource(); src.buffer = buf;
    const f = ac.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = level === 2 ? 3200 : 2000; f.Q.value = 1.2;
    g.gain.value = vol * 1.6;
    src.connect(f); f.connect(g); src.start(time);
  }
}

function schedule() {
  const ac = audioCtx();
  while (nextTime < ac.currentTime + LOOKAHEAD) {
    const perBeat = metro.subdiv;
    const beatIdx = Math.floor(tick / perBeat);
    const isBeat = tick % perBeat === 0;
    const isAccent = isBeat && metro.beats > 0 && beatIdx % metro.beats === 0;
    const level = isAccent ? 2 : isBeat ? 1 : 0;
    if (!metro.silent) click(nextTime, level);
    if (isBeat && metro.onBeat) {
      const delay = Math.max(0, (nextTime - ac.currentTime) * 1000);
      const b = metro.beats > 0 ? beatIdx % metro.beats : beatIdx;
      setTimeout(() => metro.onBeat?.(b, isAccent), delay);
    }
    nextTime += 60 / metro.bpm / perBeat;
    tick++;
  }
}

export function startMetronome() {
  if (metro.running) return;
  const ac = audioCtx();
  metro.running = true;
  tick = 0;
  nextTime = ac.currentTime + 0.06;
  schedule();
  timer = setInterval(schedule, 25);
  document.dispatchEvent(new Event('metronome'));
}

export function stopMetronome() {
  metro.running = false;
  clearInterval(timer);
  timer = null;
  document.dispatchEvent(new Event('metronome'));
}

export function toggleMetronome() { metro.running ? stopMetronome() : startMetronome(); }

export function setBpm(b) {
  metro.bpm = Math.max(20, Math.min(320, Math.round(b)));
  document.dispatchEvent(new Event('metronome'));
}

// Tap tempo: average of last taps within 2s gaps.
let taps = [];
export function tapTempo() {
  const now = performance.now();
  taps = taps.filter(t => now - t < 2500);
  taps.push(now);
  if (taps.length >= 2) {
    const gaps = [];
    for (let i = 1; i < taps.length; i++) gaps.push(taps[i] - taps[i - 1]);
    const avg = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    setBpm(60000 / avg);
  }
  return metro.bpm;
}

export const TEMPO_MARKS = [
  [40, 'Grave'], [50, 'Largo'], [60, 'Larghetto'], [66, 'Adagio'], [76, 'Andante'],
  [92, 'Moderato'], [108, 'Allegretto'], [120, 'Allegro'], [156, 'Vivace'], [176, 'Presto'], [200, 'Prestissimo'],
];
export function tempoMark(bpm) {
  let name = TEMPO_MARKS[0][1];
  for (const [b, n] of TEMPO_MARKS) if (bpm >= b) name = n;
  return name;
}
