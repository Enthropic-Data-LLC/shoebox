// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
// Scoring faces against people in the tree. Pure module (no DOM).
//
// Model, per face f and person p, over a grid of possible photo years Y:
//   L(f|p) = sum_Y P(Y) * alive(p,Y) * N(ageEstimate_f; Y - birth_p, sd) * gender * faceLikeness
// and a prior over people that favours relatives of anyone already identified and
// people who lived near the photo's place around that time. "Someone not in the tree"
// is always a candidate, so a weak best match shows up as weak.

import { parseDate, relationPathsFrom, relationLabel, placeTokens } from './gedcom.js';
import { chanceIn, hasDate, inYear, normCdf, occasionFit, ownEvents, yearOf } from './occasion.js';
import { bloodOf, byMarriage, firstMarriage, joinedBy, statusFits } from './marriages.js';

const NOW = new Date().getFullYear() + new Date().getMonth() / 12;
const EARLIEST = 1840; // photography barely existed before this
const KIN_SHARE = 0.6; // share of the in-tree chance for relatives of confirmed people
const KNOWN_SHARE = 0.05, KNOWN_MAX = 0.5; // ...for each person already named in other pictures, and for all of them
const UNKNOWN_SHARE = 0.25; // prior mass for "not in this tree"

// How wrong face-age estimates tend to be grows with age.
export const faceAgeSd = (age) => 3 + 0.15 * age;

// Uncertainty for one face's automatic reading: a grainy, tiny or low-confidence face
// (quality < 1) gets a wider margin.
export function faceSd(f) {
  const q = f.quality ?? 1;
  return Math.hypot(faceAgeSd(f.age) * (1 + 1.2 * (1 - q)), f.ageSpread || 0);
}

// The age range for a face: {lo, hi, soft, best, manual} or null if nothing is known.
// Automatic readings span about +-1.3 sd (roughly 80% of real ages fall inside); a range the
// user typed is taken as given, with soft edges of a year or two.
export function ageRange(f) {
  if (f.ageRange) return { ...f.ageRange, manual: true };
  if (f.age == null) return null;
  const sd = faceSd(f);
  const w = 1.3 * sd;
  return { lo: Math.max(0, f.age - w), hi: f.age + w, soft: 0.35 * sd, best: f.age, manual: false };
}

// Likelihood that a person aged `age` (give or take ageSd) shows up as a face read as range r.
// A box with soft edges, divided by its width so a narrow, confident range counts for more.
export function ageLikelihood(r, age, ageSd = 0) {
  const e = Math.hypot(r.soft, ageSd, 0.5);
  const p = normCdf((r.hi - age) / e) - normCdf((r.lo - age) / e);
  return p / Math.max(r.hi - r.lo, 1);
}

const AGE_WORDS = [
  [/^(baby|infant|newborn)$/, 0, 2], [/^toddler$/, 1, 4], [/^(child|kid|boy|girl)$/, 3, 12],
  [/^(teen|teenager|adolescent)$/, 13, 19], [/^(young adult|young)$/, 18, 30], [/^adult$/, 20, 65],
  [/^middle[- ]aged?$/, 40, 60], [/^(elderly|old|senior|older)$/, 65, 95],
];

// Parse what someone types as an age: "35", "30-45", "30–45", "40s", "child", "60+", "over 60",
// "under 10", "about 35". Returns {lo, hi, soft} or null.
export function parseAgeRange(text) {
  let s = String(text || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!s) return null;
  s = s.replace(/\b(years?|yrs?|y\/o|yo|old)$/, '').trim() || s;
  for (const [re, lo, hi] of AGE_WORDS) if (re.test(s)) return { lo, hi, soft: 2 };
  let m;
  if ((m = s.match(/^(?:about|abt|around|approx\.?|~|c\.?|circa)\s*(\d{1,3})$/))) {
    const n = +m[1]; return { lo: Math.max(0, n - Math.max(3, n * 0.1)), hi: n + Math.max(3, n * 0.1), soft: 2 };
  }
  if ((m = s.match(/^(\d{1,3})\s*(?:-|–|—|to)\s*(\d{1,3})$/))) {
    const a = +m[1], b = +m[2]; return { lo: Math.min(a, b), hi: Math.max(a, b), soft: 1.5 };
  }
  if ((m = s.match(/^(?:early|mid|late)?\s*(\d)0'?s$/)) || (m = s.match(/^(early|mid|late)\s+(\d)0'?s$/))) {
    const dec = +(m[2] ?? m[1]) * 10;
    const part = s.startsWith('early') ? [0, 4] : s.startsWith('mid') ? [3, 7] : s.startsWith('late') ? [6, 9] : [0, 9];
    return { lo: dec + part[0], hi: dec + part[1] + 1, soft: 1.5 };
  }
  if ((m = s.match(/^(\d{1,3})\s*\+$/)) || (m = s.match(/^(?:over|above|older than)\s*(\d{1,3})$/))) return { lo: +m[1], hi: 100, soft: 2 };
  if ((m = s.match(/^(?:under|below|younger than|<)\s*(\d{1,3})$/))) return { lo: 0, hi: +m[1], soft: 1.5 };
  if ((m = s.match(/^(\d{1,3})$/))) {
    const n = +m[1]; return { lo: Math.max(0, n - Math.max(2, n * 0.08)), hi: n + Math.max(2, n * 0.08), soft: 1.5 };
  }
  return null;
}

export const fmtRange = (r) => (r.hi >= 100 ? `${Math.round(r.lo)}+` : `${Math.round(r.lo)}–${Math.round(r.hi)}`);

// Probability that p is alive (and born) at year Y.
export function aliveAt(p, Y) {
  if (!p.birth) return p.death ? 1 - normCdf((Y - p.death.mid) / p.death.sd) : 0.5;
  let a = normCdf((Y - p.birth.mid) / Math.max(p.birth.sd, 0.3));
  if (p.death) a *= 1 - normCdf((Y - p.death.mid) / Math.max(p.death.sd, 0.1));
  else {
    const age = Y - p.birth.mid;
    // No death record: plausible lifespan curve, steeper if we know they died.
    const pivot = p.deceased ? 65 : 75;
    if (age > pivot) a *= Math.exp(-(((age - pivot) / 14) ** 2));
    if (Y > NOW) a = 0;
  }
  return Math.max(a, 1e-6);
}

// ---------- photo year ----------

export function yearPrior(dateText) {
  const d = parseDate(dateText);
  if (d && d.max - d.min <= 1.5 && !d.approx) {
    // A specific day, month or year: one point is enough.
    return { grid: [{ y: d.mid, w: 1 }], given: true, sharp: true, text: dateText };
  }
  const lo = d ? d.min : EARLIEST, hi = d ? d.max : NOW;
  const grid = [];
  for (let y = lo + 0.5; y < hi; y += 1) grid.push({ y, w: 1 });
  if (!grid.length) grid.push({ y: (lo + hi) / 2, w: 1 });
  normalize(grid);
  return { grid, given: !!d, sharp: false, text: d ? dateText : '' };
}

function normalize(grid) {
  const s = grid.reduce((a, g) => a + g.w, 0) || 1;
  for (const g of grid) g.w /= s;
  return grid;
}

// Narrow the year distribution using faces the user has identified.
export function yearPosterior(prior, faces, anchors, people) {
  const grid = prior.grid.map((g) => ({ ...g }));
  const used = [], status = [];
  for (const [fi, pid] of anchors) {
    const f = faces[fi]; const p = people.get(pid);
    const r = f && ageRange(f);
    // "Not married yet" puts the photo before the wedding, "married" after it.
    const first = f?.married && p ? firstMarriage(people, pid) : null;
    if (first) {
      for (const g of grid) g.w *= statusFits(first, f.married, g.y);
      status.push({ name: p.name, married: f.married, first });
    }
    if (!r || !p || !p.birth) continue;
    for (const g of grid) g.w *= ageLikelihood(r, g.y - p.birth.mid, p.birth.sd) * aliveAt(p, g.y);
    used.push(p.name);
  }
  if (grid.reduce((a, g) => a + g.w, 0) <= 0) return { ...prior, used: [], status: [] };
  normalize(grid);
  // Does what was said fit the years the rest points to?
  for (const s of status) {
    s.fits = grid.reduce((a, g) => a + g.w * statusFits(s.first, s.married, g.y), 0) > 0.35;
    const wed = `(wedding ${s.first.how === 'recorded' ? '' : 'about '}${Math.floor(s.first.mid)})`;
    s.text = s.fits ? `${s.name} ${s.married === 'no' ? 'not being married yet' : 'being married'} ${wed}`
      : `${s.name} looks too ${s.married === 'no' ? 'old to be unmarried' : 'young to be married'} ${wed}`;
  }
  return { ...prior, grid, used, status };
}

const OCCASION_TAGS = { wedding: ['MARR'], funeral: ['DEAT', 'BURI'], baby: ['BIRT', 'CHR', 'BAPM'] };
const ABOUT_BOOST = 40;    // the person the picture is about, against anyone else in the tree
const OCCASION_BOOST = 30; // how much likelier a year with a matching family event is

// Dated events of the chosen kind among the identified people and their family (2 steps:
// parents, children, brothers and sisters, spouses, grandparents, in-laws).
function occasionEvents(people, anchorIds, occasion) {
  const tags = OCCASION_TAGS[occasion];
  if (!tags || !anchorIds.length) return [];
  const out = new Map();
  for (const aid of anchorIds) {
    for (const [pid, path] of relationPathsFrom(people, aid, 2)) {
      if (occasion === 'baby' && path.includes('S')) continue; // an in-law's birth wasn't family yet
      const p = people.get(pid);
      for (const e of p.events) {
        if (!tags.includes(e.tag) || !e.date || e.date.max - e.date.min > 1.01) continue;
        const couple = e.tag === 'MARR' && e.spouse ? [pid, e.spouse].sort() : [pid];
        const key = `${occasion}:${couple.join('+')}`;
        if (!out.has(key)) out.set(key, { people: couple, date: e.date, tag: e.tag, place: e.place, chance: 0 });
      }
    }
  }
  return [...out.values()];
}

function occasionPrior(prior, events) {
  if (prior.sharp || !events.length) return prior;
  const grid = prior.grid.map((g) => {
    const n = events.filter((e) => inYear(e.date, g.y)).length;
    return { ...g, w: g.w * (1 + OCCASION_BOOST * n) };
  });
  normalize(grid);
  return { ...prior, grid };
}

// The picture is about someone known: their own wedding, birth or funeral dates it.
function aboutPrior(prior, events, person, occasion) {
  if (prior.sharp || !events.length) return prior;
  const all = prior.grid.map((g) => ({ ...g, w: g.w * occasionFit(events, person, occasion, g.y) * (occasion === 'funeral' ? 1 : aliveAt(person, g.y)) }));
  const top = Math.max(...all.map((g) => g.w));
  const grid = all.filter((g) => g.w > top / 1e5); // years that can't matter only cost time
  normalize(grid);
  return { ...prior, grid };
}
// Their events in the shape occasionEvents gives; a date that was worked out covers a few years.
const asEvents = (events) => events.map((e) => ({ people: e.people, tag: e.tag, place: e.place, chance: 0, how: e.how,
  date: e.date || { min: e.mid - e.sd, max: e.mid + e.sd, mid: e.mid, sd: e.sd, approx: true, text: yearOf(e) } }));

export function yearSummary(post) {
  const mean = post.grid.reduce((a, g) => a + g.y * g.w, 0);
  const sd = Math.sqrt(post.grid.reduce((a, g) => a + g.w * (g.y - mean) ** 2, 0));
  return { mean, sd };
}

// ---------- place ----------

function placeMatcher(placeText) {
  const tokens = placeTokens(placeText || '');
  if (!tokens.length) return null;
  return (eventPlace) => {
    const et = new Set(placeTokens(eventPlace));
    const hit = tokens.filter((t) => et.has(t)).length;
    return hit / tokens.length; // 1 = every word of the photo's place appears
  };
}

function nearestCoord(placeText, places) {
  const m = placeMatcher(placeText);
  if (!m) return null;
  let best = null;
  for (const pl of places) {
    if (pl.lat == null) continue;
    const s = m(pl.name);
    if (s >= 0.99 && (!best || pl.name.length < best.name.length)) best = pl;
  }
  return best;
}

function km(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * r / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin((lon2 - lon1) * r / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

// 0..1: did p live near the photo's place around year Y?
function placeAffinity(p, ctx, Y) {
  if (!ctx.placeMatch && !ctx.coord) return null;
  let best = { s: 0, e: null };
  for (const e of p.events) {
    if (!e.place) continue;
    let s = ctx.placeMatch ? ctx.placeMatch(e.place) : 0;
    if (ctx.coord && e.lat != null) s = Math.max(s, Math.exp(-km(ctx.coord.lat, ctx.coord.lon, e.lat, e.lon) / 60));
    if (s <= 0.05) continue;
    let tw = 0.5; // undated
    if (e.date) {
      const gap = Y < e.date.min ? e.date.min - Y : Y > e.date.max ? Y - e.date.max : 0;
      tw = Math.exp(-((gap / 15) ** 2));
      if (e.tag === 'BIRT' && Y > e.date.max) tw = Math.max(tw, 0.35); // childhood home
    }
    if (s * tw > best.s) best = { s: s * tw, e };
  }
  return best;
}

// ---------- main ----------

/**
 * faces:  [{age, gender: 'male'|'female'|'unknown', genderScore, married: 'no' (not yet) | 'yes' | ''}]
 * ctx:    {dateText, placeText, anchors: Map(faceIndex -> personId), excluded: Map(faceIndex -> Set(personId)),
 *          inlaws: 'any' | 'date' | 'none': suggest people connected to the identified ones only by marriage
 *            always, once the marriage had happened (default), or never,
 *          about: { face: index } | { person: id } | null: whose occasion it is, if the user said,
 *          likeness: (faceIndex, personId) => {sim, lr} | null} (see catalog.js)
 * tree:   result of parseGedcom
 * returns {year, faces: [{candidates:[{person, prob, ...reasons}], unknownProb}]}
 */
export function matchFaces(faces, tree, ctx) {
  const { people, places } = tree;
  const anchors = ctx.anchors || new Map();
  const anchorIds = [...anchors.values()];
  // An occasion (wedding, funeral, new baby) ties the photo to a family event of the people
  // identified: favour the years of those events, then the people they were about.
  // If the user said whose it is, only that person's own events count. A face nobody has named yet
  // is matched to people whose event fits the date instead (see aboutFace below).
  const aboutId = [ctx.about?.person, anchors.get(ctx.about?.face)].find((id) => people.has(id)) ?? null;
  const aboutFace = aboutId == null && ctx.occasion !== 'funeral' && hasDate(ctx.occasion) && faces[ctx.about?.face] ? ctx.about.face : null;
  const own = aboutId == null ? [] : ownEvents(people, aboutId, ctx.occasion);
  const occEvents = aboutId != null && hasDate(ctx.occasion) ? asEvents(own) : occasionEvents(people, anchorIds, ctx.occasion);
  const prior = aboutId != null ? aboutPrior(yearPrior(ctx.dateText), own, people.get(aboutId), ctx.occasion)
    : occasionPrior(yearPrior(ctx.dateText), occEvents);
  const post = yearPosterior(prior, faces, anchors, people);
  const year = yearSummary(post);
  // Coarsen the grid for speed when the range is wide.
  const grid = coarsen(post.grid, 120);
  const step = grid.length > 1 ? Math.max(1, grid[1].y - grid[0].y) : 1;

  const placeMatch = placeMatcher(ctx.placeText);
  const coord = ctx.coord || (placeMatch ? nearestCoord(ctx.placeText, places) : null);
  const pctx = { placeMatch, coord };

  const kin = new Map(); // pid -> {mult, label, of}
  // Whoever the picture is about brings their family, whether or not they're in it.
  const centre = [...new Set(aboutId == null ? anchorIds : [...anchorIds, aboutId])];
  const fromAnchor = centre.map((aid) => [aid, relationPathsFrom(people, aid, 6)]);
  for (const pid of people.keys()) {
    let best = { mult: 1 };
    for (const [aid, paths] of fromAnchor) {
      const path = paths.get(pid);
      if (aid === pid || !path) continue;
      const mult = [1, 8, 5, 3, 2, 1.4, 1.2][path.length] || 1;
      if (mult > best.mult) best = { mult, label: relationLabel(path, people.get(pid).sex), of: people.get(aid).name };
    }
    kin.set(pid, best);
  }
  // Very likely in it themselves, except at their own funeral.
  if (aboutId != null && !anchorIds.includes(aboutId)) {
    kin.set(aboutId, ctx.occasion === 'funeral' ? { mult: 0.1 } : { mult: ABOUT_BOOST, occasion: 'the photo is about them' });
  }
  // The couple at a wedding, the baby at a christening: likely in the photo if their event fits.
  for (const e of occEvents) {
    e.chance = chanceIn(post.grid, e.date);
    if (ctx.occasion === 'funeral') continue; // the person it was for isn't in the photo
    if (aboutFace != null) continue; // the user said which face it is
    for (const pid of e.people) {
      const k = kin.get(pid);
      if (!k || anchorIds.includes(pid) || pid === aboutId) continue;
      k.mult *= 1 + 10 * e.chance;
      if (e.chance >= 0.1) k.occasion = `${e.tag === 'MARR' ? 'married' : 'born'} ${e.date.text || Math.floor(e.date.mid)}: fits the ${ctx.occasion === 'wedding' ? 'wedding' : 'occasion'}`;
    }
  }

  // Family by marriage: someone counts from the first marriage that joined them to anyone identified.
  const inlaws = ctx.inlaws || 'date';
  const blood = anchorIds.map((aid) => bloodOf(people, aid));
  const isBlood = (pid) => blood.some((b) => b.has(pid));
  const wed = new Map(); // pid -> marriage, for those with no blood relation in the photo
  if (inlaws === 'date') for (const [i, aid] of anchorIds.entries()) {
    for (const [pid, u] of byMarriage(people, aid, blood[i])) {
      if (isBlood(pid)) continue;
      if (!wed.get(pid) || (u && u.mid < wed.get(pid).mid)) wed.set(pid, u);
    }
  }

  // Some are marked "not married yet": whoever only their marriages bring isn't family yet.
  const notYet = new Map(); // pid -> name of the person not married yet
  const single = new Set([...anchors].filter(([fi]) => faces[fi]?.married === 'no').map(([, aid]) => aid));
  if (single.size) {
    const now = new Set(anchorIds.flatMap((aid, i) => [...byMarriage(people, aid, blood[i], { single }).keys()]));
    for (const [i, aid] of anchorIds.entries()) for (const pid of byMarriage(people, aid, blood[i]).keys()) {
      if (!isBlood(pid) && !now.has(pid)) notYet.set(pid, people.get(single.has(aid) ? aid : [...single][0]).name);
    }
  }

  const results = faces.map((f, fi) => {
    if (anchors.has(fi)) return { confirmed: anchors.get(fi), candidates: [], unknownProb: 0 };
    const excluded = ctx.excluded?.get(fi) || new Set();
    const range = ageRange(f);
    const rows = [];
    for (const p of people.values()) {
      if (anchorIds.includes(p.id) || excluded.has(p.id)) continue;
      if (inlaws === 'none' && anchorIds.length && !isBlood(p.id)) continue;
      const union = wed.get(p.id), early = notYet.has(p.id) ? 0.05 : 1;
      const first = f.married ? firstMarriage(people, p.id) : null;
      let lStatus = 0, lEvent = 0;
      const events = fi === aboutFace ? ownEvents(people, p.id, ctx.occasion) : null;
      // age & alive, averaged over photo-year uncertainty
      // vec[g]: how well p fits this face if the photo is from grid year g (kept for the
      // relative-age pass, where all faces must share one year).
      let lAge = 0, lAlive = 0, lThere = 0, ageAtMean = null; // lThere: alive, and family by then
      const vec = new Float32Array(grid.length);
      for (const [gi, g] of grid.entries()) {
        const alive = aliveAt(p, g.y);
        lAlive += g.w * alive;
        const joined = (union ? joinedBy(union, g.y) : 1) * early;
        lThere += g.w * alive * joined;
        vec[gi] = p.birth && range ? alive * ageLikelihood(range, g.y - p.birth.mid, p.birth.sd) : alive / 90;
        vec[gi] *= joined;
        if (f.married) { const s = statusFits(first, f.married, g.y); vec[gi] *= s; lStatus += g.w * s; }
        if (events) { const s = occasionFit(events, p, ctx.occasion, g.y, step); vec[gi] *= s; lEvent += g.w * s; }
        lAge += g.w * vec[gi];
      }
      if (p.birth) ageAtMean = year.mean - p.birth.mid;
      // gender
      let lSex = 1;
      if (f.gender && f.gender !== 'unknown' && p.sex !== 'U') {
        let conf = Math.min(Math.max(f.genderScore ?? 0.7, 0.55), 0.97);
        if (!f.manualGender) conf = 0.5 + (conf - 0.5) * (0.4 + 0.6 * (f.quality ?? 1)); // grainy: trust less
        lSex = ((f.gender === 'male') === (p.sex === 'M')) ? conf : 1 - conf;
        lSex *= 2; // relative to an uninformative 0.5
      }
      // place (as a prior multiplier)
      const pa = placeAffinity(p, pctx, year.mean);
      const lPlace = pa ? (pa.e ? 1 + 3 * pa.s : 0.8) : 1;
      // face likeness to their confirmed photos
      const like = ctx.likeness ? ctx.likeness(fi, p.id) : null;
      const lFace = like ? like.lr : 1;
      const k = kin.get(p.id);
      const other = lSex * lPlace * lFace * k.mult;
      rows.push({ person: p, event: events ? { type: ctx.occasion, fit: lEvent, dates: events } : null, score: lAge * other, other, vec, lAge, lAlive, lThere, notYet: notYet.get(p.id), status: f.married && first !== null ? { married: f.married, first, chance: lStatus } : null, wed: wed.has(p.id) ? { union, chance: lAlive ? lThere / lAlive : 1 } : null, ageAtMean, lSex, place: pa, like, kin: k });
    }
    // Family photos are mostly family: once someone is confirmed, their close relatives (up to
    // first cousins and in-laws, 4 steps) together get at least KIN_SHARE of the chance, however
    // many other people the tree holds (a big tree would otherwise drown them out). Closer
    // relatives still weigh more within that share.
    const placeW = (r) => (r.place?.e ? 1 + 3 * r.place.s : r.place ? 0.8 : 1);
    if (centre.length) {
      let kinMass = 0, restMass = 0;
      for (const r of rows) (r.kin.mult >= 2 ? (kinMass += r.lThere * r.kin.mult * placeW(r)) : (restMass += r.lThere * placeW(r)));
      const all = kinMass + restMass;
      if (kinMass > 0 && restMass > 0 && kinMass / all < KIN_SHARE) {
        const fk = (KIN_SHARE * all) / kinMass, fr = ((1 - KIN_SHARE) * all) / restMass;
        for (const r of rows) { const f = r.kin.mult >= 2 ? fk : fr; r.score *= f; r.other *= f; r.groupW = f; }
      }
    }
    // The same goes for people already named in other pictures: someone's photos keep showing the
    // same people. How well the face fits (like.lr) then decides, up or down.
    const known = rows.filter((r) => r.like);
    if (known.length) {
      const massOf = (r) => r.lThere * r.kin.mult * placeW(r) * (r.groupW || 1);
      const all = rows.reduce((a, r) => a + massOf(r), 0), mine = known.reduce((a, r) => a + massOf(r), 0);
      const share = Math.min(KNOWN_MAX, KNOWN_SHARE * known.length);
      if (mine > 0 && mine < all && mine / all < share) {
        const up = (share * all) / mine, down = ((1 - share) * all) / (all - mine);
        for (const r of rows) { const w = r.like ? up : down; r.score *= w; r.other *= w; r.groupW = (r.groupW || 1) * w; }
      }
    }
    // Normalize: people share (1 - UNKNOWN_SHARE) of prior mass, weighted by kin/place priors.
    // Only people who could be alive when the photo was taken count: otherwise every 1700s
    // ancestor added to the tree would make "someone not in this tree" look likelier.
    const priorMass = rows.reduce((a, r) => a + r.lThere * r.kin.mult * placeW(r) * (r.groupW || 1), 0) || 1;
    const unknown = (UNKNOWN_SHARE / (1 - UNKNOWN_SHARE)) * priorMass * (1 / 90);
    const total = rows.reduce((a, r) => a + r.score, 0) + unknown;
    for (const r of rows) r.prob = r.score / total;
    rows.sort((a, b) => b.prob - a.prob);
    return { candidates: rows, unknownProb: unknown / total, face: f, total, unknownOther: unknown * 90 };
  });

  // Relative-age pass: score whole labellings so the age gaps between faces fit the real
  // age gaps between the people chosen; each person used at most once.
  const joint = jointLabelling(results, faces, anchors, people, ctx.strangers || new Set(), grid);
  // Blend the group view with each face's own: the group view gets more say once a date is
  // given or someone is identified. (On its own it is overconfident that everyone is in the tree.)
  const mix = centre.length || prior.sharp ? 0.75 : 0.5;
  for (const [fi, r] of results.entries()) {
    if (anchors.has(fi) || !r.candidates.length) continue;
    const m = joint.marginals.get(fi);
    if (m) {
      // Re-weight the candidates the search considered; the rest keep their solo score.
      const mass = r.considered.reduce((a, c) => a + c.prob, 0) + r.unknownProb;
      for (const c of r.considered) { c.soloProb = c.prob; c.prob = mix * (m.get(c.person.id) || 0) * mass + (1 - mix) * c.prob; }
      r.soloUnknownProb = r.unknownProb;
      r.unknownProb = mix * (m.get(null) || 0) * mass + (1 - mix) * r.unknownProb;
      r.candidates.sort((a, b) => b.prob - a.prob);
    }
    const pick = joint.best.get(fi);
    const c = pick && r.candidates.find((x) => x.person.id === pick);
    // Only call it a best guess if it beats "not in this tree" for this face.
    r.bestGuess = c && c.prob > r.unknownProb ? c : undefined;
  }
  for (const r of results) for (const c of r.candidates) delete c.vec;
  // Notes for the top candidates: how their age gaps fit the others in the best labelling.
  for (const [fi, r] of results.entries()) {
    for (const c of r.candidates.slice(0, 6)) c.rel = relativeNotes(fi, c.person, joint.best, faces, people, anchors);
  }

  return { occasion: ctx.occasion ? { type: ctx.occasion, about: aboutId, face: aboutFace, events: occEvents.sort((x, y) => y.chance - x.chance) } : null, year: { ...year, grid: post.grid, given: prior.given, sharp: prior.sharp, anchoredBy: post.used, status: post.status, about: own.length ? { name: people.get(aboutId).name, type: ctx.occasion } : null }, results, placeCoord: coord, relative: relativeOrder(faces, ctx.strangers, anchors, people), jointYear: prior.sharp ? null : joint.year };
}

// ---------- relative ages ----------

const COMPRESS = 0.8;   // face-age models squeeze real age gaps (everyone drifts toward ~35)
const PAIR_WEIGHT = 0.7; // pairwise evidence overlaps the solo scores a little; damp it
const TOP_K = 6, BEAM = 300;

// Centre and spread of a face's age reading, for comparing faces with each other.
function faceAgePoint(f) {
  const r = ageRange(f);
  if (!r) return null;
  if (r.manual) return { mid: (r.lo + r.hi) / 2, sd: (r.hi - r.lo) / 3.3 + r.soft, manual: true };
  // Faces in one photo share lighting, grain and camera, so part of each reading's error is
  // shared and cancels in a difference: count about 3/4 of the solo spread.
  return { mid: r.best, sd: faceSd(f) * 0.75, manual: false };
}

// Log-evidence that face i is person p and face j is person q, from their age gap alone,
// relative to two people picked at random (typical gap spread ~18 years).
function pairLog(fi, p, fj, q, faces) {
  if (!p.birth || !q.birth) return 0;
  const a = faceAgePoint(faces[fi]), b = faceAgePoint(faces[fj]);
  if (!a || !b) return 0;
  const k = a.manual && b.manual ? 1 : a.manual || b.manual ? 0.9 : COMPRESS;
  const seen = a.mid - b.mid;            // face i reads this much older than face j
  const real = q.birth.mid - p.birth.mid; // p is this much older than q
  const sd = Math.hypot(a.sd, b.sd, p.birth.sd, q.birth.sd, 1.5);
  const ll = (x, mu, s) => -0.5 * ((x - mu) / s) ** 2 - Math.log(s);
  return PAIR_WEIGHT * (ll(seen, k * real, sd) - ll(seen, 0, Math.hypot(sd, k * 18)));
}

// Candidates worth trying for one face in the joint search: the best overall, plus the best
// few for each possible photo year (so an era-consistent group is always available).
function shortlist(r, grid) {
  const picked = new Set(r.candidates.slice(0, TOP_K));
  if (grid.length > 1) {
    for (let gi = 0; gi < grid.length; gi++) {
      let a = null, b = null; // top two for this year
      for (const c of r.candidates) {
        const v = c.vec[gi] * c.other;
        if (!a || v > a.v) { b = a; a = { c, v }; } else if (!b || v > b.v) b = { c, v };
      }
      if (a?.v > 0) picked.add(a.c);
      if (b?.v > 0) picked.add(b.c);
    }
  }
  return [...picked];
}

// Beam search over labellings. Each state keeps, for every possible photo year, how well its
// faces fit together that year; a labelling only scores well if one shared year suits all of
// them, and pairwise age gaps add the evidence that survives the model's shared bias.
function jointLabelling(results, faces, anchors, people, strangers, grid) {
  const G = grid.length;
  const free = results.map((r, fi) => fi).filter((fi) => !anchors.has(fi) && !strangers.has(fi) && results[fi].candidates.length);
  free.sort((a, b) => (results[b].candidates[0]?.prob || 0) - (results[a].candidates[0]?.prob || 0));
  for (const fi of free) results[fi].considered = shortlist(results[fi], grid);

  const unknownVec = new Float32Array(G).fill(1 / 90);
  // Score of a state: log of sum over years of w(year) * product of face fits that year.
  const yearScore = (vec, scale) => {
    let t = 0;
    for (let gi = 0; gi < G; gi++) t += grid[gi].w * vec[gi];
    return Math.log(t + 1e-300) + scale;
  };
  let states = [{ assign: new Map(anchors), used: new Set(anchors.values()), vec: new Float64Array(G).fill(1), scale: 0, rest: 0, lp: 0 }];
  for (const fi of free) {
    const r = results[fi];
    const opts = [{ pid: null, vec: unknownVec, other: r.unknownOther }, ...r.considered.map((c) => ({ pid: c.person.id, person: c.person, vec: c.vec, other: c.other }))];
    const next = [];
    for (const st of states) {
      for (const o of opts) {
        if (o.pid && st.used.has(o.pid)) continue;
        const vec = new Float64Array(G);
        let mx = 0;
        for (let gi = 0; gi < G; gi++) { vec[gi] = st.vec[gi] * o.vec[gi]; if (vec[gi] > mx) mx = vec[gi]; }
        let scale = st.scale;
        if (mx > 0) { for (let gi = 0; gi < G; gi++) vec[gi] /= mx; scale += Math.log(mx); }
        let rest = st.rest + Math.log(o.other / r.total + 1e-300);
        if (o.pid) for (const [fj, qid] of st.assign) if (qid) rest += pairLog(fi, o.person, fj, people.get(qid), faces);
        const assign = new Map(st.assign).set(fi, o.pid);
        const used = o.pid ? new Set(st.used).add(o.pid) : st.used;
        next.push({ assign, used, vec, scale, rest, lp: yearScore(vec, scale) + rest });
      }
    }
    next.sort((a, b) => b.lp - a.lp);
    states = next.slice(0, BEAM);
  }
  const top = states[0]?.lp ?? 0;
  const marginals = new Map(free.map((fi) => [fi, new Map()]));
  const yearW = new Float64Array(G);
  let z = 0;
  for (const st of states) {
    const w = Math.exp(st.lp - top);
    z += w;
    for (const fi of free) {
      const m = marginals.get(fi), k = st.assign.get(fi);
      m.set(k, (m.get(k) || 0) + w);
    }
    // Year implied by this labelling.
    let t = 0;
    for (let gi = 0; gi < G; gi++) t += grid[gi].w * st.vec[gi];
    for (let gi = 0; gi < G; gi++) yearW[gi] += w * grid[gi].w * st.vec[gi] / (t || 1);
  }
  for (const m of marginals.values()) for (const [k, v] of m) m.set(k, v / z);
  // Best labelling: the state whose choices are each most supported across all states
  // (the single top state is often "everyone unknown" while the mass sits on real people).
  let bestState = null, bestFit = -Infinity;
  for (const st of states) {
    let fit = 0;
    for (const fi of free) fit += Math.log(marginals.get(fi).get(st.assign.get(fi)) || 1e-12);
    if (fit > bestFit) { bestFit = fit; bestState = st; }
  }
  const best = new Map();
  if (bestState) for (const fi of free) { const pid = bestState.assign.get(fi); if (pid) best.set(fi, pid); }
  let ym = 0, yv = 0;
  for (let gi = 0; gi < G; gi++) ym += (yearW[gi] / z) * grid[gi].y;
  for (let gi = 0; gi < G; gi++) yv += (yearW[gi] / z) * (grid[gi].y - ym) ** 2;
  return { best, marginals, year: { mean: ym, sd: Math.sqrt(yv) } };
}

// How person p on face fi fits the age gaps to the other faces' (confirmed or best-guess) people.
function relativeNotes(fi, p, best, faces, people, anchors) {
  const out = [];
  const a = faceAgePoint(faces[fi]);
  if (!a || !p.birth) return out;
  for (const [fj, qid] of [...anchors, ...best]) {
    if (fj === fi || !qid || qid === p.id) continue;
    const q = people.get(qid), b = faceAgePoint(faces[fj]);
    if (!q?.birth || !b) continue;
    const k = a.manual && b.manual ? 1 : a.manual || b.manual ? 0.9 : COMPRESS;
    const seen = a.mid - b.mid, real = q.birth.mid - p.birth.mid;
    const sd = Math.hypot(a.sd, b.sd, p.birth.sd, q.birth.sd, 1.5);
    const z = Math.abs(seen - k * real) / sd;
    out.push({ fj, q, z, real, sure: anchors.has(fj) });
  }
  // Confirmed faces first, then the most telling.
  out.sort((x, y) => (y.sure - x.sure) || (Math.abs(y.z - 1) - Math.abs(x.z - 1)));
  return out;
}

// Everyone from oldest to youngest, with gaps (years) from the oldest. People identified go by their
// birth dates, not by how old they look; the other faces are placed around them by their readings.
// `known`: from a birth date. `clash`: index of the face of someone younger whom they look clearly
// younger than: a poor reading, or a wrong name.
export function relativeOrder(faces, strangers = new Set(), anchors = new Map(), people = new Map()) {
  // Undo the typical squeeze towards 35 for automatic readings, so gaps read as real years.
  const looks = (pt) => (pt.manual ? pt.mid : 35 + (pt.mid - 35) / COMPRESS);
  const pts = faces.map((f, i) => {
    const birth = people.get(anchors.get(i))?.birth;
    return { i, pt: faceAgePoint(f), birth: birth && birth.sd <= 5 ? birth : null };
  }).filter((x) => (x.pt || x.birth) && !strangers.has(x.i));
  if (!pts.length) return [];
  // Known people show how far this photo's readings are off: shift everyone else by the same.
  const both = pts.filter((x) => x.birth && x.pt);
  let w = 0, shift = 0;
  for (const x of both) { const v = 1 / (x.pt.sd ** 2 + x.birth.sd ** 2 + 1); w += v; shift += v * (-x.birth.mid - looks(x.pt)); }
  const known = pts.filter((x) => x.birth);
  // Nobody known has a readable face: there's nothing to place the others by.
  if (known.length && !w) return known.length > 1 ? place(known.map((x) => ({ ...x, at: -x.birth.mid }))) : [];
  shift = w ? shift / w : 0;
  for (const x of pts) x.at = x.birth ? -x.birth.mid : looks(x.pt) + shift;
  return place(pts);

  function place(list) {
    list.sort((a, b) => b.at - a.at);
    return list.map((x) => ({ face: x.i, gap: list[0].at - x.at, sd: x.birth ? x.birth.sd : x.pt.sd, known: !!x.birth, clash: clashOf(x) }));
  }
  function clashOf(x) {
    if (!x.birth || !x.pt) return null;
    let worst = null;
    for (const y of both) {
      const real = y.birth.mid - x.birth.mid, seen = looks(x.pt) - looks(y.pt); // x older than y by
      const z = Math.abs(seen - real) / Math.hypot(x.pt.sd, y.pt.sd, x.birth.sd, y.birth.sd);
      if (real >= 8 && seen < -3 && z > 1.5 && (!worst || z > worst.z)) worst = { face: y.i, z };
    }
    return worst ? worst.face : null;
  }
}

function coarsen(grid, max) {
  if (grid.length <= max) return grid;
  const step = Math.ceil(grid.length / max);
  const out = [];
  for (let i = 0; i < grid.length; i += step) {
    const chunk = grid.slice(i, i + step);
    const w = chunk.reduce((a, g) => a + g.w, 0);
    if (w > 0) out.push({ y: chunk.reduce((a, g) => a + g.y * g.w, 0) / w, w });
  }
  return out;
}

// Human-readable reasons for one candidate row.
export function explain(row, face, year) {
  const out = [];
  const p = row.person;
  const dateKnown = year.given || (year.anchoredBy?.length && year.sd < 12);
  const r = ageRange(face);
  const est = p.birth?.source === 'inferred' ? ' (birth year estimated)' : '';
  if (r && p.birth && !dateKnown) {
    // No date: say when this person was in the face's age range, i.e. when the photo would be from.
    const from = Math.round(p.birth.mid + r.lo), to = Math.min(Math.round(p.birth.mid + r.hi), Math.floor(NOW));
    const alive = to >= from && aliveAt(p, (from + to) / 2) > 0.3;
    out.push({ tone: alive ? 'meh' : 'bad', text: alive ? `was ${fmtRange(r)} in ${from}–${to}${est}` : `died before age ${Math.round(r.lo)}` });
  } else if (r && row.ageAtMean != null) {
    const yr = year.sd < 1 ? Math.floor(year.mean) : Math.round(year.mean);
    const exp = row.ageAtMean;
    const off = exp < r.lo ? r.lo - exp : exp > r.hi ? exp - r.hi : 0;
    const slack = Math.max(r.soft * 2, 3) + (p.birth?.sd || 0);
    const tone = off === 0 ? 'good' : off <= slack ? 'meh' : 'bad';
    const when = year.sd < 3 ? `in ${yr}` : `around ${yr}`;
    out.push({ tone, text: exp < 0 ? `not yet born ${when}` : `would be ${Math.round(exp)} ${when}${est}` });
  } else if (!p.birth) out.push({ tone: 'meh', text: 'no birth date in tree' });
  if (row.lAlive < 0.2 && row.ageAtMean != null && row.ageAtMean > 0) out.push({ tone: 'bad', text: 'probably not alive then' });
  if (row.lSex > 1.2) out.push({ tone: 'good', text: p.sex === 'M' ? 'male' : 'female' });
  else if (row.lSex < 0.8) out.push({ tone: 'bad', text: `face reads ${face.gender}` });
  if (row.place?.e) {
    const e = row.place.e;
    out.push({ tone: row.place.s > 0.4 ? 'good' : 'meh', text: `${e.label.toLowerCase()} in ${e.place}${e.date ? ` (${e.date.text})` : ''}` });
  }
  if (row.kin?.label) out.push({ tone: 'good', text: `${row.kin.label} of ${row.kin.of}` });
  if (row.event) {
    const { type, fit, dates } = row.event;
    const word = type === 'wedding' ? 'married' : 'born';
    const when = dates.map(yearOf).join(' and ');
    out.push(!dates.length ? { tone: 'meh', text: type === 'wedding' ? 'no marriage in tree' : 'no birth date in tree' }
      : fit > 5 ? { tone: 'good', text: `${word} ${when}: fits the ${type === 'wedding' ? 'wedding' : 'baby'}` }
        : fit < 0.15 ? { tone: 'bad', text: `${word} ${when}, not then` } : { tone: 'meh', text: `${word} ${when}` });
  } else if (row.status) {
    const { married, first, chance } = row.status;
    const y = first && `${first.how === 'recorded' ? '' : 'about '}${Math.floor(first.mid)}`;
    const tone = chance > 0.7 ? 'good' : chance < 0.35 ? 'bad' : 'meh';
    out.push({ tone, text: !first ? 'no marriage in tree' : tone === 'bad' && married === 'no' ? `married since ${y}` : tone === 'bad' ? `not married until ${y}` : `married ${y}` });
  }
  if (row.notYet) out.push({ tone: 'bad', text: `only family once ${row.notYet} married` });
  else if (row.wed) {
    const { union, chance } = row.wed;
    const y = union && `${union.how === 'recorded' ? '' : 'about '}${union.how === 'recorded' ? Math.floor(union.mid) : Math.round(union.mid)}`;
    out.push(!union ? { tone: 'meh', text: 'family by marriage, date unknown' }
      : chance < 0.3 ? { tone: 'bad', text: `not family until the marriage ${union.how === 'recorded' ? 'in ' : ''}${y}` }
        : { tone: chance > 0.8 ? 'good' : 'meh', text: `family by marriage since ${y}` });
  }
  if (row.kin?.occasion) out.push({ tone: 'good', text: row.kin.occasion });
  // Relative ages: the best and worst fits against the other faces.
  const rel = row.rel || [];
  const fits = rel.filter((n) => n.z < 1.2), clashes = rel.filter((n) => n.z > 2.2);
  const who = (n) => `face ${n.fj + 1}${n.sure ? '' : '?'} (${n.q.given || n.q.name})`;
  const gap = (n) => { const g = Math.round(Math.abs(n.real)); return g < 3 ? 'same age as' : `${g} yrs ${n.real > 0 ? 'older than' : 'younger than'}`; };
  if (clashes.length) out.push({ tone: 'bad', text: `age gap doesn't fit ${who(clashes[0])}` });
  if (fits.length) out.push({ tone: 'good', text: `${gap(fits[0])} ${who(fits[0])} — fits` });
  if (row.like) {
    const { lr } = row.like;
    out.push(lr >= 8 ? { tone: 'good', text: 'looks like their saved faces' }
      : lr >= 1.5 ? { tone: 'good', text: 'a bit like their saved faces' }
        : lr <= 0.4 ? { tone: 'bad', text: 'not much like their saved faces' }
          : { tone: 'meh', text: 'may or may not be like their saved faces' });
  }
  return out;
}
