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

export async function importFiles(files, onProgress) {
  const pdfs = files.filter(f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
  const others = files.filter(f => !pdfs.includes(f));
  const out = [];
  let i = 0;
  for (const f of pdfs) {
    onProgress?.(++i, pdfs.length, f.name);
    try { out.push(await importPdfFile(f)); }
    catch (e) { toast(e.message, 4000); }
  }
  if (others.length && !others.every(f => f.type.startsWith('image/'))) toast('Only PDF files can be imported here. Use Darkroom for photos.');
  return { scores: out, images: others.filter(f => f.type.startsWith('image/')) };
}

export function scoreCount() { return state.scores.size; }
