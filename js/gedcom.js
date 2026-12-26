// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
// GEDCOM parsing: people, families, dated/placed events, and a family graph.
// Pure module (no DOM), so it also runs under Node for tests.

const MONTHS = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9,
  september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

// ---------- dates ----------

// Parse one simple date ("12 Dec 1975", "Dec 1975", "1975", "19751212", "1975-12-12")
// into {min, max} in fractional years.
function parseSimpleDate(s) {
  s = s.trim().replace(/[.,]/g, ' ').replace(/\s+/g, ' ');
  let m;
  if ((m = s.match(/^(\d{4})(\d{2})(\d{2})$/))) return dayRange(+m[1], +m[2], +m[3]);
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) return dayRange(+m[1], +m[2], +m[3]);
  if ((m = s.match(/^(\d{4})-(\d{1,2})$/))) return monthRange(+m[1], +m[2]);
  if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) return dayRange(+m[3], +m[1], +m[2]); // US month/day/year
  if ((m = s.match(/^(\d{3,4})s$/i))) return { min: +m[1], max: +m[1] + 10 }; // 1940s
  if ((m = s.match(/^(\d{3,4})(?:\/\d{1,2})?$/))) return { min: +m[1], max: +m[1] + 1 };
  if ((m = s.match(/^(\d{1,2}) ([a-z]+) (\d{3,4})(?:\/\d{1,2})?$/i)) && MONTHS[m[2].toLowerCase()])
    return dayRange(+m[3], MONTHS[m[2].toLowerCase()], +m[1]);
  if ((m = s.match(/^([a-z]+) (\d{1,2}) (\d{3,4})$/i)) && MONTHS[m[1].toLowerCase()])
    return dayRange(+m[3], MONTHS[m[1].toLowerCase()], +m[2]); // "April 13 1950"
  if ((m = s.match(/^([a-z]+) (\d{3,4})$/i)) && MONTHS[m[1].toLowerCase()])
    return monthRange(+m[2], MONTHS[m[1].toLowerCase()]);
  if ((m = s.match(/(\d{4})/))) return { min: +m[1], max: +m[1] + 1, loose: true }; // last resort
  return null;
}

function dayRange(y, mo, d) {
  const t = y + (mo - 1) / 12 + (Math.min(d, 31) - 1) / 365;
  return { min: t, max: t + 1 / 365 };
}
function monthRange(y, mo) {
  return { min: y + (mo - 1) / 12, max: y + mo / 12 };
}

// Parse a GEDCOM date phrase into {min, max, mid, approx, text} (fractional years), or null.
export function parseDate(text) {
  if (!text) return null;
  let s = String(text).trim().replace(/^\(|\)$/g, '');
  if (!s) return null;
  const lower = s.toLowerCase();
  let approx = false;
  let r = null;
  let m;
  if ((m = lower.match(/^(?:bet|between)\s+(.+?)\s+(?:and|-)\s+(.+)$/)) ||
      (m = lower.match(/^from\s+(.+?)\s+to\s+(.+)$/)) ||
      (m = lower.match(/^(\d{3,4}s?)\s*(?:-|–|to)\s*(\d{3,4}s?)$/))) {
    const a = parseSimpleDate(m[1]); const b = parseSimpleDate(m[2]);
    if (a && b) r = { min: Math.min(a.min, b.min), max: Math.max(a.max, b.max) };
    else r = a || b;
  } else if ((m = lower.match(/^(?:from|aft|after)\s+(.+)$/))) {
    const a = parseSimpleDate(m[1]);
    if (a) { r = { min: a.min, max: a.max + 10 }; approx = true; }
  } else if ((m = lower.match(/^(?:to|bef|before)\s+(.+)$/))) {
    const a = parseSimpleDate(m[1]);
    if (a) { r = { min: a.min - 10, max: a.max }; approx = true; }
  } else if ((m = lower.match(/^(?:abt|about|cal|calculated|est|estimated|circa|ca|c|~)\.?\s*(.+)$/))) {
    const a = parseSimpleDate(m[1]);
    if (a) { r = { min: a.min - 2, max: a.max + 2 }; approx = true; }
  } else {
    r = parseSimpleDate(lower.replace(/^(?:int)\s+/, '').replace(/\s*\(.*\)$/, ''));
    if (r && r.loose) approx = true;
  }
  if (!r || !isFinite(r.min)) return null;
  return { min: r.min, max: r.max, mid: (r.min + r.max) / 2, approx, text: s };
}

export function formatYear(d) {
  if (!d) return '?';
  const lo = Math.floor(d.min), hi = Math.floor(d.max - 1e-6);
  if (hi - lo <= 0) return (d.approx ? 'c. ' : '') + lo;
  if (hi - lo <= 4 && d.approx) return 'c. ' + Math.round(d.mid);
  return `${lo}–${hi}`;
}

// ---------- low-level line parsing ----------

function parseLines(text) {
  const root = { children: [] };
  const stack = [root];
  const lines = text.replace(/^﻿/, '').split(/\r\n|\r|\n/);
  for (const raw of lines) {
    const line = raw.replace(/^\s+/, '');
    if (!line) continue;
    const m = line.match(/^(\d{1,2})\s+(?:(@[^@]+@)\s+)?([A-Za-z0-9_]+)(?: (.*))?$/);
    if (!m) continue;
    const level = +m[1];
    const node = { level, xref: m[2] || null, tag: m[3].toUpperCase(), value: m[4] ?? '', children: [] };
    if (node.tag === 'CONC' || node.tag === 'CONT') {
      const parent = stack[level];
      if (parent && parent.tag) parent.value += (node.tag === 'CONT' ? '\n' : '') + node.value;
      continue;
    }
    while (stack.length > level + 1) stack.pop();
    // Levels can skip in a damaged file: use the nearest line above that exists.
    let up = Math.min(level, stack.length - 1);
    while (up > 0 && !stack[up]) up--;
    const parent = stack[up];
    parent.children.push(node);
    stack[level + 1] = node;
    stack.length = level + 2;
  }
  return root.children;
}

const child = (n, tag) => n.children.find((c) => c.tag === tag);
const childrenOf = (n, tag) => n.children.filter((c) => c.tag === tag);
const val = (n, tag) => child(n, tag)?.value?.trim() || '';

function parseCoord(s) {
  if (!s) return null;
  s = s.trim();
  const m = s.match(/^([NSEW])?\s*(-?\d+(?:\.\d+)?)$/i);
  if (!m) return null;
  let v = parseFloat(m[2]);
  if (m[1] && /[SW]/i.test(m[1])) v = -Math.abs(v);
  return v;
}

// ---------- model ----------

const EVENT_LABELS = {
  BIRT: 'Born', CHR: 'Christened', BAPM: 'Baptized', DEAT: 'Died', BURI: 'Buried', CREM: 'Cremated',
  RESI: 'Lived', CENS: 'Census', OCCU: 'Occupation', EDUC: 'Education', GRAD: 'Graduated',
  EMIG: 'Emigrated', IMMI: 'Immigrated', NATU: 'Naturalized', MARR: 'Married', DIV: 'Divorced',
  EVEN: 'Event', PROB: 'Probate', WILL: 'Will', RETI: 'Retired', MILI: 'Military', _MILT: 'Military',
};
const SKIP_EVENT_TAGS = new Set(['NAME', 'SEX', 'FAMC', 'FAMS', 'SOUR', 'NOTE', 'OBJE', 'REFN', 'RIN',
  '_FSFTID', 'CHAN', 'TITL', 'AUTH', 'PUBL', '_UID', 'UID', 'SUBM']);

function parseEvent(n, tagOverride) {
  const tag = tagOverride || n.tag;
  const plac = child(n, 'PLAC');
  const map = plac && child(plac, 'MAP');
  const lat = map ? parseCoord(val(map, 'LATI')) : null;
  const lon = map ? parseCoord(val(map, 'LONG')) : null;
  const type = val(n, 'TYPE');
  return {
    tag,
    label: (tag === 'EVEN' && type) ? type : (EVENT_LABELS[tag] || tag),
    date: parseDate(val(n, 'DATE')),
    place: plac?.value?.trim() || '',
    lat, lon,
    value: n.value?.trim() || '',
  };
}

function cleanName(raw) {
  if (!raw) return { full: '(unnamed)', given: '', surname: '' };
  const sm = raw.match(/\/([^/]*)\//);
  const surname = sm ? sm[1].trim() : '';
  const given = raw.replace(/\/[^/]*\//, ' ').replace(/\s+/g, ' ').trim();
  const full = [given, surname].filter(Boolean).join(' ') || '(unnamed)';
  return { full, given, surname };
}

// The pictures behind one OBJE line: [{url, file, title, crop}]. `url` is set only for web links;
// `file` is what the tree says, often a path on the computer the tree was made on. `crop` is where
// this person is in the picture, [x, y, w, h] in pixels, if the program recorded it.
function parsePictures(o, media) {
  const rec = media.get(o.value?.trim()) || o;
  let crop = null;
  const c7 = child(o, 'CROP'); // GEDCOM 7
  if (c7) crop = ['LEFT', 'TOP', 'WIDTH', 'HEIGHT'].map((t) => parseFloat(val(c7, t)));
  // MyHeritage: corners in the whole picture. On a cut-out they describe the picture it came from.
  else if (val(o, '_POSITION') && val(o, '_CUTOUT').toUpperCase() !== 'Y') {
    const [x1, y1, x2, y2] = val(o, '_POSITION').split(/\s+/).map(Number);
    crop = [x1, y1, x2 - x1, y2 - y1];
  }
  if (crop && !(crop.every(Number.isFinite) && crop[2] > 0 && crop[3] > 0)) crop = null;
  return childrenOf(rec, 'FILE').map((f) => {
    const file = f.value.trim();
    return { url: /^https?:\/\//i.test(file) ? file : null, file, crop,
      title: val(o, 'TITL') || val(f, 'TITL') || val(rec, 'TITL') };
  }).filter((p) => p.file);
}

export function parseGedcom(text) {
  const records = parseLines(text);
  const people = new Map();
  const families = new Map();
  // Many programs keep each picture in a record of its own (0 @M1@ OBJE) and only point to it.
  const media = new Map(records.filter((r) => r.tag === 'OBJE' && r.xref).map((r) => [r.xref, r]));

  for (const r of records) {
    if (r.tag === 'INDI' && r.xref) {
      const nameNode = child(r, 'NAME');
      const name = cleanName(nameNode?.value);
      const sexRaw = val(r, 'SEX').toUpperCase();
      const events = [];
      for (const c of r.children) {
        if (SKIP_EVENT_TAGS.has(c.tag)) continue;
        if (EVENT_LABELS[c.tag] || c.children.some((g) => g.tag === 'DATE' || g.tag === 'PLAC')) {
          events.push(parseEvent(c));
        }
      }
      const photos = childrenOf(r, 'OBJE').flatMap((o) => parsePictures(o, media));
      const fsid = val(r, '_FSFTID');
      people.set(r.xref, {
        id: r.xref,
        fsid: fsid || null,
        name: name.full, given: name.given, surname: name.surname,
        sex: sexRaw === 'M' ? 'M' : sexRaw === 'F' ? 'F' : 'U',
        events, photos,
        famc: childrenOf(r, 'FAMC').map((c) => c.value.trim()),
        fams: childrenOf(r, 'FAMS').map((c) => c.value.trim()),
      });
    } else if (r.tag === 'FAM' && r.xref) {
      const events = r.children.filter((c) => ['MARR', 'DIV', 'ENGA', 'MARB'].includes(c.tag)).map((c) => parseEvent(c));
      families.set(r.xref, {
        id: r.xref,
        husb: val(r, 'HUSB') || null,
        wife: val(r, 'WIFE') || null,
        children: childrenOf(r, 'CHIL').map((c) => c.value.trim()),
        events,
      });
    }
  }

  // Link families both ways (FAMC/FAMS may be missing on either side).
  for (const p of people.values()) { p.parents = new Set(); p.children = new Set(); p.spouses = new Set(); }
  for (const f of families.values()) {
    const partners = [f.husb, f.wife].filter((id) => id && people.has(id));
    const kids = f.children.filter((id) => people.has(id));
    for (const a of partners) for (const b of partners) if (a !== b) people.get(a).spouses.add(b);
    for (const k of kids) for (const par of partners) {
      people.get(k).parents.add(par);
      people.get(par).children.add(k);
    }
    // Marriage events belong to both partners' timelines.
    for (const e of f.events) for (const id of partners) {
      const other = partners.find((x) => x !== id);
      people.get(id).events.push({ ...e, spouse: other || null });
    }
  }
  for (const p of people.values()) {
    p.parents = [...p.parents]; p.children = [...p.children]; p.spouses = [...p.spouses];
  }

  estimateLifespans(people);
  // A key that survives re-downloads (GEDCOM ids like @I3@ are renumbered every export).
  for (const p of people.values()) {
    p.key = p.fsid ? `fs:${p.fsid}` : `nm:${p.name.toLowerCase()}|${p.birth ? Math.round(p.birth.mid) : '?'}`;
  }
  return { people, families, places: collectPlaces(people) };
}

// ---------- lifespan estimation ----------

const firstDate = (p, tags) => {
  for (const t of tags) {
    const e = p.events.find((x) => x.tag === t && x.date);
    if (e) return e.date;
  }
  return null;
};

function gauss(mid, sd, source) { return { mid, sd, source }; }

// Give every person birth {mid, sd} and death {mid, sd} | null, inferring from relatives when missing.
function estimateLifespans(people) {
  for (const p of people.values()) {
    const b = firstDate(p, ['BIRT']);
    const c = !b && firstDate(p, ['CHR', 'BAPM']);
    if (b) p.birth = gauss(b.mid, Math.max((b.max - b.min) / 2, 0.05), b.approx ? 'approx' : 'recorded');
    else if (c) p.birth = gauss(c.mid - 0.3, Math.max((c.max - c.min) / 2, 1), 'christening');
    else p.birth = null;
    const d = firstDate(p, ['DEAT', 'BURI', 'CREM']);
    p.death = d ? gauss(d.mid, Math.max((d.max - d.min) / 2, 0.05), 'recorded') : null;
    // A death event with no date still means they're dead; remember that.
    p.deceased = !!d || p.events.some((e) => ['DEAT', 'BURI', 'CREM'].includes(e.tag));
  }
  // Iterate so estimates can propagate a few generations.
  for (let pass = 0; pass < 4; pass++) {
    for (const p of people.values()) {
      if (p.birth && p.birth.source !== 'inferred') continue;
      const guesses = [];
      for (const k of p.children) { const c = people.get(k); if (c?.birth && c.birth.source !== 'inferred') guesses.push([c.birth.mid - 29, 8]); }
      for (const k of p.parents) { const c = people.get(k); if (c?.birth && c.birth.source !== 'inferred') guesses.push([c.birth.mid + 29, 8]); }
      for (const k of p.spouses) { const c = people.get(k); if (c?.birth && c.birth.source !== 'inferred') guesses.push([c.birth.mid, 5]); }
      const marr = p.events.find((e) => e.tag === 'MARR' && e.date);
      if (marr) guesses.push([marr.date.mid - 24, 6]);
      const dated = p.events.filter((e) => e.date && !['BIRT', 'CHR', 'BAPM'].includes(e.tag));
      if (dated.length) {
        const earliest = Math.min(...dated.map((e) => e.date.min));
        // If the earliest record is a death, the birth could be long before it.
        const isDeath = ['DEAT', 'BURI', 'CREM'].includes(dated.find((e) => e.date.min === earliest).tag);
        guesses.push(isDeath ? [earliest - 60, 22] : [earliest - 25, 15]);
      }
      if (!guesses.length) continue;
      // Precision-weighted mean.
      let w = 0, s = 0;
      for (const [m, sd] of guesses) { w += 1 / (sd * sd); s += m / (sd * sd); }
      p.birth = gauss(s / w, Math.sqrt(1 / w) + 2, 'inferred');
    }
  }
  for (const p of people.values()) {
    const dated = p.events.filter((e) => e.date);
    p.lastSeen = dated.length ? Math.max(...dated.map((e) => e.date.max)) : null;
  }
}

// ---------- places ----------

function collectPlaces(people) {
  const places = new Map(); // normalized -> {name, lat, lon, count}
  for (const p of people.values()) {
    for (const e of p.events) {
      if (!e.place) continue;
      const key = normPlace(e.place);
      const cur = places.get(key) || { name: e.place, lat: null, lon: null, count: 0 };
      cur.count++;
      if (cur.lat == null && e.lat != null) { cur.lat = e.lat; cur.lon = e.lon; }
      places.set(key, cur);
    }
  }
  // Fill coordinates for events that name a place known elsewhere with coordinates.
  for (const p of people.values()) for (const e of p.events) {
    if (e.place && e.lat == null) {
      const known = places.get(normPlace(e.place));
      if (known?.lat != null) { e.lat = known.lat; e.lon = known.lon; }
    }
  }
  return [...places.values()].sort((a, b) => b.count - a.count);
}

export function normPlace(s) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export function placeTokens(s) {
  const STOP = new Set(['united', 'states', 'usa', 'us', 'county', 'co', 'of', 'the', 'and']);
  return normPlace(s).split(' ').filter((t) => t.length > 1 && !STOP.has(t));
}

// ---------- relationships ----------

// Breadth-first search over parent/child/spouse links. Returns path of steps
// ('P' parent, 'C' child, 'S' spouse) from a to b, or null.
export function relationPath(people, a, b, maxDepth = 8) {
  if (a === b) return [];
  const prev = new Map([[a, null]]);
  let frontier = [a];
  for (let depth = 0; depth < maxDepth && frontier.length; depth++) {
    const next = [];
    for (const id of frontier) {
      const p = people.get(id);
      const steps = [...p.parents.map((x) => [x, 'P']), ...p.children.map((x) => [x, 'C']), ...p.spouses.map((x) => [x, 'S'])];
      for (const [nid, step] of steps) {
        if (prev.has(nid)) continue;
        prev.set(nid, [id, step]);
        if (nid === b) {
          const path = [];
          for (let cur = b; prev.get(cur); cur = prev.get(cur)[0]) path.unshift(prev.get(cur)[1]);
          return path;
        }
        next.push(nid);
      }
    }
    frontier = next;
  }
  return null;
}




// One BFS from a: Map(personId -> path) for everyone within maxDepth steps.
export function relationPathsFrom(people, a, maxDepth = 6) {
  const prev = new Map([[a, null]]);
  const paths = new Map([[a, []]]);
  let frontier = [a];
  for (let depth = 0; depth < maxDepth && frontier.length; depth++) {
    const next = [];
    for (const id of frontier) {
      const p = people.get(id);
      const base = paths.get(id);
      for (const [nid, step] of [...p.parents.map((x) => [x, 'P']), ...p.children.map((x) => [x, 'C']), ...p.spouses.map((x) => [x, 'S'])]) {
        if (paths.has(nid)) continue;
        paths.set(nid, [...base, step]);
        next.push(nid);
      }
    }
    frontier = next;
  }
  return paths;
}

// Describe b relative to a, e.g. "mother", "grandson", "cousin". sexB is b's sex.
export function relationLabel(path, sexB) {
  if (!path) return null;
  const k = path.join('');
  const g = (m, f, n) => (sexB === 'M' ? m : sexB === 'F' ? f : n);
  const greats = (n) => (n > 0 ? 'great-'.repeat(n) : '');
  if (k === '') return 'self';
  if (k === 'P') return g('father', 'mother', 'parent');
  if (k === 'C') return g('son', 'daughter', 'child');
  if (k === 'S') return g('husband', 'wife', 'spouse');
  if (k === 'PC') return g('brother', 'sister', 'sibling');
  if (/^P+$/.test(k)) return greats(k.length - 2) + g('grandfather', 'grandmother', 'grandparent');
  if (/^C+$/.test(k)) return greats(k.length - 2) + g('grandson', 'granddaughter', 'grandchild');
  if (/^P+C$/.test(k) && k.length >= 3) return greats(k.length - 3) + g('uncle', 'aunt', 'aunt/uncle');
  if (/^PC+$/.test(k) && k.length >= 3) return greats(k.length - 3) + g('nephew', 'niece', 'niece/nephew');
  if (/^PPCC$/.test(k)) return 'first cousin';
  if (/^PPPCCC$/.test(k)) return 'second cousin';
  if (/^PPPCC$|^PPCCC$/.test(k)) return 'first cousin once removed';
  if (k === 'SP') return g('father-in-law', 'mother-in-law', 'parent-in-law');
  if (k === 'CS') return g('son-in-law', 'daughter-in-law', 'child-in-law');
  if (k === 'SPC' || k === 'PCS') return g('brother-in-law', 'sister-in-law', 'sibling-in-law');
  if (k === 'CSP') return 'co-parent-in-law';
  if (k === 'SPP') return g("spouse's grandfather", "spouse's grandmother", "spouse's grandparent");
  if (k === 'SPPC' || k === 'PPCS') return g('uncle by marriage', 'aunt by marriage', 'aunt/uncle by marriage');
  if (k === 'PS') return g('stepfather', 'stepmother', 'step-parent');
  if (k === 'SC') return g('stepson', 'stepdaughter', 'stepchild');
  return `relative (${path.length} steps)`;
}

// The number people know someone by: their FamilySearch ID, or else the one in the tree file.
export const idOfKey = (key) => (key.startsWith('fs:') ? key.slice(3) : ''); // from a person's key
export const idText = (p) => p.fsid || p.id.replace(/@/g, '');

// Birth date as recorded ("4 Mar 1906"), with the year of death: tells apart people of one name.
export function bornText(p) {
  const e = p.events.find((x) => x.tag === 'BIRT' && x.date?.text);
  const nice = (s) => s.replace(/^(abt|about|um|ca?)\.?\s+/i, 'about ').replace(/[A-Za-z]+/g, (w) => ({ ABT: 'about', EST: 'about', CAL: 'about', BEF: 'before', AFT: 'after', BET: 'between', AND: 'and' }[w.toUpperCase()] || (w === w.toUpperCase() ? w[0] + w.slice(1).toLowerCase() : w)));
  const b = e ? `born ${nice(e.date.text)}` : p.birth ? `born about ${Math.round(p.birth.mid)}` : 'birth date unknown';
  return p.death ? `${b}, died ${Math.floor(p.death.mid)}` : p.deceased ? `${b}, deceased` : b;
}

// Find someone by what was typed: an ID on its own, a web address ending in one, or text ending in one.
export function findById(people, text) {
  const t = text.trim();
  const own = t.match(/@[^@]+@$/)?.[0] || `@${t.toUpperCase()}@`;
  if (people.has(own)) return people.get(own);
  const last = t.match(/([A-Za-z0-9]{4}-?[A-Za-z0-9]{3,4}|[A-Za-z]+\d+)\/?$/)?.[1].toUpperCase();
  if (!last) return null;
  const plain = last.replace('-', '');
  for (const p of people.values()) if (p.fsid?.toUpperCase().replace('-', '') === plain) return p;
  return /\s/.test(t) && people.get(`@${last}@`) || null;
}

export function lifespanText(p) {
  const b = p.birth ? (p.birth.source === 'recorded' ? Math.floor(p.birth.mid) : 'c. ' + Math.round(p.birth.mid)) : '?';
  const d = p.death ? Math.floor(p.death.mid) : (p.deceased ? 'dec.' : '');
  return d ? `${b}–${d}` : `b. ${b}`;
}
