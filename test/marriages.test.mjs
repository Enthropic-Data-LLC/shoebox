// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseGedcom } from '../js/gedcom.js';
import { matchFaces, explain } from '../js/match.js';
import { photoFacts } from '../js/facts.js';
import { bloodOf, byMarriage, joinedBy, unionDate } from '../js/marriages.js';

// Al and Bea married in 1930. Al: parents Gus and Hal(da), brother Cal, whose wife is Dot (no wedding
// date; first child Eve, 1936). Bea: parents Ike and Jo, sister Kay. Al and Bea's son is Lou.
const who = { al: 1905, bea: 1907, gus: 1880, hal: 1882, cal: 1908, dot: 1910, eve: 1936, ike: 1878, jo: 1880, kay: 1909, lou: 1932, meg: 1933 };
// Lou later marries Meg, so there's a way from Al to Bea that avoids their own wedding.
const fam = [['lou', 'meg', [], 1955], ['gus', 'hal', ['al', 'cal'], 1903], ['ike', 'jo', ['bea', 'kay'], 1905], ['al', 'bea', ['lou'], 1930], ['cal', 'dot', ['eve'], null]];
const women = ['bea', 'hal', 'dot', 'eve', 'jo', 'kay', 'meg'];
const ged = `0 HEAD\n${Object.entries(who).map(([n, y]) => `0 @${n}@ INDI\n1 NAME ${n} /Test/\n1 SEX ${women.includes(n) ? 'F' : 'M'}\n1 BIRT\n2 DATE ${y}\n1 DEAT\n2 DATE ${y + 80}\n`).join('')}${
  fam.map(([h, w, kids, y], i) => `0 @F${i}@ FAM\n1 HUSB @${h}@\n1 WIFE @${w}@\n${kids.map((k) => `1 CHIL @${k}@\n`).join('')}${y ? `1 MARR\n2 DATE ${y}\n` : ''}`).join('')}0 TRLR\n`;
const tree = parseGedcom(ged), P = tree.people;
const names = (ids) => [...ids].map((x) => x.replace(/@/g, '')).sort().join(' ');

test('blood relatives and family by marriage are told apart', () => {
  assert.equal(names(bloodOf(P, '@al@')), 'al cal eve gus hal lou');
  const m = byMarriage(P, '@al@');
  assert.equal(names(m.keys()), 'bea dot ike jo kay meg');
  assert.equal(Math.floor(m.get('@kay@').mid), 1930);
  assert.equal(names(byMarriage(P, '@lou@').keys()), 'dot meg', 'both sides are blood to the son');
  assert.equal(Math.floor(byMarriage(P, '@bea@').get('@dot@').mid), 1934, 'two marriages away: the later one');
});

test('a missing wedding date is worked out, and never beats a known one', () => {
  assert.equal(unionDate(P, '@cal@', '@dot@').how, 'first child');
  assert.equal(joinedBy(null, 1800), 1, 'unknown: nobody is ruled out');
  assert.ok(joinedBy({ mid: 1930, sd: 0 }, 1920) < 0.05 && joinedBy({ mid: 1930, sd: 0 }, 1932) > 0.95);
  // A second way round to Bea's side, through a marriage nothing is known about.
  const t = parseGedcom(ged.replace('0 TRLR', '0 @x@ INDI\n1 NAME X /Test/\n0 @y@ INDI\n1 NAME Y /Test/\n0 @F8@ FAM\n1 HUSB @x@\n1 WIFE @hal@\n0 @F9@ FAM\n1 HUSB @x@\n1 WIFE @kay@\n0 TRLR')).people;
  assert.equal(Math.floor(byMarriage(t, '@al@').get('@bea@').mid), 1930);
});

const faces = [{ age: 20, gender: 'male', genderScore: 0.95, quality: 1 }, { age: 17, gender: 'female', genderScore: 0.95, quality: 1 }];
const run = (dateText, inlaws, anchor = '@al@') => {
  const r = matchFaces(faces, tree, { dateText, anchors: new Map([[0, anchor]]), inlaws });
  return { r, c: r.results[1].candidates, p: (id) => r.results[1].candidates.find((x) => x.person.id === `@${id}@`)?.prob || 0 };
};

test('in-laws are suggested once married, always, or never', () => {
  const odds = (x) => x.p('kay') / x.p('cal'); // against Al's own brother
  assert.ok(odds(run('1925', 'date')) < odds(run('1925', 'any')) / 20, 'five years too early');
  const after = matchFaces([{ ...faces[0], age: 30 }, { ...faces[1], age: 26 }], tree, { dateText: '1935', anchors: new Map([[0, '@al@']]) }).results[1].candidates;
  assert.ok(after.find((x) => x.person.id === '@kay@').prob > 0.1, 'family by then');
  assert.equal(names(run('1925', 'none').c.map((x) => x.person.id)), 'cal eve gus hal lou');
  assert.ok(odds(run('', 'date')) < odds(run('', 'any')) / 2, 'no date given: judged from the ages');
  const kay = run('1925', 'date');
  assert.ok(explain(kay.c.find((x) => x.person.id === '@kay@'), faces[1], kay.r.year).some((w) => w.text === 'not family until the marriage in 1930'));
});

test('with husband and wife both confirmed, both families count', () => {
  const r = matchFaces([...faces, { ...faces[1] }], tree, { dateText: '1925', anchors: new Map([[0, '@al@'], [1, '@bea@']]), inlaws: 'none' });
  assert.equal(names(r.results[2].candidates.map((x) => x.person.id)), 'cal eve gus hal ike jo kay lou');
});

test('with nobody confirmed the setting changes nothing', () => {
  const p = (inlaws) => matchFaces(faces, tree, { dateText: '1925', anchors: new Map(), inlaws }).results[1].candidates.map((x) => x.prob);
  assert.deepEqual(p('none'), p('any'));
});

test('"not married yet" dates the photo before the wedding and keeps the in-laws out', () => {
  // Al reads about 27: 1932 by his age alone, just after the wedding.
  const at = (married, more = {}) => matchFaces([{ ...faces[0], age: 27, married }, faces[1]], tree, { anchors: new Map([[0, '@al@']]), inlaws: 'any', ...more });
  const [open, no, yes] = ['', 'no', 'yes'].map((m) => at(m));
  assert.ok(no.year.mean < 1930.5 && no.year.mean < open.year.mean - 1.5 && yes.year.mean > open.year.mean, [no, open, yes].map((r) => r.year.mean.toFixed(1)).join());
  assert.match(photoFacts(no, tree, new Map([[0, '@al@']])).date.from, /al Test not being married yet \(wedding 1930\)/);
  const old = matchFaces([{ ...faces[0], age: 50, married: 'no' }], tree, { anchors: new Map([[0, '@al@']]) });
  assert.ok(old.year.mean > 1940, 'a clear age outweighs it');
  assert.match(photoFacts(old, tree, new Map([[0, '@al@']])).date.from, /ages of al Test\. But al Test looks too old to be unmarried \(wedding 1930\): check/);
  const of = (r, id) => r.results[1].candidates.find((x) => x.person.id === `@${id}@`);
  for (const id of ['bea', 'kay', 'meg']) assert.equal(of(no, id).notYet, 'al Test', id);
  assert.equal(of(no, 'dot').notYet, undefined, "his brother's wife is another matter");
  assert.ok(of(no, 'kay').prob / of(no, 'cal').prob < of(open, 'kay').prob / of(open, 'cal').prob / 5);
  // Both of a couple confirmed: her family is in the photo in its own right.
  const both = matchFaces([{ ...faces[0], married: 'no' }, faces[1], faces[1]], tree, { dateText: '1928', anchors: new Map([[0, '@al@'], [1, '@bea@']]) });
  assert.equal(both.results[2].candidates.find((x) => x.person.id === '@kay@').notYet, undefined);
});

test('a face marked not married yet favours people still single then', () => {
  const bea = (dateText, married) => matchFaces([{ age: 26, gender: 'female', genderScore: 0.95, quality: 1, married }], tree, { dateText, anchors: new Map() }).results[0].candidates.find((x) => x.person.id === '@bea@');
  assert.ok(bea('1933', 'no').prob < bea('1933', '').prob / 3, 'married three years');
  assert.ok(bea('1928', 'yes').prob < bea('1928', '').prob / 3);
  assert.ok(explain(bea('1933', 'no'), { age: 26, gender: 'female' }, { mean: 1933, sd: 0, given: true }).some((w) => w.text === 'married since 1930'));
});
