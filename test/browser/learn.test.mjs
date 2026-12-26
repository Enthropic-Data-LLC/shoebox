// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
// Learning faces from a tree's pictures, and recognising those people afterwards. The people are
// invented; the faces are the public-domain Apollo 11 portrait. Slow without a graphics card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { root, visit } from './setup.mjs';

const CREW = readFileSync(`${root}test/fixtures/apollo11.jpg`);
const person = (n, name, more) => `0 @I${n}@ INDI\n1 NAME ${name} /Test/\n1 SEX M\n1 BIRT\n2 DATE 1930\n${more}`;
const link = (f) => `1 OBJE\n2 FILE ${f}\n`;
const web = `0 HEAD\n${person(1, 'Al', link('https://pics.example/al.png') + link('https://pics.example/crew.jpg'))}${
  person(2, 'Bo', link('https://pics.example/crew.jpg') + link('https://pics.example/broken.jpg'))}${person(3, 'Cy', '')}0 TRLR\n`;

const idle = (page) => page.waitForFunction(() => /^Read |Stopped|None of/.test(document.getElementById('learnMsg').textContent), null, { timeout: 200000 });
const prints = (page) => page.evaluate(() => Object.fromEntries(Object.values(window.kinlens.state.memory)
  .map((v) => [v.name, v.faces.map((p) => [p.src, !!p.wait, p.e.length])])));

// Al alone: the left-hand face, smaller and a little darker, so it isn't the very same picture.
const alone = (page) => page.evaluate(async () => {
  const img = new Image(); img.src = '/test/fixtures/apollo11.jpg'; await img.decode();
  const c = document.createElement('canvas'); c.width = c.height = 200;
  const g = c.getContext('2d'); g.filter = 'brightness(0.85) blur(0.6px)';
  g.drawImage(img, 0, 90, 240, 240, 0, 0, 200, 200);
  return c.toDataURL('image/png').split(',')[1];
}).then((b) => Buffer.from(b, 'base64'));

test('learns from linked pictures, asks first, then recognises people', async (t) => {
  const asked = [];
  let al;
  const { page, outside, errors } = await visit(t, { api: (r) => {
    if (!r.request().url().endsWith('/api/portrait')) return r.fulfill({ json: { familysearch: false } });
    const { url } = r.request().postDataJSON();
    asked.push(url);
    if (url.endsWith('al.png')) return r.fulfill({ body: al, contentType: 'image/png' });
    if (url.endsWith('crew.jpg')) return r.fulfill({ body: CREW, contentType: 'image/jpeg' });
    return r.fulfill({ status: 422, json: { error: 'The website answered 404' } });
  } });
  al = await alone(page);
  await page.setInputFiles('#gedFile', { name: 'tree.ged', mimeType: 'text/plain', buffer: Buffer.from(web) });
  await page.waitForFunction(() => window.kinlens.state.tree);
  await page.click('#knownBtn');
  assert.match(await page.textContent('#learnText'), /3 pictures.*pics\.example/s);
  await page.waitForTimeout(300);
  assert.deepEqual(asked, [], 'nothing is loaded until asked');

  await page.click('#learnWeb');
  await idle(page);
  assert.equal(asked.length, 3, 'each picture once, though two people share one');
  assert.match(await page.textContent('#learnMsg'), /Read 2 pictures: 1 face to check\. 1 picture couldn't be loaded/);
  assert.deepEqual(await prints(page), { 'Al Test': [['tree', true, 128]] }, 'only the clear case is suggested');

  // Saying yes to Al alone also finds Al in the group picture, without loading it again.
  await page.click('[data-check=yes]');
  await page.waitForFunction(() => /1 face to check/.test(document.getElementById('checkTitle').textContent) && document.querySelector('#checkList').textContent.includes('looks like their saved faces'));
  assert.equal(asked.length, 3);
  await page.click('#checkAll');
  assert.deepEqual(await prints(page), { 'Al Test': [['tree', false, 128], ['tree', false, 128]] });
  await page.click('#knownClose');

  // Three men of one age: only the face can tell them apart.
  await page.fill('#dateText', '1969');
  await page.setInputFiles('#photoFile', `${root}test/fixtures/apollo11.jpg`);
  await page.waitForFunction(() => !document.getElementById('harderBtn').hidden && !document.getElementById('busy').textContent, null, { timeout: 200000 });
  const best = await page.evaluate(() => window.kinlens.state.result.results.map((r) => r.bestGuess?.person.name));
  assert.equal(best[0], 'Al Test');
  assert.ok(!best.slice(1).includes('Al Test'));
  assert.match(await page.textContent('#card-0'), /looks like their saved faces/);

  // Confirming someone adds to the catalog; Undo takes it back.
  await page.fill('#card-1 [data-act=pick]', 'Bo Test');
  await page.dispatchEvent('#card-1 [data-act=pick]', 'change');
  assert.deepEqual((await prints(page))['Bo Test'], [['you', false, 128]]);
  // It all survives a reload, even one straight after a change, and read pictures aren't asked for again.
  assert.deepEqual(await page.evaluate(() => {
    document.querySelector('#card-1 [data-act=undo]').click();
    const left = Object.values(window.kinlens.state.memory).map((v) => v.name);
    location.reload();
    return left;
  }), ['Al Test']);
  await page.waitForTimeout(500);
  await page.waitForFunction(() => /1 person/.test(document.getElementById('knownBtn').textContent), null, { timeout: 200000 }); // models warm up again: slow without a graphics card
  await page.click('#knownBtn');
  assert.match(await page.textContent('#learnWeb'), /Load 1 picture from/);
  assert.deepEqual(outside, []);
  assert.deepEqual(errors, []);
});

test('files on this computer are matched by name; "Forget everything" clears what was learned', async (t) => {
  const { page, outside, errors } = await visit(t);
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const dir = mkdtempSync(`${(await import('node:os')).tmpdir()}/shoebox-`);
  t.after(() => rmSync(dir, { recursive: true }));
  mkdirSync(`${dir}/scans`);
  writeFileSync(`${dir}/scans/Al.PNG`, await alone(page));
  const ged = `0 HEAD\n${person(1, 'Al', '1 OBJE @M1@\n')}0 @M1@ OBJE\n1 FILE C:\\Family\\Scans\\al.png\n0 TRLR\n`;
  await page.setInputFiles('#gedFile', { name: 'tree.ged', mimeType: 'text/plain', buffer: Buffer.from(ged) });
  await page.waitForFunction(() => window.kinlens.state.tree);
  await page.click('#knownBtn');
  assert.equal(await page.isVisible('#learnWeb'), false);
  await page.setInputFiles('#learnFolder', dir);
  await idle(page);
  assert.equal(await page.locator('#checkList li').count(), 1);
  await page.click('#knownClose');
  await page.click('#forgetBtn');
  await page.waitForTimeout(500);
  const left = await page.evaluate(() => new Promise((res) => {
    const o = indexedDB.open('kinlens', 2);
    o.onsuccess = () => { const s = o.result.transaction('faces').objectStore('faces'); const q = s.get('learning'), c = s.get('current'); s.transaction.oncomplete = () => res([q.result, Object.keys(c.result || {}).length]); };
  }));
  assert.deepEqual(left, [undefined, 0]);
  assert.deepEqual(outside, []);
  assert.deepEqual(errors, []);
});

test('faces saved by an older version still work', async (t) => {
  const { page, errors } = await visit(t);
  // As 0.1.0 kept them: another model's 1024 numbers and a 96-pixel picture. The second has no face.
  await page.evaluate(async () => {
    const img = new Image(); img.src = '/test/fixtures/apollo11.jpg'; await img.decode();
    const c = document.createElement('canvas'); c.width = c.height = 96;
    const g = c.getContext('2d');
    g.fillRect(0, 0, 96, 96);
    const blank = c.toDataURL('image/jpeg', 0.85);
    g.drawImage(img, 28, 130, 200, 200, 0, 0, 96, 96);
    const e = Array(1024).fill(0.1);
    const old = { 'nm:al test|1931': { name: 'Al Test', life: '', faces: [{ e, thumb: c.toDataURL('image/jpeg', 0.85), at: 1 }, { e, thumb: blank, at: 2 }] } };
    await new Promise((res) => { const o = indexedDB.open('kinlens', 2); o.onsuccess = () => { const tx = o.result.transaction('faces', 'readwrite'); tx.objectStore('faces').put(old, 'current'); tx.oncomplete = () => { o.result.close(); res(); }; }; });
  });
  await page.reload();
  await page.waitForFunction(() => Object.values(window.kinlens?.state.memory || {})[0]?.faces.some((p) => p.unreadable), null, { timeout: 200000 });
  assert.deepEqual(await page.evaluate(() => Object.values(window.kinlens.state.memory)[0].faces.map((p) => [p.m ?? 'old', p.e.length])), [['sface-2021dec', 128], ['old', 1024]]);
  await page.click('#knownBtn');
  assert.equal(await page.locator('.kface').count(), 2, 'the unreadable one is kept for the user to see');
  await page.click('#knownClose');
  // The converted face is good enough to recognise him.
  const ged = `0 HEAD\n${person(1, 'Al', '')}${person(2, 'Bo', '')}${person(3, 'Cy', '')}0 TRLR\n`;
  await page.setInputFiles('#gedFile', { name: 'tree.ged', mimeType: 'text/plain', buffer: Buffer.from(ged) });
  await page.fill('#dateText', '1969');
  await page.setInputFiles('#photoFile', `${root}test/fixtures/apollo11.jpg`);
  await page.waitForFunction(() => !document.getElementById('harderBtn').hidden && !document.getElementById('busy').textContent, null, { timeout: 200000 });
  assert.match(await page.textContent('#card-0 .cand.best'), /Al Test.*(looks|a bit) like their saved faces/s);
  assert.deepEqual(errors, []);
});
