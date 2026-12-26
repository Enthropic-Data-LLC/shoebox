// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
// The catalog of known faces: what each person in the tree looks like. Pure module (no DOM).
//
//   catalog: personKey -> { name, life, faces: [print], order (youngest to oldest, see ageorder.js) }
//   print:   { id, m (model), e (fingerprint), thumb, q (quality 0..1), age (as it reads), photo, date, at,
//              src: 'you' | 'tree', ref and face (which linked picture, and which face in it), pic and
//              faceId (which of your own pictures, see album.js), wait (true until you say it's them), flag }
//
// Everyone keeps several prints, never one average: a child's face may not match the same person
// at 70, but it matches them at 20, and that matches them at 45. A new face only has to match one
// of them, so every confirmed face makes the person easier to find at the ages around it.

export const MODEL = 'sface-2021dec'; // prints from different models can't be compared
export const KEEP = 24;               // prints kept per person
const CHILD = 13;                     // the model finds young children alike: trust them less
const SAME = 0.4, CLEAR = 0.1;        // to suggest a face in a group picture: this alike, and this
                                      // much more than the next face

let serial = 0;
export const newId = () => `${Date.now().toString(36)}-${(serial++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

// How alike two fingerprints are: about 0.1 for strangers, 0.2 for relatives, 0.3 to 0.9 for the
// same person (lowest when many years apart).
export function cosine(a, b) {
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) { ab += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i]; }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
}

export const usable = (p) => p.m === MODEL && p.e?.length > 0;
export const confirmed = (entry) => (entry?.faces || []).filter((p) => !p.wait && usable(p));
export const waiting = (catalog) => Object.entries(catalog)
  .flatMap(([key, v]) => v.faces.filter((p) => p.wait).map((print) => ({ key, name: v.name, life: v.life, print })));

const trust = (p) => (p.age != null && p.age < CHILD ? 0.5 : 1) * (0.5 + 0.5 * (p.q ?? 1));

/**
 * How well a face fits someone's confirmed prints: { sim, lr, n } or null if there are none.
 * lr says how many times likelier this face is if it's them than if it's someone else. Measured on
 * dated portraits of the same people decades apart; kept modest because relatives look alike.
 */
export function likeness(face, entry) {
  if (!face?.e) return null;
  const prints = confirmed(entry);
  if (!prints.length) return null;
  // With more prints to compare, a stranger's best match creeps up: allow for it.
  const extra = Math.min(0.06, 0.03 * Math.log2(prints.length));
  let sim = -1, lr = 0;
  for (const p of prints) {
    const s = cosine(face.e, p.e);
    sim = Math.max(sim, s);
    lr = Math.max(lr, clamp(Math.exp(20 * (s - extra - 0.3) * Math.min(trust(face), trust(p))), 0.2, 60));
  }
  return { sim, lr, n: prints.length };
}

// Add a print. The same face from the same photo isn't kept twice, but a waiting one becomes
// confirmed. Returns { print, added }. `keep`: add it even so (the same photo kept in two places).
export function add(catalog, key, person, print, keep = false) {
  const entry = catalog[key] || (catalog[key] = { name: person.name, life: person.life, faces: [] });
  Object.assign(entry, { name: person.name, life: person.life });
  const twin = keep ? null : entry.faces.find((p) => usable(p) && cosine(p.e, print.e) > 0.985);
  if (twin) {
    const upgraded = !!twin.wait && !print.wait;
    if (upgraded) { delete twin.wait; delete twin.flag; }
    return { print: twin, added: upgraded };
  }
  const p = { id: newId(), m: MODEL, at: Date.now(), ...print };
  entry.faces.push(p);
  trim(entry, p);
  return { print: p, added: true };
}

// Over the limit, drop the print that adds least: one of the two most alike, the poorer of them.
// That keeps the spread of ages, which is what links a person across the years.
function trim(entry, newest) {
  while (confirmed(entry).length > KEEP) {
    const ps = confirmed(entry);
    let worst = null, top = -2;
    for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
      const s = cosine(ps[i].e, ps[j].e);
      if (s > top) { top = s; worst = ps[i] === newest ? ps[j] : ps[j] === newest ? ps[i] : (ps[i].q ?? 1) < (ps[j].q ?? 1) ? ps[i] : ps[j]; }
    }
    entry.faces.splice(entry.faces.indexOf(worst), 1);
  }
}

export function accept(catalog, key, id) {
  const entry = catalog[key];
  const p = entry?.faces.find((x) => x.id === id);
  if (!p) return null;
  delete p.wait; delete p.flag;
  // The same photo twice teaches nothing new.
  if (confirmed(entry).some((x) => x !== p && cosine(x.e, p.e) > 0.985)) entry.faces.splice(entry.faces.indexOf(p), 1);
  trim(entry, p);
  return p;
}

export function drop(catalog, key, id) {
  const entry = catalog[key];
  if (!entry) return;
  entry.faces = entry.faces.filter((p) => p.id !== id);
  if (!entry.faces.length) delete catalog[key];
}

// Older versions kept bare fingerprints, no ids, or prints from another model.
export function normalize(catalog) {
  for (const [k, v] of Object.entries(catalog || {})) {
    if (Array.isArray(v)) catalog[k] = { name: null, life: '', faces: v.map((e) => ({ e })) };
    for (const p of catalog[k].faces) p.id ??= newId();
  }
  return catalog || {};
}

// ---------- pictures the tree links to ----------

const PHOTOGRAPHY = 1840; // nobody who died before this was photographed
const NOT_PICTURES = /\.(pdf|docx?|txt|rtf|html?|mp[34]|mov|avi|wav|m4a|ged|zip)(?:[?#]|$)/i;

export const couldBePhotographed = (p) => !(p.death ? p.death.mid + p.death.sd < PHOTOGRAPHY : p.birth && p.birth.mid < PHOTOGRAPHY - 90);

// Steps (parent, child or spouse) from one person to everyone connected to them.
export function steps(people, start) {
  const far = new Map(people.has(start) ? [[start, 0]] : []);
  for (const [id, n] of far) { // a Map can grow while it's being read
    const p = people.get(id);
    for (const k of [...p.parents, ...p.children, ...p.spouses]) if (people.has(k) && !far.has(k)) far.set(k, n + 1);
  }
  return far;
}

// Nearest family of `start` first: a big tree has more pictures than anyone will wait for.
export function nearestFirst(pictures, people, start) {
  const far = steps(people, start);
  const d = (pic) => Math.min(...pic.tagged.map((t) => far.get(t.id) ?? Infinity));
  return pictures.map((pic) => [d(pic), pic]).sort((a, b) => (a[0] === b[0] ? 0 : a[0] - b[0])).map(([, pic]) => pic);
}

// Every picture worth reading, once each, with everyone it's attached to; youngest people first.
export function linkedPictures(people) {
  const all = new Map();
  for (const p of people.values()) {
    for (const x of p.photos) {
      if (NOT_PICTURES.test(x.file)) continue;
      const ref = x.url || `file:${x.file.replace(/\\/g, '/').toLowerCase()}`;
      const pic = all.get(ref) || { ref, url: x.url, file: x.file, title: x.title, tagged: [] };
      if (!pic.tagged.some((t) => t.id === p.id)) pic.tagged.push({ id: p.id, key: p.key, crop: x.crop });
      all.set(ref, pic);
    }
  }
  const born = (pic) => Math.max(...pic.tagged.map((t) => people.get(t.id).birth?.mid ?? 1900));
  return [...all.values()].filter((pic) => pic.tagged.some((t) => couldBePhotographed(people.get(t.id))))
    .map((pic) => [born(pic), pic]).sort((a, b) => b[0] - a[0]).map(([, pic]) => pic);
}

/**
 * Match pictures named by file path to files the user chose. The tree's folders are usually from
 * another computer or drive, so compare from the file name backwards. Two equally good matches
 * (IMG_001.jpg in two folders) are left out rather than guessed.
 */
export function matchFiles(pictures, files) {
  const parts = (s) => s.normalize('NFC').toLowerCase().split(/[\\/]+/).filter(Boolean);
  const byName = new Map();
  for (const f of files) {
    const path = parts(f.webkitRelativePath || f.name);
    const name = path.at(-1);
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push({ f, path });
  }
  const out = new Map();
  for (const pic of pictures) {
    if (pic.url) continue;
    const want = parts(pic.file);
    let best = -1, found = null, tie = false;
    for (const { f, path } of byName.get(want.at(-1)) || []) {
      let n = 0;
      while (n < want.length && n < path.length && want.at(-1 - n) === path.at(-1 - n)) n++;
      if (n > best) { best = n; found = f; tie = false; } else if (n === best) tie = true;
    }
    if (found && !tie) out.set(pic.ref, found);
  }
  return out;
}

// Is this reading good enough to learn from? Headstones and documents give weak, false "faces".
export const readable = (f) => !!f.embedding && (f.verify ?? 1) >= 0.5 && (f.quality ?? 1) >= 0.3;

const inside = (box, crop) => {
  const x = box[0] + box[2] / 2, y = box[1] + box[3] / 2;
  return x >= crop[0] && x <= crop[0] + crop[2] && y >= crop[1] && y <= crop[1] + crop[3];
};

/**
 * Whose face is whose in a linked picture? faces: [{ e, age, q, gender, genderScore, box }].
 * tagged: [{ key, crop }]. Returns [{ key, face (index), why }]; anything unclear is left out:
 *  - the program recorded where the person is, and one face is there;
 *  - one face, one person attached;
 *  - one face clearly matches the person's confirmed prints.
 */
export function assign(faces, tagged, catalog) {
  const out = [];
  const taken = new Set();
  const give = (key, face, why) => { out.push({ key, face, why }); taken.add(face); };
  for (const t of tagged) {
    const here = t.crop ? faces.map((f, i) => i).filter((i) => inside(faces[i].box, t.crop)) : [];
    if (here.length === 1 && !taken.has(here[0])) give(t.key, here[0], 'marked');
  }
  if (!out.length && faces.length === 1 && tagged.length === 1) give(tagged[0].key, 0, 'only');
  // Best matches first, so two relatives don't both claim one face.
  const pairs = [];
  for (const t of tagged) {
    if (out.some((o) => o.key === t.key)) continue;
    const s = faces.map((f, i) => ({ key: t.key, i, l: likeness(f, catalog[t.key]) }))
      .filter((x) => x.l).sort((a, b) => b.l.sim - a.l.sim);
    if (s[0] && s[0].l.sim >= SAME && s[0].l.lr > 3 && (!s[1] || s[0].l.sim - s[1].l.sim >= CLEAR)) pairs.push(s[0]);
  }
  pairs.sort((a, b) => b.l.sim - a.l.sim);
  for (const p of pairs) if (!taken.has(p.i)) give(p.key, p.i, 'alike');
  return out;
}

// A reason to look twice before accepting a suggestion, or ''.
export function doubt(face, person, entry) {
  if (!couldBePhotographed(person)) return 'died before photography';
  const sex = { M: 'male', F: 'female' }[person.sex];
  if (sex && face.gender && face.gender !== 'unknown' && face.gender !== sex && face.genderScore > 0.9 && !(face.age < CHILD)) return `looks ${face.gender}`;
  const l = likeness(face, entry);
  if (l && l.sim < 0.15) return 'not like their other faces';
  return '';
}
