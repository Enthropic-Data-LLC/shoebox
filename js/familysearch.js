// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
// FamilySearch downloads, run by the Shoebox server (serve.py + getmyancestors). The page only
// talks to that server; the server talks to FamilySearch. The login token lives in
// sessionStorage, so closing the tab forgets it; the password is never stored by the page.

const $ = (id) => document.getElementById(id);
const TOKEN = 'kinlens.fsLogin';  // sessionStorage: {token, name, fid}
const IDS = 'kinlens.fsIds';      // localStorage: last start IDs (not secret)
const AUTO = 'kinlens.fsAuto';    // localStorage: search around confirmed people? on|off
const CIRCLED = 'kinlens.fsCircled'; // localStorage: {"FSID:ring": time} already searched

let hooks = null;      // { getTree() -> {text, name} | null, loadTree(text, name) }
let available = false;
let pending = null;    // a download waiting for the login to finish
let job = null;        // { id, opts, name, timer, text }

const login = () => { try { return JSON.parse(sessionStorage.getItem(TOKEN)); } catch { return null; } };

export const fsAvailable = () => available;

export async function initFamilySearch(h) {
  hooks = h;
  try {
    const r = await fetch('/api/health');
    available = r.ok && (await r.json()).familysearch === true;
  } catch { available = false; }
  $('fsLine').hidden = !available;
  if (!available) return false;

  for (let i = 1; i <= 10; i++) $('fsUp').add(new Option(String(i), String(i), false, i === 6));
  for (let i = 0; i <= 3; i++) $('fsDown').add(new Option(String(i), String(i), false, i === 2));
  $('fsOpen').addEventListener('click', () => open());
  $('fsClose').addEventListener('click', () => $('fsDialog').close());
  $('fsLogout').addEventListener('click', logout);
  $('fsLogin').addEventListener('submit', (e) => { e.preventDefault(); doLogin(); });
  $('fsForm').addEventListener('submit', (e) => { e.preventDefault(); startFromForm(); });
  $('fsCancel').addEventListener('click', cancel);
  $('fsSave').addEventListener('click', save);
  $('fsAgain').addEventListener('click', () => { job = null; show('fsForm'); });

  $('fsAutoLabel').hidden = false;
  $('fsAuto').checked = localStorage.getItem(AUTO) !== 'off';
  $('fsAuto').addEventListener('change', (e) => localStorage.setItem(AUTO, e.target.checked ? 'on' : 'off'));
  $('fsStripClose').addEventListener('click', () => { $('fsStrip').hidden = true; });
  $('fsStripLogin').addEventListener('click', () => open(() => runCircle()));
  $('fsStripWider').addEventListener('click', () => {
    for (const [fsid, name] of circle.last) circleOut({ fsid, name }, 3, true);
  });
  return true;
}

/** Fetch one person's close family (parents, brothers and sisters, spouses, children) into the tree. */
export function fetchFamily(fsid, name) {
  open({ ids: [fsid], ascend: 1, descend: 2, spouses: true, memories: false, merge: true, what: `${name}'s family` });
}

function show(view) {
  for (const v of ['fsLogin', 'fsForm', 'fsProgress']) $(v).hidden = v !== view;
  const l = login();
  $('fsWho').textContent = l ? `logged in as ${l.name || l.fid}` : '';
  $('fsLogout').hidden = !l;
  if (view === 'fsForm') fillForm();
  if (view === 'fsLogin') setTimeout(() => ($('fsUser').value ? $('fsPass') : $('fsUser')).focus(), 0);
}

function open(preset = null) {
  if (!$('fsDialog').open) $('fsDialog').showModal();
  if (job) return show('fsProgress');          // a download is running or just finished
  if (!login()) { pending = preset; $('fsLoginMsg').textContent = ''; return show('fsLogin'); }
  if (typeof preset === 'function') { $('fsDialog').close(); return preset(); }
  if (preset) return start(preset);
  show('fsForm');
}

function fsTree() {
  const t = hooks.getTree();
  return t && t.text.includes('_FSFTID') ? t : null;
}

function fillForm() {
  const l = login();
  if (!$('fsIds').value) $('fsIds').value = localStorage.getItem(IDS) || l?.fid || '';
  const t = hooks.getTree();
  const fs = fsTree();
  $('fsMerge').disabled = !fs;
  $('fsMerge').checked = !!fs;
  $('fsMergeText').textContent = fs ? `Add to the tree that's loaded (${t.name})`
    : t ? "Add to the tree that's loaded (not possible: it didn't come from FamilySearch, so the download replaces it)"
      : 'Add to the tree that\'s loaded (none loaded)';
  $('fsFormMsg').textContent = '';
}

async function api(path, body) {
  const r = await fetch(path, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const ctype = r.headers.get('Content-Type') || '';
  const data = ctype.startsWith('application/json') ? await r.json() : await r.text();
  if (r.status === 401) {
    sessionStorage.removeItem(TOKEN);
    const err = new Error(data.error || 'Please log in to FamilySearch'); err.login = true; throw err;
  }
  if (!r.ok) throw new Error(data.error || `Server error ${r.status}`);
  return data;
}

async function doLogin() {
  const btn = $('fsLoginBtn');
  btn.disabled = true; btn.textContent = 'Logging in…';
  $('fsLoginMsg').textContent = '';
  try {
    const res = await api('/api/fs/login', { username: $('fsUser').value.trim(), password: $('fsPass').value });
    sessionStorage.setItem(TOKEN, JSON.stringify(res));
    $('fsPass').value = '';
    const p = pending; pending = null;
    if (typeof p === 'function') { $('fsDialog').close(); p(); }
    else if (p) start(p); else show('fsForm');
  } catch (e) {
    $('fsLoginMsg').textContent = e.message;
  } finally {
    btn.disabled = false; btn.textContent = 'Log in';
  }
}

async function logout() {
  const l = login();
  sessionStorage.removeItem(TOKEN);
  if (l) api('/api/fs/logout', { token: l.token }).catch(() => {});
  job = null;
  show('fsLogin');
}

function startFromForm() {
  const ids = $('fsIds').value.toUpperCase().split(/[\s,;]+/).filter(Boolean);
  if (!ids.length) { $('fsFormMsg').textContent = 'Give at least one FamilySearch ID'; return; }
  localStorage.setItem(IDS, ids.join(' '));
  start({
    ids, ascend: +$('fsUp').value, descend: +$('fsDown').value,
    spouses: $('fsSpouses').checked, memories: $('fsPhotos').checked, merge: $('fsMerge').checked && !$('fsMerge').disabled,
  });
}

async function start(opts) {
  const l = login();
  if (!l) { pending = opts; return show('fsLogin'); }
  const base = opts.merge ? fsTree() : null;
  show('fsProgress');
  $('fsStage').textContent = 'Starting…';
  $('fsCounts').textContent = ''; $('fsWait').textContent = ''; $('fsWait').className = 'fsmsg';
  $('fsCancel').hidden = false; $('fsSave').hidden = true; $('fsAgain').hidden = true;
  try {
    const st = await api('/api/fs/jobs', { token: l.token, ...opts, base: base?.text || null });
    job = { id: st.id, opts, name: base ? base.name : `familysearch-${opts.ids.join('_')}.ged`, text: null };
    poll();
  } catch (e) {
    job = null;
    if (e.login) { pending = opts; $('fsLoginMsg').textContent = e.message; return show('fsLogin'); }
    $('fsStage').textContent = 'Could not start';
    $('fsWait').textContent = e.message;
    $('fsCancel').hidden = true; $('fsAgain').hidden = false;
  }
}

const mins = (s) => (s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`);

async function poll() {
  if (!job) return;
  let st;
  const mine = job;
  try { st = await api(`/api/fs/jobs/${job.id}`); }
  catch (e) { if (job !== mine) return; $('fsWait').textContent = e.message; job.timer = setTimeout(poll, 3000); return; }
  if (job !== mine) return; // logged out or forgotten meanwhile
  $('fsStage').textContent = job.opts.what ? `${job.opts.what}: ${st.stage}` : st.stage;
  $('fsCounts').textContent = `${st.people} people · ${st.requests} requests · ${mins(st.elapsed)}` +
    (st.slowdowns ? ` · FamilySearch slowed us down ${st.slowdowns}×` : '');
  $('fsWait').textContent = st.waiting ? 'FamilySearch asked us to slow down. Waiting a moment, then carrying on…' : '';
  if (st.state === 'running') { job.timer = setTimeout(poll, 1000); return; }

  $('fsCancel').hidden = true;
  if (st.state === 'done') {
    $('fsStage').textContent = 'Loading into Shoebox…';
    try {
      const text = await api(`/api/fs/jobs/${job.id}/gedcom`);
      if (job !== mine) return;
      job.text = text;
      const before = hooks.getTree()?.count || 0;
      const count = hooks.loadTree(job.text, job.name);
      $('fsStage').textContent = st.merged ? `Done: added ${Math.max(0, count - before)} people (${count} in the tree now)` : `Done: ${count} people`;
      $('fsWait').className = 'fsmsg ok';
      $('fsWait').textContent = st.missing?.length ? `FamilySearch didn't find ${st.missing.join(', ')}.` : 'The tree is loaded and remembered in this browser.';
      if (st.notice) $('fsWait').textContent += ` ${st.notice}.`;
      $('fsSave').hidden = false;
    } catch (e) {
      $('fsStage').textContent = 'Downloaded, but it would not load';
      $('fsWait').textContent = e.message;
    }
  } else if (st.state === 'cancelled') {
    $('fsStage').textContent = 'Cancelled. Your tree is unchanged.';
  } else {
    $('fsStage').textContent = 'The download failed. Your tree is unchanged.';
    $('fsWait').textContent = st.error || '';
  }
  $('fsAgain').hidden = false;
}

async function cancel() {
  if (!job) return;
  $('fsCancel').disabled = true;
  try { await api(`/api/fs/jobs/${job.id}/cancel`, {}); } catch { /* the poll reports */ }
  $('fsCancel').disabled = false;
}

function save() {
  if (!job?.text) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([job.text], { type: 'text/plain' }));
  a.download = job.name.endsWith('.ged') ? job.name : `${job.name}.ged`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- circling out from confirmed people ----------
// When a face is confirmed, fetch the people around that person on FamilySearch (ring 2:
// grandparents, aunts and uncles, first cousins and their children, brothers and sisters,
// nieces and nephews, children and grandchildren) into the tree. The matcher already favours
// relatives of confirmed people, so the other faces get re-matched against them.
// Ring 3 ("Go wider") adds great-grandparents' descendants: second cousins.

const RINGS = { 2: { ascend: 2, descend: 3, what: 'cousins' }, 3: { ascend: 3, descend: 4, what: 'second cousins' } };
const circle = { queue: new Map(), running: false, last: new Map(), gen: 0 }; // gen: goes up on forget // queue: fsid -> {name, ring}

function circled() { try { return JSON.parse(localStorage.getItem(CIRCLED)) || {}; } catch { return {}; } }

/** "Forget everything": log out (which stops any download) and drop saved IDs and searches. */
export function forgetFamilySearch() {
  const l = login();
  for (const k of [IDS, CIRCLED]) localStorage.removeItem(k);
  sessionStorage.removeItem(TOKEN);
  if (l) api('/api/fs/logout', { token: l.token }).catch(() => {});
  circle.gen++; circle.queue.clear(); circle.last.clear();
  if (job) clearTimeout(job.timer);
  job = null; pending = null;
  for (const id of ['fsIds', 'fsUser', 'fsPass']) $(id).value = '';
  $('fsStrip').hidden = true;
}

function strip(text, { login = false, wider = false } = {}) {
  $('fsStrip').hidden = false;
  $('fsStripText').textContent = text;
  $('fsStripLogin').hidden = !login;
  $('fsStripWider').hidden = !wider;
}

/** Queue a search around a confirmed person; `force` comes from a click, not a confirm. */
export function circleOut(person, ring = 2, force = false, again = false) {
  if (!available || !person.fsid) return;
  if (!force && !$('fsAuto').checked) return;
  // Done before: the tree already has them (unless asked again, e.g. after editing FamilySearch).
  if (!again && circled()[`${person.fsid}:${ring}`]) return;
  const had = circle.queue.get(person.fsid);
  circle.queue.set(person.fsid, { name: person.name, ring: Math.max(ring, had?.ring || 0) });
  runCircle();
}

async function runCircle() {
  if (circle.running || !circle.queue.size) return;
  const names = () => [...circle.queue.values()].map((q) => q.name).join(' and ');
  const l = login();
  if (!l) return strip(`Log in to FamilySearch to search around ${names()} for the other faces.`, { login: true });
  const base = fsTree();
  if (!base) return strip("Your tree didn't come from FamilySearch, so relatives can't be added to it.");
  if (job && !job.text) { setTimeout(runCircle, 3000); return; } // a dialog download is running

  circle.running = true;
  const gen = circle.gen;
  const forgotten = () => gen !== circle.gen;
  const batch = new Map(circle.queue);
  circle.queue.clear();
  const ring = Math.max(...[...batch.values()].map((q) => q.ring));
  const who = [...batch.values()].map((q) => q.name).join(' and ');
  const label = `Searching FamilySearch around ${who} (${RINGS[ring].what})`;
  strip(`${label}…`);
  try {
    let st = await api('/api/fs/jobs', {
      token: l.token, ids: [...batch.keys()], ascend: RINGS[ring].ascend, descend: RINGS[ring].descend,
      spouses: true, memories: false, base: base.text,
    });
    while (st.state === 'running') {
      await new Promise((r) => setTimeout(r, 1500));
      if (forgotten()) break;
      st = await api(`/api/fs/jobs/${st.id}`);
      if (forgotten()) break;
      strip(`${label}: ${st.stage.toLowerCase()}, ${st.people} people` +
        (st.waiting ? ' (FamilySearch asked us to slow down, waiting…)' : ''));
    }
    if (forgotten()) throw new Error('forgotten');
    if (st.state !== 'done') throw new Error(st.error || 'cancelled');
    const now = hooks.getTree();
    if (!now || now.text !== base.text) {
      strip(`The tree changed while searching around ${who}; confirm them again to search again.`);
    } else {
      const text = await api(`/api/fs/jobs/${st.id}/gedcom`);
      if (forgotten()) throw new Error('forgotten');
      const before = now.count;
      const count = hooks.loadTree(text, base.name);
      const added = count - before;
      const done = circled();
      for (const fsid of batch.keys()) done[`${fsid}:${ring}`] = Date.now();
      localStorage.setItem(CIRCLED, JSON.stringify(done));
      circle.last = new Map([...batch].map(([fsid, q]) => [fsid, q.name]));
      strip(added > 0
        ? `Added ${added} relatives of ${who} from FamilySearch; the other faces are re-matched against them.`
        : `FamilySearch had no relatives of ${who} that weren't already in the tree.`, { wider: ring < 3 });
    }
  } catch (e) {
    if (forgotten()) { /* say nothing: the user cleared this search */ }
    else if (e.login) {
      for (const [k, v] of batch) if (!circle.queue.has(k)) circle.queue.set(k, v);
      strip(`Log in to FamilySearch to search around ${who}.`, { login: true });
    } else if (/already running/.test(e.message)) {
      for (const [k, v] of batch) if (!circle.queue.has(k)) circle.queue.set(k, v);
      circle.running = false;
      setTimeout(runCircle, 3000);
      return;
    } else {
      strip(`Searching around ${who} failed: ${e.message}`);
    }
  }
  circle.running = false;
  runCircle(); // anyone confirmed meanwhile
}
