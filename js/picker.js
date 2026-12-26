// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
// The drop-down of people under a name box (any input with data-people). Our own rather than the
// browser's <datalist>, which closes too soon, isn't searchable by part of each name, and in some
// browsers only fills the box in. Choosing someone puts them in the box and sends "change".
const SHOWN = 60;
const words = (s) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').split(/[\s\-'’.,()]+/).filter(Boolean);

/** People for whom every word typed starts a word of their name, or their ID. */
export function matching(people, text, idText) {
  const typed = words(text);
  return people.filter((p) => {
    const id = idText(p).toLowerCase();
    if (text.trim() && id.startsWith(text.trim().toLowerCase())) return true;
    const name = words(p.name);
    return typed.every((w) => name.some((n) => n.startsWith(w)));
  });
}

/** people(): everyone, in list order. value(p): what goes in the box. find(text): the person a full name or ID means. */
export function setupPicker({ people, value, find, idText, detail }) {
  const menu = document.createElement('div');
  menu.id = 'peopleMenu'; menu.className = 'peoplemenu'; menu.hidden = true;
  menu.setAttribute('role', 'listbox'); menu.setAttribute('aria-label', 'People in the tree');
  let box = null, found = [], at = -1;

  function close() {
    if (!box) return;
    box.setAttribute('aria-expanded', 'false'); box.removeAttribute('aria-activedescendant');
    box = null; at = -1; menu.hidden = true;
  }
  function place() {
    if (!box) return;
    if (!box.isConnected) { close(); return; }
    const r = box.getBoundingClientRect(), below = innerHeight - r.bottom - 12, above = r.top - 12;
    if (r.bottom < 0 || r.top > innerHeight) { close(); return; }
    const up = below < 180 && above > below;
    const width = Math.min(Math.max(r.width, 280), innerWidth - 16);
    menu.style.width = `${width}px`;
    menu.style.left = `${Math.max(8, Math.min(r.left, innerWidth - width - 8))}px`;
    menu.style.maxHeight = `${Math.min(300, up ? above : below)}px`;
    menu.style.top = up ? 'auto' : `${r.bottom + 4}px`;
    menu.style.bottom = up ? `${innerHeight - r.top + 4}px` : 'auto';
  }
  function mark(i) {
    at = i;
    [...menu.querySelectorAll('[role=option]')].forEach((o, k) => o.setAttribute('aria-selected', k === i));
    const o = menu.querySelector('[aria-selected=true]');
    if (o) { box.setAttribute('aria-activedescendant', o.id); o.scrollIntoView({ block: 'nearest' }); } else box.removeAttribute('aria-activedescendant');
  }
  function show(input) {
    const all = people();
    if (!all.length) return;
    if (box && box !== input) close();
    box = input;
    // Someone already chosen: offer everyone again, as when the box is empty.
    const chosen = find(box.value); // once: it reads the whole tree
    found = chosen ? [chosen, ...all.filter((p) => p !== chosen)] : matching(all, box.value, idText);
    menu.replaceChildren(...found.slice(0, SHOWN).map((p, i) => {
      const o = document.createElement('div'), b = document.createElement('strong');
      o.id = `person-${i}`; o.dataset.n = i; o.setAttribute('role', 'option'); o.setAttribute('aria-selected', 'false');
      b.textContent = p.name; o.append(b, ` ${detail(p)}`);
      return o;
    }));
    const rest = found.length - SHOWN;
    if (rest > 0 || !found.length) {
      const n = document.createElement('p');
      n.textContent = found.length ? `and ${rest.toLocaleString()} more. Type more of the name.` : 'Nobody in the tree has that name.';
      menu.append(n);
    }
    // Inside an open dialog, anything outside it is covered.
    const home = box.closest('dialog') || document.body;
    if (menu.parentNode !== home) home.append(menu);
    menu.hidden = false; menu.scrollTop = 0; at = -1;
    box.setAttribute('aria-expanded', 'true'); box.removeAttribute('aria-activedescendant');
    place();
  }
  function choose(p) {
    const input = box;
    close();
    input.value = value(p);
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  const isBox = (e) => e.target.matches?.('input[data-people]');
  document.addEventListener('focusin', (e) => {
    if (!isBox(e)) return;
    for (const [k, v] of [['role', 'combobox'], ['aria-autocomplete', 'list'], ['aria-controls', 'peopleMenu'], ['autocomplete', 'off']]) e.target.setAttribute(k, v);
    show(e.target);
  });
  document.addEventListener('click', (e) => { if (isBox(e) && !box) show(e.target); });
  document.addEventListener('focusout', (e) => { if (e.target === box) close(); });
  document.addEventListener('input', (e) => { if (isBox(e)) show(e.target); });
  document.addEventListener('keydown', (e) => {
    if (!isBox(e)) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!box) { show(e.target); return; }
      const n = Math.min(found.length, SHOWN);
      if (n) mark(e.key === 'ArrowDown' ? (at + 1) % n : (at <= 0 ? n : at) - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault(); // or the browser sends its own "change" as well
      const full = find(e.target.value);
      if (!box) show(e.target);
      if (!box) return;
      if (at >= 0) choose(found[at]);
      else if (full) choose(full);
      else if (found.length === 1) choose(found[0]);
    } else if (e.key === 'Escape' && box) { e.preventDefault(); e.stopPropagation(); close(); }
  }, true);
  // Pressing the mouse on the list must not take the cursor out of the box, which would close it.
  menu.addEventListener('mousedown', (e) => e.preventDefault());
  menu.addEventListener('click', (e) => { const o = e.target.closest('[role=option]'); if (o && box) choose(found[+o.dataset.n]); });
  addEventListener('scroll', (e) => { if (e.target !== menu) place(); }, true);
  addEventListener('resize', place);
}
