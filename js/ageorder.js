// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
// Someone's pictures from youngest to oldest: Shoebox's guess, corrected by the user's own order.
// Pure module (no DOM). The order is kept on the person's catalog entry: order: { at, ids }.

import { parseDate } from './gedcom.js';
import { faceAgeSd } from './match.js';

// Age in a picture: from its date if there is one, otherwise as the face reads.
function reading(x, person, date) {
  const d = parseDate(date || '');
  if (d && person?.birth) return { age: d.mid - person.birth.mid, sd: Math.hypot((d.max - d.min) / 3.5, person.birth.sd, 0.5), dated: d };
  return x.age == null ? { age: null, sd: 1, dated: d } : { age: x.age, sd: faceAgeSd(x.age), dated: d };
}

/**
 * faces: a person's confirmed prints. order: { ids } or undefined. dateOf: print -> date text.
 * Returns [{ x, age, year, dated, clash }] from youngest to oldest. In the user's order, ages are
 * the closest ones to the readings that never go down (so a wrong reading is put right by the
 * pictures around it, and dated pictures count most). clash: its date contradicts the order.
 */
export function ageLine(faces, order, person, dateOf = (x) => x.date) {
  const items = faces.map((x) => ({ x, ...reading(x, person, dateOf(x)) }));
  const place = new Map((order?.ids || []).map((id, i) => [id, i]));
  const byAge = (a, b) => (a.age ?? 200) - (b.age ?? 200);
  const line = items.filter((i) => place.has(i.x.id)).sort((a, b) => place.get(a.x.id) - place.get(b.x.id));
  const sorted = line.length > 0;
  // Pictures added since go where their age puts them.
  for (const i of items.filter((y) => !place.has(y.x.id)).sort(byAge)) {
    const at = i.age == null ? -1 : line.findIndex((y) => y.age != null && y.age > i.age);
    line.splice(at < 0 ? line.length : at, 0, i);
  }
  let latest = -Infinity;
  for (const i of line) { if (i.dated) { i.clash = i.dated.max < latest; latest = Math.max(latest, i.dated.min); } }
  if (sorted) {
    const blocks = [];
    for (const i of line) {
      if (i.age == null) continue;
      blocks.push({ w: 1 / i.sd ** 2, age: i.age, of: [i] });
      while (blocks.length > 1 && blocks.at(-2).age > blocks.at(-1).age) {
        const b = blocks.pop(), a = blocks.at(-1);
        a.age = (a.age * a.w + b.age * b.w) / (a.w + b.w); a.w += b.w; a.of.push(...b.of);
      }
    }
    for (const b of blocks) for (const i of b.of) i.age = b.age;
  }
  return line.map(({ x, age, dated, clash }) => ({ x, age, dated: !!dated, clash: !!clash,
    year: age != null && person?.birth ? person.birth.mid + age : null }));
}

// Move one id to a new position in a list of ids.
export function moved(ids, id, to) {
  const rest = ids.filter((x) => x !== id);
  rest.splice(Math.max(0, Math.min(to, rest.length)), 0, id);
  return rest;
}
