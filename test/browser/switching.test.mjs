// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
// Opening another picture while faces are still being read. The face reader is a slow stand-in, so
// this is quick and the timing is certain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { root, visit } from './setup.mjs';

const READER = `
const face = (box) => ({ box, age: 30, gender: 'male', genderScore: 0.9, quality: 0.9, embedding: null });
const slow = () => new Promise((r) => { window.finish = r; });
export const loadModels = async () => {};
export const canFingerprint = () => false;
export const faceThumb = () => '';
export const detectFaces = async (img, busy, { thorough } = {}) => {
  if (!thorough) return [face([100, 40, 80, 80])];
  await slow();
  return [face([400, 40, 80, 80])];
};
export const analyzeBox = async (img, box) => { await slow(); return face(box); };`;

const boxes = (page) => page.evaluate(() => window.kinlens.state.faces.map((f) => Math.round(f.box[0])));
async function open(page, file) {
  await page.setInputFiles('#photoFile', `${root}${file}`);
  await page.waitForFunction((name) => window.kinlens.state.ready && window.kinlens.state.photoName === name, file.split('/').pop());
}
async function start(t) {
  const { page, errors } = await visit(t);
  await page.route('**/js/faces.js', (r) => r.fulfill({ contentType: 'text/javascript', body: READER }));
  await page.reload();
  await page.waitForFunction(() => window.kinlens && document.getElementById('knownBtn').textContent);
  await open(page, 'test/fixtures/apollo11.jpg');
  return { page, errors };
}
const finish = (page) => page.evaluate(async () => { window.finish(); await new Promise((r) => setTimeout(r, 100)); });

test('faces found by "Look harder" stay with their own picture', async (t) => {
  const { page, errors } = await start(t);
  await page.click('#harderBtn');
  await page.waitForFunction(() => window.finish);
  await open(page, 'docs/screenshot.png');
  await finish(page);
  assert.deepEqual(await boxes(page), [100], 'nothing from the picture before');
  await page.click('#harderBtn');
  await finish(page);
  assert.deepEqual(await boxes(page), [100, 400], 'and it still works in this one');
  assert.deepEqual(errors, []);
});

test('a face marked by hand stays with its own picture', async (t) => {
  const { page, errors } = await start(t);
  await page.click('#drawBtn');
  const b = await page.locator('#overlay').boundingBox();
  await page.mouse.move(b.x + b.width * 0.6, b.y + b.height * 0.3); await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.8, b.y + b.height * 0.7); await page.mouse.up();
  await page.waitForFunction(() => window.finish);
  await open(page, 'docs/screenshot.png');
  await finish(page);
  assert.deepEqual(await boxes(page), [100]);
  assert.deepEqual(errors, []);
});
