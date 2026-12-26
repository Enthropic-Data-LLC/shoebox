// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
// What the identified people tell us about the photo itself: when it was taken (a range, with
// confidence), firm limits from births and deaths, where it was likely taken, and family events
// that fall in the date range (a wedding photo? a new baby?). Everything comes from the matcher's
// photo-year estimate plus the tree; nothing here changes the matching.

import { relationPathsFrom, relationLabel, formatYear } from './gedcom.js';
import { chanceIn } from './occasion.js';

const yr = (y) => Math.floor(y);
const first = (name) => name.split(' ')[0];

function quantile(grid, q) {
  let acc = 0;
  for (const g of grid) { acc += g.w; if (acc >= q) return g.y; }
  return grid[grid.length - 1].y;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function niceDate(d) {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(d.text || ''); // FamilySearch's 19660521 style
  if (m) return `${+m[3]} ${MONTHS[+m[2] - 1]} ${m[1]}`;
  return d.text || formatYear(d);
}

function level(score, high, medium) { return score >= high ? 'high' : score >= medium ? 'medium' : 'low'; }

export function photoFacts(result, tree, anchors, { dateText = '', placeText = '' } = {}) {
  const facts = { date: null, limits: [], places: [], occasions: [] };
  if (!result || !tree) return facts;
  const { people } = tree;
  const year = result.year;
  const grid = (year.grid || []).slice().sort((a, b) => a.y - b.y);
  const ids = [...new Set(anchors.values())].filter((id) => people.has(id));
  const who = ids.map((id) => people.get(id));

  // ----- date -----
  if (year.given && year.sharp) {
    facts.date = { kind: 'given', text: dateText };
  } else if ((year.anchoredBy?.length || year.about) && grid.length > 1) {
    const likely = [yr(quantile(grid, 0.25)), yr(quantile(grid, 0.75))];
    const sure = [yr(quantile(grid, 0.05)), yr(quantile(grid, 0.95))];
    const width = sure[1] - sure[0];
    facts.date = {
      kind: 'estimate', likely, sure, conf: level(-width, -8, -20),
      from: [year.about && `when ${year.about.name} ${{ wedding: 'married', funeral: 'died', baby: 'was born' }[year.about.type]}`,
        year.anchoredBy?.length ? `the ages of ${year.anchoredBy.join(', ')}` : '', ...(year.status || []).filter((s) => s.fits).map((s) => s.text),
        year.given ? 'the date you gave' : ''].filter(Boolean).join(' and ')
        + (year.status || []).filter((s) => !s.fits).map((s) => `. But ${s.text}: check`).join(''),
    };
  } else if (!year.given && result.jointYear && result.jointYear.sd < 20) {
    const j = result.jointYear;
    facts.date = { kind: 'guess', likely: [yr(j.mean - j.sd), yr(j.mean + j.sd)], conf: 'low',
      from: "the faces' ages relative to each other (nobody identified yet)" };
  }

  // ----- firm limits: nobody can be in a photo before birth or after death -----
  let after = null, before = null;
  for (const p of who) {
    // Dates known to within a couple of years count; births guessed from relatives don't.
    const known = (d) => d && d.source !== 'inferred' && d.sd <= 2.5;
    if (known(p.birth) && (!after || p.birth.mid > after.y)) after = { y: p.birth.mid, p, approx: p.birth.sd > 0.6 };
    if (known(p.death) && (!before || p.death.mid < before.y)) before = { y: p.death.mid, p, approx: p.death.sd > 0.6 };
  }
  if (after) facts.limits.push({ text: `no earlier than ${after.approx ? 'about ' : ''}${yr(after.y)}`, why: `${after.p.name} was born then` });
  if (before) facts.limits.push({ text: `no later than ${before.approx ? 'about ' : ''}${yr(before.y)}`, why: `${before.p.name} died then` });

  // ----- place: where the identified people were around the photo's date -----
  if (!placeText && who.length && grid.length) {
    const byPlace = new Map(); // key -> {name, score, people:Set}
    for (const p of who) {
      const evs = p.events.filter((e) => e.place && e.date);
      const ws = evs.map((e) => grid.reduce((a, g) => a + g.w * Math.exp(-Math.abs(e.date.mid - g.y) / 6), 0));
      const total = ws.reduce((a, w) => a + w, 0);
      if (total <= 1e-9) continue;
      const share = new Map();
      for (const [i, e] of evs.entries()) {
        const parts = e.place.split(',').map((s) => s.trim()).filter(Boolean);
        const key = parts.slice(0, 2).join(', ').toLowerCase();
        const cur = share.get(key) || { name: parts.slice(0, 3).join(', '), w: 0 };
        cur.w += ws[i] / total;
        share.set(key, cur);
      }
      for (const [key, v] of share) {
        const cur = byPlace.get(key) || { name: v.name, score: 0, people: new Set() };
        cur.score += v.w;
        if (v.w >= 0.15) cur.people.add(first(p.name));
        byPlace.set(key, cur);
      }
    }
    facts.places = [...byPlace.values()]
      .map((v) => ({ ...v, share: v.score / who.length, people: [...v.people] }))
      .filter((v) => v.share >= 0.12)
      .sort((a, b) => b.share - a.share)
      .slice(0, 3)
      .map((v) => ({ ...v, conf: level(v.share * (v.people.length >= 2 ? 1.3 : 1), 0.55, 0.3) }));
  }

  // ----- occasions -----
  if (result.occasion) {
    // The user said what the occasion was: which of the family's events was it?
    const words = { wedding: ['married', 'Which wedding?'], funeral: ['died', 'Whose funeral?'], baby: ['born', 'Which baby?'] }[result.occasion.type];
    facts.occasionType = result.occasion.type;
    if (words) {
      facts.occasionQuestion = words[1];
      facts.occasions = result.occasion.events.filter((e) => e.chance >= 0.02).slice(0, 4).map((e) => ({
        text: `${e.people.map((id) => people.get(id).name).join(' & ')} ${words[0]} ${niceDate(e.date)}`,
        hint: '', rel: '', chance: e.chance, people: e.people, place: e.place ? e.place.split(',').slice(0, 2).join(',').trim() : '',
      }));
      const about = people.get(result.occasion.about);
      const kind = { wedding: 'wedding', funeral: 'death', baby: 'birth' }[result.occasion.type];
      if (about) {
        facts.occasionQuestion = 'Occasion';
        if (!result.occasion.events.length) facts.occasionNote = `${about.name}'s tree entry has no date for ${kind === 'wedding' ? 'a wedding' : `a ${kind}`}, so it can't date the photo.`;
        else if (!facts.occasions.length) facts.occasionNote = `The date you gave doesn't fit ${about.name}'s ${kind}${result.occasion.events.length > 1 ? 's' : ''} in the tree: ${result.occasion.events.map((e) => niceDate(e.date)).join(', ')}.`;
      } else if (result.occasion.face != null && !facts.occasions.length) {
        facts.occasionNote = `Face ${result.occasion.face + 1} is matched to people whose ${kind} fits the photo's date. A rough date in the When box helps a lot.`;
      } else if (!who.length) facts.occasionNote = `Confirm one person and the ${result.occasion.type === 'baby' ? 'birth' : result.occasion.type} can be matched to their family's events.`;
      else if (!facts.occasions.length) facts.occasionNote = `No dated ${result.occasion.type === 'wedding' ? 'weddings' : result.occasion.type === 'funeral' ? 'deaths' : 'births'} in the identified people's close family fit.`;
    }
  } else if (who.length && grid.length) {
    const seen = new Set();
    for (const aid of ids) {
      const paths = relationPathsFrom(people, aid, 2);
      for (const [pid, path] of paths) {
        const p = people.get(pid);
        for (const e of p.events) {
          if (!e.date || e.date.max - e.date.min > 1.01 || !['MARR', 'BIRT', 'DEAT', 'BURI', 'BAPM', 'CHR'].includes(e.tag)) continue;
          // An in-law's birth or christening wasn't a family event yet; their wedding was.
          if (['BIRT', 'BAPM', 'CHR'].includes(e.tag) && path.includes('S')) continue;
          const chance = chanceIn(grid, e.date);
          if (chance < 0.04) continue;
          const couple = e.tag === 'MARR' && e.spouse ? [pid, e.spouse].sort().join('+') : pid;
          // A death and its burial are one occasion.
          const id = `${e.tag === 'BURI' ? 'DEAT' : e.tag}:${couple}`;
          if (seen.has(id)) continue;
          seen.add(id);
          const rel = path.length ? `${relationLabel(path, p.sex)} of ${first(people.get(aid).name)}` : '';
          const spouse = e.spouse && people.get(e.spouse);
          const what = {
            MARR: [`${p.name}${spouse ? ` & ${spouse.name}` : ''} married`, 'a wedding photo?'],
            BIRT: [`${p.name} was born`, 'a new baby in the family?'],
            BAPM: [`${p.name} was baptised`, 'a christening?'], CHR: [`${p.name} was christened`, 'a christening?'],
            DEAT: [`${p.name} died`, 'a funeral or a last photo?'], BURI: [`${p.name} was buried`, 'a funeral?'],
          }[e.tag];
          facts.occasions.push({ text: `${what[0]} ${niceDate(e.date)}`, hint: what[1], rel, chance,
            place: e.place ? e.place.split(',').slice(0, 2).join(',').trim() : '' });
        }
      }
    }
    facts.occasions.sort((a, b) => b.chance - a.chance);
    facts.occasions = facts.occasions.slice(0, 4);
  }
  return facts;
}

/** The date and place as words for a caption, with the confidence built in. */
export function captionParts(facts, dateText, placeText) {
  const parts = [];
  const d = facts.date;
  if (d?.kind === 'given' || (dateText && !d)) parts.push(dateText);
  else if (d?.kind === 'estimate') parts.push(d.likely[0] === d.likely[1] ? `About ${d.likely[0]}` : `About ${d.likely[0]}–${d.likely[1]}`);
  if (placeText) parts.push(placeText);
  else if (facts.places[0]?.conf === 'high') parts.push(`Probably ${facts.places[0].name}`);
  return parts;
}
