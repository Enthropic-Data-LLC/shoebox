// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
// The face models still work, on a photo that is safe to publish. Slow without a graphics card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { root, sample, visit } from './setup.mjs';

test('a real photo: three faces, sensible ages, nothing sent anywhere', async (t) => {
  // The Apollo 11 crew, NASA, 1969 (public domain), cropped to the heads: three men aged 38 to 39.
  // This catches a library update that breaks detection; it doesn't measure how accurate it is.
  const { page, outside, errors } = await visit(t);
  await page.setInputFiles('#gedFile', { name: 'sample.ged', mimeType: 'text/plain', buffer: Buffer.from(sample) });
  await page.setInputFiles('#photoFile', `${root}test/fixtures/apollo11.jpg`);
  await page.waitForFunction(() => !document.getElementById('harderBtn').hidden && !document.getElementById('busy').textContent, null, { timeout: 280000 });
  const faces = await page.evaluate(() => window.kinlens.state.faces.map(({ box, age, gender, embedding }) => ({ box, age, gender, n: embedding?.length })));
  t.diagnostic(JSON.stringify(faces.map((f) => ({ ...f, box: f.box.map(Math.round), age: Math.round(f.age) }))));
  assert.equal(faces.length, 3);
  // left to right, each box around the right head (photo is 800 x 330)
  for (const [i, [x, y]] of [[128, 230], [354, 85], [592, 240]].entries()) {
    const [bx, by, bw, bh] = faces[i].box;
    assert.ok(x > bx && x < bx + bw && y > by && y < by + bh, `face ${i + 1} is where it should be`);
    assert.ok(faces[i].age >= 18 && faces[i].age <= 60, `face ${i + 1}: age ${faces[i].age}`);
    assert.equal(faces[i].gender, 'male');
    assert.ok(faces[i].n > 100, 'has a fingerprint');
  }
  assert.equal(await page.locator('.card').count(), 3);
  assert.deepEqual(outside, []);
  assert.deepEqual(errors, []);
});
