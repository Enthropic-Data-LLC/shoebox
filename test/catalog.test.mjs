// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../js/catalog.js';
import { parseGedcom } from '../js/gedcom.js';

// Made-up fingerprints: a unit vector per "person", turned towards another by a chosen likeness.
const axis = (i) => Float32Array.from({ length: 128 }, (_, k) => (k === i ? 1 : 0));
const between = (i, j, cos) => axis(i).map((v, k) => v * cos + axis(j)[k] * Math.sqrt(1 - cos * cos));
const print = (e, more = {}) => ({ e, q: 1, age: 40, thumb: 'data:,', ...more });
const ann = { name: 'Ann Test', life: '1900–1980' };

test('a person is recognised through the ages in between', () => {
  const cat = {};
  const child = axis(0), young = between(0, 1, 0.6), old = axis(1); // child and old have nothing in common
  c.add(cat, 'ann', ann, print(child));
  assert.ok(c.likeness({ e: old, q: 1, age: 70 }, cat.ann).lr < 1, 'the child alone does not match');
  c.add(cat, 'ann', ann, print(young));
  const l = c.likeness({ e: old, q: 1, age: 70 }, cat.ann);
  assert.ok(l.lr > 10, `the years between link them: ${l.lr}`);
  assert.equal(l.n, 2);
});

test('waiting faces are not used until accepted', () => {
  const cat = {};
  const { print: p } = c.add(cat, 'ann', ann, print(axis(0), { wait: true }));
  assert.equal(c.likeness({ e: axis(0) }, cat.ann), null);
  assert.equal(c.waiting(cat).length, 1);
  c.accept(cat, 'ann', p.id);
  assert.ok(c.likeness({ e: axis(0), q: 1 }, cat.ann).lr > 10);
  assert.equal(c.waiting(cat).length, 0);
});

test('the same face is kept once; confirming it settles a waiting copy', () => {
  const cat = {};
  c.add(cat, 'ann', ann, print(axis(0), { wait: true }));
  assert.equal(c.add(cat, 'ann', ann, print(axis(0))).added, true);
  assert.equal(c.add(cat, 'ann', ann, print(axis(0))).added, false);
  assert.equal(cat.ann.faces.length, 1);
  assert.equal(c.waiting(cat).length, 0);
});

test('over the limit, the most repetitive print goes and the odd one stays', () => {
  const cat = {};
  const { print: rare } = c.add(cat, 'ann', ann, print(axis(120)));
  for (let i = 0; i < c.KEEP + 6; i++) c.add(cat, 'ann', ann, print(between(0, i + 1, 0.9)));
  assert.equal(cat.ann.faces.length, c.KEEP);
  assert.ok(cat.ann.faces.includes(rare));
});

test('young children and poor readings count for less', () => {
  const lr = (more) => { const cat = {}; c.add(cat, 'ann', ann, print(axis(0), more)); return c.likeness({ e: between(0, 1, 0.5), q: 1, age: 30 }, cat.ann).lr; };
  assert.ok(lr({}) > 3 * lr({ age: 4 }));
  assert.ok(lr({}) > lr({ q: 0.3 }));
});

test('prints from another model are never compared', () => {
  const cat = c.normalize({ ann: { ...ann, faces: [{ e: Array(1024).fill(0.1) }] }, bob: [[0.1, 0.2]] });
  assert.equal(c.likeness({ e: axis(0) }, cat.ann), null);
  assert.ok(cat.ann.faces[0].id && cat.bob.faces[0].id);
});

const face = (e, box = [0, 0, 10, 10]) => ({ e, q: 1, age: 40, box });

test('who is who in a linked picture', () => {
  const cat = {};
  c.add(cat, 'ann', ann, print(axis(0)));
  const ann2 = between(0, 5, 0.7), bob = axis(3);
  const why = (faces, tagged, k = cat) => c.assign(faces, tagged, k).map((a) => [a.key, a.face, a.why]);
  assert.deepEqual(why([face(bob)], [{ key: 'bob' }]), [['bob', 0, 'only']]);
  assert.deepEqual(why([face(bob)], [{ key: 'bob' }, { key: 'cat' }]), [], 'one face, two people: no guess');
  assert.deepEqual(why([face(bob), face(ann2)], [{ key: 'bob' }, { key: 'ann' }]), [['ann', 1, 'alike']]);
  assert.deepEqual(why([face(between(0, 5, 0.7)), face(between(0, 6, 0.65))], [{ key: 'ann' }]), [], 'two faces fit: no guess');
  assert.deepEqual(why([face(bob, [0, 0, 10, 10]), face(axis(4), [50, 0, 10, 10])], [{ key: 'dee', crop: [45, 0, 20, 20] }]), [['dee', 1, 'marked']]);
});

const G = (body) => parseGedcom(`0 HEAD\n${body}0 TRLR\n`);
const indi = (n, birth, rest) => `0 @I${n}@ INDI\n1 NAME P${n} /Test/\n1 BIRT\n2 DATE ${birth}\n${rest}`;

test('pictures are found however the program stores them', () => {
  const { people } = G(
    indi(1, 1900, '1 OBJE\n2 FORM URL\n2 FILE https://a.example/x.jpg\n2 TITL Web\n')
    + indi(2, 1910, '1 OBJE @M1@\n2 _POSITION 10 20 110 140\n') // MyHeritage-style corners
    + indi(3, 1920, '1 OBJE @M1@\n2 CROP\n3 TOP 5\n3 LEFT 6\n3 HEIGHT 70\n3 WIDTH 60\n') // GEDCOM 7
    + indi(4, 1930, '1 OBJE\n2 FILE D:\\Family\\scan.jpg\n2 _CUTOUT Y\n2 _POSITION 1 2 3 4\n')
    + indi(5, 1700, '1 DEAT\n2 DATE 1770\n1 OBJE\n2 FILE https://a.example/painting.jpg\n')
    + indi(6, 1940, '1 OBJE\n2 FILE https://a.example/will.pdf\n1 OBJE @GONE@\n')
    + '0 @M1@ OBJE\n1 FILE C:\\Users\\Me\\Pictures\\group.jpg\n2 FORM jpg\n2 TITL Group\n');
  const pics = c.linkedPictures(people);
  assert.deepEqual(pics.map((p) => p.file), ['D:\\Family\\scan.jpg', 'C:\\Users\\Me\\Pictures\\group.jpg', 'https://a.example/x.jpg'], 'youngest first; no painting, no PDF');
  const group = pics[1];
  assert.equal(group.url, null);
  assert.equal(group.title, 'Group');
  assert.deepEqual(group.tagged.map((t) => t.crop), [[10, 20, 100, 120], [6, 5, 60, 70]]);
  assert.equal(pics[0].tagged[0].crop, null, 'a cut-out is already just the person');
});

test('file paths from another computer match the chosen folder, or are left out', () => {
  const pics = ['C:\\Me\\1920s\\a.jpg', '/old/disk/b.JPG', 'C:\\Me\\c.jpg', 'C:\\Me\\gone.jpg'].map((file) => ({ ref: file, url: null, file }));
  const file = (webkitRelativePath) => ({ name: webkitRelativePath.split('/').pop(), webkitRelativePath });
  const files = ['Pics/1920s/a.jpg', 'Pics/1930s/a.jpg', 'Pics/b.jpg', 'Pics/x/c.jpg', 'Pics/y/c.jpg'].map(file);
  const m = c.matchFiles(pics, files);
  assert.equal(m.get(pics[0].ref), files[0]);
  assert.equal(m.get(pics[1].ref), files[2]);
  assert.equal(m.has(pics[2].ref), false, 'two equally good: no guess');
  assert.equal(m.size, 2);
});

test('doubts are raised before a suggestion is accepted', () => {
  const [woman, early] = [...G(indi(1, 1900, '1 SEX F\n') + indi(2, 1764, '1 DEAT\n2 DATE 1838\n')).people.values()];
  assert.equal(c.doubt({ gender: 'male', genderScore: 0.97, age: 40 }, woman), 'looks male');
  assert.equal(c.doubt({ gender: 'male', genderScore: 0.97, age: 3 }, woman), '');
  assert.equal(c.doubt({}, early), 'died before photography');
  const cat = {}; c.add(cat, 'w', ann, print(axis(0)));
  assert.equal(c.doubt({ e: axis(1), q: 1 }, woman, cat.w), 'not like their other faces');
});

test('a big tree is read outwards from the person chosen', () => {
  const { people } = G(
    indi(1, 1990, '1 OBJE\n2 FILE https://a.example/stranger.jpg\n')
    + indi(2, 1900, '1 FAMS @F1@\n1 OBJE\n2 FILE https://a.example/parent.jpg\n')
    + indi(3, 1930, '1 FAMC @F1@\n1 OBJE\n2 FILE https://a.example/self.jpg\n')
    + '0 @F1@ FAM\n1 HUSB @I2@\n1 CHIL @I3@\n');
  const order = c.nearestFirst(c.linkedPictures(people), people, '@I3@').map((p) => p.file.split('/').pop());
  assert.deepEqual(order, ['self.jpg', 'parent.jpg', 'stranger.jpg']);
});
