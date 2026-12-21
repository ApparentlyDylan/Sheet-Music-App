// Import PDFs (and images via Darkroom) into the local library.
import { db, uid } from './db.js';
import { newScore, saveScore, state } from './store.js';
import { loadPdfBytes, pdfOutlineTitle } from './pdf.js';
import { toast } from './ui.js';

const MAX_BYTES = 500 * 1024 * 1024;

function looksLikePdf(bytes) {
  // %PDF- may be preceded by a little junk; search the first 1KB like most readers do.
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
  return head.includes('%PDF-');
}

function titleFromFilename(name) {
  return name.replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Untitled';
}

export async function importPdfFile(file, extra = {}) {
  if (file.size > MAX_BYTES) throw new Error(`${file.name} is larger than 500 MB`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  return importPdfBytes(bytes, file.name, extra);
}

export async function importPdfBytes(bytes, filename, extra = {}) {
  if (!looksLikePdf(bytes)) throw new Error(`${filename} is not a PDF`);
  let doc;
  try { doc = await loadPdfBytes(bytes); }
  catch (e) {
    if (e?.name === 'PasswordException') throw new Error(`${filename} is password-protected. Remove the password and try again.`);
    throw new Error(`${filename} could not be opened (${e.message || e})`);
  }
  const pageCount = doc.numPages;
  const metaTitle = await pdfOutlineTitle(doc);
  doc.loadingTask.destroy();
  const fileId = uid();
  await db.put('files', { id: fileId, blob: new Blob([bytes], { type: 'application/pdf' }), name: filename, size: bytes.byteLength });
  const title = extra.title || (metaTitle && metaTitle.length > 2 && !/^untitled|microsoft word|\.pdf$/i.test(metaTitle) ? metaTitle : titleFromFilename(filename));
  const score = newScore({ title, fileId, pageCount, ...extra });
  await saveScore(score);
  return score;
}

const NOTATION = /\.(musicxml|mxl|xml|mid|midi)$/i;
const baseName = (n) => n.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

export async function importFiles(files, onProgress) {
  const pdfs = files.filter(f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
  const notations = files.filter(f => !pdfs.includes(f) && NOTATION.test(f.name));
  const others = files.filter(f => !pdfs.includes(f) && !notations.includes(f));
  const out = [];
  const byName = new Map();
  let i = 0;
  for (const f of pdfs) {
    onProgress?.(++i, pdfs.length, f.name);
    try { const s = await importPdfFile(f); out.push(s); byName.set(baseName(f.name), s); }
    catch (e) { toast(e.message, 4000); }
  }
  // A MusicXML/MIDI file is attached to the PDF with the same name (or the only PDF
  // in this import, or an existing score with that title) so the score can be played.
  if (notations.length) {
    const { attachNotation } = await import('./tools/play.js');
    for (const nf of notations) {
      const key = baseName(nf.name);
      const target = byName.get(key) || (out.length === 1 && notations.length === 1 ? out[0] : null)
        || [...state.scores.values()].find(s => s.title.trim().toLowerCase() === key);
      if (!target) { toast(`Open the score for ${nf.name}, then attach it in Tools ▸ Play`, 4500); continue; }
      try { await attachNotation(target, nf); toast(`${nf.name} attached to “${target.title}” for playback`, 3000); }
      catch (e) { toast(e.message, 4500); }
    }
  }
  if (others.length && !others.every(f => f.type.startsWith('image/'))) toast('Only PDF, MusicXML and MIDI files can be imported here. Use Darkroom for photos.');
  return { scores: out, images: others.filter(f => f.type.startsWith('image/')) };
}

export function scoreCount() { return state.scores.size; }
