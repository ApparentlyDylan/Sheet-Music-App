#!/usr/bin/env node
// Notation parser tests: serves the repo root, opens tests/playback/test.html
// in Playwright Chromium and reports the assertions.
//
//   node tests/playback/run.mjs            (exit code 1 on any failure)
//   node tests/playback/make-fixtures.mjs  (rebuilds the .mid/.mxl fixtures)
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');

const port = 8950 + Math.floor(Math.random() * 40);
const srv = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], { cwd: root, stdio: 'ignore' });
let browser;
let code = 1;
try {
  // Wait for the server.
  for (let k = 0; k < 50; k++) {
    try { await fetch(`http://127.0.0.1:${port}/`); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  browser = await chromium.launch();
  const page = await browser.newPage();
  page.on('console', (m) => { if (m.type() === 'log') console.log(m.text()); else if (m.type() === 'error') console.log('console error:', m.text()); });
  page.on('pageerror', (e) => console.log('page error:', e.message));
  await page.goto(`http://127.0.0.1:${port}/tests/playback/test.html`);
  await page.waitForFunction(() => window.__results && window.__results.done, null, { timeout: 120000 });
  const { results } = await page.evaluate(() => window.__results);
  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? '  PASS' : '  FAIL'}  ${r.name}${r.detail ? `  — ${r.detail}` : ''}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  code = failed.length ? 1 : 0;
} catch (e) {
  console.error(e);
} finally {
  if (browser) await browser.close();
  srv.kill();
}
process.exit(code);
