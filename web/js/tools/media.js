// Audio tracks linked to scores + microphone recordings.
import { db, uid } from '../db.js';

export async function tracksFor(scoreId) {
  const all = await db.getAll('audio');
  return all.filter(a => a.scoreId === scoreId).sort((a, b) => a.created - b.created);
}

export async function addTrack(scoreId, file, kind = 'track') {
  if (!/^audio\//.test(file.type) && !/\.(mp3|m4a|aac|wav|aif|aiff|caf|ogg|flac)$/i.test(file.name)) throw new Error('Not an audio file');
  const rec = { id: uid(), scoreId, name: file.name.replace(/\.[^.]+$/, ''), blob: file, type: file.type, kind, created: Date.now() };
  await db.put('audio', rec);
  return rec;
}

// --- Player (single shared <audio> element) ---
export const player = {
  el: null, track: null, url: null, loopA: null, loopB: null, listeners: new Set(),
};
function ensure() {
  if (player.el) return player.el;
  const a = new Audio();
  a.preload = 'auto';
  a.preservesPitch = true; a.webkitPreservesPitch = true;
  a.addEventListener('timeupdate', () => {
    if (player.loopA != null && player.loopB != null && a.currentTime >= player.loopB) a.currentTime = player.loopA;
    emitP();
  });
  for (const ev of ['play', 'pause', 'ended', 'loadedmetadata', 'ratechange']) a.addEventListener(ev, emitP);
  player.el = a;
  return a;
}
function emitP() { for (const fn of player.listeners) fn(player); }
export function onPlayer(fn) { player.listeners.add(fn); return () => player.listeners.delete(fn); }

export function loadTrack(track) {
  const a = ensure();
  if (player.track?.id === track.id) return a;
  if (player.url) URL.revokeObjectURL(player.url);
  player.url = URL.createObjectURL(track.blob);
  player.track = track;
  player.loopA = player.loopB = null;
  a.src = player.url;
  emitP();
  return a;
}
export function playTrack(track) { const a = loadTrack(track); a.play().catch(() => {}); }
export function togglePlay() { const a = player.el; if (!a || !player.track) return; a.paused ? a.play().catch(() => {}) : a.pause(); }
export function stopPlayer() { if (player.el) { player.el.pause(); } }
export function unloadPlayer() {
  if (player.el) { player.el.pause(); player.el.removeAttribute('src'); player.el.load(); }
  if (player.url) URL.revokeObjectURL(player.url);
  player.url = null; player.track = null; emitP();
}

// --- Recorder ---
let mediaRec = null, chunks = [], recStream = null;
export const recorder = { recording: false, started: 0 };

export async function startRecording() {
  recStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const types = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'];
  const mimeType = types.find(t => window.MediaRecorder?.isTypeSupported?.(t)) || '';
  mediaRec = new MediaRecorder(recStream, mimeType ? { mimeType } : undefined);
  chunks = [];
  mediaRec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  mediaRec.start(1000);
  recorder.recording = true; recorder.started = Date.now();
}

export function stopRecording(scoreId, name) {
  return new Promise((resolve) => {
    if (!mediaRec) return resolve(null);
    mediaRec.onstop = async () => {
      const type = mediaRec.mimeType || 'audio/mp4';
      const blob = new Blob(chunks, { type });
      for (const t of recStream.getTracks()) t.stop();
      mediaRec = null; recStream = null; recorder.recording = false;
      const rec = { id: uid(), scoreId, name, blob, type, kind: 'recording', created: Date.now() };
      if (scoreId) await db.put('audio', rec);
      resolve(rec);
    };
    mediaRec.stop();
  });
}
