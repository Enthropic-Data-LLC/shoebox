// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { plainSha256 } from '../js/sha256.js';
import { ageLine, moved } from '../js/ageorder.js';
import * as a from '../js/album.js';
import * as c from '../js/catalog.js';

const axis = (i) => Float32Array.from({ length: 128 }, (_, k) => (k === i ? 1 : 0));
const between = (i, j, cos) => axis(i).map((v, k) => v * cos + axis(j)[k] * Math.sqrt(1 - cos * cos));
const H = (n) => String(n).repeat(64).slice(0, 64);
const face = (id, e, more = {}) => ({ id, box: [10, 20, 30, 40], m: c.MODEL, e, q: 1, age: 40, gender: 'male', thumb: 'data:image/jpeg;base64,AAAA', who: null, no: [], ...more });
const photo = (n, faces, more = {}) => ({ hash: H(n), name: `p${n}.jpg`, path: `p${n}.jpg`, w: 200, h: 100, orient: 1, date: '', place: '', occasion: '', at: 0, faces, log: [], ...more });
const who = (key, name, living = false) => ({ key, name, life: '', living });
const people = new Map([['dad', { key: 'dad', name: 'Dad', sex: 'M', birth: { mid: 1900, sd: 0 }, death: { mid: 1960, sd: 0 } }], ['son', { key: 'son', name: 'Son', sex: 'M', birth: { mid: 1930, sd: 0 } }]]);
const describe = (p) => ({ name: p.name, life: '' });
const known = (prints) => { const cat = {}; for (const [k, e] of prints) c.add(cat, k, { name: k, life: '' }, { e, q: 1, age: 40 }); return cat; };
const waiting = (cat) => c.waiting(cat).map((w) => [w.key, w.print.pic[0], w.print.faceId]);

test('confirming someone finds them in the other pictures, for the user to check', () => {
  const cat = known([['dad', axis(0)]]);
  const photos = [photo(1, [face('a', between(0, 5, 0.7)), face('b', axis(9))]), photo(2, [face('a', axis(8))])];
  assert.equal(a.lookBack(photos, ['dad'], cat, people, describe), 1);
  assert.deepEqual(waiting(cat), [['dad', '1', 'a']]);
  assert.equal(photos[0].faces[0].who, null, 'nothing is named without a yes');
  assert.equal(a.lookBack(photos, ['dad'], cat, people, describe), 0, 'asked once');
});

test('look-back holds off when a relative fits about as well, or it cannot be them', () => {
  const near = Float32Array.from(axis(0), (v, k) => v * 0.6 + axis(1)[k] * 0.57 + axis(2)[k] * 0.56);
  assert.equal(a.lookBack([photo(1, [face('a', near)])], ['dad'], known([['dad', axis(0)], ['son', axis(1)]]), people, describe), 0, 'father or son?');
  assert.equal(a.lookBack([photo(1, [face('a', near)])], ['dad'], known([['dad', axis(0)]]), people, describe), 1);
  const one = (more, f = {}) => a.lookBack([photo(1, [face('a', axis(0), f)], more)], ['dad'], known([['dad', axis(0)]]), people, describe);
  assert.equal(one({ date: '1950' }), 1);
  assert.equal(one({ date: '1975' }), 0, 'dead by then');
  assert.equal(one({}, { no: ['dad'] }), 0, 'already ruled out');
  assert.equal(one({}, { stranger: true }), 0);
  assert.equal(one({}, { who: who('son', 'Son') }), 0);
});

test('changes are dated and kept; opening a picture is not a change', () => {
  const p = photo(1, [face('a', axis(0))]);
  const seen = a.revise(null, p, 5);
  assert.equal(seen.at, 0);
  const named = a.revise(seen, a.name(seen, 'a', who('dad', 'Dad')), 10);
  const undone = a.revise(named, a.name(named, 'a', null), 20);
  assert.deepEqual([named.at, undone.at], [10, 20]);
  assert.deepEqual(undone.log, [{ at: 10, text: 'named Dad' }, { at: 20, text: 'no longer Dad' }]);
  assert.equal(a.revise(undone, { ...undone }, 30).at, 20);
  assert.equal(a.revise(undone, { ...undone, inlaws: 'none' }, 30).at, 30);
  const single = a.revise(undone, { ...undone, faces: [{ ...undone.faces[0], married: 'no' }] }, 30);
  assert.equal(single.log.at(-1).text, 'married: not yet');
  assert.equal(a.fromFile(a.toFile([single], {})).photos.get(H(1)).faces[0].married, 'no');
  const back = (inlaws) => a.fromFile(a.toFile([{ ...undone, inlaws }], {})).photos.get(H(1)).inlaws;
  assert.deepEqual([back('none'), back('any'), back('<b>'), back(undefined)], ['none', 'any', '', '']);
});

test('the catalog file brings everything back', () => {
  const cat = known([['dad', axis(0)]]);
  const p = a.name(photo(1, [face('a', between(0, 1, 0.5)), face('b', null, { m: undefined })], { at: 9, date: '1950' }), 'a', who('dad', 'Dad'));
  c.add(cat, 'dad', { name: 'Dad', life: '' }, a.printOf(p, p.faces[0]));
  const file = a.fromFile(a.toFile([p], cat, ['x1']));
  const photos = new Map(), cat2 = {}, gone = new Set();
  assert.deepEqual(a.mergeIn(file, photos, cat2, gone), [H(1)]);
  assert.equal(cat2.dad.faces.length, 2);
  assert.ok(c.cosine(photos.get(H(1)).faces[0].e, p.faces[0].e) > 0.99999);
  assert.equal(photos.get(H(1)).faces[0].who.name, 'Dad');
  assert.ok(gone.has('x1'));
});

test('what was undone or forgotten does not come back from an older file', () => {
  const cat = known([['dad', axis(0)]]);
  const id = cat.dad.faces[0].id;
  const p = a.name(photo(1, [face('a', between(0, 1, 0.5))], { at: 9 }), 'a', who('dad', 'Dad'));
  c.add(cat, 'dad', { name: 'Dad', life: '' }, a.printOf(p, p.faces[0]));
  const old = a.fromFile(a.toFile([p], cat));
  const photos = new Map([[H(1), { ...a.name(p, 'a', null), at: 12 }]]), mine = {};
  a.mergeIn(old, photos, mine, new Set([id]));
  assert.equal(photos.get(H(1)).faces[0].who, null);
  assert.deepEqual(mine, {});
});

test('a damaged, foreign or hostile catalog file is refused or cleaned', () => {
  for (const [text, why] of [['{', /damaged/], ['[]', /not made by/], ['{"format":"other"}', /not made by/], ['{"format":"shoebox-catalog","version":2}', /newer/]]) assert.throws(() => a.fromFile(text), why);
  const evil = '"><img src=x onerror=alert(1)>';
  const f = a.fromFile(JSON.stringify({ format: a.FORMAT, version: 1, gone: [5], people: { k: { name: 5, faces: [{ id: 'i', e: 'AAAA' }, null] } },
    photos: { bad: {}, [H(2)]: { name: 3, faces: [{ id: 'a', box: [1, 2, 3, 4], thumb: `data:image/svg+xml,${evil}`, e: 'zz' }, { id: 'b', box: [1, 'x', 3, 4] }, 7] } } }));
  assert.deepEqual([...f.photos.keys()], [H(2)]);
  assert.deepEqual(f.photos.get(H(2)).faces.map((x) => [x.id, x.thumb, x.e]), [['a', '', null]]);
  assert.deepEqual([f.people, f.gone], [{}, []]);
});

test('the tag file has names and places of faces, without the living unless asked', () => {
  const p = photo(1, [face('a', null, { who: who('dad', 'Al "Bud" <O\'Neil> & Co') }), face('b', null, { who: who('kid', 'Kid Young', true) })], { date: '1950', place: 'Akron, Ohio', caption: 'Left to right: Al, Kid Young.' });
  const x = a.toXmp(p);
  assert.ok(a.isOurs(x));
  assert.match(x, /mwg-rs:Name="Al &quot;Bud&quot; &lt;O&#39;Neil&gt; &amp; Co"/);
  assert.match(x, /stArea:x="0\.125" stArea:y="0\.4" stArea:w="0\.15" stArea:h="0\.4"/);
  assert.match(x, /stDim:w="200" stDim:h="100"/);
  assert.match(x, /photoshop:DateCreated="1950"/);
  assert.doesNotMatch(x, /Kid/, 'not even in the caption');
  assert.match(a.toXmp(p, { hideLiving: false }), /Name="Kid Young"[^]*|Left to right/);
  assert.equal(a.toXmp(photo(2, [face('a', null)])), '');
  assert.match(a.toXmp(photo(2, [], { date: 'about 1950' })), /Date: about 1950/);
  assert.doesNotMatch(a.toXmp(photo(2, [], { date: '1940s' })), /DateCreated/);
});

test('face places are right for photos stored turned', () => {
  // A face near the top left as shown, 100 wide by 200 tall on screen.
  const at = (o) => { const r = a.storedArea([0, 0, 20, 20], 100, 200, o); return [r.x, r.y, r.w, r.h, r.W, r.H].map((v) => +v.toFixed(3)); };
  assert.deepEqual(at(1), [0.1, 0.05, 0.2, 0.1, 100, 200]);
  assert.deepEqual(at(3), [0.9, 0.95, 0.2, 0.1, 100, 200]);
  assert.deepEqual(at(6), [0.05, 0.9, 0.1, 0.2, 200, 100]); // shown turned clockwise: its top left is the stored bottom left
  assert.deepEqual(at(8), [0.95, 0.1, 0.1, 0.2, 200, 100]);
});

test('file fingerprints are the same with and without the browser\'s own SHA-256', () => {
  for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 100003]) {
    const b = Uint8Array.from({ length: n }, (_, i) => (i * 31 + n) & 255);
    assert.equal(plainSha256(b), createHash('sha256').update(b).digest('hex'), `${n} bytes`);
  }
});

test('someone\'s pictures: age order, corrected by the user', () => {
  const p = { birth: { mid: 1900, sd: 0 } };
  const f = (id, age, date = '') => ({ id, age, date });
  const ids = (l) => l.map((i) => i.x.id).join('');
  const faces = [f('a', 50), f('b', 20), f('c', 60, '1930')];
  assert.equal(ids(ageLine(faces, undefined, p)), 'bca', 'a date beats how old the face reads');
  assert.equal(ageLine(faces, undefined, p)[1].age.toFixed(0), '31');
  // The user says a comes before c (1930), so it can't be a 50-year-old.
  const l = ageLine(faces, { ids: ['b', 'a', 'c'] }, p);
  assert.equal(ids(l), 'bac');
  assert.ok(l[1].age < 33 && l[1].age <= l[2].age && l[0].age === 20, JSON.stringify(l.map((i) => i.age)));
  assert.equal(ids(ageLine([...faces, f('d', 25)], { ids: ['b', 'a', 'c', 'gone'] }, p)), 'bdac', 'new pictures find their place');
  assert.deepEqual(ageLine([f('x', 30, '1950'), f('y', 30, '1940')], { ids: ['x', 'y'] }, p).map((i) => i.clash), [false, true]);
  assert.deepEqual(moved(['a', 'b', 'c'], 'a', 2), ['b', 'c', 'a']);
  assert.equal(ageLine([f('n', null)], { ids: ['n'] }, {})[0].age, null);
});

test('the later age order wins, and a damaged one is ignored', () => {
  const cat = known([['dad', axis(0)]]);
  cat.dad.order = { at: 5, ids: ['x', 'y'] };
  const file = a.fromFile(a.toFile([], cat));
  for (const [at, want] of [[9, 'mine'], [1, 'x']]) {
    const mine = known([['dad', axis(1)]]); mine.dad.order = { at, ids: ['mine'] };
    a.mergeIn(file, new Map(), mine, new Set());
    assert.equal(mine.dad.order.ids[0], want);
  }
  const bad = JSON.parse(a.toFile([], cat)); bad.people.dad.order = { at: 'soon', ids: 'no' };
  assert.equal(a.fromFile(JSON.stringify(bad)).people.dad.order, undefined);
});

test('the tag file carries the FamilySearch ID, but not of the living', () => {
  const p = photo(1, [face('a', null, { who: who('fs:ABCD-123', 'Al') }), face('b', null, { who: who('fs:WXYZ-987', 'Kid', true) }), face('c', null, { who: who('nm:bo|1900', 'Bo') })]);
  const x = a.toXmp(p);
  assert.match(x, /PersonId><rdf:Bag><rdf:li>https:\/\/www\.familysearch\.org\/tree\/person\/details\/ABCD-123</);
  assert.doesNotMatch(x, /WXYZ|nm:bo/);
});
