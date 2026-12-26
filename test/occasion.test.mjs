// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseGedcom } from '../js/gedcom.js';
import { explain, matchFaces } from '../js/match.js';
import { photoFacts } from '../js/facts.js';
import { fromFile, revise, toFile, toXmp } from '../js/album.js';

// Invented: Ada married in 1927; her daughters Bess in 1955 and Cora in 1935; Dot never did; Eve in 1956 (no relation).
const person = (id, name, sex, born, more = '') => `0 @${id}@ INDI\n1 NAME ${name}\n1 SEX ${sex}\n1 BIRT\n2 DATE ${born}\n${more}`;
const family = (id, h, w, wed, kids = []) => `0 @${id}@ FAM\n1 HUSB @${h}@\n1 WIFE @${w}@\n${kids.map((k) => `1 CHIL @${k}@\n`).join('')}${wed ? `1 MARR\n2 DATE ${wed}\n` : ''}`;
const tree = parseGedcom(`0 HEAD\n${[
  person('ada', 'Ada /Hill/', 'F', '1908', '1 DEAT\n2 DATE 3 MAY 1990\n'), person('al', 'Al /Hill/', 'M', '1905'),
  person('bess', 'Bess /Hill/', 'F', '1929'), person('bo', 'Bo /Reed/', 'M', '1927'),
  person('cora', 'Cora /Hill/', 'F', '1928'), person('cy', 'Cy /Lane/', 'M', '1927'),
  person('dot', 'Dot /Marsh/', 'F', '1929'), person('eve', 'Eve /Wood/', 'F', '1931'), person('ed', 'Ed /Wood/', 'M', '1930'),
  family('f1', 'al', 'ada', '20 AUG 1927', ['bess', 'cora']), family('f2', 'bo', 'bess', '8 OCT 1955'),
  family('f3', 'cy', 'cora', '1 JUN 1948'), family('f4', 'ed', 'eve', '2 JUN 1956'),
].join('')}0 TRLR\n`);
const woman = (age) => ({ age, gender: 'female', genderScore: 0.95, quality: 1 });
const faces = [woman(47), woman(27)]; // an older woman and the bride
const run = (more) => matchFaces(faces, tree, { anchors: new Map(), ...more });
const prob = (r, i, id) => r.results[i].candidates.find((c) => c.person.id === id)?.prob ?? 0;

test('the bride is someone who married around then', () => {
  const plain = run({ dateText: '1955', occasion: 'wedding' }), said = run({ dateText: '1955', occasion: 'wedding', about: { face: 1 } });
  assert.equal(said.results[1].candidates[0].person.id, '@bess@');
  assert.ok(prob(said, 1, '@bess@') > prob(plain, 1, '@bess@') + 0.2);
  assert.ok(prob(said, 1, '@cora@') < 0.05, 'same age, but married seven years before');
  const chips = (id) => explain(said.results[1].candidates.find((c) => c.person.id === id), faces[1], said.year).map((x) => `${x.tone}: ${x.text}`);
  assert.ok(chips('@bess@').includes('good: married 1955: fits the wedding'));
  assert.ok(chips('@cora@').includes('bad: married 1948, not then'));
  assert.ok(chips('@dot@').includes('meh: no marriage in tree'));
  assert.ok(prob(said, 1, '@dot@') > 0.001, 'trees leave marriages out, so nobody is ruled out');
});

test('naming her mother points to the right wedding, not the mother\'s own', () => {
  const r = run({ occasion: 'wedding', about: { face: 1 }, anchors: new Map([[0, '@ada@']]) });
  assert.ok(['@bess@', '@cora@'].includes(r.results[1].candidates[0].person.id));
  assert.ok(r.year.mean > 1945, `not 1927: ${r.year.mean}`);
});

test('a named person\'s own wedding dates the photo', () => {
  const r = run({ occasion: 'wedding', about: { person: '@bess@' } });
  assert.ok(Math.abs(r.year.mean - 1955.8) < 3, `${r.year.mean}`);
  assert.equal(r.results[1].candidates[0].person.id, '@bess@');
  const f = photoFacts(r, tree, new Map());
  assert.equal(f.date.likely[0], 1955);
  assert.match(f.date.from, /when Bess Hill married/);
  assert.match(f.occasions[0].text, /Bess Hill & Bo Reed married/);
  // The same when the face has been named.
  const named = run({ occasion: 'wedding', about: { face: 1 }, anchors: new Map([[1, '@bess@']]) });
  assert.ok(Math.abs(named.year.mean - 1955.8) < 3);
});

test('a date that was given is kept, and a clash is pointed out', () => {
  const r = run({ dateText: '1970', occasion: 'wedding', about: { person: '@bess@' } });
  assert.equal(Math.floor(r.year.mean), 1970);
  assert.match(photoFacts(r, tree, new Map(), { dateText: '1970' }).occasionNote, /doesn't fit Bess Hill's wedding/);
});

test('funerals, births, and an occasion nobody dated', () => {
  const funeral = run({ occasion: 'funeral', about: { person: '@ada@' } });
  assert.ok(Math.abs(funeral.year.mean - 1990.3) < 3);
  assert.ok(prob(funeral, 0, '@ada@') < 0.05, 'not in the photo of her own funeral');
  assert.ok(Math.abs(run({ occasion: 'baby', about: { person: '@eve@' } }).year.mean - 1931.9) < 3);
  const dot = run({ occasion: 'wedding', about: { person: '@dot@' } });
  assert.match(photoFacts(dot, tree, new Map()).occasionNote, /no date for a wedding/);
  // Without an occasion it only says who to expect.
  assert.ok(prob(run({ dateText: '1955', about: { person: '@dot@' } }), 1, '@dot@') > prob(run({ dateText: '1955' }), 1, '@dot@'));
});

test('kept with the picture, and private', () => {
  const hash = 'a'.repeat(64), box = [0, 0, 9, 9];
  const base = { hash, name: 'p.jpg', path: '', w: 90, h: 90, date: '1955', place: '', occasion: 'wedding', caption: 'The wedding of Bess Hill.',
    faces: [{ id: 'f1', box, who: { key: 'k:ada', name: 'Ada Hill', life: '', living: false } }] };
  const about = { key: 'k:bess', name: 'Bess Hill', life: '1929–', living: true };
  const saved = revise({ ...base, about: null, log: [] }, { ...base, about }, 5);
  assert.equal(saved.at, 5);
  assert.equal(saved.log[0].text, 'about: Bess Hill');
  const back = (p) => fromFile(toFile([p], {})).photos.get(hash);
  assert.deepEqual(back(saved).about, about);
  assert.deepEqual(back({ ...saved, about: { face: 'f1' } }).about, { face: 'f1' });
  assert.equal(back({ ...saved, about: { key: 5, face: {} } }).about, null);
  assert.ok(toXmp(base).includes('Bess Hill'), 'everyone in the caption has died');
  assert.ok(!toXmp({ ...base, naming: true }).includes('Bess Hill'));
  assert.ok(toXmp({ ...base, naming: true }, { hideLiving: false }).includes('Bess Hill'));
});

test('an event counts in whatever month it was', () => {
  for (const month of ['JAN', 'APR', 'JUL', 'OCT', 'DEC']) {
    const t = parseGedcom(`0 HEAD\n${person('a', 'A /B/', 'F', '1908')}${person('c', 'C /D/', 'M', '1905')}${family('f', 'c', 'a', `8 ${month} 1930`)}0 TRLR\n`);
    const at = (occasion) => matchFaces([woman(22)], t, { occasion, anchors: new Map([[0, '@a@']]) });
    assert.ok(at('wedding').occasion.events[0].chance > at('').year.grid.find((g) => g.y === 1930.5).w * 3, month);
  }
});
