// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
// Opening another picture while faces are still being read. The face reader is a slow stand-in, so
// this is quick and the timing is certain. Also: saying whose occasion a picture shows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { root, sample, visit } from './setup.mjs';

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

test('whose wedding: a face or a name, kept with the picture', async (t) => {
  const { page, errors } = await start(t);
  await page.setInputFiles('#gedFile', { name: 'sample.ged', mimeType: 'text/plain', buffer: Buffer.from(sample) });
  await page.waitForSelector('#card-0 .cand');
  const about = () => page.evaluate(() => window.kinlens.state.about);
  await page.selectOption('#occasion', 'wedding');
  assert.equal(await page.textContent('#aboutWord'), 'Bride or groom');
  await page.selectOption('#aboutPick', { label: 'Face 1' });
  assert.ok((await about()).face);
  assert.match(await page.textContent('#aboutNote'), /people who married around/);
  assert.match(await page.textContent('#card-0'), /married/);
  await page.selectOption('#aboutPick', 'name');
  await page.fill('#aboutName', 'George Hollis'); await page.press('#aboutName', 'Tab');
  assert.equal((await about()).name, 'George Hollis');
  assert.match(await page.textContent('#aboutNote'), /George Hollis married .*dated from that/);
  assert.match(await page.textContent('#caption'), /The wedding of George Hollis and/);
  assert.match(await page.textContent('#yearBanner'), /when George Hollis married/);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  await open(page, 'docs/screenshot.png');
  assert.equal(await about(), null, 'the next picture starts afresh');
  await open(page, 'test/fixtures/apollo11.jpg');
  assert.equal((await about()).name, 'George Hollis');
  assert.equal(await page.inputValue('#aboutPick'), 'key');
  await page.selectOption('#aboutPick', '');
  assert.equal(await about(), null);
  assert.deepEqual(errors, []);
});

test('the name box: a list that stays open, narrows as you type, and names the face', async (t) => {
  const { page, errors } = await start(t);
  await page.setInputFiles('#gedFile', { name: 'sample.ged', mimeType: 'text/plain', buffer: Buffer.from(sample) });
  await page.waitForSelector('#card-0 .cand');
  const box = page.locator('#card-0 [data-act=pick]'), title = () => page.locator('#card-0 .title').innerText();
  const rows = page.locator('#peopleMenu [role=option]'), menu = page.locator('#peopleMenu');
  const undo = () => page.locator('#card-0 button', { hasText: 'Undo' }).click();
  await box.click();
  assert.equal(await rows.count(), 14, 'everyone, before anything is typed');
  await box.pressSequentially('hollis');
  const hollis = await rows.count();
  assert.ok(hollis > 3 && hollis < 14);
  await box.press('Enter');
  assert.ok(await menu.isVisible(), 'several people fit: the list stays');
  assert.match(await title(), /^Face 1/);
  await rows.filter({ hasText: 'Frank' }).click(); // with the mouse
  assert.match(await title(), /Frank Hollis/);
  assert.ok(await menu.isHidden());
  await undo();
  await box.click(); await box.pressSequentially('hollis'); await box.press('ArrowDown'); await box.press('Enter'); // with the keys
  assert.match(await title(), /Arthur Hollis/);
  await undo();
  await box.click(); await box.pressSequentially('hol fra'); await box.press('Enter'); // only one fits
  assert.match(await title(), /Frank Hollis/);
  await undo();
  await box.click(); await box.pressSequentially('zzz');
  assert.match(await menu.innerText(), /Nobody in the tree/);
  await box.press('Escape');
  assert.ok(await menu.isHidden());
  await box.fill('fra'); await box.press('Tab');
  assert.match(await title(), /^Face 1/, 'leaving the box half typed picks nobody');
  assert.deepEqual(errors, []);
});

test('the name box in a tree of 35,000, and inside a dialog', async (t) => {
  const { page, errors } = await start(t);
  let ged = '0 HEAD\n';
  for (let i = 0; i < 35000; i++) ged += `0 @I${i}@ INDI\n1 NAME Ada N${i} /Test/\n1 BIRT\n2 DATE ${1850 + i % 100}\n${i < 3 ? `1 OBJE\n2 FILE https://pics.example/${i}.jpg\n` : ''}`;
  await page.setInputFiles('#gedFile', { name: 'big.ged', mimeType: 'text/plain', buffer: Buffer.from(`${ged}0 TRLR\n`) });
  await page.waitForFunction(() => window.kinlens.state.tree?.people.size === 35000);
  await page.click('#knownBtn');
  const box = page.locator('#learnFrom'), menu = page.locator('#peopleMenu'), rows = menu.locator('[role=option]');
  await box.click(); await box.pressSequentially('n1234'); await rows.first().click(); // a click lands only if the dialog doesn't cover the list
  assert.match(await box.inputValue(), /N1234 Test/);
  // Looking up the chosen person again for every comparison froze the page here.
  const ms = await page.evaluate(() => { const i = document.getElementById('learnFrom'); i.blur(); const at = performance.now(); i.focus(); return performance.now() - at; });
  assert.ok(ms < 3000, `opening the list took ${Math.round(ms)} ms`);
  assert.match(await rows.first().innerText(), /N1234 Test/, 'whoever is chosen comes first');
  await box.press('Escape');
  assert.ok(await menu.isHidden());
  assert.ok(await page.evaluate(() => document.getElementById('knownDialog').open), 'Esc closes the list, not the dialog');
  assert.deepEqual(errors, []);
});
