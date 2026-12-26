// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
import { initFamilySearch, fetchFamily, fsAvailable, circleOut, forgetFamilySearch } from './familysearch.js';
import { setupPicker } from './picker.js';
import { parseGedcom, lifespanText, bornText, findById, idOfKey, idText } from './gedcom.js';
import { matchFaces, explain, ageRange, parseAgeRange, fmtRange } from './match.js';
import { detectFaces, analyzeBox, faceThumb, loadModels, canFingerprint } from './faces.js';
import * as catalog from './catalog.js';
import { initLearning, recheck, forgetLearning, renderLearning, refsForgotten } from './learn.js';
import { MODEL, newId, readable } from './catalog.js';
import { forgetAlbum, forgetPrint, initAlbum, lookBackFor, opened, photos, render as renderFolder, savePhoto, savePreview } from './folder.js';
import { ageLine } from './ageorder.js';
import { hashOf } from './sha256.js';
import { initCompare, openCompare, namedIn, pictureCount, renderCompare } from './compare.js';
import { readExif } from './exif.js';
import { hasDate, ownEvents, yearOf } from './occasion.js';
import { photoFacts, captionParts } from './facts.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PORTRAITS = 'kinlens.portraits'; // on|off: load portraits the tree links to? Off unless chosen
const KEY = { ged: 'kinlens.gedcom', gedName: 'kinlens.gedname', faces: 'kinlens.faces' };

const state = {
  tree: null, gedName: '',
  img: $('photo'), photoName: '', exif: {},
  hash: '', path: '', size: 0, ready: false, // the open picture; ready once its faces are read
  faces: [],                // detected or drawn faces
  anchors: new Map(),       // faceIndex -> personId (confirmed)
  excluded: new Map(),      // faceIndex -> Set(personId) ("not them")
  strangers: new Set(),     // faceIndex marked "not in the tree"
  about: null,              // whose occasion it is: { face: id } | { key, name, life, living }
  selected: null,
  result: null,
  memory: {},              // personKey -> {name, life, faces} (known faces; loaded at start)
  drawing: false,
};

// ---------- tree ----------

function loadTree(text, name, remember = $('rememberTree').checked) {
  const tree = parseGedcom(text);
  if (!tree.people.size) throw new Error('No people found in that file. Is it a GEDCOM (.ged) file?');
  // Saved faces used to be filed under GEDCOM ids (@I3@), which change with every download:
  // refile them under stable keys using the tree they were made with.
  migrateMemory(state.tree || tree);
  // Identifications on the current photo point at ids in the old tree; carry them over by key.
  if (state.tree) {
    const byKey = new Map([...tree.people.values()].map((p) => [p.key, p.id]));
    const carry = (pid) => byKey.get(state.tree.people.get(pid)?.key);
    for (const [fi, pid] of state.anchors) {
      const nid = carry(pid);
      if (nid) state.anchors.set(fi, nid); else state.anchors.delete(fi);
    }
    for (const [fi, set] of state.excluded) state.excluded.set(fi, new Set([...set].map(carry).filter(Boolean)));
  }
  state.tree = tree; state.gedName = name; state.gedText = text;
  if (remember) {
    // IndexedDB, not localStorage: exported trees easily pass localStorage's ~5 MB limit.
    idb('put', { text, name }).catch(() => {
      idb('delete'); // never leave an older tree behind to reappear next visit
      $('memoryNote').textContent = 'Could not remember the tree in this browser; you will need to load it again next time.';
    });
  }
  const years = [...tree.people.values()].filter((p) => p.birth).map((p) => p.birth.mid);
  $('treeStatus').textContent = `${name}: ${tree.people.size} people` +
    (years.length ? `, born ${Math.floor(Math.min(...years))}–${Math.floor(Math.max(...years))}` : '');
  $('gedLabel').textContent = `${name} — ${tree.people.size} people, ${tree.families.size} families (click or drop to change)`;
  $('gedDrop').classList.add('done');
  $('placeList').innerHTML = tree.places.slice(0, 500).map((p) => `<option value="${esc(p.name)}">`).join('');
  for (const [fi, pid] of state.anchors) if (!tree.people.has(pid)) state.anchors.delete(fi);
  resolveSaved();
  saveMemory();
  update();
  return tree.people.size;
}

// Sorting thousands of names takes a moment, so once per tree.
let byName = {};
function peopleByName() {
  if (byName.tree !== state.tree) byName = { tree: state.tree, list: [...state.tree.people.values()].sort((a, b) => a.name.localeCompare(b.name)) };
  return byName.list;
}
const pickValue = (p) => `${p.name} (${bornText(p)}) ${idText(p)}`;
function pickedPerson(value) {
  if (!value.trim() || !state.tree) return null;
  const exact = [...state.tree.people.values()].filter((p) => p.name.toLowerCase() === value.trim().toLowerCase());
  return exact.length === 1 ? exact[0] : exact.length ? null : findById(state.tree.people, value);
}
setupPicker({
  people: () => state.tree ? peopleByName() : [], value: pickValue, find: pickedPerson, idText,
  detail: (p) => `${bornText(p)} · ${idText(p)}`,
});

// ---------- known faces ----------
// state.memory is the catalog: what it holds and how faces are compared is in catalog.js.
// Kept in IndexedDB (localStorage fills up after a few dozen people); keyed by a person key that
// survives re-downloads of the tree, with the name kept too so the list reads without a tree.

async function loadMemory() {
  let m = await idb('get', undefined, 'faces').catch(() => null);
  if (!m) { try { m = JSON.parse(localStorage.getItem(KEY.faces) || 'null'); } catch { m = null; } }
  state.memory = catalog.normalize(m);
}
function saveMemory() {
  idb('put', state.memory, 'faces').then(() => localStorage.removeItem(KEY.faces)).catch(() => {
    $('memoryNote').textContent = 'Could not save known faces in this browser.';
  });
  const n = Object.values(state.memory).filter((v) => v.faces.some((p) => !p.wait)).length;
  const w = catalog.waiting(state.memory).length;
  const parts = [n && `${n} ${n === 1 ? 'person' : 'people'}`, w && `${w} to check`].filter(Boolean);
  $('knownBtn').textContent = `Known faces${parts.length ? ` (${parts.join(', ')})` : ''}`;
}
const personKey = (pid) => state.tree?.people.get(pid)?.key || pid;
let keyIndex = { tree: null, map: new Map() };
const peopleByKey = () => {
  if (keyIndex.tree !== state.tree) keyIndex = { tree: state.tree, map: new Map([...(state.tree?.people.values() || [])].map((p) => [p.key, p])) };
  return keyIndex.map;
};
const keyToId = (key) => peopleByKey().get(key)?.id || null;

function migrateMemory(tree) {
  let changed = false;
  for (const k of Object.keys(state.memory)) {
    // Fill in names for entries saved before names were kept.
    if (!state.memory[k].name && tree) {
      const p = [...tree.people.values()].find((x) => x.key === k || x.id === k);
      if (p) { state.memory[k].name = p.name; state.memory[k].life = lifespanText(p); changed = true; }
    }
    if (!/^@.+@$/.test(k)) continue;
    const p = tree?.people.get(k);
    if (p) {
      const to = state.memory[p.key] || (state.memory[p.key] = { name: p.name, life: lifespanText(p), faces: [] });
      to.faces.push(...state.memory[k].faces);
    }
    delete state.memory[k]; // without its tree an old id can't be trusted: drop it
    changed = true;
  }
  if (changed) saveMemory();
}

const asPrint = (f) => ({ e: f.embedding, age: f.age, q: f.quality });
const describe = (p) => ({ name: p.name, life: lifespanText(p) });

function remember(face, pid) {
  if (!$('rememberFaces').checked || !face.embedding) return;
  const key = personKey(pid);
  dropWaiting((p) => p.pic === state.hash && p.faceId === face.id);
  const { print, added } = catalog.add(state.memory, key, describe(state.tree.people.get(pid)), {
    ...asPrint(face), thumb: face.thumb, photo: state.photoName, date: givenDate(), src: 'you', pic: state.hash, faceId: face.id });
  face.rememberedAs = key;
  face.printId = added ? print.id : null; // null: it was known already, so Undo leaves it
  face.unlocked = spread([key]);
  saveMemory();
}
// Knowing someone better may settle who is who in pictures already read: those attached to them in
// the tree, and your own. Whatever is found waits for a yes.
const spread = (keys) => recheck(keys) + lookBackFor(keys);
function dropWaiting(test) {
  for (const [k, v] of Object.entries(state.memory)) for (const p of v.faces.filter((x) => x.wait && test(x, k))) catalog.drop(state.memory, k, p.id);
}
function dropFace(key, id) {
  catalog.drop(state.memory, key, id);
  forgetPrint(id);
  for (const f of state.faces) if (f.rememberedAs === key && f.printId === id) { delete f.rememberedAs; delete f.printId; }
  saveMemory();
}
function forget(face) {
  if (face.rememberedAs && face.printId) dropFace(face.rememberedAs, face.printId);
  delete face.rememberedAs; delete face.printId;
}
function likeness(fi, pid) {
  const f = state.faces[fi];
  return f?.embedding ? catalog.likeness(asPrint(f), state.memory[personKey(pid)]) : null;
}

// Fingerprints from an older version can't be compared with new ones: read them again from the
// saved pictures of the faces. One that can't be read stays in the list but isn't used.
async function refreshPrints() {
  const old = Object.values(state.memory).flatMap((v) => v.faces).filter((p) => p.m !== catalog.MODEL && p.thumb && !p.unreadable);
  if (!old.length) return;
  await loadModels();
  if (!canFingerprint()) return;
  for (const p of old) {
    try {
      const img = new Image();
      img.src = p.thumb;
      await img.decode();
      const [f] = (await detectFaces(img)).filter((x) => x.embedding).sort((a, b) => b.box[2] * b.box[3] - a.box[2] * a.box[3]);
      if (!f) { p.unreadable = true; continue; }
      Object.assign(p, { e: f.embedding, m: catalog.MODEL, age: f.age, q: Math.min(f.quality, 0.6) });
    } catch (e) { p.unreadable = true; console.warn('could not re-read a saved face', e); }
  }
  saveMemory();
  if (state.faces.length) update();
}

function renderKnown() {
  const q = $('knownFilter').value.trim().toLowerCase();
  renderLearning();
  const all = Object.entries(state.memory)
    .map(([k, v]) => [k, { ...v, faces: v.faces.filter((p) => !p.wait) }])
    .filter(([, v]) => v.faces.length)
    .filter(([k, v]) => !q || `${v.name || ''} ${idOfKey(k)}`.toLowerCase().includes(q))
    .sort((a, b) => (a[1].name || '~').localeCompare(b[1].name || '~'));
  const entries = all.slice(0, 100);
  $('knownList').innerHTML = entries.length ? entries.map(([key, v]) => {
    const inTree = keyToId(key);
    const faces = v.faces.map((x) => {
      const tip = [x.photo, x.date, x.src === 'tree' ? 'from your tree' : '', catalog.usable(x) ? '' : 'can\'t be compared: confirm them again in a photo', x.at ? `saved ${new Date(x.at).toLocaleDateString()}` : ''].filter(Boolean).join(' · ');
      return `<span class="kface" title="${esc(tip)}">${x.thumb ? `<img src="${esc(x.thumb)}" alt="">` : '<span class="nothumb">no picture</span>'}
        <button data-kact="face" data-k="${esc(key)}" data-id="${esc(x.id)}" title="Forget this face">✕</button></span>`;
    }).join('');
    return `<li><div class="khead"><strong>${esc(v.name || 'Unknown name')}</strong> <span class="note">${esc([v.life, idOfKey(key)].filter(Boolean).join(' · '))}</span>
        ${inTree ? '' : '<span class="note">· not in the loaded tree</span>'}
        <span style="flex:1"></span><button class="link" data-kact="person" data-k="${esc(key)}">Forget this person</button></div>
      <div class="kfaces">${faces}</div></li>`;
  }).join('') + (all.length > entries.length ? `<li class="note">…and ${all.length - entries.length} more people. Type a name to find them.</li>` : '')
    : `<li class="note">${q ? 'Nobody by that name.' : 'No faces yet. Confirm someone in a photo (✓) and their face is kept here, so they can be recognised in other photos.'}</li>`;
}

// ---------- photo ----------

// Suggest family by marriage: 'any' time, by 'date' of the marriage, or 'none'.
const inlaws = () => document.querySelector('input[name=inlaws]:checked').value;
const setInlaws = (v) => { document.querySelector(`input[name=inlaws][value=${v || 'date'}]`).checked = true; };

let opening = 0, photoUrl = '';
async function loadPhoto(file) {
  const turn = ++opening; // if another picture is chosen meanwhile, this one gives way
  // What was typed for the last picture isn't about this one.
  if (state.hash) for (const id of ['dateText', 'placeText', 'occasion']) { $(id).value = ''; delete $(id).dataset.auto; }
  setInlaws(''); setAbout(null);
  state.hash = ''; state.ready = false;
  state.file = file;
  state.photoName = file.name;
  $('harderBtn').hidden = true; $('harderBtn').disabled = false; $('harderBtn').textContent = 'Look harder for small faces';
  state.faces = []; state.anchors.clear(); state.excluded.clear(); state.strangers.clear(); state.selected = null; state.result = null;
  $('photoLabel').textContent = file.name;
  $('photoDrop').classList.add('done');
  $('work').hidden = false;
  const last = photoUrl, url = photoUrl = URL.createObjectURL(file);
  try {
    await new Promise((res, rej) => { state.img.onload = res; state.img.onerror = rej; state.img.src = url; if (last) URL.revokeObjectURL(last); });
  } catch { if (turn === opening) alert(`${file.name} couldn't be opened as a picture.`); return; }
  const hash = await hashOf(file);
  if (turn !== opening) return;
  state.hash = hash; state.size = file.size; state.path = opened(file, hash);
  const saved = photos.get(hash);
  if (saved) for (const [id, v] of [['dateText', saved.date], ['placeText', saved.place], ['occasion', saved.occasion]]) if (v) { $(id).value = v; delete $(id).dataset.auto; }

  if (saved) { setInlaws(saved.inlaws); setAbout(saved.about); }
  state.exif = await readExif(file).catch(() => ({}));
  if (turn !== opening) return;
  const notes = [];
  if (state.exif.date) {
    if (!$('dateText').value || $('dateText').dataset.auto) { $('dateText').value = state.exif.date; $('dateText').dataset.auto = '1'; }
    notes.push(`Photo file says it was taken ${state.exif.date}${state.exif.camera ? ` (${state.exif.camera})` : ''}. Scanned prints carry the scan date instead, so check it.`);
  } else if ($('dateText').dataset.auto) { $('dateText').value = ''; delete $('dateText').dataset.auto; }
  if (state.exif.lat != null) notes.push(`GPS location in photo: ${state.exif.lat.toFixed(3)}, ${state.exif.lon.toFixed(3)}.`);
  $('exifNote').textContent = notes.join(' ');

  setBusy('Loading face models…');
  render();
  try {
    if (saved) { state.faces = saved.faces.map(fromRecord); resolveSaved(); loadModels().catch(() => {}); } else {
      const faces = await detectFaces(state.img, setBusy);
      if (turn !== opening) return;
      for (const f of faces) Object.assign(f, { id: newId(), thumb: faceThumb(state.img, f.box), weak: !readable(f) });
      state.faces = faces;
    }
    savePreview(hash, state.img);
    state.ready = true;
    $('harderBtn').hidden = false;
  } catch (e) {
    if (turn !== opening) return;
    console.error(e);
    alert('Face detection failed: ' + e.message);
  }
  setBusy('');
  update();
}

// ---------- remembering pictures (records are described in album.js) ----------

// A date from the file itself may be the scan date, so only what the user typed is kept.
const givenDate = () => ($('dateText').dataset.auto ? '' : $('dateText').value.trim());
const mayBeLiving = (p) => !p.deceased && !(p.birth && p.birth.mid < new Date().getFullYear() - 110);
const whoIs = (key) => { const p = peopleByKey().get(key); return p ? { key, ...describe(p), living: mayBeLiving(p) } : null; };

function faceRecord(f) {
  return { id: f.id, box: f.box, m: f.embedding ? MODEL : undefined, e: f.embedding || null, thumb: f.thumb, q: f.quality, age: f.age,
    gender: f.manualGender ? f.detGender : f.gender, genderScore: f.manualGender ? f.detGenderScore : f.genderScore, sex: f.manualGender ? f.gender : '',
    ageText: f.ageText || '', married: f.married || '', who: f.who || null, stranger: false, no: f.no || [], ...(f.weak ? { weak: true } : {}) };
}
function fromRecord(r) {
  const f = { ...r, embedding: r.m === MODEL ? r.e : null, quality: r.q, no: [...(r.no || [])], source: 'saved' };
  delete f.e; delete f.m; delete f.q;
  if (r.sex) Object.assign(f, { detGender: r.gender, detGenderScore: r.genderScore, gender: r.sex, genderScore: 0.97, manualGender: true });
  const range = r.ageText && parseAgeRange(r.ageText);
  if (range) f.ageRange = range; else delete f.ageText;
  return f;
}
// Connect saved names to the loaded tree. A name that isn't in it is kept as it is.
function resolveSaved() {
  state.faces.forEach((f, i) => {
    if (f.stranger) state.strangers.add(i);
    delete f.stranger;
    const id = f.who && !state.anchors.has(i) && keyToId(f.who.key);
    if (id) {
      state.anchors.set(i, id);
      const print = state.memory[f.who.key]?.faces.find((p) => p.pic === state.hash && p.faceId === f.id && !p.wait);
      if (print) { f.rememberedAs = f.who.key; f.printId = print.id; }
    }
    const no = (f.no || []).map(keyToId).filter(Boolean);
    if (no.length) state.excluded.set(i, new Set([...(state.excluded.get(i) || []), ...no]));
  });
}
function keepPhoto() {
  if (!state.hash || !state.ready || !$('rememberFaces').checked) return;
  savePhoto({ hash: state.hash, name: state.photoName, path: state.path, size: state.size, w: state.img.naturalWidth, h: state.img.naturalHeight,
    orient: state.exif.orient || 1, date: givenDate(), place: $('placeText').value.trim(), occasion: $('occasion').value, inlaws: inlaws() === 'date' ? '' : inlaws(), about: state.about, naming: !!state.naming, caption: $('caption').textContent || photos.get(state.hash)?.caption || '',
    faces: state.faces.map((f, i) => ({ ...faceRecord(f), stranger: state.strangers.has(i) })) });
  renderFolder();
}
// Tags of some pictures changed elsewhere (the folder's catalog, or a yes in Known faces).
function reopened(hashes) {
  if (!state.ready || !hashes.includes(state.hash)) return;
  const p = photos.get(state.hash);
  state.faces = p.faces.map(fromRecord);
  state.anchors.clear(); state.strangers.clear(); state.excluded.clear(); state.selected = null;
  $('dateText').value = p.date || ($('dateText').dataset.auto ? $('dateText').value : '');
  $('placeText').value = p.place; $('occasion').value = p.occasion; setInlaws(p.inlaws); setAbout(p.about);
  resolveSaved();
}

function setBusy(text) { $('busy').textContent = text || ''; }

// ---------- matching ----------

// Where the user put this face among the person's other pictures says more than the reading alone.
function placedAge(f, i) {
  const pid = state.anchors.get(i), entry = pid && state.memory[personKey(pid)];
  if (!entry?.order?.ids.length || f.ageRange) return f;
  const at = lineOf(entry, state.tree.people.get(pid)).find((l) => l.x.pic === state.hash && l.x.faceId === f.id);
  return at?.age != null ? { ...f, age: at.age } : f;
}
// The open photo's own date is left out: this is what the date is worked out from.
const lineOf = (entry, person) => ageLine(entry.faces.filter((x) => !x.wait), entry.order, person,
  (x) => (x.pic === state.hash ? '' : (photos.get(x.pic) || x).date));

function update() {
  if (state.tree && state.faces.length) {
    const faces = state.faces.map((f, i) => (state.strangers.has(i) ? { ...f, age: null, ageRange: null } : placedAge(f, i)));
    state.result = matchFaces(faces, state.tree, {
      dateText: $('dateText').value,
      placeText: $('placeText').value,
      occasion: $('occasion').value,
      inlaws: inlaws(),
      about: aboutWho(),
      coord: state.exif.lat != null ? { lat: state.exif.lat, lon: state.exif.lon } : null,
      anchors: state.anchors,
      excluded: state.excluded,
      strangers: state.strangers,
      likeness: Object.keys(state.memory).length ? likeness : null,
    });
  } else state.result = null;
  const who = [...state.anchors.values()].map((id) => state.tree?.people.get(id)).filter(Boolean).map((p) => p.given || p.name);
  const names = who.length > 2 ? 'the people identified' : who.join(' or ');
  $('inlawsNote').textContent = !who.length ? 'Works once you\'ve confirmed someone in the photo.'
    : { any: `Anyone connected to ${names} by marriage is suggested, whatever the date.`,
      date: `People who only married into ${names}'s family are suggested from about the time of that marriage.`,
      none: `Only blood relatives of ${names} are suggested. You can still name anyone yourself.` }[inlaws()];
  render();
  keepPhoto();
}

// ---------- whose occasion ----------

const ABOUT = { wedding: 'Bride or groom', funeral: 'Whose', baby: 'The baby' };
let typingAbout = false; // the name box is open
function setAbout(about) { state.about = about || null; typingAbout = false; $('aboutName').value = ''; }
// For the matcher: { face: index } or { person: id }, or null if unknown or not in this tree.
function aboutWho() {
  if (!state.about) return null;
  if (state.about.key) { const id = keyToId(state.about.key); return id ? { person: id } : null; }
  const i = state.faces.findIndex((f) => f.id === state.about.face);
  return i < 0 ? null : { face: i };
}
function aboutText(occasion) {
  const who = aboutWho();
  if (!who) return state.about?.key && state.tree ? `${state.about.name} isn't in the loaded tree.` : '';
  const id = who.person || state.anchors.get(who.face);
  if (!hasDate(occasion)) return id ? 'Their family is suggested first.' : 'Choose the occasion too, so that its date can help.';
  if (!id) return occasion === 'funeral' ? '' : `Face ${who.face + 1} is matched to people ${occasion === 'wedding' ? 'who married' : 'born'} around the photo's date.`;
  const p = state.tree.people.get(id), dates = ownEvents(state.tree.people, id, occasion).map(yearOf);
  const did = { wedding: 'married', funeral: 'died', baby: 'was born' }[occasion];
  return dates.length ? `${p.name} ${did} ${dates.join(' and ')}: the photo is dated from that.` : `The tree doesn't say when ${p.name} ${did}.`;
}
function renderAbout() {
  const occasion = $('occasion').value, about = state.about;
  $('aboutWord').textContent = ABOUT[occasion] || 'About';
  // The person a funeral is for isn't one of the faces.
  const faces = occasion === 'funeral' && !about?.face ? [] : state.faces;
  const options = [['', 'not known'], ...faces.map((f, i) => { const n = faceName(i); return [`face:${f.id}`, `Face ${i + 1}${n?.sure ? ` (${n.text})` : ''}`]; }),
    ...(about?.key ? [['key', about.name]] : []), ['name', about?.key ? 'Someone else in the tree…' : 'Someone in the tree…']];
  $('aboutPick').innerHTML = options.map(([v, text]) => `<option value="${esc(v)}">${esc(text)}</option>`).join('');
  $('aboutPick').value = typingAbout ? 'name' : about?.key ? 'key' : about?.face ? `face:${about.face}` : '';
  if ($('aboutPick').selectedIndex < 0) $('aboutPick').value = '';
  $('aboutNameRow').hidden = !typingAbout;
  $('aboutNote').textContent = typingAbout ? '' : aboutText(occasion);
}
$('aboutPick').addEventListener('change', (e) => {
  const v = e.target.value;
  if (v === 'name') { typingAbout = true; renderAbout(); $('aboutName').focus(); return; }
  if (v !== 'key') setAbout(v.startsWith('face:') ? { face: v.slice(5) } : null);
  typingAbout = false;
  update();
});
$('aboutName').addEventListener('change', (e) => {
  const p = pickedPerson(e.target.value);
  if (!p) return; // left half typed
  setAbout(whoIs(p.key));
  update();
});

// ---------- rendering ----------

function render() {
  renderAbout();
  renderOverlay();
  renderCards();
  renderBanner();
  renderRelative();
  renderCaption();
}

function faceName(i) {
  const pid = state.anchors.get(i);
  if (pid) return { text: state.tree.people.get(pid).name, sure: true };
  if (state.strangers.has(i)) return { text: 'not in tree', sure: true };
  if (state.faces[i].who) return { text: state.faces[i].who.name, sure: true };
  const g = state.result?.results[i]?.bestGuess;
  return g ? { text: g.person.name + '?', sure: false } : null;
}

function renderOverlay() {
  const ov = $('overlay');
  const W = state.img.naturalWidth, H = state.img.naturalHeight;
  if (!W) { ov.innerHTML = ''; return; }
  // The image is object-fit: contain; place the overlay exactly over the drawn image.
  const r = state.img.getBoundingClientRect();
  const s = Math.min(r.width / W, r.height / H);
  const dw = W * s, dh = H * s;
  Object.assign(ov.style, { left: `${(r.width - dw) / 2}px`, top: `${(r.height - dh) / 2}px`, width: `${dw}px`, height: `${dh}px` });
  ov.innerHTML = state.faces.map((f, i) => {
    const [x, y, w, h] = f.box;
    const n = faceName(i);
    const cls = ['fbox', state.anchors.has(i) ? 'done' : '', state.strangers.has(i) ? 'stranger' : '', state.selected === i ? 'sel' : ''].join(' ');
    return `<div class="${cls}" data-i="${i}" style="left:${(x / W) * 100}%;top:${(y / H) * 100}%;width:${(w / W) * 100}%;height:${(h / H) * 100}%">
      <span class="lbl"><b>${i + 1}</b>${n ? ' ' + esc(n.text) : ''}</span></div>`;
  }).join('');
  ov.classList.toggle('drawing', state.drawing);
}

function qualityTag(f) {
  const q = f.quality ?? 1;
  const info = f.qualityInfo ? `face ${f.qualityInfo.px}px wide, grain ${f.qualityInfo.noise}${f.passes ? `, seen in ${f.passes} passes` : ''}` : '';
  if (q >= 0.7) return `<span class="q q-ok" title="${esc(info)}">clear</span>`;
  if (q >= 0.4) return `<span class="q q-low" title="${esc(info)} — estimates are looser">grainy</span>`;
  return `<span class="q q-bad" title="${esc(info)} — estimates are rough; set age/gender by hand if you know them">very rough</span>`;
}

const marriedPicker = (f, i) => `<select data-act="married" data-i="${i}" title="From how they look, or what you know. 'Not married yet' keeps their in-laws out and puts the photo before their wedding.">
          <option value="">married? not sure</option>
          <option value="no" ${f.married === 'no' ? 'selected' : ''}>not married yet</option>
          <option value="yes" ${f.married === 'yes' ? 'selected' : ''}>married</option></select>`;
function estimateText(f) {
  const parts = [];
  const r = ageRange(f);
  if (r?.manual) parts.push(`age ${fmtRange(r)} (you)`);
  else if (r) parts.push(`age ~${fmtRange(r)} <span class="note">(best guess ${Math.round(r.best)})</span>`);
  else parts.push('age unknown');
  if (f.gender && f.gender !== 'unknown') parts.push(`${f.gender}${f.manualGender ? ' (you)' : f.genderScore ? ` ${Math.round(f.genderScore * 100)}%` : ''}`);
  return parts.join(' · ');
}

function renderCards() {
  const box = $('cards');
  if (!state.faces.length) {
    box.innerHTML = state.img.src && !$('busy').textContent
      ? '<div class="card">No faces found. Use “＋ Mark a face” to draw a box around each face.</div>' : '';
    return;
  }
  if (!state.tree) {
    box.innerHTML = '<div class="card">Load a GEDCOM file to see who these faces might be.</div>' +
      state.faces.map((f, i) => `<div class="card" id="card-${i}"><div class="head"><img src="${f.thumb}" alt=""><div>
      <div class="title">Face ${i + 1}${qualityTag(f)}</div><div class="est">${estimateText(f)}</div></div></div></div>`).join('');
    return;
  }
  const yr = state.result.year;
  box.innerHTML = state.faces.map((f, i) => {
    const res = state.result.results[i];
    const sel = state.selected === i ? ' sel' : '';
    const head = `<div class="head"><img src="${f.thumb}" alt=""><div style="flex:1">`;
    if (state.anchors.has(i)) {
      const p = state.tree.people.get(state.anchors.get(i));
      return `<div class="card${sel}" id="card-${i}" data-i="${i}">${head}
        <div class="title">${i + 1}. ${esc(p.name)} <span class="est">${esc(bornText(p))} · ${esc(idText(p))}</span></div>
        <div class="est">${estimateText(f)}${p.birth ? ` · actual age then ≈ ${Math.max(0, Math.round(yr.mean - p.birth.mid))}${yr.sd >= 3 ? ` (±${Math.round(yr.sd)})` : ''}` : ''}</div>
        <div class="edit">${marriedPicker(f, i)}</div>
        ${f.rememberedAs ? `<div class="est">Face saved for future photos.${f.unlocked ? ` They may be in ${f.unlocked} more ${f.unlocked === 1 ? 'picture' : 'pictures'}: see <em>Known faces</em>.` : ''}</div>` : ''}
        <div class="foot"><button data-act="undo" data-i="${i}">Undo</button>
          ${pictureCount(p) ? `<button data-act="compare" data-i="${i}" data-p="${esc(p.id)}">Their other pictures</button>` : ''}
          ${fsAvailable() && p.fsid ? `<button data-act="fscircle" data-i="${i}" data-p="${esc(p.id)}" title="Fetch this person's relatives (out to first cousins) from FamilySearch and re-match the other faces">Search FamilySearch for ${esc(p.name.split(' ')[0])}'s relatives</button>` : ''}</div></div></div></div>`;
    }
    if (state.strangers.has(i)) {
      return `<div class="card${sel}" id="card-${i}" data-i="${i}">${head}
        <div class="title">${i + 1}. Not in the tree</div>
        <div class="foot"><button data-act="unstranger" data-i="${i}">Undo</button></div></div></div></div>`;
    }
    const top = res.candidates.slice(0, 5);
    const maxP = Math.max(res.unknownProb, top[0]?.prob || 0) || 1;
    const cands = top.map((c) => {
      const why = explain(c, f, yr).map((w) => `<span class="chip ${w.tone}">${esc(w.text)}</span>`).join('');
      // The tree can link to any website: contact it only if the user turned portraits on.
      const ref = $('showPortraits').checked ? c.person.photos?.find((x) => x.url)?.url : null;
      const seen = namedIn(c.person.key, f), more = seen.length ? 0 : pictureCount(c.person);
      return `<li class="cand pickable${res.bestGuess === c ? ' best' : ''}" title="Click to see the pictures they were named in">
        <div class="bar" style="width:${(c.prob / maxP) * 100}%"></div>
        <div class="row">
          ${ref ? `<img class="ref" src="${esc(ref)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}
          <div><button type="button" class="nm" data-act="compare" data-i="${i}" data-p="${esc(c.person.id)}">${esc(c.person.name)}</button> <span class="ls">${esc(bornText(c.person))} · ${esc(idText(c.person))}</span>
          <div class="why">${why}</div>
          ${seen.length ? `<div class="seen">${seen.filter((x) => x.thumb).slice(0, 4).map((x) => `<img src="${esc(x.thumb)}" alt="">`).join('')}<span class="ls">named in ${seen.length} other ${seen.length === 1 ? 'picture' : 'pictures'}</span></div>`
            : more ? `<div class="seen"><span class="ls">${more} ${more === 1 ? 'picture' : 'pictures'} to look at</span></div>` : ''}</div>
          <span class="pct">${pct(c.prob)}</span>
          <span class="acts">
            <button data-act="yes" data-i="${i}" data-p="${esc(c.person.id)}" title="Yes, this is them">✓</button>
            <button data-act="no" data-i="${i}" data-p="${esc(c.person.id)}" title="Not them">✕</button>
            ${fsAvailable() && c.person.fsid ? `<button class="fam" data-act="fsfamily" data-i="${i}" data-p="${esc(c.person.id)}" title="Download this person's parents, brothers and sisters, spouses and children from FamilySearch and add them to the tree">＋ family</button>` : ''}
          </span>
        </div></li>`;
    }).join('');
    return `<div class="card${sel}" id="card-${i}" data-i="${i}">${head}
      <div class="title">Face ${i + 1}${qualityTag(f)}</div>
      <div class="est">${estimateText(f)}</div>
      ${f.who ? `<div class="est">Saved as ${esc(f.who.name)}, who isn't in the loaded tree. <button class="link" data-act="unname" data-i="${i}">Remove the name</button></div>` : ''}
      ${f.note ? `<div class="est">${esc(f.note)}</div>` : ''}
      <div class="edit">
        Age <input type="text" data-act="age" data-i="${i}" value="${f.ageRange ? esc(f.ageText || fmtRange(f.ageRange)) : ''}" placeholder="${(() => { const r = ageRange(f); return r ? fmtRange(r) : 'e.g. 30–45'; })()}" title="Type what you know: 35, 30–45, 40s, late 30s, child, teen, elderly, 60+, under 10">
        <select data-act="gender" data-i="${i}">
          <option value="">${(f.manualGender ? f.detGender : f.gender) && (f.manualGender ? f.detGender : f.gender) !== 'unknown' ? `as detected (${f.manualGender ? f.detGender : f.gender})` : 'gender?'}</option>
          <option value="male" ${f.manualGender && f.gender === 'male' ? 'selected' : ''}>male</option>
          <option value="female" ${f.manualGender && f.gender === 'female' ? 'selected' : ''}>female</option>
        </select>
        ${marriedPicker(f, i)}
      </div></div></div>
      <ol class="cands">${cands}
        <li class="cand unk"><span>Someone not in this tree</span><span class="pct">${pct(res.unknownProb)}</span>
          <button data-act="stranger" data-i="${i}">That's it</button></li>
      </ol>
      <div class="pick">Or <input data-people data-act="pick" data-i="${i}" placeholder="name or ID number…" title="Type a name, or an ID such as ABCD-123"></div>
      <div class="foot"><button data-act="remove" data-i="${i}">Not a face — remove box</button></div>
    </div>`;
  }).join('');
}

const pct = (p) => (p >= 0.995 ? '99%' : p < 0.01 ? '<1%' : `${Math.round(p * 100)}%`);

// Oldest-to-youngest strip from the faces themselves.
function renderRelative() {
  const el = $('relative');
  const rel = state.result?.relative || [];
  if (rel.length < 2) { el.hidden = true; return; }
  el.hidden = false;
  const chips = rel.map((x, k) => {
    const n = faceName(x.face);
    const name = n && n.text !== 'not in tree' ? ` ${esc(n.text)}` : '';
    // From two birth dates the gap is a fact; otherwise it's rough.
    const n0 = Math.round(x.gap), fact = x.known && rel[0].known;
    const gap = k === 0 ? 'oldest' : fact ? (n0 < 1 ? 'same age' : `${n0} ${n0 === 1 ? 'yr' : 'yrs'} younger`) : n0 < 3 ? 'about the same' : `~${n0} yrs younger`;
    return `<button type="button" class="relchip" data-i="${x.face}"><b>${x.face + 1}</b>${name} <span class="note">${gap}</span></button>`;
  }).join('<span class="relarrow">›</span>');
  const known = rel.filter((x) => x.known).length;
  const how = known === rel.length ? 'from their birth dates' : known ? 'birth dates for the people identified; other gaps are rough' : 'faces compared with each other; gaps are rough';
  const odd = rel.filter((x) => x.clash != null).map((x) => `<div class="note">${esc(faceName(x.face).text)} looks younger here than ${esc(faceName(x.clash).text)}, but was born earlier. Old photos often fool the age reading; check the names if it surprises you.</div>`).join('');
  el.innerHTML = `<strong>Relative ages</strong> <span class="note">(${how})</span><div class="relrow">${chips}</div>${odd}`;
}

// "What the photo tells us": date range, firm limits, likely place and occasion, each with
// how sure we are. Filled in as faces are identified.
const CONF = { high: 'fairly sure', medium: 'maybe', low: 'a rough guess', given: 'you said' };
const confChip = (c) => `<span class="conf conf-${c}">${CONF[c]}</span>`;

function renderBanner() {
  const b = $('yearBanner');
  if (!state.result) { b.innerHTML = ''; b.hidden = true; return; }
  b.hidden = false;
  const f = state.facts = photoFacts(state.result, state.tree, state.anchors,
    { dateText: $('dateText').value, placeText: $('placeText').value });
  const rows = [];
  const d = f.date;
  if (d?.kind === 'given') {
    rows.push(['When', `${esc(d.text)} ${confChip('given')}`]);
  } else if (d) {
    const span = (r) => (r[0] === r[1] ? `${r[0]}` : `${r[0]}–${r[1]}`);
    const sure = d.sure ? `; almost certainly ${span(d.sure)}` : '';
    rows.push(['When', `most likely ${span(d.likely)}${sure} ${confChip(d.conf)}
      <span class="note">from ${esc(d.from)}</span>
      ${d.sure ? `<button class="link" data-use="date" data-v="${span(d.sure)}" title="Put this range in the When box">use</button>` : ''}`]);
  } else {
    rows.push(['When', `<span class="note">${$('dateText').value ? esc($('dateText').value) : 'Unknown. Enter a date above or confirm one face; the year is worked out from that person\'s age.'}</span>`]);
  }
  if (f.limits.length && d?.kind !== 'given') {
    rows.push(['Limits', f.limits.map((l) => `${esc(l.text)} <span class="note">(${esc(l.why)})</span>`).join(' · ')]);
  }
  if ($('placeText').value) rows.push(['Where', `${esc($('placeText').value)} ${confChip('given')}`]);
  else if (f.places.length) {
    rows.push(['Where', f.places.map((p, i) => `${i ? '<span class="note">or</span> ' : ''}${esc(p.name)} ${confChip(p.conf)}
      <span class="note">(${esc(p.people.join(' and ') || 'they')} lived there around then)</span>
      <button class="link" data-use="place" data-v="${esc(p.name)}" title="Put this in the Where box">use</button>`).join('<br>')]);
  }
  if (f.occasions.length || f.occasionNote) {
    const label = f.occasionQuestion || 'Occasion?';
    const items = f.occasions.map((o) => `${esc(o.text)}${o.hint ? ` <span class="note">(${esc(o.hint)})</span>` : ''}
      <span class="conf conf-${o.chance >= 0.4 ? 'high' : o.chance >= 0.15 ? 'medium' : 'low'}">fits the date ${Math.round(o.chance * 100)}%</span>`);
    rows.push([label, items.join('<br>') + (f.occasionNote ? `<span class="note">${esc(f.occasionNote)}</span>` : '')]);
  }
  b.innerHTML = `<div class="facts-title">What the photo tells us</div><table class="facts">${rows.map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join('')}</table>`;
}

function renderCaption() {
  const c = $('caption');
  if (!state.faces.length) { c.textContent = ''; return; }
  const order = state.faces.map((f, i) => i).sort((a, b) => state.faces[a].box[0] - state.faces[b].box[0]);
  const names = order.map((i) => {
    const n = faceName(i);
    if (!n || n.text === 'not in tree') return 'unknown';
    return n.sure ? n.text : `probably ${n.text.replace(/\?$/, '')}`;
  });
  let text = `Left to right: ${names.join(', ')}.`;
  const occ = $('occasion').value;
  let top = null;
  if (occ && occ !== 'other') {
    top = state.facts?.occasions?.[0];
    const about = state.result?.occasion?.about, p = about && state.tree.people.get(about);
    if (p) text += ` ${{ wedding: 'The wedding', funeral: 'The funeral', baby: 'New baby:' }[occ]}${occ === 'baby' ? ` ${p.name}` : ` of ${(top?.people || [about]).map((id) => state.tree.people.get(id).name).join(' and ')}`}.`;
    else text += top && top.chance >= 0.4 ? ` Probably the ${occ === 'wedding' ? 'wedding' : occ === 'funeral' ? 'funeral' : 'birth'}: ${top.text}.` : ` A ${occ === 'baby' ? 'new baby' : occ}.`;
  }
  for (const part of state.facts ? captionParts(state.facts, $('dateText').value, $('placeText').value) : []) text += ` ${part}.`;
  c.textContent = text;
  // Whether it names anyone who may be living: such a caption stays out of the .xmp files.
  const named = [...state.faces.map((f, i) => state.anchors.get(i) || state.result?.results[i]?.bestGuess?.person.id), ...(top?.people || []), state.result?.occasion?.about];
  state.naming = named.some((id) => id && state.tree?.people.has(id) && mayBeLiving(state.tree.people.get(id)));
}

// ---------- events ----------

// A portrait that can't be loaded just goes away.
$('cards').addEventListener('error', (e) => { if (e.target.matches?.('img.ref')) e.target.remove(); }, true);

function select(i, scroll) {
  state.selected = i;
  renderOverlay();
  document.querySelectorAll('.card').forEach((el) => el.classList.toggle('sel', +el.dataset.i === i));
  if (scroll) $(`card-${i}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

$('cards').addEventListener('click', (e) => {
  // Anywhere on a suggestion but its other buttons opens that person's pictures.
  const btn = e.target.closest('button[data-act]') || e.target.closest('.cand.pickable')?.querySelector('[data-act=compare]');
  const card = e.target.closest('.card[data-i]');
  if (card && !btn && !e.target.closest('input,select')) select(+card.dataset.i, false);
  if (!btn) return;
  const i = +btn.dataset.i, pid = btn.dataset.p;
  const f = state.faces[i];
  switch (btn.dataset.act) {
    case 'yes': confirm(i, pid); return;
    case 'compare': openCompare(pid, i); return;
    case 'unname': f.who = null; break;
    case 'fscircle': { const p = state.tree.people.get(pid); circleOut(p, 2, true, true); return; }
    case 'fsfamily': { const p = state.tree.people.get(pid); fetchFamily(p.fsid, p.name); return; }
    case 'no': reject(i, pid); return;
    case 'undo': forget(f); f.who = null; state.anchors.delete(i); break;
    case 'stranger': f.who = null; state.strangers.add(i); dropWaiting((p) => p.pic === state.hash && p.faceId === f.id); saveMemory(); break;
    case 'unstranger': state.strangers.delete(i); break;
    case 'remove': removeFace(i); return;
  }
  update();
});

function reject(i, pid) {
  const f = state.faces[i], key = personKey(pid);
  state.excluded.set(i, (state.excluded.get(i) || new Set()).add(pid));
  f.no = [...new Set([...(f.no || []), key])];
  dropWaiting((p, k) => k === key && p.pic === state.hash && p.faceId === f.id);
  saveMemory();
  update();
}

function confirm(i, pid) {
  if (state.anchors.get(i) === pid) return; // the name box can report the same choice twice
  forget(state.faces[i]);
  // A person can only be one face in a photo.
  for (const [fi, p] of state.anchors) if (p === pid && fi !== i) { forget(state.faces[fi]); state.faces[fi].who = null; state.anchors.delete(fi); }
  state.anchors.set(i, pid);
  state.strangers.delete(i);
  state.faces[i].who = whoIs(personKey(pid));
  state.faces[i].no = (state.faces[i].no || []).filter((k) => k !== personKey(pid));
  state.excluded.get(i)?.delete(pid);
  remember(state.faces[i], pid);
  update();
  // Circle out from them on FamilySearch: their relatives are the likeliest other faces.
  const p = state.tree.people.get(pid);
  if (p?.fsid) circleOut(p);
}

function removeFace(i) {
  forget(state.faces[i]);
  dropWaiting((p) => p.pic === state.hash && p.faceId === state.faces[i].id);
  if (state.about?.face === state.faces[i].id) setAbout(null);
  const remap = (m) => new Map([...m].filter(([k]) => k !== i).map(([k, v]) => [k > i ? k - 1 : k, v]));
  state.faces.splice(i, 1);
  state.anchors = remap(state.anchors);
  state.excluded = remap(state.excluded);
  state.strangers = new Set([...state.strangers].filter((k) => k !== i).map((k) => (k > i ? k - 1 : k)));
  state.selected = null;
  update();
}

$('cards').addEventListener('change', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const i = +el.dataset.i;
  const f = state.faces[i];
  if (el.dataset.act === 'age') {
    if (!el.value.trim()) { delete f.ageRange; delete f.ageText; }
    else {
      const r = parseAgeRange(el.value);
      if (!r) { el.setCustomValidity('Try 35, 30–45, 40s, child, teen, elderly, 60+ or under 10'); el.reportValidity(); return; }
      el.setCustomValidity('');
      f.ageRange = r; f.ageText = el.value.trim();
    }
  } else if (el.dataset.act === 'gender') {
    f.detGender ??= f.gender; f.detGenderScore ??= f.genderScore;
    if (el.value) { f.gender = el.value; f.genderScore = 0.97; f.manualGender = true; }
    else { f.gender = f.detGender; f.genderScore = f.detGenderScore; f.manualGender = false; }
  } else if (el.dataset.act === 'married') {
    f.married = el.value;
  } else if (el.dataset.act === 'pick') {
    const p = pickedPerson(el.value);
    if (p) { confirm(i, p.id); return; }
    return; // left half typed
  }
  update();
});

$('relative').addEventListener('click', (e) => {
  const b = e.target.closest('.relchip');
  if (b) select(+b.dataset.i, true);
});

$('overlay').addEventListener('click', (e) => {
  if (state.drawing) return;
  const b = e.target.closest('.fbox');
  if (b) select(+b.dataset.i, true);
});

// Thorough search: adds enlarged tiles to find small faces; keeps faces already worked on.
$('harderBtn').addEventListener('click', async () => {
  const turn = opening;
  $('harderBtn').disabled = true;
  try {
    const more = await detectFaces(state.img, (text) => { if (turn === opening) setBusy(text); }, { thorough: true });
    if (turn !== opening) return; // another picture was opened meanwhile: these faces aren't in it
    const overlaps = (a, b) => {
      const x = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
      const y = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
      return (x * y) / Math.min(a[2] * a[3], b[2] * b[3]) > 0.4;
    };
    let added = 0;
    for (const f of more) {
      if (state.faces.some((g) => overlaps(g.box, f.box))) continue;
      Object.assign(f, { id: newId(), thumb: faceThumb(state.img, f.box), weak: !readable(f) });
      state.faces.push(f); added++;
    }
    setBusy('');
    if (!added) { $('harderBtn').textContent = 'No more faces found'; }
    update();
  } catch (e) {
    console.error(e);
    if (turn !== opening) return;
    alert('Search failed: ' + e.message); setBusy('');
  }
});

// Draw a box for a face the detector missed.
$('drawBtn').addEventListener('click', () => {
  state.drawing = !state.drawing;
  $('drawBtn').classList.toggle('on', state.drawing);
  $('drawBtn').textContent = state.drawing ? 'Drag around the face… (Esc to cancel)' : '＋ Mark a face';
  renderOverlay();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.drawing) $('drawBtn').click(); });

(() => {
  let start = null, rect = null;
  const ov = $('overlay');
  const pos = (e) => { const r = ov.getBoundingClientRect(); return [Math.min(Math.max(e.clientX - r.left, 0), r.width), Math.min(Math.max(e.clientY - r.top, 0), r.height)]; };
  ov.addEventListener('pointerdown', (e) => {
    if (!state.drawing) return;
    e.preventDefault(); ov.setPointerCapture(e.pointerId);
    start = pos(e);
    rect = document.createElement('div'); rect.className = 'drawrect'; ov.appendChild(rect);
  });
  ov.addEventListener('pointermove', (e) => {
    if (!start) return;
    const [x, y] = pos(e);
    Object.assign(rect.style, { left: `${Math.min(x, start[0])}px`, top: `${Math.min(y, start[1])}px`, width: `${Math.abs(x - start[0])}px`, height: `${Math.abs(y - start[1])}px` });
  });
  ov.addEventListener('pointerup', async (e) => {
    if (!start) return;
    const [x, y] = pos(e);
    const r = ov.getBoundingClientRect();
    const k = state.img.naturalWidth / r.width;
    const box = [Math.min(x, start[0]) * k, Math.min(y, start[1]) * k, Math.abs(x - start[0]) * k, Math.abs(y - start[1]) * k];
    start = null; rect?.remove();
    if (box[2] < 8 || box[3] < 8) return;
    $('drawBtn').click(); // leave drawing mode
    const turn = opening;
    setBusy('Reading that face…');
    try {
      const f = await analyzeBox(state.img, box);
      if (turn !== opening) return; // another picture was opened meanwhile
      Object.assign(f, { id: newId(), thumb: faceThumb(state.img, f.box), weak: !readable(f) });
      state.faces.push(f);
      update();
      select(state.faces.length - 1, true);
    } catch (err) {
      console.error(err);
      if (turn !== opening) return;
      alert('Could not read that face: ' + err.message);
    }
    setBusy('');
  });
})();

// File inputs and drag-and-drop.
async function onGedFile(file) {
  try { loadTree(await file.text(), file.name); }
  catch (e) { alert(e.message); }
}
$('gedFile').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) onGedFile(f); });
$('photoFile').addEventListener('change', (e) => e.target.files[0] && loadPhoto(e.target.files[0]));
for (const [zone, handler, test] of [
  ['gedDrop', onGedFile, (f) => /\.ged(com)?$/i.test(f.name) || f.type === 'text/plain'],
  ['photoDrop', loadPhoto, (f) => f.type.startsWith('image/')],
]) {
  const z = $(zone);
  z.addEventListener('dragover', (e) => { e.preventDefault(); z.classList.add('over'); });
  z.addEventListener('dragleave', () => z.classList.remove('over'));
  z.addEventListener('drop', (e) => {
    e.preventDefault(); z.classList.remove('over');
    const f = [...e.dataTransfer.files].find(test);
    if (f) handler(f);
  });
}
// Dropping an image anywhere loads it as the photo.
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  if (e.target.closest('.drop')) return;
  e.preventDefault();
  const f = [...e.dataTransfer.files][0];
  if (!f) return;
  if (f.type.startsWith('image/')) loadPhoto(f);
  else if (/\.ged(com)?$/i.test(f.name)) onGedFile(f);
});

let t;
for (const id of ['dateText', 'placeText']) $(id).addEventListener('input', () => {
  if (id === 'dateText') delete $('dateText').dataset.auto;
  clearTimeout(t); t = setTimeout(update, 250);
});
$('occasion').addEventListener('change', update);
$('inlaws').addEventListener('change', update);
$('yearBanner').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-use]');
  if (!b) return;
  const field = $(b.dataset.use === 'date' ? 'dateText' : 'placeText');
  field.value = b.dataset.v;
  delete field.dataset.auto;
  update();
});
window.addEventListener('resize', renderOverlay);

$('knownBtn').addEventListener('click', () => { $('knownFilter').value = ''; renderKnown(); $('knownDialog').showModal(); });
$('knownClose').addEventListener('click', () => $('knownDialog').close());
$('knownFilter').addEventListener('input', renderKnown);
$('knownList').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-kact]');
  if (!b) return;
  const key = b.dataset.k;
  if (b.dataset.kact === 'face') dropFace(key, b.dataset.id);
  else if (window.confirm(`Forget every saved face of ${state.memory[key]?.name || 'this person'}?`)) {
    delete state.memory[key];
    refsForgotten(key);
    for (const f of state.faces) if (f.rememberedAs === key) { delete f.rememberedAs; delete f.printId; }
    saveMemory();
  }
  renderKnown();
  if (state.faces.length) update();
});
$('rememberTree').addEventListener('change', (e) => {
  if (!e.target.checked) idb('delete');
});
$('showPortraits').checked = localStorage.getItem(PORTRAITS) === 'on';
$('showPortraits').addEventListener('change', (e) => {
  localStorage.setItem(PORTRAITS, e.target.checked ? 'on' : 'off');
  render();
});
$('forgetBtn').addEventListener('click', () => {
  if (!window.confirm('Forget the saved tree, every saved face and picture tag, and your FamilySearch login and searches in this browser? Tag files saved in your pictures folder are not deleted.')) return;
  forgetFamilySearch();
  for (const k of Object.values(KEY)) localStorage.removeItem(k);
  idb('delete');
  idb('clear', undefined, 'faces');
  state.memory = {};
  forgetLearning();
  forgetAlbum();
  for (const f of state.faces) { f.who = null; f.no = []; }
  setAbout(null);
  state.anchors.clear(); state.excluded.clear(); state.strangers.clear();
  state.hash = ''; // the open picture isn't saved again unless it's opened again
  for (const f of state.faces) delete f.rememberedAs;
  saveMemory();
  update();
});

// ---------- saved tree and known faces (IndexedDB, one record each) ----------

// The database stays open, so that a change is on its way as soon as it's made: opening it for every
// save lost the last change if the page was reloaded at once.
let db = null, dbOpening = null;
function openDb() {
  return dbOpening ||= new Promise((resolve, reject) => {
    const open = indexedDB.open('kinlens', 2);
    open.onupgradeneeded = () => {
      for (const name of ['tree', 'faces']) if (!open.result.objectStoreNames.contains(name)) open.result.createObjectStore(name);
    };
    open.onerror = () => { dbOpening = null; reject(open.error); };
    open.onsuccess = () => {
      db = open.result;
      const lost = () => { db = null; dbOpening = null; };
      db.onclose = lost;
      db.onversionchange = () => { db.close(); lost(); };
      resolve();
    };
  });
}
function idb(op, value, store = 'tree', key = 'current') {
  const go = () => new Promise((resolve, reject) => {
    const reading = op === 'get' || op === 'all';
    const tx = db.transaction(store, reading ? 'readonly' : 'readwrite');
    const st = tx.objectStore(store);
    const req = op === 'all' ? st.getAll(IDBKeyRange.bound(key, `${key}\uffff`)) : op === 'clear' ? st.clear() : op === 'get' ? st.get(key) : op === 'put' ? st.put(value, key) : st.delete(key);
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
    if (!reading) tx.commit?.();
  });
  return db ? go() : openDb().then(go);
}

// ---------- start ----------

// Saved tree: IndexedDB; older versions kept it in localStorage, so move it over once.
async function restoreTree() {
  await loadMemory();
  const hooks = {
    state, idb, saveMemory, describe, asPrint, pickedPerson, peopleByKey, whoIs, faceRecord, loadPhoto, reopened, spread, confirm, reject,
    compare: openCompare,
    changed: () => { saveMemory(); if ($('knownDialog').open) renderKnown(); if (state.faces.length) update(); renderFolder(); renderCompare(); },
  };
  initCompare(hooks);
  await initLearning(hooks);
  await initAlbum(hooks);
  let saved = await idb('get').catch(() => null);
  const old = localStorage.getItem(KEY.ged);
  if (!saved && old) {
    saved = { text: old, name: localStorage.getItem(KEY.gedName) || 'saved tree' };
    await idb('put', saved).catch(() => {});
  }
  localStorage.removeItem(KEY.ged); localStorage.removeItem(KEY.gedName);
  if (saved?.text) {
    try { loadTree(saved.text, saved.name, false); } catch (e) { console.warn(e); }
  }
  $('howto').open = !state.tree; // first visit: show how it works
  saveMemory();
  refreshPrints().catch((e) => console.warn(e));
}
const ready = restoreTree();
initFamilySearch({
  getTree: () => (state.tree ? { text: state.gedText, name: state.gedName, count: state.tree.people.size } : null),
  loadTree: (text, name) => loadTree(text, name),
}).then((on) => { if (on && state.faces.length) render(); });
loadModels().catch((e) => console.warn('model preload failed', e)); // start loading while the user picks files

// For testing from the console / automation.
window.kinlens = { state, loadTree, loadPhoto, update, ready };
