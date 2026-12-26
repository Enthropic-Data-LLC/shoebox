// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
// Who is family by blood, who only by marriage, and since when. Pure module (no DOM).
// Before a couple got together, one side's relatives had no reason to be in the other's photos.

const COURTING = 1.5; // years before the wedding that the families start to meet

// When a couple got together: { mid, sd, how } or null if nothing in the tree says.
export function unionDate(people, a, b) {
  const p = people.get(a), q = people.get(b);
  const wed = p.events.filter((e) => e.tag === 'MARR' && e.spouse === b && e.date).sort((x, y) => x.date.mid - y.date.mid)[0];
  if (wed) return { mid: wed.date.mid, sd: (wed.date.max - wed.date.min) / 3.5 + (wed.date.approx ? 1 : 0), how: 'recorded' };
  const first = p.children.filter((c) => q.children.includes(c)).map((c) => people.get(c)?.birth)
    .filter((x) => x && x.source !== 'inferred').sort((x, y) => x.mid - y.mid)[0];
  // The first child listed may not be the first born, so allow several years earlier.
  if (first) return { mid: first.mid - 2, sd: Math.hypot(3, first.sd), how: 'first child' };
  if (p.birth && q.birth) return { mid: Math.max(p.birth.mid, q.birth.mid) + 23, sd: Math.hypot(6, p.birth.sd, q.birth.sd), how: 'their ages' };
  return null;
}

// Everyone related by blood to one person: their ancestors, and all of those people's descendants.
export function bloodOf(people, id) {
  const up = new Set(people.has(id) ? [id] : []);
  for (const x of up) for (const y of people.get(x).parents) if (people.has(y)) up.add(y);
  const all = new Set(up);
  for (const x of all) for (const y of people.get(x).children) if (people.has(y)) all.add(y);
  return all;
}

/**
 * People within `depth` steps of `start` who are connected to them only by marriage:
 * Map(id -> { mid, sd, how } of the marriage that joined them, or null if its date is unknown).
 * single: ids of people not married yet, whose marriages don't count.
 * With several marriages on the way, the latest counts; with several ways round, the earliest.
 */
export function byMarriage(people, start, blood = bloodOf(people, start), { depth = 6, single = new Set() } = {}) {
  const when = (u) => (u ? u.mid : Infinity); // a way round with a known date beats one without
  const later = (a, b) => (!a ? b : !b ? a : b.mid > a.mid ? b : a);
  // Down to a child and up again leads to the other parent. That's a marriage, so it's only followed
  // as one: from someone reached by going `down`, the parents aren't tried.
  const best = new Map([[`${start}|up`, undefined]]);
  const unions = new Map();
  const union = (a, b) => { const k = a < b ? `${a}|${b}` : `${b}|${a}`; if (!unions.has(k)) unions.set(k, unionDate(people, a, b)); return unions.get(k); };
  let front = [[start, 'up', undefined]];
  for (let d = 0; d < depth && front.length; d++) {
    const next = new Map();
    for (const [id, way, u] of front) {
      const p = people.get(id);
      const go = (to, w, v) => {
        if (!people.has(to)) return;
        const k = `${to}|${w}`;
        if (best.has(k) && (best.get(k) === undefined || (v !== undefined && when(v) >= when(best.get(k))))) return;
        best.set(k, v); next.set(k, [to, w, v]);
      };
      if (way === 'up') for (const x of p.parents) go(x, 'up', u);
      if (single.has(id)) continue; // no children yet either, nor those children's in-laws
      for (const x of p.children) go(x, 'down', u);
      // Back to a blood relative would be a way round: a son, his wife, the son again, then his mother.
      for (const x of p.spouses) if (!single.has(x) && !blood.has(x)) go(x, 'up', later(u, union(id, x)));
    }
    front = [...next.values()];
  }
  const out = new Map();
  for (const [k, u] of best) {
    const id = k.slice(0, k.lastIndexOf('|'));
    if (u === undefined || blood.has(id)) continue;
    if (!out.has(id) || when(u) < when(out.get(id))) out.set(id, u);
  }
  return out;
}

// When someone first married: { mid, sd, how }, null if they married but nothing says when, or
// undefined if the tree has no marriage for them.
export function firstMarriage(people, id) {
  const p = people.get(id);
  if (!p.spouses.length) return undefined;
  return p.spouses.filter((x) => people.has(x)).map((x) => unionDate(people, id, x)).filter(Boolean).sort((a, b) => a.mid - b.mid)[0] || null;
}

// How well "not married yet" (or "married") fits someone in year Y. Never zero: it's a judgement
// from a picture, and trees leave marriages out.
export function statusFits(first, status, Y) {
  if (first === undefined) return status === 'no' ? 1 : 0.3;
  if (first === null) return 0.6;
  const wed = 1 / (1 + Math.exp(-1.7 * (Y - first.mid) / Math.hypot(first.sd, 0.3)));
  return 0.05 + 0.95 * (status === 'no' ? 1 - wed : wed);
}

// Chance that the marriage had already joined them by year Y.
export function joinedBy(u, Y) {
  if (!u) return 1;
  const z = (Y - (u.mid - COURTING)) / Math.hypot(u.sd, 1);
  return Math.max(0.02, 1 / (1 + Math.exp(-1.7 * z)));
}
