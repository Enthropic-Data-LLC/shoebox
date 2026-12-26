// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
// Whose wedding, funeral or birth a picture shows, and when that was. Pure module (no DOM).
// The user says who a picture is about: a face in it, named or not, or someone in the tree.

import { unionDate } from './marriages.js';

const SPAN = 90;     // years: a picture that could be from any time has 1/SPAN per year (see match.js)
const ELSE = 0.02;   // how often the tree has the wrong date, or left out another wedding
const MISSING = 0.3; // how often someone who did marry has no marriage in the tree
const NEAR = 0.6;    // years: pictures "of the wedding" are taken around the day, not only on it

export const hasDate = (occasion) => ['wedding', 'funeral', 'baby'].includes(occasion);

// The dates of someone's own weddings, birth or death:
// [{ mid, sd, how, people: [id], date (as in the tree, or null when worked out), tag, place }]
export function ownEvents(people, id, occasion) {
  const p = people.get(id);
  if (!p) return [];
  if (occasion === 'wedding') {
    return p.spouses.filter((x) => people.has(x)).map((x) => {
      const u = unionDate(people, id, x);
      if (!u) return null;
      const e = p.events.find((y) => y.tag === 'MARR' && y.spouse === x && y.date);
      return { ...u, people: [id, x], date: u.how === 'recorded' ? e.date : null, tag: 'MARR', place: e?.place || '' };
    }).filter(Boolean);
  }
  const d = occasion === 'baby' ? p.birth : occasion === 'funeral' ? p.death : null;
  if (!d) return [];
  const tag = occasion === 'baby' ? 'BIRT' : 'DEAT';
  const e = p.events.find((x) => x.tag === tag && x.date);
  // A new baby is photographed in the months after the birth.
  return [{ mid: d.mid + (occasion === 'baby' ? 0.4 : 0), sd: d.sd, how: d.source === 'inferred' ? 'relatives' : 'recorded',
    people: [id], date: e?.date || null, tag, place: e?.place || '' }];
}

export function normCdf(z) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}
// Chance per year that something at mid, give or take sd, falls in the `step` years around Y.
const per = (mid, sd, Y, step) => (normCdf((Y + step / 2 - mid) / sd) - normCdf((Y - step / 2 - mid) / sd)) / step;

/**
 * How well "this picture is of p's wedding (or birth, or funeral)" fits year Y, against a picture
 * that could be from any year: 1 says nothing either way. Never zero, as trees have gaps.
 * step: years between the ones being tried.
 */
export function occasionFit(events, person, occasion, Y, step = 1) {
  if (events.length) {
    const f = events.reduce((a, e) => a + per(e.mid, Math.hypot(e.sd, NEAR), Y, step), 0) / events.length;
    return (1 - ELSE) * f * SPAN + ELSE;
  }
  if (occasion !== 'wedding') return MISSING;
  // No marriage in the tree: they may have married at the usual age all the same.
  return person.birth ? MISSING * per(person.birth.mid + 25, Math.hypot(7, person.birth.sd), Y, step) * SPAN + 0.01 : MISSING;
}

// Is a photo year (tried at the middle of each year) the year of this date?
export const inYear = (d, Y) => Y > d.min - 0.5 && Y < d.max + 0.5;
// How much of the photo-year estimate falls in the year of an event.
export const chanceIn = (grid, d) => grid.reduce((a, g) => a + (inYear(d, g.y) ? g.w : 0), 0);

export const yearOf = (e) => `${e.how === 'recorded' ? '' : 'about '}${Math.floor(e.date ? e.date.mid : e.mid)}`;
