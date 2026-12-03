import { store } from './store.js';
import { compressPhoto } from './photos.js';
import { isConfigured, supa, syncNow, isAutoSyncDue, lastSyncAt, pendingCount } from './sync.js';
import { createMapView, solveCalibration, gpsToGrid, averagePosition, getCalibration, setCalibration, nearby, nearbyNet } from './map.js';

const $ = (sel, root = document) => root.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PAGE = 60;
const STATUS = { N: 'Not started', A: 'In progress', C: 'Completed' };
const todayISO = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const fmtDate = d => d ? new Date(d + (d.length === 10 ? 'T00:00:00' : '')).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '–';
const fmtTime = d => d ? new Date(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'never';
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
  const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16); }));

const state = {
  tab: 'activities',
  activities: [], byId: new Map(), dataDate: '',
  local: new Map(),   // activity_id -> latest local entry
  localEl: new Map(), // activity|element -> latest local element entry
  rollCache: new Map(),
  net: null,
  remote: new Map(),  // activity_id -> latest server entry
  f: loadFilters(),
  limit: PAGE,
  user: null,
  syncing: false, syncError: null,
};

function loadFilters() {
  try { return { area: '', building: '', trade: '', q: '', chip: 'due', ...JSON.parse(localStorage.getItem('filters') || '{}') }; }
  catch { return { area: '', building: '', trade: '', q: '', chip: 'due' }; }
}
function saveFilters() { try { localStorage.setItem('filters', JSON.stringify(state.f)); } catch { /* private mode */ } }

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.timer); toast.timer = setTimeout(() => t.classList.remove('show'), 2800);
}

// Network activities (manholes, duct banks, pipes...) are tracked per element and
// rolled up to the P6 activity, weighted by each element's amount.
const elKey = (actId, elId) => `${actId}|${elId}`;
function elState(el, actId) {
  const base = el.a.find(x => x[0] === actId);
  let cur = { pct: base ? base[2] : 0, start: base?.[3] || null, finish: base?.[4] || null, at: null, source: 'tracking sheet', w: base ? base[1] : 0 };
  const r = state.remote.get(elKey(actId, el.k));
  if (r) cur = { ...cur, pct: Number(r.pct_complete), start: r.actual_start, finish: r.actual_finish, at: r.recorded_at, source: r.recorded_by || 'team' };
  const l = state.localEl.get(elKey(actId, el.k));
  if (l && (!cur.at || l.recorded_at > cur.at)) cur = { ...cur, pct: l.pct_complete, start: l.actual_start, finish: l.actual_finish, at: l.recorded_at, source: 'me', local: !l.synced };
  cur.status = cur.finish || cur.pct >= 100 ? 'C' : (cur.start || cur.pct > 0 ? 'A' : 'N');
  return cur;
}
function rollup(a) {
  if (state.rollCache.has(a.id)) return state.rollCache.get(a.id);
  const parts = state.net.byAct.get(a.id).map(el => ({ el, s: elState(el, a.id) }));
  const allZero = parts.every(p => !p.s.w);
  const W = parts.reduce((t, p) => t + (allZero ? 1 : p.s.w), 0) || 1;
  const pct = parts.reduce((t, p) => t + (allZero ? 1 : p.s.w) * Math.min(100, p.s.pct), 0) / W;
  const starts = parts.map(p => p.s.start).filter(Boolean).sort();
  const allDone = parts.every(p => p.s.finish);
  const fin = allDone ? parts.map(p => p.s.finish).sort().pop() : null;
  const at = parts.map(p => p.s.at).filter(Boolean).sort().pop() || null;
  const cur = { pct: Math.round(pct * 10) / 10, start: starts[0] || null, finish: fin, at, source: 'elements', local: parts.some(p => p.s.local), parts };
  cur.status = cur.finish || cur.pct >= 100 ? 'C' : (cur.start || cur.pct > 0 ? 'A' : 'N');
  state.rollCache.set(a.id, cur);
  return cur;
}

// Current progress = newest of: P6 data date, team's latest synced update, this phone's latest update.
function current(a) {
  if (state.net?.byAct.has(a.id)) return rollup(a);
  let cur = { pct: a.p, start: a.as, finish: a.af, at: null, source: 'P6' };
  const r = state.remote.get(a.id);
  if (r) cur = { pct: Number(r.pct_complete), start: r.actual_start, finish: r.actual_finish, at: r.recorded_at, source: r.recorded_by || 'team' };
  const l = state.local.get(a.id);
  if (l && !l._el && (!cur.at || l.recorded_at > cur.at)) cur = { pct: l.pct_complete, start: l.actual_start, finish: l.actual_finish, at: l.recorded_at, source: 'me', local: !l.synced };
  cur.status = cur.finish || cur.pct >= 100 ? 'C' : (cur.start || cur.pct > 0 ? 'A' : 'N');
  return cur;
}

async function loadLocal() {
  const entries = await store.all('entries');
  state.local.clear(); state.localEl.clear(); state.rollCache.clear();
  for (const e of entries) {
    const m = e.element_id ? state.localEl : state.local;
    const k = e.element_id ? elKey(e.activity_id, e.element_id) : e.activity_id;
    const prev = m.get(k);
    if (!prev || e.recorded_at > prev.recorded_at) m.set(k, e);
    if (e.element_id) state.local.set(e.activity_id, state.local.get(e.activity_id) || { ...e, _el: true });
  }
  state.remote = new Map((await store.all('remote')).map(r => [r.element_id ? elKey(r.activity_id, r.element_id) : r.activity_id, r]));
}

// ---------- Sync status ----------
async function refreshSyncButton() {
  const n = await pendingCount();
  const dot = $('#syncDot'), label = $('#syncLabel');
  dot.className = 'dot' + (state.syncing ? ' busy' : '') + (state.syncError ? ' error' : n ? ' pending' : '');
  label.textContent = state.syncing ? 'Syncing…' : !isConfigured ? (n ? `Demo (${n})` : 'Demo') : n ? `Sync (${n})` : 'Synced';
}

async function runSync({ auto = false } = {}) {
  if (state.syncing) return;
  if (!isConfigured) { if (!auto) toast('Demo mode: updates stay on this phone until the server is set up.'); return; }
  state.syncing = true; state.syncError = null; refreshSyncButton();
  try {
    const res = await syncNow(msg => { $('#syncLabel').textContent = msg; });
    await loadLocal();
    toast(res.uploaded ? `Synced ${res.uploaded} update${res.uploaded > 1 ? 's' : ''}` : 'Up to date');
  } catch (e) {
    state.syncError = e.message;
    if (!auto || navigator.onLine) toast(e.message);
  } finally {
    state.syncing = false; refreshSyncButton(); render();
  }
}

async function maybeAutoSync() {
  if (isConfigured && state.user && navigator.onLine && await isAutoSyncDue()) runSync({ auto: true });
}

// ---------- Views ----------
function uniq(list, key) { return [...new Set(list.map(x => x[key]).filter(Boolean))].sort(); }

function filtered() {
  const { area, building, trade, q, chip } = state.f;
  const today = todayISO();
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return state.activities.filter(a => {
    if (area && a.a !== area) return false;
    if (building && a.b !== building) return false;
    if (trade && a.t !== trade) return false;
    if (words.length) {
      const hay = (a.id + ' ' + a.n + ' ' + a.w).toLowerCase();
      if (!words.every(w => hay.includes(w))) return false;
    }
    if (chip !== 'all' && !words.length) { // a search looks across every status
      const c = current(a);
      if (chip === 'due' && !(c.status !== 'C' && a.ps && a.ps <= today)) return false;
      if (chip === 'A' && c.status !== 'A') return false;
      if (chip === 'N' && c.status !== 'N') return false;
      if (chip === 'C' && c.status !== 'C') return false;
      if (chip === 'mine' && !state.local.has(a.id)) return false;
    }
    return true;
  });
}

function options(values, selected, label) {
  return `<option value="">${label}</option>` + values.map(v => `<option ${v === selected ? 'selected' : ''}>${esc(v)}</option>`).join('');
}

function activityCard(a) {
  const c = current(a);
  return `<button class="card" type="button" data-open="${esc(a.id)}">
    <div class="id">${esc(a.id)}</div>
    <div class="name">${esc(a.n)}</div>
    <div class="meta">
      <span class="tag ${c.status}">${STATUS[c.status]} · ${Math.round(c.pct)}%</span>
      <span>${esc(a.b || a.a)}</span>
      <span>${fmtDate(a.ps)} → ${fmtDate(a.pf)}</span>
      ${c.local ? '<span class="tag local">Not synced</span>' : ''}
    </div>
    <div class="bar"><i style="width:${Math.min(100, c.pct)}%"></i></div>
  </button>`;
}

function renderActivities() {
  const f = state.f;
  const inArea = f.area ? state.activities.filter(a => a.a === f.area) : state.activities;
  const inBuilding = f.building ? inArea.filter(a => a.b === f.building) : inArea;
  const list = filtered();
  const chips = [['due', 'Due now'], ['A', 'In progress'], ['N', 'Not started'], ['C', 'Completed'], ['mine', 'Updated by me'], ['all', 'All']];
  $('#view').innerHTML = `
    <div class="filters">
      <input type="search" id="q" placeholder="Search activity ID or name" value="${esc(f.q)}" autocomplete="off">
      <select id="fArea">${options(uniq(state.activities, 'a'), f.area, 'All areas')}</select>
      <div class="row">
        <select id="fBuilding">${options(uniq(inArea, 'b'), f.building, 'All buildings')}</select>
        <select id="fTrade">${options(uniq(inBuilding, 't'), f.trade, 'All trades')}</select>
      </div>
      <div class="chips">${chips.map(([k, l]) => `<button type="button" data-chip="${k}" class="${f.chip === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    </div>
    <div class="count">${list.length.toLocaleString()} activit${list.length === 1 ? 'y' : 'ies'}${f.chip === 'due' && !f.q.trim() ? ' planned to have started by today and not finished' : ''}</div>
    <div class="list">${list.slice(0, state.limit).map(activityCard).join('') || '<div class="empty">No activities match these filters.</div>'}</div>
    ${list.length > state.limit ? `<button class="btn more" id="more" type="button">Show more (${(list.length - state.limit).toLocaleString()} left)</button>` : ''}`;

  const set = (k, v, reset = []) => { f[k] = v; reset.forEach(r => f[r] = ''); state.limit = PAGE; saveFilters(); render(); };
  $('#fArea').onchange = e => set('area', e.target.value, ['building', 'trade']);
  $('#fBuilding').onchange = e => set('building', e.target.value, ['trade']);
  $('#fTrade').onchange = e => set('trade', e.target.value);
  let tmr; $('#q').oninput = e => { clearTimeout(tmr); tmr = setTimeout(() => { f.q = e.target.value; state.limit = PAGE; saveFilters(); render(); $('#q').focus(); const v = $('#q').value; $('#q').setSelectionRange(v.length, v.length); }, 250); };
  $('#view').querySelectorAll('[data-chip]').forEach(b => b.onclick = () => set('chip', b.dataset.chip));
  $('#more')?.addEventListener('click', () => { state.limit += PAGE; render(); });
}

async function renderUpdates() {
  const entries = (await store.all('entries')).sort((a, b) => b.recorded_at.localeCompare(a.recorded_at));
  const pending = entries.filter(e => !e.synced);
  const last = await lastSyncAt();
  const row = e => {
    const a = state.byId.get(e.activity_id) || { n: '(activity not in list)' };
    return `<div class="card" ${e.element_id ? `data-elact="${esc(e.element_id)}" data-act="${esc(e.activity_id)}"` : `data-open="${esc(e.activity_id)}"`} role="button" tabindex="0">
      <div class="id">${esc(e.activity_id)} · ${fmtTime(e.recorded_at)}</div>
      <div class="name">${e.element_id ? esc(state.net.byKey.get(e.element_id)?.n || e.element_id) + ' · ' : ''}${esc(a.n)}</div>
      <div class="meta">
        <span class="tag ${e.synced ? 'synced' : 'local'}">${e.synced ? 'Synced' : 'Waiting to sync'}</span>
        <span>${e.pct_complete}%</span>
        <span>Start ${fmtDate(e.actual_start)}</span><span>Finish ${fmtDate(e.actual_finish)}</span>
        ${e.photo_count ? `<span>${e.photo_count} photo${e.photo_count > 1 ? 's' : ''}</span>` : ''}
      </div>
      ${!e.synced ? `<div style="margin-top:8px"><button class="btn" type="button" data-del="${esc(e.id)}">Delete</button></div>` : ''}
    </div>`;
  };
  $('#view').innerHTML = `
    <div class="section" style="margin-bottom:12px">
      <div><b>${pending.length}</b> update${pending.length === 1 ? '' : 's'} waiting to sync · last sync ${fmtTime(last)}</div>
      <button class="btn primary block" id="syncHere" type="button">Sync now</button>
    </div>
    <div class="list">${entries.map(row).join('') || '<div class="empty">You have not recorded any progress yet.</div>'}</div>`;
  $('#syncHere').onclick = () => runSync();
  $('#view').querySelectorAll('[data-elact]').forEach(c => c.addEventListener('click', async ev => { if (ev.target.closest('[data-del]')) return; state._entries = await store.all('entries'); openActivity(c.dataset.act, c.dataset.elact); }));
  $('#view').querySelectorAll('[data-del]').forEach(b => b.onclick = async ev => {
    ev.stopPropagation();
    if (!confirm('Delete this update? It has not been synced yet.')) return;
    const e = entries.find(x => x.id === b.dataset.del);
    for (let i = 0; i < (e.photo_count || 0); i++) await store.del('photos', `${e.id}/${i}`);
    await store.del('entries', e.id); await loadLocal(); refreshSyncButton(); render();
  });
}

async function renderSettings() {
  const last = await lastSyncAt();
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  $('#view').innerHTML = `<div class="settings">
    <div class="section"><h3>Account</h3>
      <div>${isConfigured ? (state.user ? `Signed in as <b>${esc(state.user.email)}</b>` : 'Not signed in') : 'Demo mode. Updates stay on this phone until the server is set up.'}</div>
      ${isConfigured && state.user ? '<button class="btn" id="signOut" type="button">Sign out</button>' : ''}
    </div>
    <div class="section"><h3>Sync</h3>
      <div>Last sync: <b>${fmtTime(last)}</b></div>
      <div class="hint">The app syncs by itself once a day when you open it with internet. Use Sync now any time, for example before leaving site.</div>
      <button class="btn primary" id="syncHere" type="button">Sync now</button>
    </div>
    <div class="section"><h3>Site map</h3>
      <div id="calInfo" class="hint">Checking calibration…</div>
      <button class="btn" id="calBtn" type="button">Calibrate map</button>
    </div>
    <div class="section"><h3>Schedule data</h3>
      <div>${state.activities.length.toLocaleString()} site activities from the P6 update of <b>${fmtDate(state.dataDate)}</b>.</div>
    </div>
    ${standalone ? '' : `<div class="section"><h3>Add to home screen</h3>
      <div class="hint"><b>iPhone (Safari):</b> tap the Share button, then "Add to Home Screen".<br>
      <b>Android (Chrome):</b> tap the ⋮ menu, then "Install app" or "Add to Home screen".</div></div>`}
  </div>`;
  $('#syncHere').onclick = () => runSync();
  $('#calBtn').onclick = startCalibration;
  getCalibration().then(c => { const el = $('#calInfo'); if (el) el.textContent = c ? `Calibrated ${fmtTime(c.savedAt)} (points ${c.gridDist.toFixed(0)} m apart). Recalibrate only if "Near me" looks wrong.` : 'Not calibrated yet. Stand at two known points on site to line up GPS with the drawing.'; });
  $('#signOut')?.addEventListener('click', async () => {
    if (await pendingCount() && !confirm('Some updates are not synced yet. They stay on this phone. Sign out anyway?')) return;
    await supa.auth.signOut(); state.user = null; render();
  });
}

function renderLogin() {
  $('#tabs').hidden = true;
  $('#view').innerHTML = `<form class="login" id="loginForm">
    <h1>Sign in</h1>
    <div class="hint">Use the email and password your project admin gave you.</div>
    <input type="email" id="email" placeholder="Email" autocomplete="username" required>
    <input type="password" id="password" placeholder="Password" autocomplete="current-password" required>
    <div class="err" id="loginErr"></div>
    <button class="btn primary" type="submit">Sign in</button>
  </form>`;
  $('#loginForm').onsubmit = async e => {
    e.preventDefault();
    $('#loginErr').textContent = '';
    const { data, error } = await supa.auth.signInWithPassword({ email: $('#email').value.trim(), password: $('#password').value });
    if (error) { $('#loginErr').textContent = navigator.onLine ? error.message : 'No internet. Signing in needs a connection the first time.'; return; }
    state.user = data.user; render(); maybeAutoSync();
  };
}

function render() {
  if (isConfigured && !state.user) return renderLogin();
  $('#tabs').hidden = false;
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === state.tab));
  document.body.classList.toggle('map-mode', state.tab === 'map');
  if (state.tab !== 'map') state.mapView = null;
  if (state.tab === 'activities') renderActivities();
  else if (state.tab === 'map') renderMap();
  else if (state.tab === 'updates') renderUpdates();
  else renderSettings();
}

// ---------- Activity sheet: record progress ----------
function openActivity(id, elId = null) {
  const a = state.byId.get(id);
  if (!a) return;
  const isNet = state.net?.byAct.has(a.id);
  if (isNet && !elId) return openActivityElements(a);
  const el = elId ? state.net.byKey.get(elId) : null;
  const c = el ? elState(el, a.id) : current(a);
  const sheet = $('#sheet');
  const photos = []; // { blob, url }
  sheet.innerHTML = `
    <div class="head"><div style="flex:1"><div class="id" style="font-size:12px;color:var(--muted)">${esc(a.id)}</div><h2>${el ? esc(el.n) + ' · ' : ''}${esc(a.n)}</h2>${el ? `<div class="hint">Progress for this ${esc(el.t.toLowerCase())} only. The P6 activity % is worked out from all its elements.</div>` : ''}</div>
      <button class="close" type="button" aria-label="Close">×</button></div>
    <form class="body" id="entryForm" novalidate>
      <dl class="facts">
        <dt>Area</dt><dd>${esc(a.a)}</dd>
        <dt>Building</dt><dd>${esc(a.b)}</dd>
        <dt>Trade</dt><dd>${esc(a.t)}</dd>
        <dt>WBS</dt><dd>${esc(a.w)}</dd>
        <dt>Planned</dt><dd>${fmtDate(a.ps)} → ${fmtDate(a.pf)}</dd>
        ${a.q ? `<dt>Quantity</dt><dd>${a.q.toLocaleString()} ${esc(a.u || '')}</dd>` : ''}
        <dt>Now</dt><dd><span class="tag ${c.status}">${STATUS[c.status]} · ${Math.round(c.pct)}%</span>
          <span class="hint">${c.source === 'P6' ? 'from P6 ' + fmtDate(state.dataDate) : c.source === 'tracking sheet' ? 'from tracking sheet ' + fmtDate(state.net.dataDate) : 'updated ' + fmtTime(c.at) + ' by ' + esc(c.source)}</span></dd>
        ${el ? `<dt>Network</dt><dd>${esc(el.net)} · ${esc(el.g)}</dd>` : ''}
      </dl>
      <div class="two">
        <label class="field">Actual start<input type="date" id="aStart" value="${esc(c.start || '')}" max="${todayISO()}"></label>
        <label class="field">Actual finish<input type="date" id="aFinish" value="${esc(c.finish || '')}" max="${todayISO()}"></label>
      </div>
      <label class="field">% complete
        <div class="pct"><input type="range" id="pctRange" min="0" max="100" step="5" value="${Math.round(c.pct)}">
        <input type="number" id="pct" min="0" max="100" step="0.5" inputmode="decimal" value="${c.pct}"></div>
        <div class="quick">${[0, 25, 50, 75, 100].map(v => `<button type="button" data-pct="${v}">${v}%</button>`).join('')}</div>
      </label>
      <div class="field" style="display:grid;gap:6px"><b style="font-size:14px">Photos</b>
        <div class="thumbs" id="thumbs"></div>
        <div class="photo-add">
          <label class="btn">📷 Take photo<input type="file" id="cam" accept="image/*" capture="environment"></label>
          <label class="btn">🖼 From gallery<input type="file" id="gal" accept="image/*" multiple></label>
        </div>
      </div>
      <label class="field">Note <span class="hint">optional</span><textarea id="note" placeholder="e.g. waiting for inspection, rebar 80% fixed"></textarea></label>
      <div class="err" id="formErr"></div>
      <button class="btn primary block" type="submit" id="saveBtn">Save update</button>
      ${historyHtml(a.id, elId)}
    </form>`;

  const pct = $('#pct', sheet), range = $('#pctRange', sheet), start = $('#aStart', sheet), finish = $('#aFinish', sheet);
  const setPct = v => { pct.value = v; range.value = v; if (Number(v) > 0 && !start.value) start.value = todayISO(); if (Number(v) >= 100 && !finish.value) finish.value = todayISO(); };
  range.oninput = () => setPct(range.value);
  pct.oninput = () => { range.value = pct.value; };
  sheet.querySelectorAll('[data-pct]').forEach(b => b.onclick = () => setPct(b.dataset.pct));
  finish.onchange = () => { if (finish.value) setPct(100); };

  const drawThumbs = () => {
    $('#thumbs', sheet).innerHTML = photos.map((p, i) => `<figure><img src="${p.url}" alt=""><button type="button" data-rm="${i}" aria-label="Remove">×</button></figure>`).join('');
    sheet.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { URL.revokeObjectURL(photos[b.dataset.rm].url); photos.splice(Number(b.dataset.rm), 1); drawThumbs(); });
  };
  const addFiles = async files => {
    for (const file of files) {
      try { const blob = await compressPhoto(file); photos.push({ blob, url: URL.createObjectURL(blob) }); }
      catch { toast('Could not read that photo'); }
    }
    drawThumbs();
  };
  $('#cam', sheet).onchange = e => { addFiles([...e.target.files]); e.target.value = ''; };
  $('#gal', sheet).onchange = e => { addFiles([...e.target.files]); e.target.value = ''; };

  const close = () => { photos.forEach(p => URL.revokeObjectURL(p.url)); sheet.close(); };
  $('.close', sheet).onclick = close;

  $('#entryForm', sheet).onsubmit = async e => {
    e.preventDefault();
    const err = $('#formErr', sheet);
    const p = Number(pct.value);
    const today = todayISO();
    const problem =
      Number.isNaN(p) || p < 0 || p > 100 ? '% complete must be between 0 and 100.' :
      finish.value && !start.value ? 'Enter the actual start before the actual finish.' :
      finish.value && finish.value < start.value ? 'Actual finish cannot be before actual start.' :
      (start.value > today || finish.value > today) ? 'Dates cannot be in the future.' :
      p > 0 && !start.value ? 'Enter the actual start date for work that has started.' :
      finish.value && p < 100 ? 'A finished activity must be 100%.' :
      p >= 100 && !finish.value ? 'Enter the actual finish date for 100% complete.' : '';
    if (problem) { err.textContent = problem; return; }
    err.textContent = '';
    $('#saveBtn', sheet).disabled = true;
    $('#saveBtn', sheet).textContent = 'Saving…';
    const pos = await getPosition();
    const entry = {
      id: uuid(), activity_id: a.id, element_id: elId || null,
      actual_start: start.value || null, actual_finish: finish.value || null, pct_complete: p,
      note: $('#note', sheet).value.trim(), photo_count: photos.length,
      lat: pos?.lat ?? null, lng: pos?.lng ?? null, gps_accuracy_m: pos?.acc ?? null,
      recorded_at: new Date().toISOString(), synced: false, user_email: state.user?.email || null,
    };
    for (let i = 0; i < photos.length; i++) await store.put('photos', photos[i].blob, `${entry.id}/${i}`);
    await store.put('entries', entry);
    await loadLocal();
    close();
    refreshSyncButton(); render();
    toast('Saved on this phone. It will upload at the next sync.');
  };
  sheet.showModal();
}

function historyHtml(id, elId = null) {
  const mine = [...(state._entries || [])].filter(e => e.activity_id === id && (e.element_id || null) === elId);
  if (!mine.length) return '';
  return `<div class="field" style="display:grid;gap:6px"><b style="font-size:14px">My earlier updates</b><div class="history">${
    mine.map(e => `<div class="item">${fmtTime(e.recorded_at)} · ${e.pct_complete}% · ${e.synced ? 'synced' : 'not synced'}${e.note ? ' · ' + esc(e.note) : ''}</div>`).join('')}</div></div>`;
}

function getPosition() {
  if (!navigator.geolocation) return Promise.resolve(null);
  return new Promise(resolve => {
    const done = v => { clearTimeout(t); resolve(v); };
    const t = setTimeout(() => resolve(null), 6000);
    navigator.geolocation.getCurrentPosition(
      p => done({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }),
      () => done(null), { enableHighAccuracy: true, timeout: 5500, maximumAge: 60000 });
  });
}

function elCard(el, actId) {
  const s = elState(el, actId);
  return `<button class="card" type="button" data-elact="${esc(el.k)}" data-act="${esc(actId)}">
    <div class="name">${esc(el.n)}</div>
    <div class="meta"><span class="tag ${s.status}">${STATUS[s.status]} · ${Math.round(s.pct)}%</span><span>${esc(el.t)}</span>
      ${s.local ? '<span class="tag local">Not synced</span>' : ''}${!el.p && !el.l ? '<span>not on map</span>' : el.ax ? '<span>approx. on map</span>' : ''}</div>
    <div class="bar"><i style="width:${Math.min(100, s.pct)}%"></i></div></button>`;
}
function bindElCards(sheet) {
  sheet.querySelectorAll('[data-elact]').forEach(b => b.onclick = async () => {
    state._entries = await store.all('entries'); sheet.close(); openActivity(b.dataset.act, b.dataset.elact);
  });
}
function openActivityElements(a) {
  const c = current(a);
  const sheet = $('#sheet');
  sheet.innerHTML = `<div class="head"><div style="flex:1"><div class="id" style="font-size:12px;color:var(--muted)">${esc(a.id)}</div><h2>${esc(a.n)}</h2>
      <div class="hint">Tracked per element. Tap an element to update it. ${STATUS[c.status]} · ${c.pct}% overall, weighted by amount.</div></div>
    <button class="close" type="button" aria-label="Close">×</button></div>
    <div class="body"><dl class="facts"><dt>Planned</dt><dd>${fmtDate(a.ps)} → ${fmtDate(a.pf)}</dd>
      <dt>Actual</dt><dd>${fmtDate(c.start)} → ${fmtDate(c.finish)}</dd></dl>
      <div class="list">${c.parts.map(p => elCard(p.el, a.id)).join('')}</div></div>`;
  $('.close', sheet).onclick = () => sheet.close();
  bindElCards(sheet);
  sheet.showModal();
}
function openNetElement(el) {
  const sheet = $('#sheet');
  const acts = el.a.map(x => state.byId.get(x[0])).filter(Boolean);
  const done = acts.filter(a => elState(el, a.id).status === 'C').length;
  sheet.innerHTML = `<div class="head"><div style="flex:1"><h2>${esc(el.n)}</h2>
      <div class="hint">${esc(el.t)} · ${esc(el.net)} · ${esc(el.g)}${el.ax ? ' · position approximate' : ''}. ${done} of ${acts.length} activities complete.</div></div>
    <button class="close" type="button" aria-label="Close">×</button></div>
    <div class="body"><div class="list">${acts.map(a => {
      const s = elState(el, a.id);
      return `<button class="card" type="button" data-elact="${esc(el.k)}" data-act="${esc(a.id)}">
        <div class="id">${esc(a.id)}</div><div class="name">${esc(a.n.split('#')[0])}</div>
        <div class="meta"><span class="tag ${s.status}">${STATUS[s.status]} · ${Math.round(s.pct)}%</span>${s.local ? '<span class="tag local">Not synced</span>' : ''}</div>
        <div class="bar"><i style="width:${Math.min(100, s.pct)}%"></i></div></button>`;
    }).join('')}</div></div>`;
  $('.close', sheet).onclick = () => sheet.close();
  bindElCards(sheet);
  sheet.showModal();
}
function netElProgress(el) {
  const parts = el.a.filter(x => state.byId.has(x[0])).map(x => ({ w: x[1], s: elState(el, x[0]) }));
  if (!parts.length) return null;
  const allZero = parts.every(p => !p.w), W = parts.reduce((t, p) => t + (allZero ? 1 : p.w), 0);
  return parts.reduce((t, p) => t + (allZero ? 1 : p.w) * Math.min(100, p.s.pct), 0) / W;
}
function colorForPct(p) {
  if (p == null) return '#7b8794';
  return p >= 99.9 ? PROGRESS_COLORS[3][1] : p >= 50 ? PROGRESS_COLORS[2][1] : p > 0 ? PROGRESS_COLORS[1][1] : PROGRESS_COLORS[0][1];
}

// ---------- Site map ----------
const PROGRESS_COLORS = [[0, '#9aa5b1', 'Not started'], [1, '#f0a640', 'Started'], [50, '#e0c341', 'Over half'], [100, '#2e9e5b', 'Complete']];
function elementProgress(e) {
  const list = e.ids.map(id => state.byId.get(id)).filter(Boolean);
  if (!list.length) return null;
  return list.reduce((s, a) => s + Math.min(100, current(a).pct), 0) / list.length;
}
function colorFor(e) {
  const p = elementProgress(e);
  if (p == null) return '#7b8794';
  if (p >= 99.9) return PROGRESS_COLORS[3][1];
  if (p >= 50) return PROGRESS_COLORS[2][1];
  if (p > 0) return PROGRESS_COLORS[1][1];
  return PROGRESS_COLORS[0][1];
}

async function loadMapData() {
  if (!state.map) state.map = await (await fetch('data/map.json')).json();
  return state.map;
}

async function renderMap() {
  const map = await loadMapData();
  if (state.tab !== 'map') return;
  $('#view').innerHTML = `<div class="map-wrap" id="mapWrap">
    <div id="mapHost" style="position:absolute;inset:0"></div>
    <div class="map-banner" id="mapBanner" hidden></div>
    <div class="map-legend">${PROGRESS_COLORS.map(([, c, l]) => `<div><i style="background:${c}"></i>${l}</div>`).join('')}</div>
    <div class="map-tools"><button class="btn primary" id="nearMe" type="button">📍 Near me</button></div>
  </div>`;
  const top = document.querySelector('.topbar').getBoundingClientRect().height + ($('#banner').hidden ? 0 : $('#banner').getBoundingClientRect().height);
  $('#mapWrap').style.setProperty('--top', top + 'px');
  state.mapView = createMapView($('#mapHost'), {
    bounds: map.bounds, elements: map.elements, images: map.images, colorFor,
    network: state.net.elements.filter(e => e.p || e.l), colorForNet: el => colorForPct(netElProgress(el)),
    onTapNet: el => openNetElement(el),
    onTapElement: e => { state.mapView.highlight(e.id); openElement(e); },
    onTapPoint: (x, y) => state.calib?.onTap?.(x, y),
  });
  window.__mapView = state.mapView; // handy for testing
  $('#nearMe').onclick = nearMe;
  if (state.calib) drawCalibBanner();
}

function openElement(e) {
  const acts = e.ids.map(id => state.byId.get(id)).filter(Boolean);
  const p = elementProgress(e);
  const sheet = $('#sheet');
  sheet.innerHTML = `<div class="head"><div style="flex:1"><h2>${esc(e.label)}</h2>
      <div class="hint">${acts.length} activities · average ${p == null ? '–' : Math.round(p) + '%'}</div></div>
      <button class="close" type="button" aria-label="Close">×</button></div>
    <div class="body"><div class="list">${acts.sort((x, y) => (x.ps || '').localeCompare(y.ps || '')).map(activityCard).join('') || '<div class="empty">No P6 activities are linked to this structure.</div>'}</div></div>`;
  $('.close', sheet).onclick = () => sheet.close();
  sheet.querySelectorAll('[data-open]').forEach(b => b.addEventListener('click', ev => { ev.stopPropagation(); sheet.close(); state._entries = state._entries || []; store.all('entries').then(en => { state._entries = en; openActivity(b.dataset.open); }); }));
  sheet.showModal();
}

async function nearMe() {
  const cal = await getCalibration();
  if (!cal) { toast('The map is not calibrated yet. Go to Settings > Calibrate map.'); return; }
  const btn = $('#nearMe'); btn.disabled = true; btn.textContent = 'Finding you…';
  try {
    const pos = await averagePosition(4);
    const [x, y] = gpsToGrid(cal, pos.lat, pos.lng);
    state.mapView?.showMe(x, y, pos.acc);
    state.mapView?.centerOn(x, y, Math.max(60, pos.acc * 6));
    const near = nearby(state.map.elements, x, y, Math.max(pos.acc, 5) + 10).slice(0, 8);
    const nearNet = nearbyNet(state.net.elements, x, y, Math.max(pos.acc, 5) + 5).slice(0, 10);
    const sheet = $('#sheet');
    sheet.innerHTML = `<div class="head"><div style="flex:1"><h2>Near you</h2><div class="hint">GPS accuracy about ±${Math.round(pos.acc)} m. Closest first.</div></div>
      <button class="close" type="button" aria-label="Close">×</button></div>
      <div class="body"><div class="list">${near.map(({ e, d }) => {
        const p = elementProgress(e);
        return `<button class="card" type="button" data-elid="${e.id}"><div class="name">${esc(e.label)}</div>
          <div class="meta"><span>${d < 0.5 ? 'You are inside its footprint' : Math.round(d) + ' m away'}</span><span>${e.ids.length} activities</span><span>${p == null ? '' : Math.round(p) + '% average'}</span></div></button>`;
      }).join('')}${nearNet.map(({ e, d }) => {
        const p = netElProgress(e);
        return `<button class="card" type="button" data-netid="${esc(e.k)}"><div class="name">${esc(e.n)}</div>
          <div class="meta"><span>${esc(e.t)}</span><span>${Math.round(d)} m away</span><span>${p == null ? '' : Math.round(p) + '%'}</span></div></button>`;
      }).join('')}${near.length + nearNet.length ? '' : '<div class="empty">Nothing mapped within reach. You may be on a road or outside the mapped area.</div>'}</div></div>`;
    $('.close', sheet).onclick = () => sheet.close();
    sheet.querySelectorAll('[data-netid]').forEach(b => b.onclick = () => { sheet.close(); openNetElement(state.net.byKey.get(b.dataset.netid)); });
    sheet.querySelectorAll('[data-elid]').forEach(b => b.onclick = () => { const e = state.map.elements.find(z => z.id === b.dataset.elid); sheet.close(); state.mapView?.highlight(e.id); openElement(e); });
    sheet.showModal();
  } catch (err) { toast(err.message); }
  finally { if ($('#nearMe')) { btn.disabled = false; btn.textContent = '📍 Near me'; } }
}

// Calibration: two points, each tapped on the map and measured by GPS on site.
function startCalibration() {
  state.calib = { step: 1, points: [], tap: null };
  state.calib.onTap = (x, y) => { if (state.calib.busy) return true; state.calib.tap = [x, y]; state.mapView.pins([...state.calib.points.map((p, i) => ({ x: p.grid[0], y: p.grid[1], label: i + 1 })), { x, y, label: state.calib.step }]); drawCalibBanner(); return true; };
  state.tab = 'map'; render();
}

function drawCalibBanner() {
  const c = state.calib, b = $('#mapBanner');
  if (!b) return;
  b.hidden = false;
  if (c.result) {
    const r = c.result, ok = r.scale > 0.95 && r.scale < 1.05;
    b.innerHTML = `<div><b>Check the calibration.</b> Distance between the points: ${r.gridDist.toFixed(1)} m on the drawing, ${r.gpsDist.toFixed(1)} m by GPS.
      Grid rotated ${r.rotation.toFixed(1)}° from north.</div>
      ${ok ? '<div class="hint">The distances agree, so the points look right.</div>' : '<div class="err">The distances differ by more than 5%. One point was probably tapped in the wrong place. Start again.</div>'}
      <div class="row"><button class="btn primary" id="cSave" type="button" ${ok ? '' : 'disabled'}>Save for everyone</button><button class="btn" id="cAgain" type="button">Start again</button><button class="btn" id="cCancel" type="button">Cancel</button></div>`;
    $('#cSave').onclick = saveCalibration;
    $('#cAgain').onclick = startCalibration;
  } else {
    b.innerHTML = `<div><b>Calibrate map, point ${c.step} of 2.</b> ${c.step === 1
      ? 'Stand on a spot you can find exactly on the drawing, such as a foundation corner.'
      : 'Walk to a second spot far from the first, ideally 100 m or more away.'} Zoom in and tap that spot on the map, then measure.</div>
      <div class="row"><button class="btn primary" id="cMeasure" type="button" ${c.tap && !c.busy ? '' : 'disabled'}>${c.busy || 'Measure GPS here'}</button><button class="btn" id="cCancel" type="button">Cancel</button></div>`;
    $('#cMeasure').onclick = measurePoint;
  }
  $('#cCancel').onclick = () => { state.calib = null; render(); };
}

async function measurePoint() {
  const c = state.calib;
  c.busy = 'Hold still…'; drawCalibBanner();
  try {
    const pos = await averagePosition(12, (n, acc) => { c.busy = `Measuring… ±${Math.round(acc)} m`; drawCalibBanner(); });
    c.points.push({ grid: c.tap, gps: [pos.lat, pos.lng], acc: pos.acc });
    c.tap = null; c.busy = null;
    if (c.points.length === 2) c.result = solveCalibration(c.points[0], c.points[1]);
    else c.step = 2;
  } catch (err) { c.busy = null; toast(err.message); }
  drawCalibBanner();
}

async function saveCalibration() {
  const c = state.calib;
  const cal = { ...c.result, points: c.points, savedAt: new Date().toISOString() };
  await setCalibration(cal);
  if (isConfigured && navigator.onLine) {
    const { error } = await supa.from('map_calibration').insert({ points: c.points });
    if (error) toast('Saved on this phone only. Only reviewers can save it for everyone: ' + error.message);
    else toast('Calibration saved for everyone');
  } else toast('Calibration saved on this phone');
  state.calib = null; render();
}

// ---------- Boot ----------
async function boot() {
  document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => { state.tab = b.dataset.tab; render(); window.scrollTo(0, 0); });
  document.addEventListener('click', async e => {
    const el = e.target.closest('[data-open]');
    if (el && !e.target.closest('[data-del]')) { state._entries = await store.all('entries'); openActivity(el.dataset.open); }
  });
  $('#syncBtn').onclick = () => runSync();
  if (!isConfigured) { const b = $('#banner'); b.hidden = false; b.textContent = 'Demo mode: not connected to the server yet. Updates are kept on this phone.'; }

  $('#view').innerHTML = '<div class="empty">Loading activities…</div>';
  const res = await fetch('data/activities.json');
  const data = await res.json();
  state.activities = data.activities; state.dataDate = data.dataDate;
  state.byId = new Map(state.activities.map(a => [a.id, a]));
  const net = await (await fetch('data/network.json')).json();
  const byAct = new Map();
  for (const el of net.elements) for (const x of el.a) { if (!byAct.has(x[0])) byAct.set(x[0], []); byAct.get(x[0]).push(el); }
  state.net = { ...net, byAct, byKey: new Map(net.elements.map(e => [e.k, e])) };
  await loadLocal();

  if (isConfigured) {
    const { data: { session } } = await supa.auth.getSession();
    state.user = session?.user || null;
    supa.auth.onAuthStateChange((_ev, s) => { state.user = s?.user || null; });
  }
  render();
  refreshSyncButton();
  maybeAutoSync();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') maybeAutoSync(); });
  window.addEventListener('online', maybeAutoSync);
  setInterval(maybeAutoSync, 15 * 60 * 1000);

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
}

boot().catch(err => { $('#view').innerHTML = `<div class="empty">Could not start: ${esc(err.message)}</div>`; });
