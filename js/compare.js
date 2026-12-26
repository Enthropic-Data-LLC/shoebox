// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
// A person's other pictures, beside the face being matched, to decide by eye.

import { cosine, usable } from './catalog.js';
import { bornText, idText } from './gedcom.js';
import { ageLine, moved } from './ageorder.js';
import { photos, preview, savePerson } from './folder.js';
import { FEW, fetchFor, isReading, place, taggedPictures, unreadFor } from './learn.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const GROUPS = 12; // group pictures shown at once

let app = null;
let now = null; // { pid, key, face (index in the open photo, or null) }

// How many pictures of someone there are to look at, without contacting anyone.
export function pictureCount(person) {
  const saved = app.state.memory[person.key]?.faces.length || 0;
  return saved + taggedPictures(person.key).length + unreadFor(person).length;
}

// The pictures someone was already named in, other than face f of the open photo: most like f first.
export function namedIn(key, f = null) {
  const like = (x) => (f?.embedding && usable(x) ? cosine(f.embedding, x.e) : -1);
  return (app.state.memory[key]?.faces || []).filter((x) => !x.wait && !(f && x.pic === app.state.hash && x.faceId === f.id))
    .sort((a, b) => like(b) - like(a));
}

export function openCompare(pid, face = null) {
  const p = app.state.tree?.people.get(pid);
  if (!p) return;
  now = { pid, key: p.key, face };
  $('cmpWhole').hidden = true;
  $('cmpMsg').textContent = '';
  renderCompare();
  if (!$('cmpDialog').open) $('cmpDialog').showModal();
  $('cmpDialog').scrollTop = 0;
}

const boxStyle = (box, w, h) => `left:${(box[0] / w) * 100}%;top:${(box[1] / h) * 100}%;width:${(box[2] / w) * 100}%;height:${(box[3] / h) * 100}%`;

export function renderCompare() {
  if (!now) return;
  const p = app.state.tree?.people.get(now.pid);
  if (!p) { $('cmpDialog').close(); return; }
  const f = now.face == null ? null : app.state.faces[now.face];
  const settled = f && app.state.anchors.has(now.face);
  $('cmpName').textContent = p.name;
  $('cmpLife').textContent = `${bornText(p)} · ${idText(p)}`;
  $('cmpFace').hidden = !f;
  if (f) {
    $('cmpFaceImg').src = f.thumb;
    $('cmpFaceText').textContent = `Face ${now.face + 1} in this photo`;
    $('cmpYes').hidden = $('cmpNo').hidden = $('cmpCancel').hidden = settled;
    $('cmpYes').textContent = `✓ This is ${p.given || p.name}`;
  }
  const like = (x) => (f?.embedding && usable(x) ? cosine(f.embedding, x.e) : null);
  const entry = app.state.memory[now.key];
  const here = (x) => !!f && x.pic === app.state.hash && x.faceId === f.id; // this very face
  const line = ageLine((entry?.faces || []).filter((x) => !x.wait), entry?.order, p, (x) => (photos.get(x.pic) || x).date);
  const sure = line.map((l) => l.x), wait = (entry?.faces || []).filter((x) => x.wait && !here(x)).sort((a, b) => (like(b) ?? -1) - (like(a) ?? -1));
  const best = sure.filter((x) => !here(x) && like(x) > 0.3).sort((a, b) => like(b) - like(a))[0];
  const about = (l) => (l.dated ? (photos.get(l.x.pic) || l.x).date : l.age == null ? '' : `about ${Math.round(l.age / 5) * 5 || 'a baby'}${l.year ? ` (c. ${Math.round(l.year)})` : ''}`);
  const aged = ({ x, clash }, l) => `<button type="button" class="ctile aged${here(x) ? ' here' : ''}" data-cact="whole" data-id="${esc(x.id)}" aria-label="${esc(`${about(l)}. Left and right arrow keys move it.`)}" title="${esc([x.photo, sure.length > 1 ? 'Drag to where it belongs by age' : ''].filter(Boolean).join('\n'))}">
      ${x.thumb ? `<img src="${esc(x.thumb)}" alt="" draggable="false">` : '<span class="nothumb">no picture</span>'}
      <span class="note">${esc(about(l))}</span>
      ${here(x) ? '<span class="tag">this photo</span>' : x === best && sure.length > 1 ? '<span class="tag">closest match</span>' : ''}${clash ? '<span class="tag bad">date disagrees</span>' : ''}</button>`;
  const tile = (x) => `<button type="button" class="ctile" data-cact="whole" data-id="${esc(x.id)}" title="${esc([x.photo, x.date].filter(Boolean).join(' · '))}">
      ${x.thumb ? `<img src="${esc(x.thumb)}" alt="">` : '<span class="nothumb">no picture</span>'}
      <span class="note">${esc(x.date || (x.age != null ? `looks about ${Math.round(x.age / 5) * 5}` : ''))}</span></button>`;
  $('cmpAge').hidden = sure.length < 2;
  $('cmpAgeText').textContent = entry?.order?.ids.length ? 'Youngest to oldest, in your order. Drag to change it.' : 'Youngest to oldest, as far as Shoebox can tell. Drag any that are out of place.';
  $('cmpAgeReset').hidden = !entry?.order?.ids.length;
  if (!drag) $('cmpSure').innerHTML = sure.length ? line.map((l) => aged(l, l)).join('')
    : `<p class="note">No confirmed pictures of ${esc(p.name)} yet.</p>`;
  $('cmpWaitBox').hidden = !wait.length;
  $('cmpWait').innerHTML = wait.map(tile).join('');

  const groups = taggedPictures(now.key);
  $('cmpGroupBox').hidden = !groups.length;
  $('cmpGroupTitle').textContent = `Which one is ${p.given || p.name}?`;
  $('cmpGroups').innerHTML = groups.slice(0, GROUPS).map((g) => `<figure class="cgroup" data-ref="${esc(g.ref)}"><div class="cpic"></div>
      <figcaption class="note">${esc(g.title || '')}</figcaption></figure>`).join('') + (groups.length > GROUPS ? `<p class="note">…and ${plural(groups.length - GROUPS, 'more')}.</p>` : '');
  groups.slice(0, GROUPS).forEach((g, k) => {
    preview(g.ref).then((v) => {
      const el = $('cmpGroups').children[k]?.querySelector('.cpic');
      if (!el || $('cmpGroups').children[k].dataset.ref !== g.ref) return;
      el.innerHTML = v ? `<img src="${esc(v.src)}" alt="">` + g.faces.map((x, i) => `<button type="button" class="cbox" data-cact="place" data-ref="${esc(g.ref)}" data-i="${i}" style="${boxStyle(x.box, v.w, v.h)}" title="This is ${esc(p.name)}" aria-label="Face ${i + 1}: this is ${esc(p.name)}"></button>`).join('')
        : g.faces.map((x, i) => `<button type="button" class="ctile" data-cact="place" data-ref="${esc(g.ref)}" data-i="${i}"><img src="${esc(x.thumb)}" alt="Face ${i + 1}"></button>`).join('');
    });
  });

  const more = unreadFor(p);
  $('cmpMore').hidden = !more.length || isReading();
  $('cmpMore').textContent = `Get ${more.length > FEW ? `${FEW} of ${plural(more.length, 'more picture')}` : plural(more.length, 'more picture')} from ${esc([...new Set(more.map((x) => new URL(x.url).hostname))].slice(0, 2).join(' and '))}`;
}

// ---------- putting the pictures in age order ----------

let drag = null; // { el, ghost, x, y, on } while a picture is held

const shown = () => [...$('cmpSure').querySelectorAll('.aged')].map((el) => el.dataset.id);

function saveOrder(ids) {
  const entry = app.state.memory[now?.key];
  if (!entry) return;
  entry.order = { at: Date.now(), ids };
  savePerson(now.key);
  app.changed(); // saves, dates the open photo again and redraws
}

function endDrag(keep) {
  const d = drag;
  if (!d) return;
  drag = null;
  d.ghost?.remove();
  d.el.classList.remove('held');
  if (!d.on) return;
  // The click that ends a drag isn't a request to see the picture.
  addEventListener('click', (e) => { e.stopPropagation(); e.preventDefault(); }, { capture: true, once: true, signal: AbortSignal.timeout(50) });
  if (keep && shown().join() !== d.was) saveOrder(shown()); else renderCompare();
}

function initDrag() {
  const box = $('cmpSure');
  box.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('.aged');
    if (!el || e.button || drag || shown().length < 2) return;
    drag = { el, id: e.pointerId, x: e.clientX, y: e.clientY, on: false, was: shown().join() };
  });
  addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.on) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
      const r = drag.el.getBoundingClientRect();
      drag.on = true; drag.dx = drag.x - r.left; drag.dy = drag.y - r.top;
      drag.ghost = drag.el.cloneNode(true);
      drag.ghost.classList.add('ghost'); drag.ghost.removeAttribute('data-id'); drag.ghost.classList.remove('aged');
      $('cmpDialog').append(drag.ghost); // the dialog is on top of everything else
      drag.el.classList.add('held');
    }
    drag.ghost.style.left = `${e.clientX - drag.dx}px`; drag.ghost.style.top = `${e.clientY - drag.dy}px`;
    const over = document.elementFromPoint(e.clientX, e.clientY)?.closest('#cmpSure .aged');
    if (!over || over === drag.el) return;
    const r = over.getBoundingClientRect();
    if (e.clientX < r.left + r.width / 2) over.before(drag.el); else over.after(drag.el);
  });
  addEventListener('pointerup', (e) => { if (drag?.id === e.pointerId) endDrag(true); });
  addEventListener('pointercancel', (e) => { if (drag?.id === e.pointerId) endDrag(false); });
  $('cmpDialog').addEventListener('cancel', (e) => { if (drag?.on) { e.preventDefault(); endDrag(false); } }); // Esc
  box.addEventListener('keydown', (e) => {
    const el = e.target.closest('.aged'), step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!el || !step) return;
    e.preventDefault();
    const ids = shown(), id = el.dataset.id, to = ids.indexOf(id) + step;
    if (to < 0 || to >= ids.length) return;
    saveOrder(moved(ids, id, to));
    [...box.querySelectorAll('.aged')].find((x) => x.dataset.id === id)?.focus();
  });
  $('cmpAgeReset').addEventListener('click', () => saveOrder([]));
}

async function showWhole(id) {
  const x = app.state.memory[now.key]?.faces.find((y) => y.id === id);
  if (!x) return;
  const own = x.pic && photos.get(x.pic);
  const v = await preview(x.pic || x.ref || '');
  const box = own ? own.faces.find((f) => f.id === x.faceId)?.box : x.box;
  $('cmpWhole').hidden = false;
  $('cmpWhole').innerHTML = v ? `<div class="cpic"><img src="${esc(v.src)}" alt="">${box ? `<span class="cbox on" style="${boxStyle(box, v.w, v.h)}"></span>` : ''}</div>
      <p class="note">${esc([x.photo, x.date].filter(Boolean).join(' · '))}</p>`
    : '<p class="note">Only the face was kept from this picture.</p>';
  $('cmpWhole').scrollIntoView({ block: 'nearest' });
}

export function initCompare(hooks) {
  app = hooks;
  for (const id of ['cmpClose', 'cmpCancel']) $(id).addEventListener('click', () => $('cmpDialog').close());
  // A click outside the popup closes it too, if it also began outside (not a drag that ended there).
  let outside = false;
  const isOutside = (e) => {
    const r = $('cmpDialog').getBoundingClientRect();
    return e.target === $('cmpDialog') && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom);
  };
  $('cmpDialog').addEventListener('pointerdown', (e) => { outside = isOutside(e); });
  $('cmpDialog').addEventListener('click', (e) => { if (outside && isOutside(e)) $('cmpDialog').close(); });
  $('cmpDialog').addEventListener('close', () => { endDrag(false); now = null; });
  initDrag();
  $('cmpYes').addEventListener('click', () => { const { face, pid } = now; $('cmpDialog').close(); app.confirm(face, pid); });
  $('cmpNo').addEventListener('click', () => { const { face, pid } = now; $('cmpDialog').close(); app.reject(face, pid); });
  $('cmpMore').addEventListener('click', () => fetchFor(app.state.tree.people.get(now.pid)));
  $('cmpDialog').addEventListener('click', (e) => {
    const b = e.target.closest('[data-cact]');
    if (!b) return;
    if (b.dataset.cact === 'whole') showWhole(b.dataset.id);
    else place(b.dataset.ref, +b.dataset.i, now.key);
  });
}
