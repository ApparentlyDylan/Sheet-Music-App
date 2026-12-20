// Musical stamps drawn as vector paths/text on canvas, centered at (0,0), unit size = s.
const dyn = (t) => (ctx, s) => {
  ctx.font = `italic bold ${s * 0.9}px "Times New Roman", Georgia, serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(t, 0, 0);
};
const txt = (t, scale = 0.8, font = 'bold') => (ctx, s) => {
  ctx.font = `${font} ${s * scale}px -apple-system, "Helvetica Neue", Arial, sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(t, 0, 0);
};
const glyph = (t, scale = 1) => (ctx, s) => {
  ctx.font = `${s * scale}px "Times New Roman", Georgia, serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(t, 0, 0);
};
const dots = (c, pts, r) => { for (const [x, y] of pts) { c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill(); } };
const stroke = (fn, w = 0.08) => (ctx, s) => {
  ctx.lineWidth = Math.max(1, s * w); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.beginPath(); fn(ctx, s); ctx.stroke();
};

export const STAMPS = [
  // Dynamics
  { id: 'ppp', group: 'Dynamics', draw: dyn('ppp') },
  { id: 'pp', group: 'Dynamics', draw: dyn('pp') },
  { id: 'p', group: 'Dynamics', draw: dyn('p') },
  { id: 'mp', group: 'Dynamics', draw: dyn('mp') },
  { id: 'mf', group: 'Dynamics', draw: dyn('mf') },
  { id: 'f', group: 'Dynamics', draw: dyn('f') },
  { id: 'ff', group: 'Dynamics', draw: dyn('ff') },
  { id: 'fff', group: 'Dynamics', draw: dyn('fff') },
  { id: 'sfz', group: 'Dynamics', draw: dyn('sfz') },
  { id: 'fp', group: 'Dynamics', draw: dyn('fp') },
  { id: 'cresc', group: 'Dynamics', w: 2.4, draw: stroke((c, s) => { c.moveTo(s * 1.1, -s * 0.25); c.lineTo(-s * 1.1, 0); c.lineTo(s * 1.1, s * 0.25); }, 0.05) },
  { id: 'dim', group: 'Dynamics', w: 2.4, draw: stroke((c, s) => { c.moveTo(-s * 1.1, -s * 0.25); c.lineTo(s * 1.1, 0); c.lineTo(-s * 1.1, s * 0.25); }, 0.05) },
  // Articulations
  { id: 'accent', group: 'Articulation', draw: stroke((c, s) => { c.moveTo(-s * 0.4, -s * 0.2); c.lineTo(s * 0.4, 0); c.lineTo(-s * 0.4, s * 0.2); }) },
  { id: 'marcato', group: 'Articulation', draw: stroke((c, s) => { c.moveTo(-s * 0.28, s * 0.3); c.lineTo(0, -s * 0.35); c.lineTo(s * 0.28, s * 0.3); }) },
  { id: 'staccato', group: 'Articulation', draw: (c, s) => { c.beginPath(); c.arc(0, 0, s * 0.1, 0, Math.PI * 2); c.fill(); } },
  { id: 'tenuto', group: 'Articulation', draw: stroke((c, s) => { c.moveTo(-s * 0.35, 0); c.lineTo(s * 0.35, 0); }, 0.09) },
  { id: 'fermata', group: 'Articulation', draw: (c, s) => {
    c.lineWidth = Math.max(1, s * 0.07); c.beginPath(); c.arc(0, s * 0.2, s * 0.45, Math.PI, 0); c.stroke();
    c.beginPath(); c.arc(0, s * 0.12, s * 0.08, 0, Math.PI * 2); c.fill();
  } },
  { id: 'breath', group: 'Articulation', draw: glyph('’', 1.4) },
  { id: 'caesura', group: 'Articulation', draw: stroke((c, s) => { c.moveTo(-s * 0.3, s * 0.35); c.lineTo(-s * 0.05, -s * 0.35); c.moveTo(s * 0.05, s * 0.35); c.lineTo(s * 0.3, -s * 0.35); }) },
  // Strings / bowing
  { id: 'downbow', group: 'Strings', draw: (c, s) => {
    c.lineWidth = Math.max(1, s * 0.07); c.beginPath(); c.moveTo(-s * 0.3, s * 0.3); c.lineTo(-s * 0.3, -s * 0.25); c.lineTo(s * 0.3, -s * 0.25); c.lineTo(s * 0.3, s * 0.3); c.stroke();
    c.fillRect(-s * 0.3, -s * 0.3, s * 0.6, s * 0.12);
  } },
  { id: 'upbow', group: 'Strings', draw: stroke((c, s) => { c.moveTo(-s * 0.25, -s * 0.35); c.lineTo(0, s * 0.35); c.lineTo(s * 0.25, -s * 0.35); }, 0.06) },
  { id: 'harmonic', group: 'Strings', draw: stroke((c, s) => { c.arc(0, 0, s * 0.2, 0, Math.PI * 2); }, 0.06) },
  { id: 'pizz', group: 'Strings', draw: dyn('pizz.') },
  { id: 'arco', group: 'Strings', draw: dyn('arco') },
  // Fingering
  ...[1, 2, 3, 4, 5].map(n => ({ id: 'f' + n, group: 'Fingering', draw: txt(String(n), 0.7) })),
  { id: 'thumb', group: 'Fingering', draw: txt('T', 0.6) },
  // Accidentals
  { id: 'sharp', group: 'Accidentals', draw: glyph('♯', 1) },
  { id: 'flat', group: 'Accidentals', draw: glyph('♭', 1) },
  { id: 'natural', group: 'Accidentals', draw: glyph('♮', 1) },
  // Markers
  { id: 'glasses', group: 'Markers', draw: (c, s) => {
    c.lineWidth = Math.max(1, s * 0.07);
    c.beginPath(); c.arc(-s * 0.25, 0, s * 0.2, 0, Math.PI * 2); c.stroke();
    c.beginPath(); c.arc(s * 0.25, 0, s * 0.2, 0, Math.PI * 2); c.stroke();
    c.beginPath(); c.moveTo(-s * 0.05, -s * 0.02); c.quadraticCurveTo(0, -s * 0.1, s * 0.05, -s * 0.02); c.stroke();
    c.beginPath(); c.moveTo(-s * 0.45, -s * 0.04); c.lineTo(-s * 0.55, -s * 0.15); c.moveTo(s * 0.45, -s * 0.04); c.lineTo(s * 0.55, -s * 0.15); c.stroke();
  } },
  { id: 'circle', group: 'Markers', draw: stroke((c, s) => { c.ellipse(0, 0, s * 0.5, s * 0.36, 0, 0, Math.PI * 2); }, 0.06) },
  { id: 'arrowR', group: 'Markers', draw: stroke((c, s) => { c.moveTo(-s * 0.4, 0); c.lineTo(s * 0.4, 0); c.moveTo(s * 0.15, -s * 0.22); c.lineTo(s * 0.4, 0); c.lineTo(s * 0.15, s * 0.22); }) },
  { id: 'arrowD', group: 'Markers', draw: stroke((c, s) => { c.moveTo(0, -s * 0.4); c.lineTo(0, s * 0.4); c.moveTo(-s * 0.22, s * 0.15); c.lineTo(0, s * 0.4); c.lineTo(s * 0.22, s * 0.15); }) },
  { id: 'segno', group: 'Markers', draw: (c, s) => {
    c.font = `italic ${s * 1.0}px "Times New Roman", Georgia, serif`; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText('S', 0, 0);
    c.lineWidth = Math.max(1, s * 0.06); c.beginPath(); c.moveTo(-s * 0.32, s * 0.38); c.lineTo(s * 0.32, -s * 0.38); c.stroke();
    dots(c, [[-s * 0.3, -s * 0.05], [s * 0.3, s * 0.1]], s * 0.06);
  } },
  { id: 'coda', group: 'Markers', draw: (c, s) => {
    c.lineWidth = Math.max(1, s * 0.07); c.beginPath(); c.ellipse(0, 0, s * 0.25, s * 0.32, 0, 0, Math.PI * 2); c.stroke();
    c.beginPath(); c.moveTo(0, -s * 0.5); c.lineTo(0, s * 0.5); c.moveTo(-s * 0.45, 0); c.lineTo(s * 0.45, 0); c.stroke();
  } },
  { id: 'repeatL', group: 'Markers', draw: (c, s) => {
    c.fillRect(-s * 0.3, -s * 0.5, s * 0.1, s); c.fillRect(-s * 0.12, -s * 0.5, s * 0.03, s);
    dots(c, [[s * 0.12, -s * 0.15], [s * 0.12, s * 0.15]], s * 0.07);
  } },
  { id: 'repeatR', group: 'Markers', draw: (c, s) => {
    c.fillRect(s * 0.2, -s * 0.5, s * 0.1, s); c.fillRect(s * 0.09, -s * 0.5, s * 0.03, s);
    dots(c, [[-s * 0.12, -s * 0.15], [-s * 0.12, s * 0.15]], s * 0.07);
  } },
  { id: 'vs', group: 'Markers', draw: txt('V.S.', 0.5) },
  { id: 'rit', group: 'Tempo', draw: dyn('rit.') },
  { id: 'accel', group: 'Tempo', draw: dyn('accel.') },
  { id: 'atempo', group: 'Tempo', draw: dyn('a tempo') , w: 2.4 },
  { id: 'rall', group: 'Tempo', draw: dyn('rall.') },
  { id: 'breathe', group: 'Markers', draw: txt('✓', 0.8, '') },
  { id: 'star', group: 'Markers', draw: txt('★', 0.8, '') },
];

export const STAMP_MAP = new Map(STAMPS.map(s => [s.id, s]));

export function drawStamp(ctx, id, x, y, size, color) {
  const st = STAMP_MAP.get(id);
  if (!st) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = color; ctx.strokeStyle = color;
  st.draw(ctx, size);
  ctx.restore();
}

export function stampPreview(id, px = 40, color = '#111') {
  const c = document.createElement('canvas');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const st = STAMP_MAP.get(id);
  const w = px * (st?.w || 1);
  c.width = w * dpr; c.height = px * dpr;
  c.style.width = w + 'px'; c.style.height = px + 'px';
  const ctx = c.getContext('2d');
  ctx.scale(dpr, dpr);
  drawStamp(ctx, id, w / 2, px / 2, px * 0.7, color);
  return c;
}
