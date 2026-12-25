// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
import { initFamilySearch, fetchFamily, fsAvailable, circleOut, forgetFamilySearch } from './familysearch.js';
import { parseGedcom, lifespanText } from './gedcom.js';
import { matchFaces, explain, ageRange, parseAgeRange, fmtRange } from './match.js';
import { detectFaces, analyzeBox, faceThumb, loadModels, similarity } from './faces.js';
import { readExif } from './exif.js';
import { photoFacts, captionParts } from './facts.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PORTRAITS = 'kinlens.portraits'; // on|off: load portraits the tree links to? Off unless chosen
const KEY = { ged: 'kinlens.gedcom', gedName: 'kinlens.gedname', faces: 'kinlens.faces' };

const state = {
  tree: null, gedName: '',
  img: $('photo'), photoName: '', exif: {},
  faces: [],                // detected or drawn faces
  anchors: new Map(),       // faceIndex -> personId (confirmed)
  excluded: new Map(),      // faceIndex -> Set(personId) ("not them")
  strangers: new Set(),     // faceIndex marked "not in the tree"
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
  $('peopleList').innerHTML = [...tree.people.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((p) => `<option value="${esc(pickValue(p))}">`).join('');
  for (const [fi, pid] of state.anchors) if (!tree.people.has(pid)) state.anchors.delete(fi);
  saveMemory();
  update();
  return tree.people.size;
}

const pickValue = (p) => `${p.name} (${lifespanText(p)}) ${p.id}`;
function pickedPerson(value) {
  const m = value.match(/(@[^@]+@)\s*$/);
  if (m && state.tree.people.has(m[1])) return state.tree.people.get(m[1]);
  const exact = [...state.tree.people.values()].filter((p) => p.name.toLowerCase() === value.trim().toLowerCase());
  return exact.length === 1 ? exact[0] : null;
}

// ---------- known faces ----------
// state.memory: personKey -> { name, life, faces: [{ e (fingerprint), thumb, photo, date, at }] }
// Kept in IndexedDB (localStorage fills up after a few dozen people); keyed by a person key that
// survives re-downloads of the tree, with the name kept too so the list reads without a tree.

const round3 = (v) => Math.round(v * 1000) / 1000;
const sameFace = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

function normalizeMemory(m) {
  // Older versions stored bare fingerprints with no name or picture.
  for (const [k, v] of Object.entries(m || {})) {
    if (Array.isArray(v)) m[k] = { name: null, life: '', faces: v.map((e) => ({ e })) };
  }
  return m || {};
}
async function loadMemory() {
  let m = await idb('get', undefined, 'faces').catch(() => null);
  if (!m) { try { m = JSON.parse(localStorage.getItem(KEY.faces) || 'null'); } catch { m = null; } }
  state.memory = normalizeMemory(m);
}
function saveMemory() {
  idb('put', state.memory, 'faces').then(() => localStorage.removeItem(KEY.faces)).catch(() => {
    $('memoryNote').textContent = 'Could not save known faces in this browser.';
  });
  const n = Object.keys(state.memory).length;
  $('knownBtn').textContent = n ? `Known faces (${n} ${n === 1 ? 'person' : 'people'})` : 'Known faces';
}
const personKey = (pid) => state.tree?.people.get(pid)?.key || pid;
const keyToId = (key) => { for (const p of state.tree?.people.values() || []) if (p.key === key) return p.id; return null; };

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

function remember(face, pid) {
  if (!$('rememberFaces').checked || !face.embedding) return;
  const p = state.tree.people.get(pid);
  const key = personKey(pid);
  const entry = state.memory[key] || (state.memory[key] = { name: p.name, life: lifespanText(p), faces: [] });
  entry.name = p.name; entry.life = lifespanText(p);
  // Store compactly (3 decimals), keep the 12 most recent.
  entry.faces.push({ e: face.embedding.map(round3), thumb: face.thumb, photo: state.photoName,
    date: $('dateText').value.trim(), at: Date.now() });
  if (entry.faces.length > 12) entry.faces.shift();
  face.rememberedAs = key;
  saveMemory();
}
function dropFace(key, e) {
  const entry = state.memory[key];
  if (!entry) return;
  entry.faces = entry.faces.filter((x) => !sameFace(x.e, e));
  if (!entry.faces.length) delete state.memory[key];
  for (const f of state.faces) if (f.rememberedAs === key && f.embedding && sameFace(f.embedding.map(round3), e)) delete f.rememberedAs;
  saveMemory();
}
function forget(face) {
  if (face.rememberedAs && face.embedding) dropFace(face.rememberedAs, face.embedding.map(round3));
}
function likeness(fi, pid) {
  const f = state.faces[fi];
  const saved = state.memory[personKey(pid)]?.faces;
  if (!f?.embedding || !saved?.length) return null;
  let best = 0;
  for (const x of saved) best = Math.max(best, similarity(f.embedding, x.e));
  return best;
}

function renderKnown() {
  const q = $('knownFilter').value.trim().toLowerCase();
  const entries = Object.entries(state.memory)
    .filter(([, v]) => !q || (v.name || '').toLowerCase().includes(q))
    .sort((a, b) => (a[1].name || '~').localeCompare(b[1].name || '~'));
  $('knownList').innerHTML = entries.length ? entries.map(([key, v]) => {
    const inTree = keyToId(key);
    const faces = v.faces.map((x) => {
      const tip = [x.photo, x.date, x.at ? `saved ${new Date(x.at).toLocaleDateString()}` : ''].filter(Boolean).join(' · ');
      return `<span class="kface" title="${esc(tip)}">${x.thumb ? `<img src="${esc(x.thumb)}" alt="">` : '<span class="nothumb">no picture</span>'}
        <button data-kact="face" data-k="${esc(key)}" data-e="${esc(JSON.stringify(x.e))}" title="Forget this face">✕</button></span>`;
    }).join('');
    return `<li><div class="khead"><strong>${esc(v.name || 'Unknown name')}</strong> <span class="note">${esc(v.life || '')}</span>
        ${inTree ? '' : '<span class="note">· not in the loaded tree</span>'}
        <span style="flex:1"></span><button class="link" data-kact="person" data-k="${esc(key)}">Forget this person</button></div>
      <div class="kfaces">${faces}</div></li>`;
  }).join('') : `<li class="note">${q ? 'Nobody by that name.' : 'No faces yet. Confirm someone in a photo (✓) and their face is kept here, so they can be recognised in other photos.'}</li>`;
}

// ---------- photo ----------

async function loadPhoto(file) {
  state.file = file;
  state.photoName = file.name;
  $('harderBtn').hidden = true; $('harderBtn').disabled = false; $('harderBtn').textContent = 'Look harder for small faces';
  state.faces = []; state.anchors.clear(); state.excluded.clear(); state.strangers.clear(); state.selected = null;
  $('photoLabel').textContent = file.name;
  $('photoDrop').classList.add('done');
  $('work').hidden = false;
  const url = URL.createObjectURL(file);
  await new Promise((res, rej) => { state.img.onload = res; state.img.onerror = rej; state.img.src = url; });

  state.exif = await readExif(file).catch(() => ({}));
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
    state.faces = await detectFaces(state.img, setBusy);
    for (const f of state.faces) f.thumb = faceThumb(state.img, f.box);
    $('harderBtn').hidden = false;
  } catch (e) {
    console.error(e);
    alert('Face detection failed: ' + e.message);
  }
  setBusy('');
  update();
}

function setBusy(text) { $('busy').textContent = text || ''; }

// ---------- matching ----------

function update() {
  if (state.tree && state.faces.length) {
    const faces = state.faces.map((f, i) => (state.strangers.has(i) ? { ...f, age: null, ageRange: null } : f));
    state.result = matchFaces(faces, state.tree, {
      dateText: $('dateText').value,
      placeText: $('placeText').value,
      occasion: $('occasion').value,
      coord: state.exif.lat != null ? { lat: state.exif.lat, lon: state.exif.lon } : null,
      anchors: state.anchors,
      excluded: state.excluded,
      strangers: state.strangers,
      likeness: Object.keys(state.memory).length ? likeness : null,
    });
  } else state.result = null;
  render();
}

// ---------- rendering ----------

function render() {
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
        <div class="title">${i + 1}. ${esc(p.name)} <span class="est">${esc(lifespanText(p))}</span></div>
        <div class="est">${estimateText(f)}${p.birth ? ` · actual age then ≈ ${Math.max(0, Math.round(yr.mean - p.birth.mid))}${yr.sd >= 3 ? ` (±${Math.round(yr.sd)})` : ''}` : ''}</div>
        ${f.rememberedAs ? '<div class="est">Face saved for future photos.</div>' : ''}
        <div class="foot"><button data-act="undo" data-i="${i}">Undo</button>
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
      const ref = $('showPortraits').checked ? c.person.photos?.[0]?.url : null;
      return `<li class="cand${res.bestGuess === c ? ' best' : ''}">
        <div class="bar" style="width:${(c.prob / maxP) * 100}%"></div>
        <div class="row">
          ${ref ? `<img class="ref" src="${esc(ref)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}
          <div><span class="nm">${esc(c.person.name)}</span> <span class="ls">${esc(lifespanText(c.person))}</span>
          <div class="why">${why}</div></div>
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
      ${f.note ? `<div class="est">${esc(f.note)}</div>` : ''}
      <div class="edit">
        Age <input type="text" data-act="age" data-i="${i}" value="${f.ageRange ? esc(f.ageText || fmtRange(f.ageRange)) : ''}" placeholder="${(() => { const r = ageRange(f); return r ? fmtRange(r) : 'e.g. 30–45'; })()}" title="Type what you know: 35, 30–45, 40s, late 30s, child, teen, elderly, 60+, under 10">
        <select data-act="gender" data-i="${i}">
          <option value="">${(f.manualGender ? f.detGender : f.gender) && (f.manualGender ? f.detGender : f.gender) !== 'unknown' ? `as detected (${f.manualGender ? f.detGender : f.gender})` : 'gender?'}</option>
          <option value="male" ${f.manualGender && f.gender === 'male' ? 'selected' : ''}>male</option>
          <option value="female" ${f.manualGender && f.gender === 'female' ? 'selected' : ''}>female</option>
        </select>
      </div></div></div>
      <ol class="cands">${cands}
        <li class="cand unk"><span>Someone not in this tree</span><span class="pct">${pct(res.unknownProb)}</span>
          <button data-act="stranger" data-i="${i}">That's it</button></li>
      </ol>
      <div class="pick">Or <input list="peopleList" data-act="pick" data-i="${i}" placeholder="search the tree by name…"></div>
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
    const gap = k === 0 ? 'oldest' : Math.round(x.gap) < 3 ? 'about the same' : `~${Math.round(x.gap)} yrs younger`;
    return `<button type="button" class="relchip" data-i="${x.face}"><b>${x.face + 1}</b>${name} <span class="note">${gap}</span></button>`;
  }).join('<span class="relarrow">›</span>');
  el.innerHTML = `<strong>Relative ages</strong> <span class="note">(faces compared with each other; gaps are rough)</span><div class="relrow">${chips}</div>`;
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
  if (occ && occ !== 'other') {
    const top = state.facts?.occasions?.[0];
    text += top && top.chance >= 0.4 ? ` Probably the ${occ === 'wedding' ? 'wedding' : occ === 'funeral' ? 'funeral' : 'birth'}: ${top.text}.` : ` A ${occ === 'baby' ? 'new baby' : occ}.`;
  }
  for (const part of state.facts ? captionParts(state.facts, $('dateText').value, $('placeText').value) : []) text += ` ${part}.`;
  c.textContent = text;
}

// ---------- events ----------

function select(i, scroll) {
  state.selected = i;
  renderOverlay();
  document.querySelectorAll('.card').forEach((el) => el.classList.toggle('sel', +el.dataset.i === i));
  if (scroll) $(`card-${i}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

$('cards').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-act]');
  const card = e.target.closest('.card[data-i]');
  if (card && !btn && !e.target.closest('input,select')) select(+card.dataset.i, false);
  if (!btn) return;
  const i = +btn.dataset.i, pid = btn.dataset.p;
  const f = state.faces[i];
  switch (btn.dataset.act) {
    case 'yes': confirm(i, pid); return;
    case 'fscircle': { const p = state.tree.people.get(pid); circleOut(p, 2, true, true); return; }
    case 'fsfamily': { const p = state.tree.people.get(pid); fetchFamily(p.fsid, p.name); return; }
    case 'no': {
      const s = state.excluded.get(i) || new Set(); s.add(pid); state.excluded.set(i, s); break;
    }
    case 'undo': forget(f); state.anchors.delete(i); break;
    case 'stranger': state.strangers.add(i); break;
    case 'unstranger': state.strangers.delete(i); break;
    case 'remove': removeFace(i); return;
  }
  update();
});

function confirm(i, pid) {
  // A person can only be one face in a photo.
  for (const [fi, p] of state.anchors) if (p === pid && fi !== i) { forget(state.faces[fi]); state.anchors.delete(fi); }
  state.anchors.set(i, pid);
  state.strangers.delete(i);
  remember(state.faces[i], pid);
  update();
  // Circle out from them on FamilySearch: their relatives are the likeliest other faces.
  const p = state.tree.people.get(pid);
  if (p?.fsid) circleOut(p);
}

function removeFace(i) {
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
  } else if (el.dataset.act === 'pick') {
    const p = pickedPerson(el.value);
    if (p) { confirm(i, p.id); return; }
    el.setCustomValidity('Pick a name from the list'); el.reportValidity(); return;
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
  $('harderBtn').disabled = true;
  try {
    const more = await detectFaces(state.img, setBusy, { thorough: true });
    const overlaps = (a, b) => {
      const x = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
      const y = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
      return (x * y) / Math.min(a[2] * a[3], b[2] * b[3]) > 0.4;
    };
    let added = 0;
    for (const f of more) {
      if (state.faces.some((g) => overlaps(g.box, f.box))) continue;
      f.thumb = faceThumb(state.img, f.box);
      state.faces.push(f); added++;
    }
    setBusy('');
    if (!added) { $('harderBtn').textContent = 'No more faces found'; }
    update();
  } catch (e) { console.error(e); alert('Search failed: ' + e.message); setBusy(''); }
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
    setBusy('Reading that face…');
    try {
      const f = await analyzeBox(state.img, box);
      f.thumb = faceThumb(state.img, f.box);
      state.faces.push(f);
      update();
      select(state.faces.length - 1, true);
    } catch (err) { console.error(err); alert('Could not read that face: ' + err.message); }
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
  if (b.dataset.kact === 'face') dropFace(key, JSON.parse(b.dataset.e));
  else if (window.confirm(`Forget every saved face of ${state.memory[key]?.name || 'this person'}?`)) {
    delete state.memory[key];
    for (const f of state.faces) if (f.rememberedAs === key) delete f.rememberedAs;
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
  if (!window.confirm('Forget the saved tree, every saved face and your FamilySearch login and searches in this browser?')) return;
  forgetFamilySearch();
  for (const k of Object.values(KEY)) localStorage.removeItem(k);
  idb('delete');
  idb('delete', undefined, 'faces');
  state.memory = {};
  for (const f of state.faces) delete f.rememberedAs;
  saveMemory();
  update();
});

// ---------- saved tree and known faces (IndexedDB, one record each) ----------

function idb(op, value, store = 'tree') {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('kinlens', 2);
    open.onupgradeneeded = () => {
      for (const name of ['tree', 'faces']) if (!open.result.objectStoreNames.contains(name)) open.result.createObjectStore(name);
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(store, op === 'get' ? 'readonly' : 'readwrite');
      const st = tx.objectStore(store);
      const req = op === 'get' ? st.get('current') : op === 'put' ? st.put(value, 'current') : st.delete('current');
      tx.oncomplete = () => { db.close(); resolve(req.result); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}

// ---------- start ----------

// Saved tree: IndexedDB; older versions kept it in localStorage, so move it over once.
async function restoreTree() {
  await loadMemory();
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
}
restoreTree();
initFamilySearch({
  getTree: () => (state.tree ? { text: state.gedText, name: state.gedName, count: state.tree.people.size } : null),
  loadTree: (text, name) => loadTree(text, name),
}).then((on) => { if (on && state.faces.length) render(); });
loadModels().catch((e) => console.warn('model preload failed', e)); // start loading while the user picks files

// For testing from the console / automation.
window.kinlens = { state, loadTree, loadPhoto, update };
