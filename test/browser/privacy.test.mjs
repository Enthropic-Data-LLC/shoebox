// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
// What the page keeps private: outside requests, "Forget everything", hostile tree files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { visit } from './setup.mjs';

const PORTRAIT = 'http://portraits.example/ann.jpg';
const tree = `0 HEAD
0 @I1@ INDI
1 NAME Ann /Test/
1 SEX F
1 _FSFTID KWZX-123
1 BIRT
2 DATE 1920
1 OBJE
2 FILE ${PORTRAIT}
0 @I2@ INDI
1 NAME Bob /Test/
1 SEX M
1 _FSFTID KWZX-124
1 BIRT
2 DATE 1918
0 TRLR
`;

// Load a tree through the page's own file box and put one face reading on screen, without a photo.
async function showFace(page, ged, date = '1950') {
  await page.setInputFiles('#gedFile', { name: 'tree.ged', mimeType: 'text/plain', buffer: Buffer.from(ged) });
  await page.waitForFunction(() => window.kinlens.state.tree);
  await page.evaluate((d) => {
    const k = window.kinlens;
    document.getElementById('work').hidden = false;
    document.getElementById('dateText').value = d;
    k.state.faces = [{ box: [0, 0, 50, 50], age: 30, gender: 'female', genderScore: 0.9, quality: 1, thumb: 'data:,', embedding: [0.1, 0.2] }];
    k.update();
  }, date);
  await page.waitForSelector('button[data-act=yes]');
}

const stored = (page) => page.evaluate(async () => {
  const get = (store) => new Promise((res, rej) => {
    const open = indexedDB.open('kinlens', 2);
    open.onerror = rej;
    open.onsuccess = () => { const q = open.result.transaction(store).objectStore(store).get('current'); q.onsuccess = () => { open.result.close(); res(q.result); }; };
  });
  return { local: { ...localStorage }, session: { ...sessionStorage }, tree: await get('tree'), faces: Object.keys((await get('faces')) || {}) };
});

test('portraits on other websites load only when turned on', async (t) => {
  const { page, outside } = await visit(t);
  await showFace(page, tree);
  await page.waitForTimeout(500);
  assert.deepEqual(outside, [], 'nothing is requested by default');
  const asked = page.waitForRequest(PORTRAIT);
  await page.check('#showPortraits');
  await asked;
  await page.uncheck('#showPortraits');
  assert.equal(await page.locator('img.ref').count(), 0);
});

test('"Forget everything" clears everything and stops a running search', async (t) => {
  const seen = [];
  let finish = false;
  const { page, errors } = await visit(t, { api: (r) => {
    const path = new URL(r.request().url()).pathname;
    seen.push(path);
    if (path.endsWith('/health')) return r.fulfill({ json: { familysearch: true } });
    if (path.endsWith('/logout')) return r.fulfill({ json: { ok: true } });
    if (path.endsWith('/gedcom')) return r.fulfill({ contentType: 'text/plain', body: tree });
    return r.fulfill({ json: { id: 'j', state: finish ? 'done' : 'running', stage: 'Working', people: 2, requests: 1, slowdowns: 0, elapsed: 1, missing: [] } });
  } });
  await showFace(page, tree);
  await page.evaluate(() => {
    sessionStorage.setItem('kinlens.fsLogin', '{"token":"tok","name":"Test"}');
    localStorage.setItem('kinlens.fsIds', 'KWZX-123');
    localStorage.setItem('kinlens.fsCircled', '{"KWZX-999:2":1}');
  });
  await page.click('button[data-act=yes]');
  await page.waitForFunction(() => /Searching FamilySearch/.test(document.getElementById('fsStripText').textContent));
  const before = await stored(page);
  assert.ok(before.tree && before.faces.length, 'there is something to forget');

  await page.click('#forgetBtn');
  finish = true;
  await page.waitForTimeout(2500); // longer than the search's polling
  const left = await stored(page);
  assert.equal(left.tree, undefined);
  assert.deepEqual(left.faces, []);
  assert.deepEqual(left.session, {});
  assert.doesNotMatch(JSON.stringify(left.local), /KWZX|tok/);
  assert.ok(seen.some((p) => p.endsWith('/logout')), 'logged out on the server too');
  assert.ok(!seen.some((p) => p.endsWith('/gedcom')), 'the stopped search was not loaded');
  assert.deepEqual(errors, []);
});

test('a hostile tree file cannot run code in the page', async (t) => {
  const evil = (n) => `"'><img src=x onerror=window.pwned=${n}><svg onload=window.pwned=${n}>`;
  const ged = `0 HEAD
0 @I1@ INDI
1 NAME ${evil(1)} /${evil(2).replace(/\//g, '')}/
1 SEX F
1 _FSFTID ${evil(3)}
1 BIRT
2 DATE 1920
2 PLAC ${evil(4)}
1 EVEN
2 TYPE ${evil(5)}
2 DATE 1950
2 PLAC ${evil(6)}
1 OBJE
2 FILE https://x.example/"onerror="window.pwned=7
2 TITL ${evil(8)}
1 FAMS @F1@
0 @"><img/src=x/onerror=window.pwned=9>@ INDI
1 NAME Second /Person/
1 SEX F
1 BIRT
2 DATE 1921
1 OBJE
2 FILE javascript:window.pwned=10
0 @I3@ INDI
1 NAME Third ${evil(11)}
1 SEX M
1 FAMS @F1@
0 @F1@ FAM
1 HUSB @I3@
1 WIFE @I1@
1 MARR
2 DATE 1950
2 PLAC ${evil(12)}
0 TRLR
`;
  const { page, errors } = await visit(t, { api: (r) => r.fulfill({ json: { familysearch: true } }) });
  await showFace(page, ged);
  await page.check('#showPortraits');
  const clean = async (where) => {
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => window.pwned), undefined, `code ran: ${where}`);
    assert.equal(await page.locator('img[src="x"], svg[onload], [onerror*="pwned"]').count(), 0, `markup got in: ${where}`);
  };
  await clean('suggestions');
  await page.selectOption('#occasion', 'wedding');
  await clean('occasions');
  for (let n = await page.locator('button[data-act=yes]').count(), i = 0; i < n; i++) {
    await page.locator('button[data-act=yes]').nth(i).click();
    await clean(`confirmed person ${i + 1}`);
    await page.click('#knownBtn');
    await clean('known faces');
    await page.click('#knownClose');
    await page.click('button[data-act=undo]');
  }
  assert.deepEqual(errors, []);
});
