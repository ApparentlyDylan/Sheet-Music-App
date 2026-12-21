#!/usr/bin/env node
// Piano engine tests: renders with OfflineAudioContext in Playwright Chromium
// and checks timing, pitch, velocity, clicks, pedal, loudness and the Player.
//
//   node tests/engine/run.mjs [--synth] [--out DIR] [--only a,b]
//
// Uses web/audio/piano/manifest.json when it exists (unless --synth), else the
// synthetic set from tests/engine/make_fixture.py (generated on demand).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f, d) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : d; };
const outDir = opt('--out', path.join(root, 'tests/engine/out'));
const only = opt('--only', '') ? new Set(opt('--only').split(',')) : null;
mkdirSync(outDir, { recursive: true });

const real = path.join(root, 'web/audio/piano/manifest.json');
let manifest;
if (!flag('--synth') && existsSync(real)) manifest = '/web/audio/piano/manifest.json';
else {
  const synth = path.join(root, 'tests/engine/fixtures/synth/manifest.json');
  if (!existsSync(synth)) spawnSync('python3', [path.join(here, 'make_fixture.py')], { stdio: 'inherit' });
  manifest = '/tests/engine/fixtures/synth/manifest.json';
}

const port = 8700 + Math.floor(Math.random() * 200);
const srv = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], { cwd: root, stdio: 'ignore' });
const fails = [];
const check = (ok, label, detail) => { console.log(`${ok ? '  PASS' : '  FAIL'}  ${label}${detail ? '  — ' + detail : ''}`); if (!ok) fails.push(label); };
const f = (x, n = 2) => (Number.isFinite(x) ? x.toFixed(n) : String(x));

function wav24(b64, file, sr = 48000) {
  const f32 = new Float32Array(new Uint8Array(Buffer.from(b64, 'base64')).buffer);
  const n = f32.length;
  const buf = Buffer.alloc(44 + n * 3);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 3, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 6, 28); buf.writeUInt16LE(6, 32); buf.writeUInt16LE(24, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 3, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.max(-8388608, Math.min(8388607, Math.round(Math.max(-1, Math.min(1, f32[i])) * 8388607)));
    buf.writeIntLE(v, 44 + i * 3, 3);
  }
  writeFileSync(file, buf);
}

try {
  await new Promise((r) => setTimeout(r, 600));
  const browser = await chromium.launch();
  const page = await browser.newPage();
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log('  [page]', m.text()); });
  page.on('pageerror', (e) => console.log('  [pageerror]', e.message));
  await page.goto(`http://127.0.0.1:${port}/tests/engine/harness.html`);
  await page.waitForFunction(() => window.__ready === true);
  const info = await page.evaluate((u) => window.T.setup(u), manifest);
  console.log(`manifest: ${manifest}  (${info.name}; ${info.notes} sampled pitches × ${info.layers} layers; centres ${info.centers.join(',')})`);
  const run = (name, ...a) => (!only || only.has(name)) ? page.evaluate(([n, a]) => window.T[n](...a), [name, a]) : null;

  // 1 timing
  const tm = await run('timing');
  if (tm) {
    console.log('\n1. Onset timing (each note isolated by render difference)');
    const bus = tm.results.filter((r) => r.tap === 'bus');
    const out = tm.results.filter((r) => r.tap === 'out');
    for (const r of bus) console.log(`     midi ${r.midi} v${r.v} rate ${r.rate}: ${f(r.errMs, 3)} ms (detector bias on ideal reference ${f(r.rawBiasMs, 3)} ms)`);
    const worst = Math.max(...bus.map((r) => Math.abs(r.errMs)));
    check(worst <= 2, 'attacks within ±2 ms at the voice bus', `worst ${f(worst, 3)} ms over ${bus.length} notes`);
    const lat = out.map((r) => r.errMs).sort((a, b) => a - b)[out.length >> 1];
    const spread = Math.max(...out.map((r) => Math.abs(r.errMs - lat)));
    check(spread <= 2 && Math.abs(lat - 6) < 1, 'full output chain: constant limiter look-ahead only', `latency ${f(lat, 3)} ms (DynamicsCompressor 6 ms), spread ±${f(spread, 3)} ms`);
  }

  // 2 pitch
  const pt = await run('pitch');
  if (pt) {
    console.log('\n2. Pitch (fundamental)');
    for (const r of pt.results) console.log(`     midi ${r.midi} (sample ${r.sample}, rate ${f(r.rate, 4)}): ${f(r.f, 3)} Hz vs ${f(r.fExp, 3)}  ${f(r.cents, 2)} cents`);
    const key = pt.results.filter((r) => [69, 61, 75, 62, 76, 46].includes(r.midi));
    check(key.every((r) => Math.abs(r.errPct) <= 0.5), 'A4, C♯4, D4, E♭5, E5, B♭2 within ±0.5 %', key.map((r) => `${r.midi}:${f(r.errPct, 3)}%`).join(' '));
    for (const q of pt.ratios) console.log(`     shift ${q.sample}→${q.midi}: ratio ${f(q.ratio, 5)} (expected ${f(q.expected, 5)}) ${f(q.errCents, 3)} cents`);
    check(pt.ratios.every((q) => Math.abs(q.errCents) < 1), 'playbackRate shifts exact (<1 cent vs source sample)');
  }

  // 3 velocity
  const vl = await run('velocity');
  if (vl) {
    console.log('\n3. Velocity → level (v = 4..124 step 4, 127)');
    for (const r of vl.results) {
      console.log(`     midi ${r.midi}: range ${f(r.range, 1)} dB; peak steps ${f(r.minStep)}..${f(r.maxStep)} dB (max at v${r.at}); rms steps ${f(r.minStepR)}..${f(r.maxStepR)} dB`);
      console.log('       peak dB: ' + r.row.map((x) => f(x.peakDb, 1)).join(' '));
    }
    // Loudness criterion: energy (RMS over the first 300 ms). Attack peaks of a
    // crossfaded pair depend on how the two recordings' transients line up, so
    // they are reported, with a looser bound.
    check(vl.results.every((r) => r.minStepR > -0.1), 'loudness (RMS) never decreases with velocity (±0.1 dB)', `smallest step ${f(Math.min(...vl.results.map((r) => r.minStepR)))} dB`);
    check(vl.results.every((r) => r.maxStepR <= 1.5), 'no loudness step > 1.5 dB between velocities 4 apart', `worst rms step ${f(Math.max(...vl.results.map((r) => r.maxStepR)))} dB`);
    console.log(`     (info) attack-peak steps ${f(Math.min(...vl.results.map((r) => r.minStep)))}..${f(Math.max(...vl.results.map((r) => r.maxStep)))} dB`);
  }

  // 4 clicks
  const ck = await run('clicks');
  if (ck) {
    console.log('\n4. Clicks: max |Δx| after the event ÷ max |Δx| just before (≤ 1.5 = no discontinuity)');
    for (const r of ck.results) {
      if (r.case === 'release noise onset') { console.log(`     ${r.case}: first-sample jump ${r.firstSampleJump.toExponential(2)}, noise peak ${f(20 * Math.log10(r.peakOfNoise), 1)} dBFS, ${f(r.noiseVsNoteDb, 1)} dB vs note`); continue; }
      console.log(`     ${r.case.padEnd(28)} ratio ${f(r.ratio, 3)}${r.after40msDb != null ? `  (−${f(-r.after40msDb, 1)} dB after 40 ms)` : ''}`);
    }
    const cl = ck.results.filter((r) => r.ratio != null);
    check(cl.every((r) => r.ratio <= 1.5), 'no clicks at note-off, re-strike, pedal up, steal, fast stop', `worst ${f(Math.max(...cl.map((r) => r.ratio)), 3)}`);
    const st = ck.results.find((r) => r.case.startsWith('voice steal'));
    check(st && st.stolen > 0, 'voice stealing exercised', `${st && st.stolen} voices stolen`);
    const fo = ck.results.find((r) => r.case === 'allNotesOff fast');
    check(fo && fo.after40msDb < -30, 'fast stop is fast', `${f(fo.after40msDb, 1)} dB 40 ms later`);
  }

  // 5 pedal
  const pd = await run('pedal');
  if (pd) {
    console.log('\n5. Sustain pedal');
    for (const r of pd.results) console.log(`     midi ${r.midi}: pedalled vs held ${f(r.sustainedVsHeldDb)} dB; unpedalled ${f(r.unpedalledDropDb, 1)} dB; 8τ after pedal up ${f(r.afterPedalUpDb, 1)} dB`);
    check(pd.results.every((r) => Math.abs(r.sustainedVsHeldDb) < 0.5), 'pedal holds the note like a held key (±0.5 dB)');
    check(pd.results.every((r) => r.unpedalledDropDb < -15 && r.afterPedalUpDb < -30), 'damper falls on key-up without pedal, and on pedal up');
  }

  // 6 loudness
  const ld = await run('loudness');
  if (ld) {
    console.log('\n6. Loudness / limiter');
    for (const k of ['ff', 'mf']) {
      const r = ld[k];
      console.log(`     ${k}: output peak ${f(r.outPeakDb)} dBFS (${f(r.outPeak, 4)}), limiter input peak ${f(r.prePeakDb)} dBFS, max gain reduction ${f(r.maxGainReductionDb)} dB, blocks >1 dB GR ${f(r.blocksOver1dB * 100, 1)} %, rms ${f(r.outRmsDb, 1)} dBFS, make-up ${f(r.makeupDb)} dB`);
    }
    check(ld.ff.outPeak <= 1.0, 'dense fortissimo never exceeds full scale', `peak ${f(ld.ff.outPeak, 4)}`);
    check(ld.mf.maxGainReductionDb < 1 && ld.mf.blocksOver1dB === 0, 'mezzo-forte passage essentially untouched by the limiter', `max GR ${f(ld.mf.maxGainReductionDb)} dB`);
    wav24(ld.mfWav, path.join(outDir, 'mf-passage.wav'));
  }

  // 7 player
  const pl = await run('player');
  if (pl) {
    console.log('\n7. Player (suspend-driven OfflineAudioContext, 200 ms look-ahead)');
    const ons = pl.calls.filter((c) => c.k === 'on');
    const segs = pl.segs;
    console.log('     actions: ' + pl.log.map((l) => `${l.a}@${f(l.at, 3)} (pos ${f(l.pos, 3)}${l.horizon != null ? `, horizon ${f(l.horizon, 3)}` : ''})`).join('; '));
    console.log('     segments: ' + segs.map((s) => `[ctx ${f(s.ctx0, 3)} perf ${f(s.perf0, 3)} ×${s.rate}]`).join(' '));
    const tempo05 = pl.log.find((l) => l.a === 'tempo0.5');
    const tempo2 = pl.log.find((l) => l.a === 'tempo2');
    const pause = pl.log.find((l) => l.a === 'pause');
    const resume = pl.log.find((l) => l.a === 'play');
    const seek = pl.log.find((l) => l.a === 'seek1');
    // Split the call log at the transport actions that legitimately restart scheduling.
    const cuts = [pause.at, seek.at];
    const runs = [[]];
    for (const c of ons) { if (runs.length - 1 < cuts.length && c.at >= cuts[runs.length - 1] - 1e-9) runs.push([]); runs[runs.length - 1].push(c); }
    const ordered = runs.every((r) => r.every((c, i) => i === 0 || c.w >= r[i - 1].w - 1e-9));
    check(ordered, 'note-ons scheduled in time order', `${ons.length} notes in ${runs.length} runs`);
    // Each note must sit exactly on the time map in force: perf t = 0.25·k.
    // Phase 1 (×1 from 0), phase 2 (×0.5 from tempo05.seg), phase 3 (×2 from tempo2.seg).
    const s1 = tempo05.seg, s2 = tempo2.seg;
    let maxErr = 0, n = 0;
    for (const c of runs[0]) {
      const seg = c.w >= s2.ctx0 - 1e-9 ? s2 : c.w >= s1.ctx0 - 1e-9 ? s1 : { ctx0: 0, perf0: 0, rate: 1 };
      const perfT = seg.perf0 + (c.w - seg.ctx0) * seg.rate;
      const k = Math.round(perfT / 0.25);
      maxErr = Math.max(maxErr, Math.abs(perfT - k * 0.25)); n++;
    }
    const iv = runs[0].slice(1).map((c, i) => c.w - runs[0][i].w);
    console.log('     intervals before pause: ' + iv.map((x) => f(x, 3)).join(' '));
    check(maxErr < 1e-6, 'every note lands exactly on the tempo map (×1 → ×0.5 → ×2)', `${n} notes, max error ${maxErr.toExponential(1)} s`);
    const steady = iv.filter((x) => Math.abs(x - 0.25) < 1e-6 || Math.abs(x - 0.5) < 1e-6 || Math.abs(x - 0.125) < 1e-6).length;
    check(steady >= iv.length - 2, 'spacing scales with tempo: 0.25 → 0.5 → 0.125 s', `${steady}/${iv.length} intervals exact, ${iv.length - steady} transitional`);
    check(s1.ctx0 - tempo05.at <= 0.2 + 0.03 + 1e-9 && s1.ctx0 >= tempo05.at && s1.perf0 === tempo05.horizon, 'tempo change applies at the scheduling horizon (no rescheduling)', `×0.5 effective ${f((s1.ctx0 - tempo05.at) * 1000, 1)} ms after the call; ×2 ${f((s2.ctx0 - tempo2.at) * 1000, 1)} ms`);
    // position continuity: never jumps more than one tick's worth while playing (except seek)
    let jumps = 0, backwards = 0;
    for (let i = 1; i < pl.positions.length; i++) {
      const a = pl.positions[i - 1], b = pl.positions[i];
      if (!a.playing || !b.playing) continue;
      if (seek && a.c < seek.at + 1e-6 && b.c >= seek.at - 1e-6) continue;
      if (b.pos < a.pos - 1e-9) backwards++;
      if (b.pos - a.pos > (b.c - a.c) * 2 + 1e-6) jumps++;
    }
    check(jumps === 0 && backwards === 0, 'position derived from ctx time is smooth and monotonic', `${pl.positions.length} samples`);
    // pause / seek: silence, no stuck notes
    check(pl.pausedLevelDb < pl.beforePauseDb - 40, 'pause silences within ~60 ms', `${f(pl.pausedLevelDb, 1)} dBFS during pause vs ${f(pl.beforePauseDb, 1)} before`);
    const afterSeek = ons.filter((c) => c.at >= seek.at - 1e-9);
    check(afterSeek.length && Math.abs(afterSeek[0].w - (seek.at + 0.03)) < 1e-6 && afterSeek[0].m === 64, 'seek restarts at the right note and time', `first note midi ${afterSeek[0] && afterSeek[0].m} at ${afterSeek[0] && f(afterSeek[0].w, 4)}`);
    const offsAll = pl.calls.filter((c) => c.k === 'all');
    check(offsAll.length >= 2 && offsAll.every((c) => c.f), 'pause and seek release every voice (fast)');
    check(pl.voicesLeft === 0 && pl.tailDb < -90, 'no stuck notes at the end', `voices left ${pl.voicesLeft}, last second ${f(pl.tailDb, 1)} dBFS`);
    const firstAfter = ons.find((c) => c.at >= resume.at - 1e-9);
    const expW = resume.at + (Math.ceil(pause.pos / 0.25 - 1e-9) * 0.25 - pause.pos) / 2;
    check(firstAfter && Math.abs(firstAfter.w - expW) < 1e-6, 'play after pause resumes from the paused position', `paused at ${f(pause.pos, 4)}; next note at ${firstAfter && f(firstAfter.w, 4)} (expected ${f(expW, 4)})`);
  }

  // memory
  const mem = await run('memory');
  if (mem) console.log(`\nmemory: ${mem.buffers} decoded buffers, ${f(mem.MB, 1)} MB (avg ${f(mem.avgSeconds, 1)} s per layer buffer)`);

  // 8 realtime smoke test (needs a user gesture)
  if (!only || only.has('realtime')) {
    console.log('\n8. Real-time AudioContext smoke test');
    await page.click('#go');
    await page.waitForFunction(() => window.__rt, null, { timeout: 20000 });
    const rt = await page.evaluate(() => window.__rt);
    if (rt.error) check(false, 'realtime', rt.error);
    else {
      console.log(`     ${JSON.stringify(rt)}`);
      check(rt.ok && rt.frames > 30 && rt.backwards === 0, 'plays, onposition fires every frame, monotonic', `${rt.frames} callbacks`);
      check(Math.abs(rt.pos1 - rt.el1) < 0.12, 'position tracks real time', `pos ${f(rt.pos1, 3)} after ${f(rt.el1, 3)} s`);
      check(rt.pos2 - rt.pos1 > 1.6 && rt.pos2 - rt.pos1 < 2.2, 'tempo ×2 doubles the speed', `+${f(rt.pos2 - rt.pos1, 3)} s in ~1 s`);
      check(rt.pausedStill && rt.voicesAfterPause === 0, 'pause freezes position and frees voices');
      check(rt.ended, 'onend fires at the end');
    }
  }

  // excerpts for the reviewer
  if (!only || only.has('excerpt')) {
    for (const k of ['chorale', 'sweep']) {
      const ex = await page.evaluate((k) => window.T.excerpt(k), k);
      const file = path.join(outDir, `${k}.wav`);
      wav24(ex.wav, file);
      console.log(`\nexcerpt ${k}: ${file} (${f(ex.seconds, 1)} s, peak ${f(ex.peakDb)} dBFS, rms ${f(ex.rmsDb, 1)} dBFS)`);
    }
  }
  await browser.close();
} catch (e) {
  console.error(e);
  fails.push('exception');
} finally {
  srv.kill();
}
console.log(fails.length ? `\n${fails.length} FAILED: ${fails.join('; ')}` : '\nALL PASSED');
process.exit(fails.length ? 1 : 0);
