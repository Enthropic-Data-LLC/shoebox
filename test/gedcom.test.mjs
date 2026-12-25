import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseGedcom, parseDate, relationPathsFrom, relationLabel } from '../js/gedcom.js';

const tree = parseGedcom(readFileSync(new URL('./fixtures/sample.ged', import.meta.url), 'utf8'));
const byName = (n) => [...tree.people.values()].find((p) => p.name === n);

test('dates in the forms GEDCOM files use', () => {
  const cases = {
    '13 April 1950': [1950.28, 1950.29],
    '20070405': [2007.25, 2007.27],
    'ABT 1900': [1897, 1903],
    '1940s': [1940, 1950],
    'BET 1900 AND 1910': [1900, 1911],
    '10/24/1923': [1923.8, 1923.83],
  };
  for (const [text, [lo, hi]] of Object.entries(cases)) {
    const d = parseDate(text);
    assert.ok(d, `${text} parses`);
    assert.ok(d.mid >= lo && d.mid <= hi, `${text}: mid ${d.mid} in [${lo}, ${hi}]`);
  }
  assert.equal(parseDate('Unknown'), null);
});

test('people, families and places', () => {
  assert.equal(tree.people.size, 14);
  assert.equal(tree.families.size, 4);
  const george = byName('George Hollis');
  assert.equal(george.sex, 'M');
  assert.equal(Math.floor(george.birth.mid), 1923);
  assert.equal(george.birth.source, 'recorded');
  assert.ok(tree.places.some((p) => p.name.startsWith('Akron') && p.lat > 41 && p.lon < -81));
});

test('a missing birth year is estimated from the family', () => {
  const samuel = byName('Samuel Price'); // no birth recorded; married 1920, children 1922 and 1925
  assert.equal(samuel.birth.source, 'inferred');
  assert.ok(samuel.birth.mid > 1880 && samuel.birth.mid < 1902, `estimated ${samuel.birth.mid}`);
});

test('relationships are named', () => {
  const dorothy = byName('Dorothy Price');
  const paths = relationPathsFrom(tree.people, dorothy.id, 6);
  const label = (n) => { const p = byName(n); return relationLabel(paths.get(p.id), p.sex); };
  assert.equal(label('George Hollis'), 'first cousin');
  assert.equal(label('Ruth Hollis'), 'mother');
  assert.equal(label('Walter Hollis'), 'grandfather');
  assert.equal(label('James Price'), 'brother');
});

test('every person gets a key that survives re-exports', () => {
  for (const p of tree.people.values()) assert.match(p.key, /^nm:/);
});
