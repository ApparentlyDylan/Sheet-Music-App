// Minimal ZIP reader for compressed MusicXML (.mxl).
// Reads the central directory; supports STORED (0) and DEFLATE (8) entries,
// inflating with the platform DecompressionStream('deflate-raw').

const SIG_EOCD = 0x06054b50;
const SIG_CEN = 0x02014b50;
const SIG_LOC = 0x04034b50;

export function isZip(bytes) {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

export function listZip(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let p = bytes.length - 22; p >= Math.max(0, bytes.length - 22 - 65535); p--) {
    if (dv.getUint32(p, true) === SIG_EOCD) { eocd = p; break; }
  }
  if (eocd < 0) throw new Error('This .mxl file is damaged (no zip directory found)');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const entries = [];
  const utf8 = new TextDecoder('utf-8');
  for (let k = 0; k < count; k++) {
    if (p + 46 > bytes.length || dv.getUint32(p, true) !== SIG_CEN) throw new Error('This .mxl file is damaged (bad zip directory)');
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const usize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = utf8.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    entries.push({ name, method, csize, usize, local });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

export async function readZipEntry(bytes, entry) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const p = entry.local;
  if (dv.getUint32(p, true) !== SIG_LOC) throw new Error('This .mxl file is damaged (bad zip entry)');
  if (entry.csize === 0xffffffff) throw new Error('This .mxl file uses ZIP64, which is not supported');
  const start = p + 30 + dv.getUint16(p + 26, true) + dv.getUint16(p + 28, true);
  const data = bytes.subarray(start, start + entry.csize);
  if (entry.method === 0) return data;
  if (entry.method !== 8) throw new Error(`This .mxl file uses an unsupported compression method (${entry.method})`);
  if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot open compressed .mxl files');
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// Returns the bytes of the MusicXML root document inside an .mxl archive.
export async function extractMusicXml(bytes) {
  const entries = listZip(bytes);
  const byName = new Map(entries.map((e) => [e.name, e]));
  let root = null;
  const container = byName.get('META-INF/container.xml');
  if (container) {
    const xml = new TextDecoder('utf-8').decode(await readZipEntry(bytes, container));
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    for (const rf of doc.getElementsByTagName('rootfile')) {
      const path = rf.getAttribute('full-path');
      const type = rf.getAttribute('media-type');
      if (path && byName.has(path) && (!type || /musicxml|xml/i.test(type))) { root = byName.get(path); break; }
    }
  }
  if (!root) {
    root = entries.find((e) => !e.name.startsWith('META-INF/') && /\.(musicxml|xml)$/i.test(e.name) && !e.name.endsWith('/'));
  }
  if (!root) throw new Error('This .mxl file does not contain a MusicXML score');
  return readZipEntry(bytes, root);
}
