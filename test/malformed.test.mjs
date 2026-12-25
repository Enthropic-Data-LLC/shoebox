// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
// Broken tree files and damaged photo data: no crash, no hang, no nonsense passed on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseGedcom } from '../js/gedcom.js';
import { matchFaces } from '../js/match.js';
import { readExif } from '../js/exif.js';

const sample = readFileSync(new URL('./fixtures/sample.ged', import.meta.url), 'utf8');
// Repeatable "random" numbers, so a failure can be run again.
function rng(seed) { return () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648; }

test('odd tree files parse without crashing', { timeout: 10000 }, () => {
  const cases = {
    empty: '', 'not a tree': 'hello\nworld', binary: '\u0000\u0001\ufffd'.repeat(500),
    'levels out of order': '5 NAME x\n3 NAME y\n0 @I1@ INDI\n4 DATE 1900\n2 PLAC z',
    'absurd level': '0 @I1@ INDI\n1 NAME A /B/\n999999999 DATE 1900\n1 SEX M',
    'huge level': '0 @I1@ INDI\n4294967295 DATE 1900\n0 TRLR',
    'no name': '0 @I1@ INDI\n0 TRLR',
    'missing people in a family': '0 @I1@ INDI\n0 @F1@ FAM\n1 HUSB @I9@\n1 WIFE @I1@\n1 CHIL @I8@',
    'own parent': '0 @I1@ INDI\n1 NAME A /B/\n0 @F1@ FAM\n1 HUSB @I1@\n1 CHIL @I1@',
    'object names': '0 @__proto__@ INDI\n1 NAME constructor /__proto__/\n1 BIRT\n2 DATE 1 constructor 1900',
    'old Mac line ends': '0 @I1@ INDI\r1 NAME A /B/\r0 TRLR',
  };
  for (const [name, text] of Object.entries(cases)) {
    let tree;
    assert.doesNotThrow(() => { tree = parseGedcom(text); }, name);
    for (const p of tree.people.values()) if (p.birth) assert.ok(Number.isFinite(p.birth.mid), `${name}: birth is a number`);
    assert.doesNotThrow(() => matchFaces([{ age: 30, gender: 'male', genderScore: 0.9, quality: 1 }], tree,
      { dateText: '1930', anchors: new Map() }), `${name}: matching`);
  }
  assert.equal({}.name, undefined);
});

test('a damaged copy of a good tree still parses', { timeout: 20000 }, () => {
  const rand = rng(7);
  for (let k = 0; k < 300; k++) {
    const chars = [...sample];
    for (let i = 0; i < 40; i++) chars[Math.floor(rand() * chars.length)] = String.fromCharCode(Math.floor(rand() * 128));
    const cut = Math.floor(rand() * chars.length);
    const text = chars.slice(0, k % 2 ? chars.length : cut).join('');
    assert.doesNotThrow(() => parseGedcom(text), `copy ${k}`);
  }
});

// A small JPEG header with date and GPS, built by hand.
function jpegWithExif({ date = '1955:06:14 10:00:00', gpsCount = 3 } = {}) {
  const b = Buffer.alloc(400);
  b.writeUInt16BE(0xffd8, 0); b.writeUInt16BE(0xffe1, 2); b.writeUInt16BE(390, 4); b.write('Exif\0\0', 6, 'latin1');
  const T = 12, at = (o) => T + o;
  b.write('II', T, 'latin1'); b.writeUInt16LE(42, at(2)); b.writeUInt32LE(8, at(4));
  const entry = (o, tag, type, count, value) => { b.writeUInt16LE(tag, at(o)); b.writeUInt16LE(type, at(o + 2)); b.writeUInt32LE(count >>> 0, at(o + 4)); b.writeUInt32LE(value, at(o + 8)); };
  b.writeUInt16LE(2, at(8)); entry(10, 0x0132, 2, 20, 200); entry(22, 0x8825, 4, 1, 60);
  b.write(date, at(200), 'latin1');
  b.writeUInt16LE(4, at(60)); entry(62, 1, 2, 2, 0x4e); entry(74, 2, 5, gpsCount, 240); entry(86, 3, 2, 2, 0x57); entry(98, 4, 5, gpsCount, 270);
  [[44, 1], [15, 1], [0, 1]].forEach(([n, d], i) => { b.writeUInt32LE(n, at(240 + i * 8)); b.writeUInt32LE(d, at(244 + i * 8)); });
  [[72, 1], [30, 1], [0, 1]].forEach(([n, d], i) => { b.writeUInt32LE(n, at(270 + i * 8)); b.writeUInt32LE(d, at(274 + i * 8)); });
  return b;
}

test('photo date and position are read', async () => {
  const x = await readExif(new Blob([jpegWithExif()]));
  assert.equal(x.date, '14 Jun 1955');
  assert.equal(x.lat, 44.25);
  assert.equal(x.lon, -72.5);
});

test('impossible photo dates and positions are left out', async () => {
  for (const date of ['1955:13:01 00:00:00', '0000:00:00 00:00:00', '1955:06:00 00:00:00', '1955:00:10 00:00:00']) {
    assert.equal((await readExif(new Blob([jpegWithExif({ date })]))).date, undefined, date);
  }
  const x = await readExif(new Blob([jpegWithExif({ gpsCount: 1 })]));
  assert.ok(x.lat === undefined || Number.isFinite(x.lat), `lat ${x.lat}`);
});

test('damaged photo data never crashes or hangs', { timeout: 20000 }, async () => {
  const rand = rng(11), good = jpegWithExif();
  const files = [Buffer.alloc(0), Buffer.from([0xff]), Buffer.from([0xff, 0xd8, 0xff, 0xe1]), Buffer.alloc(300, 0xff), jpegWithExif({ gpsCount: 0xffffffff })];
  for (let k = 0; k < 1000; k++) {
    const b = Buffer.from(good);
    for (let i = 0; i < 8; i++) b[2 + Math.floor(rand() * (b.length - 2))] = Math.floor(rand() * 256);
    files.push(k % 3 ? b : b.subarray(0, Math.floor(rand() * b.length)));
  }
  for (const [k, f] of files.entries()) {
    const x = await readExif(new Blob([f]));
    if (x.lat !== undefined) assert.ok(Number.isFinite(x.lat) && Number.isFinite(x.lon), `file ${k}: ${x.lat}, ${x.lon}`);
    if (x.date !== undefined) assert.match(x.date, /^\d{1,2} [A-Z][a-z]{2} \d{4}$/, `file ${k}`);
  }
});
