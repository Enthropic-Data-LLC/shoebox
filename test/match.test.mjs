import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseGedcom } from '../js/gedcom.js';
import { matchFaces, parseAgeRange, ageRange, relativeOrder } from '../js/match.js';
import { photoFacts } from '../js/facts.js';

const tree = parseGedcom(readFileSync(new URL('./fixtures/sample.ged', import.meta.url), 'utf8'));
const byName = (n) => [...tree.people.values()].find((p) => p.name === n);
const top = (res) => res.candidates[0]?.person.name;

// An invented photo: George (~32) and Helen (~29) with their son Thomas (~5), summer 1955.
const faces = [
  { age: 32, gender: 'male', genderScore: 0.92, quality: 1 },
  { age: 29, gender: 'female', genderScore: 0.9, quality: 1 },
  { age: 5, gender: 'male', genderScore: 0.6, quality: 1 },
];

test('typed ages become ranges', () => {
  const span = (r) => [r.lo, r.hi];
  assert.deepEqual(span(parseAgeRange('30-45')), [30, 45]);
  assert.deepEqual(span(parseAgeRange('40s')), [40, 50]);
  const child = parseAgeRange('child');
  assert.ok(child.lo >= 1 && child.hi <= 14);
  assert.equal(parseAgeRange('abc'), null);
  const r = ageRange({ age: 39, quality: 1 });
  assert.ok(r.lo < 39 && r.hi > 39, 'a face reading becomes a range around it');
});

test('with a date, each face finds the right person', () => {
  const r = matchFaces(faces, tree, { dateText: '1955', anchors: new Map() });
  assert.equal(top(r.results[0]), 'George Hollis');
  assert.equal(top(r.results[1]), 'Helen Kovac');
  assert.equal(top(r.results[2]), 'Thomas Hollis');
});

test('without a date, a confirmed face dates the photo', () => {
  const george = byName('George Hollis');
  const r = matchFaces(faces, tree, { dateText: '', anchors: new Map([[0, george.id]]) });
  assert.ok(Math.abs(r.year.mean - 1955) < 8, `year ${r.year.mean.toFixed(1)}`);
  // and his family is favoured for the other faces
  assert.equal(top(r.results[1]), 'Helen Kovac');
  assert.ok(r.results[1].candidates[0].kin?.label, 'Helen is labelled as his relative');
});

test('a wedding pulls the date to a family wedding', () => {
  const george = byName('George Hollis');
  const anchors = new Map([[0, george.id]]);
  const wedding = [{ age: 25, gender: 'male', genderScore: 0.9, quality: 1 }, { age: 22, gender: 'female', genderScore: 0.9, quality: 1 }];
  const r = matchFaces(wedding, tree, { dateText: '', anchors, occasion: 'wedding' });
  const best = r.occasion.events[0];
  assert.equal(Math.floor(best.date.mid), 1948, 'George and Helen married 1948');
  assert.equal(top(r.results[1]), 'Helen Kovac');
  const facts = photoFacts(r, tree, anchors, {});
  assert.match(facts.occasions[0].text, /married 18 SEP 1948/);
});

test('what the photo tells us: limits from births and deaths', () => {
  const thomas = byName('Thomas Hollis'), walter = byName('Walter Hollis');
  const anchors = new Map([[0, walter.id], [2, thomas.id]]);
  const old = [{ age: 80, gender: 'male', genderScore: 0.9, quality: 1 }, faces[1], faces[2]];
  const r = matchFaces(old, tree, { dateText: '', anchors });
  const facts = photoFacts(r, tree, anchors, {});
  const text = facts.limits.map((l) => l.text).join(' | ');
  assert.match(text, /no earlier than 1950/); // Thomas born 1950
  assert.match(text, /no later than 1941/); // Walter died 1941: an impossible pair, and it says so
});

test('"someone not in this tree" is always possible', () => {
  const r = matchFaces([{ age: 60, gender: 'female', genderScore: 0.9, quality: 1 }], tree, { dateText: '1890', anchors: new Map() });
  assert.ok(r.results[0].unknownProb > 0.5, `nobody in the tree was 60 in 1890: unknown ${r.results[0].unknownProb}`);
});

test('someone already named in other pictures stands out in a big tree, if the face fits', () => {
  const people = new Map(tree.people);
  const g = byName('George Hollis');
  for (let i = 0; i < 5000; i++) people.set(`x${i}`, { ...g, id: `x${i}`, name: `Other ${i}`, parents: [], children: [], spouses: [] });
  const run = (lr) => { const r = matchFaces([faces[0]], { ...tree, people }, { anchors: new Map(), likeness: (i, id) => (id === g.id ? { sim: 0, lr } : null) }).results[0];
    return r.candidates.find((c) => c.person.id === g.id).prob; };
  assert.ok(run(60) > 0.4, `fits: ${run(60)}`);
  assert.ok(run(4) < 0.2, `only a family likeness: ${run(4)}`);
  assert.ok(run(0.2) < 0.02, `does not fit: ${run(0.2)}`);
});

test('relative ages: birth dates beat how old people look', () => {
  // Edith (born 1898) reads 30; her son George (born 1923) reads 41.
  const edith = byName('Edith Marsh'), george = byName('George Hollis');
  const f = (age) => ({ age, quality: 1 });
  const two = new Map([[0, edith.id], [1, george.id]]);
  const r = relativeOrder([f(30), f(41)], new Set(), two, tree.people);
  assert.deepEqual(r.map((x) => [x.face, Math.round(x.gap), x.known]), [[0, 0, true], [1, 25, true]]);
  assert.equal(r[0].clash, 1, 'and says the faces look the other way round');
  assert.equal(relativeOrder([f(60), f(35)], new Set(), two, tree.people)[0].clash, null);
  // An unidentified child is still the youngest, placed around them by looks.
  const three = relativeOrder([f(30), f(41), f(6)], new Set(), two, tree.people);
  assert.deepEqual(three.map((x) => x.face), [0, 1, 2]);
  assert.equal(three[2].known, false);
  // Nobody identified: as before.
  assert.deepEqual(relativeOrder([f(20), f(60)]).map((x) => [x.face, Math.round(x.gap)]), [[1, 0], [0, 50]]);
  // Known by date though the face couldn't be read.
  assert.deepEqual(relativeOrder([{}, {}], new Set(), two, tree.people).map((x) => x.face), [0, 1]);
});
