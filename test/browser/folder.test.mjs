// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
// Working through a pictures folder: tags are saved beside the pictures, which are never changed.
// The people are invented; the faces are the public-domain Apollo 11 portrait.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { root, visit } from './setup.mjs';

const T = { timeout: 200000 };
const person = (n, name, more = '') => `0 @I${n}@ INDI\n1 NAME ${name} /Test/\n1 SEX M\n1 BIRT\n2 DATE 1930\n${more}`;
const ged = `0 HEAD\n${person(1, 'Al', '1 DEAT\n2 DATE 2001\n')}${person(2, 'Bo', '1 DEAT\n2 DATE 2002\n')}${person(3, 'Cy')}0 TRLR\n`;

// A folder in the browser's private storage stands in for one on disk: same interface, real writes.
const makeFolder = (page) => page.evaluate(async () => {
  const top = await navigator.storage.getDirectory();
  const dir = await top.getDirectoryHandle('Album', { create: true });
  const sub = await dir.getDirectoryHandle('scans', { create: true });
  const put = async (d, name, data) => { const w = await (await d.getFileHandle(name, { create: true })).createWritable(); await w.write(data); await w.close(); };
  await put(dir, 'crew.jpg', await (await fetch('/test/fixtures/apollo11.jpg')).blob());
  const img = new Image(); img.src = '/test/fixtures/apollo11.jpg'; await img.decode();
  const c = document.createElement('canvas'); c.width = c.height = 200;
  const g = c.getContext('2d'); g.filter = 'brightness(0.85) blur(0.6px)';
  g.drawImage(img, 0, 90, 240, 240, 0, 0, 200, 200);
  await put(sub, 'al.png', await new Promise((r) => c.toBlob(r)));
  await put(sub, 'al.png.xmp', '<x:xmpmeta xmlns:x="adobe:ns:meta/">made by another program</x:xmpmeta>');
  await put(dir, 'broken.jpg', 'not a picture');
});
const stub = (page) => page.evaluate(() => { window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('Album'); });
const files = (page) => page.evaluate(async () => {
  const out = {};
  const go = async (d, p) => { for await (const h of d.values()) {
    if (h.kind === 'directory') { await go(h, `${p}${h.name}/`); continue; }
    const f = await h.getFile(), b = new Uint8Array(await crypto.subtle.digest('SHA-256', await f.arrayBuffer()));
    out[p + h.name] = /\.(xmp|json)$/.test(h.name) ? await f.text() : [...b].join();
  } };
  await go(await (await navigator.storage.getDirectory()).getDirectoryHandle('Album'), '');
  return out;
});
const loadTree = async (page) => {
  await page.setInputFiles('#gedFile', { name: 'tree.ged', mimeType: 'text/plain', buffer: Buffer.from(ged) });
  await page.waitForFunction(() => window.kinlens.state.tree);
};
const openPic = async (page, name) => {
  await page.click(`.pic[title^="${name}"]`);
  await page.waitForFunction((n) => { const s = window.kinlens.state; return s.ready && s.photoName === n && !document.getElementById('busy').textContent; }, name.split('/').pop(), T);
};
const pick = async (page, i, name) => { await page.fill(`#card-${i} [data-act=pick]`, name); await page.dispatchEvent(`#card-${i} [data-act=pick]`, 'change'); };
const saved = (page) => page.waitForFunction(() => /^Saved/.test(document.getElementById('folderMsg').textContent), null, T);
const readAll = async (page) => { await page.click('#folderRead'); await page.waitForFunction(() => /^Read /.test(document.getElementById('folderMsg').textContent), null, T); };

test('tags are saved beside the pictures, found again, and the pictures never change', async (t) => {
  const { page, outside, errors } = await visit(t);
  await makeFolder(page); await stub(page);
  const before = await files(page);
  await loadTree(page);
  await page.click('#folderPick');
  await page.waitForSelector('.pic');
  assert.equal(await page.locator('.pic').count(), 3);
  assert.deepEqual(await files(page), before, 'opening a folder writes nothing');

  await readAll(page);
  assert.match(await page.textContent('#folderMsg'), /1 file couldn't be opened/);
  await openPic(page, 'scans/al.png');
  await pick(page, 0, 'Al Test');
  await page.waitForFunction(() => Object.values(window.kinlens.state.memory)[0]?.faces.some((p) => p.wait));
  await page.click('#knownBtn');
  assert.equal(await page.locator('#checkList li').count(), 1, 'looked back and found Al in the group picture');

  // Compare: Al's saved picture beside the face, and the whole picture it came from.
  await page.click('[data-check=see]');
  assert.equal(await page.locator('#cmpSure .ctile').count(), 1);
  await page.click('#cmpSure .ctile');
  await page.waitForSelector('#cmpWhole img');
  await page.click('#cmpClose');
  await page.click('#knownClose');

  // Clicking a suggestion, not just its buttons, shows where that person was named before.
  await openPic(page, 'crew.jpg');
  const al = page.locator('#card-0 .cand.pickable', { hasText: 'Al Test' });
  assert.match(await al.textContent(), /named in 1 other picture/);
  assert.equal(await al.locator('.seen img').count(), 1);
  await al.locator('.why').click();
  assert.equal(await page.textContent('#cmpName'), 'Al Test');
  assert.equal(await page.locator('#cmpSure .ctile').count(), 1);
  // Three ways out, none of which decides anything: Cancel, Close and a click outside.
  const open = () => page.evaluate(() => document.getElementById('cmpDialog').open);
  await page.mouse.click(300, (await page.locator('#cmpDialog').boundingBox()).y + 6);
  assert.equal(await open(), true, 'a click on the popup itself leaves it open');
  for (const leave of [() => page.click('#cmpCancel'), () => page.click('#cmpClose'), () => page.mouse.click(5, 5)]) {
    if (!await open()) await al.locator('.why').click();
    await leave();
    assert.equal(await open(), false);
  }
  assert.equal(await al.count(), 1, 'still suggested');
  await al.locator('.why').click();
  assert.equal(await page.evaluate(() => window.kinlens.state.anchors.size), 0, 'looking is not confirming');
  await page.click('#cmpYes');
  assert.equal(await page.evaluate(() => Object.values(window.kinlens.state.memory).flatMap((v) => v.faces).filter((x) => x.wait).length), 0, 'nothing left to ask');
  await openPic(page, 'scans/al.png');
  await openPic(page, 'crew.jpg');
  assert.match(await page.textContent('#card-0'), /Al Test/);
  await page.click('#card-0 [data-act=compare]');
  const row = () => page.evaluate(() => [...document.querySelectorAll('#cmpSure .aged')].map((e) => e.dataset.id));
  const first = await row();
  assert.equal(first.length, 2);
  assert.equal(await page.locator('#cmpSure .here').count(), 1, 'the open photo is marked');
  // Drag the first past the second. It's saved, and doesn't open the picture.
  const [from, to] = await Promise.all([0, 1].map((i) => page.locator('#cmpSure .aged').nth(i).boundingBox()));
  await page.mouse.move(from.x + 40, from.y + 40); await page.mouse.down();
  await page.mouse.move(from.x + 60, from.y + 45); await page.mouse.move(to.x + to.width - 8, to.y + 40, { steps: 6 });
  assert.equal(await page.locator('.ghost').count(), 1);
  await page.mouse.up();
  assert.deepEqual(await row(), [...first].reverse());
  assert.equal(await page.locator('.ghost').count(), 0);
  assert.equal(await page.isVisible('#cmpWhole'), false);
  assert.match(await page.textContent('#cmpAgeText'), /in your order/);
  // Arrow keys do the same.
  await page.locator('#cmpSure .aged').nth(0).focus(); await page.keyboard.press('ArrowRight');
  assert.deepEqual(await row(), first);
  await page.keyboard.press('ArrowLeft');
  assert.deepEqual(await row(), [...first].reverse());
  await page.locator('#cmpSure .aged').nth(0).click();
  await page.waitForSelector('#cmpWhole img'); // a plain click still shows the picture
  await page.click('#cmpClose');
  await pick(page, 2, 'I3'); // by ID number
  await page.click('#inlaws label:has([value=none])');
  assert.match(await page.textContent('#inlawsNote'), /Only blood relatives/);
  await page.selectOption('#card-2 [data-act=married]', 'no');
  await page.fill('#dateText', '1969'); await page.dispatchEvent('#dateText', 'change');
  await page.waitForTimeout(2500); await saved(page);
  const after = await files(page);
  for (const f of Object.keys(before)) assert.equal(after[f], before[f], `${f} is untouched`);
  assert.deepEqual(Object.keys(after).filter((f) => !before[f]).sort(), ['crew.jpg.xmp', 'shoebox-catalog.json']);
  assert.match(after['crew.jpg.xmp'], /mwg-rs:Name="Al Test"/);
  assert.doesNotMatch(after['crew.jpg.xmp'], /Cy Test/, 'may be living');
  assert.match(after['shoebox-catalog.json'], /Cy Test/);

  // A browser that has forgotten everything gets it all back from the folder.
  page.on('dialog', (d) => d.accept().catch(() => {}));
  await page.click('#forgetBtn');
  await page.waitForTimeout(800);
  await page.reload();
  await page.waitForFunction(() => window.kinlens && document.getElementById('folderClosed').hidden === false, null, T);
  assert.deepEqual(await page.evaluate(() => Object.keys(window.kinlens.state.memory)), []);
  assert.deepEqual((await files(page))['shoebox-catalog.json'], after['shoebox-catalog.json'], 'forgetting leaves the folder alone');
  await stub(page); await loadTree(page);
  await page.click('#folderPick');
  await page.waitForSelector('.pic');
  await openPic(page, 'crew.jpg');
  assert.match(await page.textContent('#card-0'), /Al Test/);
  assert.match(await page.textContent('#card-2'), /Cy Test/);
  assert.equal(await page.inputValue('#dateText'), '1969');
  await page.click('#card-0 [data-act=compare]');
  assert.deepEqual(await row(), [...first].reverse(), 'the order came back too');
  await page.click('#cmpClose');

  // Going from a picture with more faces to one with fewer, and back.
  assert.equal(await page.isChecked('#inlaws [value=none]'), true, 'saved with the picture');
  assert.equal(await page.inputValue('#card-2 [data-act=married]'), 'no');
  await openPic(page, 'scans/al.png');
  assert.equal(await page.isChecked('#inlaws [value=date]'), true, 'and not carried over to the next');
  assert.equal(await page.locator('.card').count(), 1);
  await openPic(page, 'crew.jpg');

  // Undo is saved too.
  await page.click('#card-0 [data-act=undo]');
  await page.waitForFunction(async () => { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('Album');
    try { return !/Al Test/.test(await (await (await d.getFileHandle('crew.jpg.xmp')).getFile()).text()); } catch { return false; } }, null, T);
  assert.equal((await files(page))['crew.jpg'], before['crew.jpg']);
  assert.deepEqual(outside, []);
  assert.deepEqual(errors, []);
});

test('a catalog that cannot be read is never overwritten', async (t) => {
  const { page, errors } = await visit(t);
  await makeFolder(page); await stub(page);
  await page.evaluate(async () => { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('Album'); const w = await (await d.getFileHandle('shoebox-catalog.json', { create: true })).createWritable(); await w.write('{"cut short'); await w.close(); });
  await loadTree(page);
  await page.click('#folderPick');
  await page.waitForSelector('.pic');
  assert.match(await page.textContent('#folderText'), /can't be used: it is damaged/);
  await openPic(page, 'crew.jpg');
  await pick(page, 0, 'Al Test');
  await page.waitForTimeout(2500);
  const f = await files(page);
  assert.equal(f['shoebox-catalog.json'], '{"cut short');
  assert.equal(f['crew.jpg.xmp'], undefined);
  assert.deepEqual(errors, []);
});

test('without folder access the catalog is downloaded, and read back', async (t) => {
  const { page, errors } = await visit(t);
  const dir = mkdtempSync(`${tmpdir()}/shoebox-`);
  t.after(() => rmSync(dir, { recursive: true }));
  mkdirSync(`${dir}/Album`);
  copyFileSync(`${root}test/fixtures/apollo11.jpg`, `${dir}/Album/crew.jpg`);
  await page.evaluate(() => { delete window.showDirectoryPicker; window.showDirectoryPicker = undefined; });
  await loadTree(page);
  await page.setInputFiles('#folderInput', `${dir}/Album`);
  await page.waitForSelector('.pic');
  await openPic(page, 'crew.jpg');
  await pick(page, 1, 'Bo Test');
  const [d] = await Promise.all([page.waitForEvent('download'), page.click('#folderSave')]);
  await d.saveAs(`${dir}/Album/shoebox-catalog.json`);
  page.on('dialog', (x) => x.accept().catch(() => {}));
  await page.click('#forgetBtn'); await page.waitForTimeout(800); await page.reload();
  await page.waitForFunction(() => window.kinlens, null, T);
  await loadTree(page);
  await page.setInputFiles('#folderInput', `${dir}/Album`);
  await page.waitForSelector('.pic');
  await openPic(page, 'crew.jpg');
  assert.match(await page.textContent('#card-1'), /Bo Test/);
  assert.deepEqual(errors, []);
});
