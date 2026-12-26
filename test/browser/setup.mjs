// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
// Shared by the browser tests: starts serve.py and Chromium, and opens the page as a new visitor.
// Nothing goes online: requests to any other site are recorded and blocked, and FamilySearch is
// simulated. Needs Chromium once: npx playwright install chromium
import { before, after } from 'node:test';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const sample = readFileSync(`${root}test/fixtures/sample.ged`, 'utf8');
let server, browser, origin;

before(async () => {
  const port = await new Promise((res) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
  origin = `http://localhost:${port}`;
  server = spawn('python3', ['-B', 'serve.py', String(port)], { cwd: root, stdio: 'ignore', env: { ...process.env, PORT: String(port) } });
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${origin}/api/health`)).ok) break; } catch { /* not up yet */ }
    if (i > 100) throw new Error('serve.py did not start');
    await new Promise((r) => setTimeout(r, 100));
  }
  browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
});
after(async () => { await browser?.close(); server?.kill(); });

// A fresh visitor. `outside` lists every request the page made to another site.
export async function visit(t, { api } = {}) {
  const context = await browser.newContext({ viewport: { width: 1300, height: 900 } });
  t.after(() => context.close());
  const outside = [], errors = [];
  await context.route((url) => url.origin !== origin && /^(https?|wss?):$/.test(url.protocol), (r) => { outside.push(r.request().url()); return r.abort(); });
  // The server gives out only the page's own files, so the test pictures come from here.
  await context.route(`${origin}/test/fixtures/*`, (r) => r.fulfill({ path: root + new URL(r.request().url()).pathname.slice(1) }));
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (/Content Security Policy/.test(m.text())) errors.push(m.text()); });
  page.on('dialog', (d) => d.accept());
  if (api) await page.route('**/api/**', api);
  await page.goto(origin);
  await page.waitForFunction(() => window.kinlens && document.getElementById('knownBtn').textContent);
  await page.evaluate(() => window.kinlens.ready); // starting ends with a save, which would undo what a test puts in the browser
  return { page, outside, errors };
}
