// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
// Learning faces from the pictures a tree links to (websites) or names (files on this computer).
// Everything learned waits for the user's yes; nothing is contacted until they press the button.

import { nameFace, ruleOutFace, savePreview, forgetPrint } from './folder.js';
import { idOfKey } from './gedcom.js';
import { detectFaces, faceThumb, loadModels, canFingerprint } from './faces.js';
import { add, accept, assign, confirmed, doubt, drop, linkedPictures, matchFiles, nearestFirst, readable, waiting } from './catalog.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PAGE = 24;        // suggestions shown at once
const BATCH = 200;      // pictures loaded from the web per press
const PAUSE = 300;      // ms between requests, to be polite to the websites
const SAVE_EVERY = 15000;
const GIVE_UP = 8;      // failures in a row before stopping

let app = null;
// done: picture ref -> 'read' | 'none' (no clear face) | 'bad' (not a picture).
// no:    "key|ref" the user said no to.
// pool:  pictures whose faces aren't all placed: [{ ref, title, tagged: [key], faces }]. When a tagged
//        person is confirmed anywhere, these are looked at again without fetching them again.
let mem = { done: {}, no: {}, pool: [] };
let running = null; // { stop } while pictures are being read
let cache = { tree: null, pics: [] };

const save = () => app.idb('put', mem, 'faces', 'learning').catch(() => {});
const pictures = () => {
  const tree = app.state.tree;
  if (cache.tree !== tree) cache = { tree, pics: tree ? linkedPictures(tree.people) : [] };
  return cache.pics;
};
const todo = () => pictures().filter((p) => !mem.done[p.ref]);
// Who to start from: the person chosen, else someone already confirmed, else the tree's first person.
const startId = () => {
  const { tree, anchors } = app.state;
  return app.pickedPerson($('learnFrom').value)?.id || [...anchors.values()][0] || tree.people.keys().next().value;
};
const nearest = (list) => nearestFirst(list, app.state.tree.people, startId());
const byKey = () => new Map([...(app.state.tree?.people.values() || [])].map((p) => [p.key, p]));
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

// Offer the faces of one picture to the people attached to it. Returns how many were suggested.
function suggest(pic, people) {
  const cat = app.state.memory;
  let n = 0;
  const open = pic.tagged.filter((t) => !mem.no[`${t.key}|${pic.ref}`] && people.has(t.key)
    && !cat[t.key]?.faces.some((p) => p.ref === pic.ref));
  const placed = new Set(Object.values(cat).flatMap((v) => v.faces).filter((p) => p.ref === pic.ref).map((p) => p.face));
  const free = pic.faces.filter((f, i) => !placed.has(i));
  // With every other face placed, one face and one person left isn't proof (people in a picture
  // often aren't all attached), so the "only one" rule needs the picture to have had just one face.
  const lone = pic.faces.length === 1 && pic.tagged.length === 1;
  for (const g of assign(free, open, cat)) {
    if (g.why === 'only' && !lone) continue;
    const f = free[g.face], person = people.get(g.key);
    const { added } = add(cat, g.key, app.describe(person), { e: f.e, age: f.age, q: f.q, thumb: f.thumb,
      photo: pic.title || '', src: 'tree', ref: pic.ref, face: pic.faces.indexOf(f), box: f.box, wait: true, why: g.why,
      flag: doubt(f, person, cat[g.key]) });
    if (added) n++;
  }
  return n;
}

// Someone's face was just confirmed: look again at the unplaced pictures they're attached to.
export function recheck(keys) {
  if (!app?.state.tree) return 0;
  const people = byKey();
  let n = 0;
  for (const pic of mem.pool) if (pic.tagged.some((t) => keys.includes(t.key))) n += suggest(pic, people);
  return n;
}

// ---------- for the compare view ----------

const open = (pic, key) => pic.tagged.some((t) => t.key === key) && !mem.no[`${key}|${pic.ref}`]
  && !app.state.memory[key]?.faces.some((p) => p.ref === pic.ref);
// Pictures already read that someone is attached to, where it isn't settled which face is theirs.
export const taggedPictures = (key) => mem.pool.filter((pic) => open(pic, key));
// Linked pictures of someone that haven't been loaded yet.
export const unreadFor = (person) => pictures().filter((p) => p.url && !mem.done[p.ref] && p.tagged.some((t) => t.id === person.id));
export const FEW = 20; // loaded at a time from the compare view: about a minute
export const isReading = () => !!running;
export const fetchFor = (person) => run(unreadFor(person).slice(0, FEW), fromWeb);

// The user pointed at someone in a picture they're attached to.
export function place(ref, i, key) {
  const pic = mem.pool.find((p) => p.ref === ref);
  const person = byKey().get(key);
  const f = pic?.faces[i];
  if (!f || !person) return;
  for (const [k, v] of Object.entries(app.state.memory)) for (const p of v.faces.filter((x) => x.wait && x.ref === ref && (x.face === i || k === key))) drop(app.state.memory, k, p.id);
  add(app.state.memory, key, app.describe(person), { e: f.e, age: f.age, q: f.q, thumb: f.thumb, photo: pic.title || '', src: 'tree', ref, face: i, box: f.box });
  app.spread([key]);
  save();
  app.changed();
}

async function readPicture(pic, blob, job) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    try { await img.decode(); } catch { mem.done[pic.ref] = 'bad'; return 0; }
    const found = (await detectFaces(img)).filter(readable);
    if (job.gone) return 0; // "Forget everything" was pressed meanwhile
    if (!found.length) { mem.done[pic.ref] = 'none'; return 0; }
    const entry = { ref: pic.ref, title: pic.title, tagged: pic.tagged.map(({ key, crop }) => ({ key, crop })),
      faces: found.map((f) => ({ ...app.asPrint(f), box: f.box, gender: f.gender, genderScore: f.genderScore, thumb: faceThumb(img, f.box) })) };
    mem.done[pic.ref] = 'read';
    savePreview(pic.ref, img);
    const n = suggest(entry, byKey());
    // Keep it for later unless everyone attached is accounted for.
    if (n < entry.tagged.length) mem.pool.push(entry);
    return n;
  } finally { URL.revokeObjectURL(url); }
}

async function fromWeb(pic) {
  const r = await fetch('api/portrait', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: pic.url }) });
  if (r.ok) return r.blob();
  const err = new Error((await r.json().catch(() => ({}))).error || `error ${r.status}`);
  err.busy = r.status === 503;
  throw err;
}

const say = (text) => { $('learnMsg').textContent = $('cmpMsg').textContent = text; };

async function run(list, get) {
  if (running) { say('Pictures are already being read. Stop that first, in Known faces.'); return; }
  const job = running = { stop: false };
  let read = 0, found = 0, failed = 0, inRow = 0, last = Date.now(), why = '';
  let began = 0;
  const tree = app.state.tree;
  renderLearning();
  try {
    say('Loading face models…');
    await loadModels();
    if (!canFingerprint()) { why = 'The fingerprint model is missing. Run "node tools/get-models.mjs", then reload.'; list = []; }
    for (const pic of list) {
      if (job.stop || app.state.tree !== tree) break;
      const n = read + failed;
      began ||= Date.now();
      const mins = n >= 5 ? Math.ceil(((Date.now() - began) / n) * (list.length - n) / 60000) : 0;
      say(`Picture ${n + 1} of ${list.length.toLocaleString()}${mins ? `, about ${plural(mins, 'minute')} left` : ''}. ${plural(found, 'face')} to check so far. You can keep using Shoebox meanwhile.`);
      try {
        const blob = await get(pic);
        if (job.stop) break;
        found += await readPicture(pic, blob, job);
        read++; inRow = 0;
      } catch (e) {
        failed++; inRow++;
        console.warn('picture not read', e.message);
        if (e.busy || inRow >= GIVE_UP) { why = `Stopped: ${e.message.toLowerCase()}. Try again later; it carries on from here.`; break; }
      }
      if (job.gone) return;
      if (Date.now() - last > SAVE_EVERY) { last = Date.now(); save(); app.changed(); }
      if (pic.url) await new Promise((r) => setTimeout(r, PAUSE));
    }
  } finally {
    running = null;
    if (!job.gone) {
      save();
      say([why, `Read ${plural(read, 'picture')}: ${plural(found, 'face')} to check.`,
        failed ? `${plural(failed, 'picture')} couldn't be loaded; they'll be tried again next time.` : ''].filter(Boolean).join(' '));
      app.changed();
    }
    renderLearning();
  }
}

export function renderLearning() {
  if (!app) return;
  const all = pictures(), left = todo();
  const web = left.filter((p) => p.url), files = left.filter((p) => !p.url);
  const hosts = [...new Set(web.map((p) => { try { return new URL(p.url).hostname; } catch { return ''; } }))].filter(Boolean);
  $('learnText').textContent = !app.state.tree ? 'Load a family tree first.'
    : !all.length ? 'This tree has no pictures attached to people. Faces you confirm in photos are still learned. (A FamilySearch download includes picture links only if you tick "Photo links".)'
      : [`${plural(all.length, 'picture')} attached to people who could have been photographed; ${plural(all.length - left.length, 'already read', 'already read')}.`,
        web.length ? `${web.length.toLocaleString()} are on ${hosts.slice(0, 3).join(', ')}${hosts.length > 3 ? ` and ${plural(hosts.length - 3, 'other website')}` : ''}: loading them tells those sites your internet address and which pictures you asked for.` : '',
        files.length ? `${files.length.toLocaleString()} are files on a computer: choose the folder that holds them. They aren't sent anywhere.` : ''].filter(Boolean).join(' ');
  $('learnWeb').hidden = !web.length || !!running;
  $('learnWeb').textContent = web.length > BATCH ? `Load the nearest ${BATCH} from the web` : `Load ${plural(web.length, 'picture')} from the web`;
  $('learnFromRow').hidden = !left.length || !!running;
  if (left.length) $('learnFrom').placeholder = `${app.state.tree.people.get(startId()).name} (type a name to change)`;
  $('learnFolderLabel').hidden = !files.length || !!running;
  $('learnStop').hidden = !running;

  const queue = waiting(app.state.memory);
  $('checkBox').hidden = !queue.length;
  if (!queue.length) { $('checkList').innerHTML = ''; return; }
  const shown = queue.slice(0, PAGE);
  const sure = shown.filter((x) => !x.print.flag).length;
  $('checkTitle').textContent = `${plural(queue.length, 'face')} to check`;
  $('checkAll').hidden = !sure;
  $('checkAll').textContent = shown.length === queue.length && sure === shown.length ? 'Yes to all' : `Yes to the ${sure} shown${sure < shown.length ? ' without a warning' : ''}`;
  const why = { marked: 'marked in your tree', only: 'only face in their picture', alike: 'looks like their saved faces' };
  $('checkList').innerHTML = shown.map(({ key, name, life, print }) => `<li>
      <button type="button" class="ctile" data-check="see" data-k="${esc(key)}" title="Compare with their other pictures"><img src="${esc(print.thumb)}" alt=""></button>
      <div class="who"><strong>${esc(name)}</strong> <span class="note">${esc([life, idOfKey(key)].filter(Boolean).join(' · '))}</span>
        <div class="note" title="${esc(print.photo)}">${esc(print.photo ? `“${print.photo.slice(0, 70)}” · ` : '')}${esc(why[print.why] || '')}</div>
        ${print.flag ? `<div class="flag">Check: ${esc(print.flag)}</div>` : ''}</div>
      <span class="acts"><button type="button" data-check="yes" data-k="${esc(key)}" data-id="${esc(print.id)}" title="Yes, this is them">✓</button>
      <button type="button" data-check="no" data-k="${esc(key)}" data-id="${esc(print.id)}" title="Not them">✕</button></span></li>`).join('');
}

function yes(items) {
  for (const { key, id } of items) {
    const p = accept(app.state.memory, key, id);
    if (p?.pic) { nameFace(p.pic, p.faceId, app.whoIs(key)); app.reopened([p.pic]); }
  }
  app.spread([...new Set(items.map((x) => x.key))]);
  save();
  app.changed();
}

// The user removed a person: let their pictures be offered again if they ask for that.
export function refsForgotten(key) {
  for (const p of pictures()) if (p.tagged.some((t) => t.key === key)) delete mem.done[p.ref];
  mem.pool = mem.pool.filter((p) => !p.tagged.some((t) => t.key === key));
  save();
}

export function forgetLearning() {
  if (running) { running.stop = true; running.gone = true; }
  mem = { done: {}, no: {}, pool: [] };
  app?.idb('delete', undefined, 'faces', 'learning').catch(() => {});
  if (app) { $('learnMsg').textContent = ''; renderLearning(); }
}

export async function initLearning(hooks) {
  app = hooks;
  mem = { ...mem, ...(await app.idb('get', undefined, 'faces', 'learning').catch(() => null)) };
  $('learnWeb').addEventListener('click', () => run(nearest(todo().filter((p) => p.url)).slice(0, BATCH), fromWeb));
  $('learnStop').addEventListener('click', () => { if (running) { running.stop = true; $('learnMsg').textContent = 'Stopping…'; } });
  $('learnFolder').addEventListener('change', (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    const pics = todo().filter((p) => !p.url);
    const found = matchFiles(pics, files);
    if (!found.size) { $('learnMsg').textContent = `None of the ${plural(pics.length, 'picture')} your tree names are in that folder.`; return; }
    run(nearest(pics.filter((p) => found.has(p.ref))), async (p) => found.get(p.ref));
  });
  $('checkAll').addEventListener('click', () => yes(waiting(app.state.memory).slice(0, PAGE).filter((x) => !x.print.flag).map((x) => ({ key: x.key, id: x.print.id }))));
  $('checkList').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-check]');
    if (!b) return;
    const { k: key, id } = b.dataset;
    if (b.dataset.check === 'see') { const person = byKey().get(key); if (person) app.compare(person.id); return; }
    if (b.dataset.check === 'yes') { yes([{ key, id }]); return; }
    const p = app.state.memory[key]?.faces.find((x) => x.id === id);
    if (p?.pic) { ruleOutFace(p.pic, p.faceId, key); app.reopened([p.pic]); } else if (p) mem.no[`${key}|${p.ref}`] = 1;
    if (p) forgetPrint(p.id);
    drop(app.state.memory, key, id);
    save();
    app.changed();
  });
}
