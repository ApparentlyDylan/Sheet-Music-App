// Builds the binary fixtures (MIDI and .mxl) from scratch:
//   node tests/playback/make-fixtures.mjs
// Uses only Node built-ins (zlib for deflate). Output is deterministic.
import { writeFileSync, readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

// ------------------------------------------------------------------ MIDI
const vlq = (n) => {
  const out = [n & 0x7f];
  while ((n >>= 7)) out.unshift((n & 0x7f) | 0x80);
  return out;
};
const str = (s) => [...s].map((c) => c.charCodeAt(0));
const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16 = (n) => [(n >>> 8) & 255, n & 255];
// events: [absTick, ...bytes]; written with delta times, in the given order.
function track(events) {
  const data = [];
  let last = 0;
  for (const [tick, ...bytes] of events) {
    data.push(...vlq(tick - last), ...bytes);
    last = tick;
  }
  data.push(...vlq(0), 0xff, 0x2f, 0x00);
  return [...str('MTrk'), ...u32(data.length), ...data];
}
const ppq = 480;
const t0 = track([
  [0, 0xff, 0x03, 9, ...str('MIDI Test')],
  [0, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20], // 500000 µs/q = 120 bpm
  [0, 0xff, 0x58, 0x04, 3, 2, 24, 8], // 3/4
  [1920, 0xff, 0x51, 0x03, 0x0f, 0x42, 0x40], // 1000000 µs/q = 60 bpm
]);
const t1 = track([
  [0, 0xb0, 64, 127], // sustain down
  [0, 0x99, 36, 100], // drum (channel 10) — ignored
  [0, 0x90, 60, 100], // C4
  [480, 60, 0], // running status note-on vel 0 = note-off
  [480, 62, 90], // D4 (running status)
  [960, 0x80, 62, 0], // D4 off
  [960, 0x90, 64, 80], // E4 #1
  [1200, 64, 70], // E4 #2 overlapping (running status)
  [1440, 0x80, 64, 0], // closes E4 #1 (FIFO)
  [1680, 0x80, 64, 0], // closes E4 #2
  [1920, 0xb0, 64, 0], // sustain up
  [1920, 0x90, 67, 110], // G4
  [2400, 0x80, 67, 64],
  [2400, 0x89, 36, 0],
]);
const t2 = track([
  [2400, 0x91, 69, 100], // A4 on channel 2
  [2880, 0x81, 69, 0],
]);
const midi = [...str('MThd'), ...u32(6), ...u16(1), ...u16(3), ...u16(ppq), ...t0, ...t1, ...t2];
writeFileSync(join(dir, 'tempo-pedal.mid'), Buffer.from(midi));

// ------------------------------------------------------------------- MXL
const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const le16 = (n) => [n & 255, (n >>> 8) & 255];
const le32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
function zip(files, method) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of files) {
    const data = Buffer.from(content);
    const comp = method === 8 ? deflateRawSync(data) : data;
    const nameB = Buffer.from(name);
    const crc = crc32(data);
    const head = [...le32(0x04034b50), ...le16(20), ...le16(0), ...le16(method), ...le16(0), ...le16(0x21),
      ...le32(crc), ...le32(comp.length), ...le32(data.length), ...le16(nameB.length), ...le16(0)];
    local.push(Buffer.from(head), nameB, comp);
    central.push(Buffer.from([...le32(0x02014b50), ...le16(20), ...le16(20), ...le16(0), ...le16(method), ...le16(0), ...le16(0x21),
      ...le32(crc), ...le32(comp.length), ...le32(data.length), ...le16(nameB.length), ...le16(0), ...le16(0), ...le16(0), ...le16(0),
      ...le32(0), ...le32(offset)]), nameB);
    offset += head.length + nameB.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.from([...le32(0x06054b50), ...le16(0), ...le16(0), ...le16(files.length), ...le16(files.length),
    ...le32(cd.length), ...le32(offset), ...le16(0)]);
  return Buffer.concat([...local, cd, end]);
}
const scale = readFileSync(join(dir, 'scale.musicxml'));
const container = `<?xml version="1.0" encoding="UTF-8"?>
<container><rootfiles><rootfile full-path="score/scale.musicxml" media-type="application/vnd.recordare.musicxml+xml"/></rootfiles></container>`;
// mimetype first (stored) as the spec suggests; a decoy .xml precedes the real root.
writeFileSync(join(dir, 'scale-deflate.mxl'), zip([
  ['mimetype', 'application/vnd.recordare.musicxml'],
  ['META-INF/container.xml', container],
  ['aaa-decoy.xml', '<not-a-score/>'],
  ['score/scale.musicxml', scale],
], 8));
// Stored entries, no container.xml: falls back to the first .musicxml file.
writeFileSync(join(dir, 'scale-stored.mxl'), zip([
  ['META-INF/', ''],
  ['scale.musicxml', scale],
], 0));
console.log('fixtures written');
