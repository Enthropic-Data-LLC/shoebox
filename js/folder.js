// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
// Remembers what was said about each picture, in this browser and, if the user opens a folder, in
// small files beside the pictures: shoebox-catalog.json (everything) and NAME.jpg.xmp (tags other
// programs can read). Picture files are only ever read. Files made by other programs are left alone.

import { detectFaces, faceThumb, loadModels } from './faces.js';
import { MODEL, confirmed, newId, readable } from './catalog.js';
import { fromFile, isOurs, lookBack, mergeIn, name as nameFaceIn, revise, ruleOut, toFile, toXmp } from './album.js';
import { readExif } from './exif.js';
import { hashOf } from './sha256.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const CATALOG = 'shoebox-catalog.json';
const PICTURE = /\.(jpe?g|png|webp|gif|bmp)$/i;
const OTHER = /\.(tiff?|heic|heif|psd|raw|cr2|nef|dng)$/i;
const DEPTH = 8;        // folders inside folders
const SHOWN = 200;      // pictures in the strip
const LIVING = 'kinlens.xmpLiving'; // on: name possibly living people in the .xmp files too

let app = null;
export const photos = new Map(); // hash -> picture record (see album.js)
export const gone = new Set();   // ids of faces the user removed, so an older file can't bring them back
// The open folder: { name, root (handle, or null when it can only be read), files, hashes, seen, blocked }
let folder = null;
let job = null;
let filesSkipped = new Set();

// ---------- small copies, to show a whole picture later ----------

export function previewOf(img, long = 560) {
  const s = Math.min(1, long / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.naturalWidth * s)); c.height = Math.max(1, Math.round(img.naturalHeight * s));
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, 0, 0, c.width, c.height);
  return { src: c.toDataURL('image/jpeg', 0.75), w: img.naturalWidth, h: img.naturalHeight };
}
export const savePreview = (id, img) => app.idb('put', previewOf(img), 'faces', `preview:${id}`).catch(() => {});
export const preview = (id) => app.idb('get', undefined, 'faces', `preview:${id}`).catch(() => null);

// ---------- records ----------

export function savePhoto(record) {
  const before = photos.get(record.hash);
  const next = revise(before, record);
  photos.set(record.hash, next);
  app.idb('put', next, 'faces', `photo:${record.hash}`).catch(() => { $('memoryNote').textContent = 'Could not save this picture\'s tags in this browser.'; });
  if (!before || next.at !== before.at) scheduleFiles(record.hash);
  return next;
}
export function nameFace(hash, faceId, who) {
  const p = photos.get(hash);
  if (p) savePhoto(nameFaceIn(p, faceId, who));
}
export function ruleOutFace(hash, faceId, key) {
  const p = photos.get(hash);
  if (p) savePhoto(ruleOut(p, faceId, key));
}
// Something about a person changed, not about one picture: save the catalog of the folder they're in.
export function savePerson(key) {
  for (const p of app.state.memory[key]?.faces || []) if (p.pic && photos.has(p.pic)) { scheduleFiles(p.pic); }
}
export function forgetPrint(id) {
  gone.add(id);
  app.idb('put', [...gone], 'faces', 'gone').catch(() => {});
}
// Look for people among the unnamed faces of every saved picture.
export function lookBackFor(keys, only = null) {
  const people = app.peopleByKey();
  if (!people.size) return 0;
  return lookBack(only || photos.values(), keys, app.state.memory, people, app.describe, app.state.hash);
}

// ---------- the folder ----------

const canWrite = () => !!window.showDirectoryPicker;

async function* walk(dir, path = '', depth = 0) {
  for await (const h of dir.values()) {
    if (h.name.startsWith('.')) continue;
    if (h.kind === 'file') yield { name: h.name, path: path + h.name, parent: dir, handle: h };
    else if (depth < DEPTH) yield* walk(h, `${path}${h.name}/`, depth + 1);
  }
}
const read = (f) => (f.file ? Promise.resolve(f.file) : f.handle.getFile());

async function openFolder(root, list) {
  if (job) job.stop = true;
  await flush();
  const all = [];
  if (root) for await (const f of walk(root)) all.push(f);
  else for (const file of list) {
    const parts = (file.webkitRelativePath || file.name).split('/');
    if (!parts.some((x) => x.startsWith('.'))) all.push({ name: file.name, path: parts.slice(1).join('/') || file.name, file });
  }
  const files = all.filter((f) => PICTURE.test(f.name)).sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
  folder = { name: root?.name || list[0]?.webkitRelativePath?.split('/')[0] || 'pictures', root, files, hashes: new Set(), seen: 0, blocked: '',
    other: all.filter((f) => OTHER.test(f.name)).length };
  filesSkipped = new Set();
  say('');
  const file = all.find((f) => f.path === CATALOG);
  if (file) await takeIn(await read(file));
  // Known pictures are recognised by name and size at once, and by contents when they're opened.
  const known = new Map([...photos.values()].map((p) => [`${p.name}|${p.size}`, p.hash]));
  for (const f of files) {
    const size = (await read(f)).size;
    f.hash = known.get(`${f.name}|${size}`) || null;
    if (f.hash) folder.hashes.add(f.hash);
  }
  if (root) app.idb('put', root, 'faces', 'folder').catch(() => {});
  app.changed();
  render();
}

// Bring in the catalog kept in the folder. One that can't be read is never overwritten.
async function takeIn(file) {
  folder.seen = file.lastModified;
  try {
    const d = fromFile(await file.text());
    const changed = mergeIn(d, photos, app.state.memory, gone);
    for (const h of d.photos.keys()) folder.hashes.add(h);
    for (const h of changed) app.idb('put', photos.get(h), 'faces', `photo:${h}`).catch(() => {});
    app.idb('put', [...gone], 'faces', 'gone').catch(() => {});
    app.saveMemory();
    app.reopened(changed);
  } catch (e) {
    folder.blocked = `${CATALOG} in this folder can't be used: ${e.message}. It has been left as it is, so nothing new is saved in the folder. Move it elsewhere to start afresh.`;
  }
}

// ---------- writing beside the pictures ----------

let dirty = new Set(), timer = null, writing = Promise.resolve();
function scheduleFiles(hash) {
  if (hash) dirty.add(hash);
  if (!folder?.root || folder.blocked) return;
  clearTimeout(timer);
  timer = setTimeout(flush, 1200);
}
export const flush = () => { clearTimeout(timer); return (writing = writing.then(writeFiles).catch((e) => { console.warn(e); say(`Could not save in the folder: ${e.message}`); })); };

async function put(dir, name, text) {
  const h = await dir.getFileHandle(name, { create: true });
  const w = await h.createWritable(); // written to one side, then swapped in when complete
  await w.write(text);
  await w.close();
  return h;
}
const existing = async (dir, name) => { try { return await (await dir.getFileHandle(name)).getFile(); } catch (e) { if (e.name === 'NotFoundError') return null; throw e; } };

async function writeFiles() {
  if (!folder?.root || folder.blocked || !dirty.size) return;
  const f = folder, todo = [...dirty];
  const mine = todo.filter((h) => f.files.some((x) => x.hash === h));
  dirty = new Set();
  if (!mine.length) return;
  for (const h of mine) f.hashes.add(h);
  try {
    // Another window or computer may have saved since: take that in first.
    const now = await existing(f.root, CATALOG);
    if (now && now.lastModified !== f.seen) await takeIn(now);
    if (f.blocked) { render(); return; }
    const text = toFile([...f.hashes].map((h) => photos.get(h)).filter(Boolean), app.state.memory, gone);
    f.seen = (await (await put(f.root, CATALOG, text)).getFile()).lastModified;
    for (const x of f.files.filter((y) => mine.includes(y.hash))) await writeTags(x);
  } catch (e) { for (const h of mine) dirty.add(h); throw e; }
  say(filesSkipped.size ? `Saved. ${plural(filesSkipped.size, 'picture')} already had an .xmp file from another program, so it was left alone.` : 'Saved in the folder.');
  render();
}

async function writeTags(f) {
  const name = `${f.name}.xmp`;
  const old = await existing(f.parent, name);
  const was = old && await old.text();
  if (was && !isOurs(was)) { filesSkipped.add(f.path); return; }
  const text = toXmp(photos.get(f.hash), { hideLiving: !$('xmpLiving').checked });
  if (text && text !== was) await put(f.parent, name, text);
  else if (!text && old) await f.parent.removeEntry(name); // ours, and there's nothing left to say
}

// ---------- reading every picture ----------

async function readPicture(f) {
  const file = await read(f);
  const hash = await hashOf(file);
  f.hash = hash;
  folder?.hashes.add(hash);
  if (photos.has(hash)) return photos.get(hash);
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const [found, exif] = [await detectFaces(img), await readExif(file).catch(() => ({}))];
    if (photos.has(hash)) return photos.get(hash); // opened by the user meanwhile
    savePreview(hash, img);
    return { hash, name: f.name, path: f.path, size: file.size, w: img.naturalWidth, h: img.naturalHeight, orient: exif.orient || 1,
      date: '', place: '', occasion: '', caption: '', at: 0, log: [],
      faces: found.map((x) => app.faceRecord({ ...x, id: newId(), thumb: faceThumb(img, x.box), weak: !readable(x) })) };
  } finally { URL.revokeObjectURL(url); }
}

async function readAll() {
  if (job || !folder) return;
  const me = job = { stop: false }, f = folder;
  const list = f.files.filter((x) => !x.hash || !photos.has(x.hash));
  let n = 0, found = 0, bad = 0;
  const began = Date.now();
  render();
  try {
    say('Loading face models…');
    await loadModels();
    for (const x of list) {
      if (me.stop || folder !== f) break;
      const mins = n >= 4 ? Math.ceil(((Date.now() - began) / n) * (list.length - n) / 60000) : 0;
      say(`Reading picture ${n + 1} of ${list.length.toLocaleString()}${mins ? `, about ${plural(mins, 'minute')} left` : ''}. ${plural(found, 'match', 'matches')} to check so far.`);
      try {
        const rec = await readPicture(x);
        if (me.gone) return;
        if (!photos.has(rec.hash)) { savePhoto(rec); found += lookBackFor(knownKeys(), [photos.get(rec.hash)]); }
      } catch (e) { bad++; x.bad = true; console.warn('not read', x.name, e.message); }
      n++;
      if (n % 10 === 0) { app.changed(); render(); }
    }
  } finally {
    job = null;
    if (!me.gone) {
      say(`Read ${plural(n - bad, 'picture')}. ${found ? `${plural(found, 'match', 'matches')} to check: see Known faces.` : ''}${bad ? ` ${plural(bad, 'file')} couldn't be opened as a picture.` : ''}`);
      app.changed();
    }
    render();
  }
}
const knownKeys = () => Object.entries(app.state.memory).filter(([, v]) => confirmed(v).length).map(([k]) => k);

// ---------- showing it ----------

function say(text) { $('folderMsg').textContent = text; }

export function render() {
  if (!app) return;
  $('folderClosed').hidden = !!folder;
  $('folderOpen').hidden = !folder;
  if (!folder) return;
  const recs = folder.files.map((f) => f.hash && photos.get(f.hash));
  const unread = recs.filter((r) => !r).length;
  const faces = recs.flatMap((r) => (r ? r.faces.filter((x) => !x.weak || x.who) : []));
  const named = faces.filter((x) => x.who || x.stranger).length;
  $('folderName').textContent = folder.name;
  $('folderText').textContent = [`${plural(folder.files.length, 'picture')}${unread ? `, ${unread.toLocaleString()} not read yet` : ''}.`,
    faces.length ? `${named.toLocaleString()} of ${plural(faces.length, 'face')} named.` : '',
    folder.other ? `${plural(folder.other, 'TIFF, HEIC or raw file')} can't be opened by a browser.` : '',
    folder.blocked || (folder.root ? 'Tags are saved beside the pictures; the pictures themselves are never changed.'
      : 'This browser can\'t save into a folder. Use "Save the catalog" and keep the file in the folder: it\'s read when you open the folder again.')].filter(Boolean).join(' ');
  $('folderRead').hidden = !unread || !!job;
  $('folderRead').textContent = `Find the faces in ${unread === folder.files.length ? 'all of them' : `the other ${unread.toLocaleString()}`}`;
  $('folderStop').hidden = !job;
  $('folderSave').hidden = !!folder.root;
  $('xmpLiving').closest('label').hidden = !folder.root;
  const strip = $('folderStrip');
  strip.innerHTML = folder.files.slice(0, SHOWN).map((f, i) => {
    const r = recs[i];
    const people = r ? r.faces.filter((x) => !x.weak || x.who) : [];
    const left = people.filter((x) => !x.who && !x.stranger).length;
    const badge = f.bad ? 'can\'t open' : !r ? '' : !people.length ? 'no faces' : left ? `${left} to name` : 'all named';
    const names = people.map((x) => x.who?.name).filter(Boolean).join(', ');
    return `<button type="button" class="pic${f.hash && f.hash === app.state.hash ? ' sel' : ''}" data-n="${i}" data-h="${esc(f.hash || '')}" title="${esc(f.path + (names ? `\n${names}` : ''))}">
      <span class="pimg"></span><span class="pname">${esc(f.name)}</span><span class="pbadge${badge === 'all named' ? ' ok' : ''}">${badge}</span></button>`;
  }).join('') + (folder.files.length > SHOWN ? `<span class="note">…and ${plural(folder.files.length - SHOWN, 'more picture')}. Open them with "Choose or drop a photo".</span>` : '');
  for (const b of strip.querySelectorAll('.pic[data-h]:not([data-h=""])')) {
    preview(b.dataset.h).then((p) => { if (p?.src) { const im = new Image(); im.alt = ''; im.src = p.src; b.querySelector('.pimg').replaceChildren(im); } });
  }
}

// The app opened a picture: if it's one from the folder, note which.
export function opened(file, hash) {
  const f = folder?.files.find((x) => x.file === file || x.open === file || x.hash === hash);
  if (f) { f.hash = hash; folder.hashes.add(hash); }
  return f?.path || '';
}

export function forgetAlbum() {
  if (job) { job.stop = true; job.gone = true; }
  clearTimeout(timer);
  photos.clear(); gone.clear(); dirty.clear();
  folder = null;
  if (app) { say(''); $('folderAgain').hidden = true; render(); }
}

function download() {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([toFile([...folder.hashes].map((h) => photos.get(h)).filter(Boolean), app.state.memory, gone)], { type: 'application/json' }));
  a.download = CATALOG;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  say(`Keep ${CATALOG} at the top of the "${folder.name}" folder, replacing the older one.`);
}

export async function initAlbum(hooks) {
  app = hooks;
  const saved = await app.idb('all', undefined, 'faces', 'photo:').catch(() => []);
  for (const p of saved || []) photos.set(p.hash, p);
  for (const id of await app.idb('get', undefined, 'faces', 'gone').catch(() => null) || []) gone.add(id);
  const last = canWrite() ? await app.idb('get', undefined, 'faces', 'folder').catch(() => null) : null;
  if (last) { $('folderAgain').hidden = false; $('folderAgain').textContent = `Reopen "${last.name}"`; }
  const open = async (get) => {
    try { const root = await get(); if (root) { say('Opening…'); $('folderOpen').hidden = false; await openFolder(root); } } catch (e) {
      if (e.name === 'AbortError') return;
      console.warn(e); alert(`Could not open that folder: ${e.message}`);
      render();
    }
  };
  $('folderAgain').addEventListener('click', () => open(async () => ((await last.requestPermission({ mode: 'readwrite' })) === 'granted' ? last : null)));
  for (const id of ['folderPick', 'folderOther']) $(id).addEventListener('click', () => {
    if (canWrite()) open(() => window.showDirectoryPicker({ id: 'shoebox', mode: 'readwrite' })); else $('folderInput').click();
  });
  $('folderInput').addEventListener('change', (e) => { const list = [...e.target.files]; e.target.value = ''; if (list.length) openFolder(null, list); });
  $('folderRead').addEventListener('click', readAll);
  $('folderStop').addEventListener('click', () => { if (job) { job.stop = true; say('Stopping…'); } });
  $('folderSave').addEventListener('click', download);
  $('folderStrip').addEventListener('click', async (e) => {
    const b = e.target.closest('.pic');
    if (!b) return;
    const f = folder.files[+b.dataset.n];
    f.open = await read(f);
    app.loadPhoto(f.open);
  });
  $('xmpLiving').checked = localStorage.getItem(LIVING) === 'on';
  $('xmpLiving').addEventListener('change', (e) => {
    localStorage.setItem(LIVING, e.target.checked ? 'on' : 'off');
    for (const f of folder?.files || []) if (f.hash && photos.has(f.hash)) scheduleFiles(f.hash);
  });
  window.addEventListener('pagehide', () => { flush(); });
  render();
}
