// Full-library backup/restore as a standard .zip (stored, uncompressed —
// PDFs and audio are already compressed). Built from Blob parts so even
// large libraries don't need to fit in one ArrayBuffer.
import { db } from './db.js';
import { state, loadAll, emit } from './store.js';

const enc = new TextEncoder();

let CRC_TABLE = null;
function crcTable() {
  if (CRC_TABLE) return CRC_TABLE;
  CRC_TABLE = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    CRC_TABLE[n] = c >>> 0;
  }
  return CRC_TABLE;
}
async function crc32Blob(blob) {
  const t = crcTable();
  let c = 0xffffffff;
  const CH = 4 * 1024 * 1024;
  for (let off = 0; off < blob.size; off += CH) {
    const buf = new Uint8Array(await blob.slice(off, off + CH).arrayBuffer());
    for (let i = 0; i < buf.length; i++) c = t[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function u16(v) { return [v & 0xff, (v >>> 8) & 0xff]; }
function u32(v) { return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]; }

async function makeZip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, blob } of entries) {
    const nameBytes = enc.encode(name);
    const crc = await crc32Blob(blob);
    const size = blob.size;
    const local = new Uint8Array([
      ...u32(0x04034b50), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21),
      ...u32(crc), ...u32(size), ...u32(size), ...u16(nameBytes.length), ...u16(0),
    ]);
    parts.push(local, nameBytes, blob);
    central.push(new Uint8Array([
      ...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21),
      ...u32(crc), ...u32(size), ...u32(size), ...u16(nameBytes.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0),
      ...u32(offset),
    ]), nameBytes);
    offset += local.length + nameBytes.length + size;
  }
  const cdSize = central.reduce((a, p) => a + p.length, 0);
  const end = new Uint8Array([
    ...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(entries.length), ...u16(entries.length),
    ...u32(cdSize), ...u32(offset), ...u16(0),
  ]);
  return new Blob([...parts, ...central, end], { type: 'application/zip' });
}

async function readZip(blob) {
  const tailLen = Math.min(blob.size, 66000);
  const tail = new DataView(await blob.slice(blob.size - tailLen).arrayBuffer());
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Not a valid backup file');
  const count = tail.getUint16(eocd + 10, true);
  const cdSize = tail.getUint32(eocd + 12, true);
  const cdOff = tail.getUint32(eocd + 16, true);
  const cd = new DataView(await blob.slice(cdOff, cdOff + cdSize).arrayBuffer());
  const dec = new TextDecoder();
  const files = new Map();
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (cd.getUint32(p, true) !== 0x02014b50) throw new Error('Corrupt backup file');
    const method = cd.getUint16(p + 10, true);
    const csize = cd.getUint32(p + 20, true);
    const nlen = cd.getUint16(p + 28, true), xlen = cd.getUint16(p + 30, true), clen = cd.getUint16(p + 32, true);
    const lho = cd.getUint32(p + 42, true);
    const name = dec.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nlen));
    p += 46 + nlen + xlen + clen;
    if (method !== 0) throw new Error('Unsupported compression in backup (only files made by this app can be restored)');
    const lh = new DataView(await blob.slice(lho, lho + 30).arrayBuffer());
    const start = lho + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
    files.set(name, blob.slice(start, start + csize));
  }
  return files;
}

export async function createBackup(onProgress) {
  const [scores, bookmarks, setlists, annotations, audio, files] = await Promise.all([
    db.getAll('scores'), db.getAll('bookmarks'), db.getAll('setlists'), db.getAll('annotations'), db.getAll('audio'), db.getAll('files'),
  ]);
  const manifest = {
    app: 'stave', version: 1, created: new Date().toISOString(),
    settings: state.settings, scores, bookmarks, setlists, annotations,
    audio: audio.map(({ blob, ...rest }) => rest),
    files: files.map(({ blob, ...rest }) => rest),
  };
  const entries = [{ name: 'manifest.json', blob: new Blob([JSON.stringify(manifest)], { type: 'application/json' }) }];
  for (const f of files) entries.push({ name: `files/${f.id}.${f.kind === 'notation' ? 'notation' : 'pdf'}`, blob: f.blob });
  for (const a of audio) entries.push({ name: `audio/${a.id}`, blob: a.blob });
  onProgress?.('Packing ' + entries.length + ' items…');
  return makeZip(entries);
}

const ID_RE = /^[a-z0-9]{1,40}$/i;

export async function restoreBackup(blob, { replace = false } = {}) {
  const files = await readZip(blob);
  const mf = files.get('manifest.json');
  if (!mf) throw new Error('This is not a Stave backup');
  const manifest = JSON.parse(await mf.text());
  if (manifest.app !== 'stave') throw new Error('This is not a Stave backup');
  if (replace) for (const s of ['scores', 'files', 'annotations', 'bookmarks', 'setlists', 'audio', 'thumbs']) await db.clear(s);
  const ok = (x) => x && typeof x === 'object' && ID_RE.test(String(x.id ?? 'x'));
  for (const f of manifest.files || []) {
    if (!ok(f)) continue;
    const notation = f.kind === 'notation';
    const b = files.get(`files/${f.id}.${notation ? 'notation' : 'pdf'}`);
    if (b) await db.put('files', { ...f, blob: new Blob([b], notation ? {} : { type: 'application/pdf' }) });
  }
  for (const a of manifest.audio || []) {
    if (!ok(a)) continue;
    const b = files.get(`audio/${a.id}`);
    if (b) await db.put('audio', { ...a, blob: new Blob([b], { type: a.type || 'audio/mp4' }) });
  }
  await db.putMany('scores', (manifest.scores || []).filter(ok));
  await db.putMany('bookmarks', (manifest.bookmarks || []).filter(ok));
  await db.putMany('setlists', (manifest.setlists || []).filter(ok));
  await db.putMany('annotations', (manifest.annotations || []).filter(a => a && typeof a.key === 'string' && Array.isArray(a.items)));
  if (replace && manifest.settings) await db.put('kv', { key: 'settings', value: manifest.settings });
  await loadAll();
  emit('library', { type: 'restore' });
  emit('setlists', null);
  return { scores: (manifest.scores || []).length };
}
