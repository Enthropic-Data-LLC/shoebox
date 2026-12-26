// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
// What's known about each picture: whose faces are where, and what the user said about it.
// Pure module (no DOM). Pictures themselves are never changed; see folder.js for the files.
//
//   photo: { hash, name, path, size, w, h, orient, date, place, occasion, inlaws ('' | 'any' | 'none', see match.js), caption,
//            about (whose occasion): { face: id of a face in it } | { key, name, life, living } | null,
//            naming (true if the caption names anyone who may be living), at, faces: [face], log: [{ at, text }] }
//   face:  { id, box, m (model), e (fingerprint), thumb, q, age, gender, genderScore, ageText, married ('' | 'no' | 'yes'),
//            weak (too poor to compare), who: { key, name, life, living } | null, stranger, no: [key] }
//
// `hash` is of the file's contents, so a picture keeps its tags when it's renamed or moved.
// `at` is when the user last changed something: between two copies, the later one wins.

import { MODEL, add, confirmed, doubt, likeness, usable } from './catalog.js';
import { parseDate } from './gedcom.js';

export const FORMAT = 'shoebox-catalog';
const LOG = 200; // changes remembered per picture

// ---------- what changed ----------

const asked = (p) => ({ date: p.date || '', place: p.place || '', occasion: p.occasion || '', inlaws: p.inlaws || '', about: p.about?.key || p.about?.face || '',
  faces: Object.fromEntries(p.faces.map((f) => [f.id, { who: f.who?.name || '', key: f.who?.key || '', stranger: !!f.stranger,
    no: [...(f.no || [])].sort(), age: f.ageText || '', sex: f.sex || '', married: f.married || '', box: f.box.map(Math.round) }])) });

// What the user did between two versions of a picture, in words. Empty if nothing.
export function changes(before, after) {
  const a = before ? asked(before) : { date: '', place: '', occasion: '', inlaws: '', about: '', faces: {} }, b = asked(after);
  const out = [];
  for (const k of ['date', 'place', 'occasion', 'inlaws']) if (a[k] !== b[k]) out.push(b[k] ? `${k}: ${b[k]}` : `${k} cleared`);
  if (a.about !== b.about) out.push(!b.about ? 'about cleared' : `about: ${after.about.name || 'a face in it'}`);
  for (const [id, f] of Object.entries(b.faces)) {
    const was = a.faces[id];
    if (!was) { if (f.key) out.push(`named ${f.who}`); else if (f.stranger) out.push('marked not in the tree'); continue; }
    if (was.key !== f.key) out.push(f.key ? `named ${f.who}${was.key ? ` (was ${was.who})` : ''}` : `no longer ${was.who}`);
    if (was.stranger !== f.stranger) out.push(f.stranger ? 'marked not in the tree' : 'no longer marked not in the tree');
    if (f.no.length > was.no.length) out.push('ruled someone out');
    if (was.age !== f.age) out.push(f.age ? `age: ${f.age}` : 'age cleared');
    if (was.married !== f.married) out.push(`married: ${{ no: 'not yet', yes: 'yes' }[f.married] || 'not sure'}`);
    if (was.sex !== f.sex) out.push(`sex: ${f.sex || 'as detected'}`);
  }
  for (const id of Object.keys(a.faces)) if (!b.faces[id]) out.push(`removed a face${a.faces[id].who ? ` (${a.faces[id].who})` : ''}`);
  return out;
}

// The new version of a picture's record, dated only if the user changed something.
export function revise(before, after, now = Date.now()) {
  const text = changes(before, after);
  return { ...after, at: text.length ? now : before?.at || 0,
    log: [...(before?.log || []), ...text.map((t) => ({ at: now, text: t }))].slice(-LOG) };
}

// ---------- look-back ----------

const ALIKE = 0.42;  // a face nobody attached to the picture needs a stronger likeness than a tagged one
const MARGIN = 0.07; // ...and to be clearly more like them than like anyone else known (sons look like fathers)

// Could they have been in a picture with this date?
function around(person, dateText) {
  const d = parseDate(dateText || '');
  if (!d) return true;
  if (person.birth && d.max < person.birth.mid - person.birth.sd - 1) return false;
  return !(person.death && d.min > person.death.mid + person.death.sd + 1);
}

/**
 * Someone's face was confirmed: look for them among the unnamed faces of every saved picture.
 * photos: iterable of records. people: key -> person. Adds waiting prints; returns how many.
 */
export function lookBack(photos, keys, catalog, people, describe, skip = null) {
  let n = 0;
  const known = Object.entries(catalog).filter(([, v]) => confirmed(v).length);
  for (const photo of photos) {
    if (photo.hash === skip) continue;
    const named = new Set(photo.faces.map((f) => f.who?.key).filter(Boolean));
    const found = [];
    for (const key of keys) {
      const person = people.get(key);
      if (!person || named.has(key) || !around(person, photo.date)) continue;
      if (catalog[key]?.faces.some((p) => p.pic === photo.hash && p.wait)) continue;
      const fits = photo.faces.filter((f) => !f.who && !f.stranger && !f.weak && usable(f) && !f.no?.includes(key))
        .map((f) => ({ f, key, person, l: likeness(f, catalog[key]) })).filter((x) => x.l && x.l.sim >= ALIKE && x.l.lr > 4)
        .sort((a, b) => b.l.sim - a.l.sim);
      if (fits[0] && !(fits[1] && fits[0].l.sim - fits[1].l.sim < MARGIN)) found.push(fits[0]);
    }
    found.sort((a, b) => b.l.sim - a.l.sim);
    const taken = new Set();
    for (const x of found) {
      if (taken.has(x.f.id)) continue;
      const rival = known.some(([k, v]) => k !== x.key && !named.has(k) && (likeness(x.f, v)?.sim ?? -1) > x.l.sim - MARGIN);
      if (rival) continue;
      if (Object.values(catalog).some((v) => v.faces.some((p) => p.wait && p.pic === photo.hash && p.faceId === x.f.id))) continue;
      taken.add(x.f.id);
      add(catalog, x.key, describe(x.person), { ...printOf(photo, x.f), wait: true, why: 'alike', flag: doubt(x.f, x.person, catalog[x.key]) }, true);
      n++;
    }
  }
  return n;
}

export const printOf = (photo, f) => ({ e: f.e, age: f.age, q: f.q, thumb: f.thumb, photo: photo.name, date: photo.date || '',
  src: 'you', pic: photo.hash, faceId: f.id });

// Put a name to a face in a saved picture (who = null takes it off again).
export function name(photo, faceId, who) {
  return { ...photo, faces: photo.faces.map((f) => (f.id === faceId ? { ...f, who, stranger: who ? false : f.stranger, no: who ? (f.no || []).filter((k) => k !== who.key) : f.no } : f)) };
}
export function ruleOut(photo, faceId, key) {
  return { ...photo, faces: photo.faces.map((f) => (f.id === faceId ? { ...f, no: [...new Set([...(f.no || []), key])] } : f)) };
}

// ---------- the catalog file kept with the pictures ----------

const toText = (e) => { let s = ''; for (const b of new Uint8Array(Float32Array.from(e).buffer)) s += String.fromCharCode(b); return btoa(s); };
const toPrint = (s) => { const b = atob(s); return new Float32Array(Uint8Array.from(b, (c) => c.charCodeAt(0)).buffer); };
const pack = (x) => ({ ...x, e: x.e ? toText(x.e) : undefined });

export function toFile(photos, catalog, gone = []) {
  const people = Object.fromEntries(Object.entries(catalog)
    .map(([k, v]) => [k, { name: v.name, life: v.life, faces: confirmed(v).map(pack), order: v.order }]).filter(([, v]) => v.faces.length));
  return JSON.stringify({ format: FORMAT, version: 1, model: MODEL, saved: new Date().toISOString(),
    note: 'Made by Shoebox. Holds names and face fingerprints, possibly of living people: leave it out when you share the pictures.',
    photos: Object.fromEntries([...photos].map((p) => [p.hash, { ...p, faces: p.faces.map(pack) }])), people, gone: [...gone] });
}

const str = (v, max = 500) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
const pictureData = (v) => (typeof v === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(v) && v.length < 200000 ? v : '');
const table = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.entries(v).filter(([k]) => k !== '__proto__') : []);
const list = (v) => (Array.isArray(v) ? v : []);
const person = (v) => (v && str(v.key) ? { key: str(v.key), name: str(v.name), life: str(v.life, 60), living: v.living !== false } : null);
function unprint(x) {
  try { const e = toPrint(x.e); return e.length === 128 && e.every(isFinite) ? e : null; } catch { return null; }
}

// Read a catalog file. It may come from someone else or be damaged: keep only what has the right
// shape. Throws if it isn't one of ours, so that it's never overwritten by mistake.
export function fromFile(text) {
  let d;
  try { d = JSON.parse(text); } catch { throw new Error('it is damaged'); }
  if (d?.format !== FORMAT) throw new Error('it was not made by Shoebox');
  if (!(d.version <= 1)) throw new Error('it was made by a newer Shoebox');
  const photos = new Map(), people = {};
  for (const [hash, p] of table(d.photos)) {
    if (!/^[0-9a-f]{64}$/.test(hash) || !p || typeof p !== 'object') continue;
    const faces = list(p.faces).filter((f) => f && str(f.id) && list(f.box).length === 4 && f.box.every((v) => num(v) != null)).map((f) => {
      const e = unprint(f);
      return { id: str(f.id, 60), box: f.box.slice(), m: e ? str(f.m, 40) : undefined, e, thumb: pictureData(f.thumb), q: num(f.q) ?? 0.5, age: num(f.age),
        gender: ['male', 'female'].includes(f.gender) ? f.gender : 'unknown', genderScore: num(f.genderScore), sex: ['male', 'female'].includes(f.sex) ? f.sex : '',
        ageText: str(f.ageText, 40), who: person(f.who),
        married: ['no', 'yes'].includes(f.married) ? f.married : '', stranger: f.stranger === true, ...(f.weak === true ? { weak: true } : {}), no: list(f.no).map((k) => str(k)).filter(Boolean) };
    });
    photos.set(hash, { hash, name: str(p.name), path: str(p.path, 2000), size: num(p.size), w: num(p.w) || 1, h: num(p.h) || 1, orient: num(p.orient) || 1,
      date: str(p.date), place: str(p.place), occasion: str(p.occasion, 20), inlaws: ['any', 'none'].includes(p.inlaws) ? p.inlaws : '', caption: str(p.caption, 5000),
      about: person(p.about) || (str(p.about?.face) ? { face: str(p.about.face, 60) } : null), naming: p.naming === true, at: num(p.at) || 0, faces,
      log: list(p.log).filter((l) => l && num(l.at) != null).map((l) => ({ at: l.at, text: str(l.text) })).slice(-LOG) });
  }
  for (const [key, v] of table(d.people)) {
    const faces = list(v?.faces).map((x) => ({ x, e: x && unprint(x) })).filter((y) => y.e && str(y.x.id)).map(({ x, e }) => ({
      id: str(x.id, 60), m: str(x.m, 40), e, thumb: pictureData(x.thumb), q: num(x.q) ?? 0.5, age: num(x.age), photo: str(x.photo), date: str(x.date), at: num(x.at) || 0,
      src: x.src === 'tree' ? 'tree' : 'you', ...(str(x.ref, 4000) ? { ref: str(x.ref, 4000), face: num(x.face), ...(list(x.box).length === 4 && x.box.every((v) => num(v) != null) ? { box: x.box.slice() } : {}) } : {}), ...(str(x.pic) ? { pic: str(x.pic), faceId: str(x.faceId, 60) } : {}) }));
    const order = num(v?.order?.at) && Array.isArray(v.order.ids) ? { at: v.order.at, ids: v.order.ids.map((x) => str(x, 60)).filter(Boolean).slice(0, 200) } : undefined;
    if (faces.length) people[key] = { name: str(v.name), life: str(v.life, 60), faces, ...(order ? { order } : {}) };
  }
  return { photos, people, gone: list(d.gone).map((k) => str(k, 60)).filter(Boolean) };
}

/**
 * Bring a catalog file into what this browser knows. The later version of each picture wins, and a
 * face from a picture counts only while that picture still says it's them, so what was undone stays
 * undone. Changes photos, catalog and gone; returns the hashes of pictures that changed here.
 */
export function mergeIn(file, photos, catalog, gone) {
  const changed = [];
  for (const id of file.gone) gone.add(id);
  for (const [hash, p] of file.photos) {
    const mine = photos.get(hash);
    if (mine && mine.at >= p.at) continue;
    photos.set(hash, p);
    changed.push(hash);
  }
  for (const [key, v] of Object.entries(file.people)) for (const print of v.faces) {
    if (gone.has(print.id) || catalog[key]?.faces.some((x) => x.id === print.id)) continue;
    add(catalog, key, catalog[key]?.name ? catalog[key] : v, print);
  }
  for (const [key, v] of Object.entries(catalog)) {
    v.faces = v.faces.filter((x) => gone.has(x.id) !== true && (x.wait || !x.pic || !photos.has(x.pic)
      || photos.get(x.pic).faces.some((f) => f.id === x.faceId && f.who?.key === key)));
    if (!v.faces.length) delete catalog[key];
    const order = file.people[key]?.order;
    if (order && order.at > (v.order?.at || 0)) v.order = order; // the later one wins
  }
  return changed;
}

// ---------- the standard tag file (XMP) ----------

const xml = (s) => String(s ?? '').replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
  .replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const TOOL = 'Shoebox';
export const isOurs = (text) => /xmp:CreatorTool="Shoebox"/.test(text);

// A box as shown on screen -> centre and size as fractions of the picture as stored in the file.
// They differ for photos the camera marked as turned (EXIF orientation).
export function storedArea([x, y, w, h], W, H, orient = 1) {
  const cx = (x + w / 2) / W, cy = (y + h / 2) / H, bw = w / W, bh = h / H;
  const turned = orient >= 5;
  const [sx, sy] = { 1: [cx, cy], 2: [1 - cx, cy], 3: [1 - cx, 1 - cy], 4: [cx, 1 - cy],
    5: [cy, cx], 6: [cy, 1 - cx], 7: [1 - cy, 1 - cx], 8: [1 - cy, cx] }[orient] || [cx, cy];
  return { x: sx, y: sy, w: turned ? bh : bw, h: turned ? bw : bh, W: turned ? H : W, H: turned ? W : H };
}

// XMP for one picture: named faces (the MWG standard), names, caption, place and date.
// Returns '' if there would be nothing in it. hideLiving leaves out people who may be alive.
export function toXmp(photo, { hideLiving = true } = {}) {
  const faces = photo.faces.filter((f) => f.who?.name && !(hideLiving && f.who.living));
  const hidden = hideLiving && (photo.naming || photo.faces.some((f) => f.who?.name && f.who.living));
  if (!faces.length && !photo.date && !photo.place) return '';
  const names = [...new Set(faces.map((f) => f.who.name))];
  // Names repeat in families, ID numbers don't.
  const ids = new Map(faces.filter((f) => f.who.key.startsWith('fs:')).map((f) => [f.who.key.slice(3), f.who.name]));
  const details = [...ids].map(([id, name]) => `<rdf:li rdf:parseType="Resource"><Iptc4xmpExt:PersonId><rdf:Bag><rdf:li>https://www.familysearch.org/tree/person/details/${xml(id)}</rdf:li></rdf:Bag></Iptc4xmpExt:PersonId><Iptc4xmpExt:PersonName><rdf:Alt><rdf:li xml:lang="x-default">${xml(name)}</rdf:li></rdf:Alt></Iptc4xmpExt:PersonName></rdf:li>`).join('');
  const n = (v) => +v.toFixed(6);
  const dims = storedArea([0, 0, 1, 1], photo.w, photo.h, photo.orient);
  const bag = (tag, items) => (items.length ? `\n   <${tag}><rdf:Bag>${items.map((i) => `<rdf:li>${xml(i)}</rdf:li>`).join('')}</rdf:Bag></${tag}>` : '');
  const d = parseDate(photo.date || '');
  const iso = d && !d.approx && d.max - d.min < 1.01 && /\b\d{4}\b/.test(photo.date) ? String(Math.floor(d.mid)) : '';
  // The caption can name anyone in the picture, so leave it out if someone was left out.
  const about = [hidden ? '' : photo.caption, photo.date && !iso ? `Date: ${photo.date}` : ''].filter(Boolean).join(' ');
  const regions = faces.map((f) => {
    const a = storedArea(f.box, photo.w, photo.h, photo.orient);
    return `
     <rdf:li><rdf:Description mwg-rs:Name="${xml(f.who.name)}" mwg-rs:Type="Face"><mwg-rs:Area stArea:x="${n(a.x)}" stArea:y="${n(a.y)}" stArea:w="${n(a.w)}" stArea:h="${n(a.h)}" stArea:unit="normalized"/></rdf:Description></rdf:li>`;
  }).join('');
  return `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/"
    xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" xmlns:Iptc4xmpCore="http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/"
    xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" xmlns:digiKam="http://www.digikam.org/ns/1.0/"
    xmlns:mwg-rs="http://www.metadataworkinggroup.com/schemas/regions/" xmlns:stDim="http://ns.adobe.com/xap/1.0/sType/Dimensions#"
    xmlns:stArea="http://ns.adobe.com/xmp/sType/Area#"
    xmp:CreatorTool="${TOOL}"${iso ? ` photoshop:DateCreated="${iso}"` : ''}${photo.place ? ` Iptc4xmpCore:Location="${xml(photo.place)}"` : ''}>${about ? `
   <dc:description><rdf:Alt><rdf:li xml:lang="x-default">${xml(about)}</rdf:li></rdf:Alt></dc:description>` : ''}${bag('dc:subject', names)}${bag('Iptc4xmpExt:PersonInImage', names)}${details ? `
   <Iptc4xmpExt:PersonInImageWDetails><rdf:Bag>${details}</rdf:Bag></Iptc4xmpExt:PersonInImageWDetails>` : ''}${bag('digiKam:TagsList', names.map((x) => `People/${x.replace(/\//g, '-')}`))}${regions ? `
   <mwg-rs:Regions rdf:parseType="Resource">
    <mwg-rs:AppliedToDimensions stDim:w="${dims.W}" stDim:h="${dims.H}" stDim:unit="pixel"/>
    <mwg-rs:RegionList><rdf:Bag>${regions}
    </rdf:Bag></mwg-rs:RegionList>
   </mwg-rs:Regions>` : ''}
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>
`;
}
