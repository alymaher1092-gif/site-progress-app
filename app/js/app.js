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
  const base = { area: '', building: '', trade: '', net: '', grp: '', el: '', q: '', chip: 'due' };
  try { return { ...base, ...JSON.parse(localStorage.getItem('filters') || '{}') }; }
  catch { return base; }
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

// Network filters (Infra, Raceways...): network type > group > element.
function netType(el) {
  if (/^Valve Chambers/i.test(el.g)) return 'Valve chambers';
  if (/^Raceways/i.test(el.net)) return /duct/i.test(el.t) ? 'Duct banks' : 'Manholes';
  return el.net.replace(/ - (GT|HRSG)-\d+$/i, '').replace(/ (network|networks)$/i, '');
}
function groupLabel(g) {
  const m = /^Part\s*0?(\d+)\s*-?\s*[A-Za-z]+\s*-?\s*\(+\s*(.*?)\s*\)?$/.exec(g);
  return m ? `Group ${m[1]} · ${m[2].replace(/\s*,\s*/g, ', ')}` : g.replace(/^Group 0(\d)/, 'Group $1');
}
const natural = (x, y) => x.localeCompare(y, undefined, { numeric: true });
function netScope(acts) {
  const seen = new Map();
  for (const a of acts) for (const el of state.net.byAct.get(a.id) || []) seen.set(el.k, el);
  return [...seen.values()];
}
function netFilterSets() {
  const { area, building, trade, net, grp } = state.f;
  if (!building) return null;
  const acts = state.activities.filter(a => (!area || a.a === area) && a.b === building && (!trade || a.t === trade));
  const els = netScope(acts);
  if (!els.length) return null;
  const types = [...new Set(els.map(netType))].sort(natural);
  const inType = net ? els.filter(e => netType(e) === net) : els;
  const groups = [...new Set(inType.map(e => e.g))].sort((x, y) => (/^Group/.test(groupLabel(y)) - /^Group/.test(groupLabel(x))) || natural(groupLabel(x), groupLabel(y)));
  const inGroup = grp ? inType.filter(e => e.g === grp) : null;
  return { types, groups, inType, inGroup };
}

function filtered() {
  const { area, building, trade, q, chip, net, grp, el: elKeyF } = state.f;
  const today = todayISO();
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const nf = (net || grp || elKeyF) && building ? netFilterSets() : null;
  const el = elKeyF ? state.net.byKey.get(elKeyF) : null;
  const allowed = el ? new Set(el.a.map(x => x[0])) : nf ? new Set((nf.inGroup || nf.inType).flatMap(e => e.a.map(x => x[0]))) : null;
  return state.activities.filter(a => {
    if (area && a.a !== area) return false;
    if (building && a.b !== building) return false;
    if (trade && a.t !== trade) return false;
    if (allowed && !allowed.has(a.id)) return false;
    if (words.length) {
      const hay = (a.id + ' ' + a.n + ' ' + a.w).toLowerCase();
      if (!words.every(w => hay.includes(w))) return false;
    }
    if (chip !== 'all' && !words.length) { // a search looks across every status
      const c = el ? elState(el, a.id) : current(a);
      if (chip === 'due' && !(c.status !== 'C' && a.ps && a.ps <= today)) return false;
      if (chip === 'rem' && c.status === 'C') return false;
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

function activityCard(a, el = null) {
  const c = el ? elState(el, a.id) : current(a);
  return `<button class="card" type="button" ${el ? `data-elact="${esc(el.k)}" data-act="${esc(a.id)}"` : `data-open="${esc(a.id)}"`}>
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
  const chips = [['due', 'Due now'], ['rem', 'Remaining'], ['A', 'In progress'], ['N', 'Not started'], ['C', 'Completed'], ['mine', 'Updated by me'], ['all', 'All']];
  const nf = netFilterSets();
  const isRw = nf && nf.types.every(t => t === 'Manholes' || t === 'Duct banks');
  const el = f.el ? state.net.byKey.get(f.el) : null;
  const netHtml = !nf ? '' : `<div class="row">
      ${nf.types.length > 1 ? `<select id="fNet"><option value="">${isRw ? 'Manholes & duct banks' : 'All network types'}</option>${nf.types.map(t => `<option ${t === f.net ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>` : ''}
      <select id="fGrp"><option value="">All groups</option>${nf.groups.map(g => `<option value="${esc(g)}" ${g === f.grp ? 'selected' : ''}>${esc(groupLabel(g))}</option>`).join('')}</select>
    </div>
    ${nf.inGroup ? `<select id="fEl"><option value="">${isRw ? (f.net === 'Duct banks' ? 'All duct banks in this group' : f.net === 'Manholes' ? 'All manholes in this group' : 'All manholes & duct banks') : 'All elements in this group'}</option>${[...nf.inGroup].sort((x, y) => natural(x.n, y.n)).map(e => `<option value="${esc(e.k)}" ${e.k === f.el ? 'selected' : ''}>${esc(e.n)}${isRw ? '' : ' · ' + esc(e.t)}</option>`).join('')}</select>` : ''}`;
  $('#view').innerHTML = `
    <div class="filters">
      <input type="search" id="q" placeholder="Search activity ID or name" value="${esc(f.q)}" autocomplete="off">
      <select id="fArea">${options(uniq(state.activities, 'a'), f.area, 'All areas')}</select>
      <div class="row">
        <select id="fBuilding">${options(uniq(inArea, 'b'), f.building, 'All buildings')}</select>
        <select id="fTrade">${options(uniq(inBuilding, 't'), f.trade, 'All trades')}</select>
      </div>
      ${netHtml}
      <div class="chips">${chips.map(([k, l]) => `<button type="button" data-chip="${k}" class="${f.chip === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    </div>
    <div class="count">${list.length.toLocaleString()} activit${list.length === 1 ? 'y' : 'ies'}${f.chip === 'due' && !f.q.trim() ? ' planned to have started by today and not finished' : ''}</div>
    ${el ? `<div class="hint" style="margin:0 2px 8px">Updates here are for <b>${esc(el.n)}</b> only. The P6 activity % is worked out from all its elements.</div>` : ''}
    <div class="list">${list.slice(0, state.limit).map(a => activityCard(a, el)).join('') || '<div class="empty">No activities match these filters.</div>'}</div>
    ${list.length > state.limit ? `<button class="btn more" id="more" type="button">Show more (${(list.length - state.limit).toLocaleString()} left)</button>` : ''}`;

  const set = (k, v, reset = []) => { f[k] = v; reset.forEach(r => f[r] = ''); state.limit = PAGE; saveFilters(); render(); };
  $('#fArea').onchange = e => set('area', e.target.value, ['building', 'trade', 'net', 'grp', 'el']);
  $('#fBuilding').onchange = e => set('building', e.target.value, ['trade', 'net', 'grp', 'el']);
  $('#fTrade').onchange = e => set('trade', e.target.value, ['net', 'grp', 'el']);
  $('#fNet')?.addEventListener('change', e => set('net', e.target.value, ['grp', 'el']));
  $('#fGrp')?.addEventListener('change', e => set('grp', e.target.value, ['el']));
  $('#fEl')?.addEventListener('change', e => set('el', e.target.value));
  bindElCards($('#view'));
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
  if (state.tab !== 'map') state.mapView = null; else if (state.mapView && !state.mapView0) state.mapView0 = state.mapView.view();
  if (state.tab === 'activities') renderActivities();
  else if (state.tab === 'map') renderMap();
  else if (state.tab === 'updates') renderUpdates();
  else if (state.tab === 'concerns') renderConcerns();
  else if (state.tab === 'dashboard') renderDashboard();
  else renderSettings();
}

// ---------- Dashboard ----------
// 1) Whole project, value of work: planned to date from the baseline (value x elapsed share of
//    baseline dates) against earned (value x current %, including site updates on this phone).
// 2) The agreed monthly lookahead target: increment from the start-of-month % to the target %,
//    planned to date spread over the lookahead dates, actual = increment earned so far.
const sar = v => (Math.abs(v) >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : Math.abs(v) >= 1e3 ? Math.round(v / 1e3) + 'k' : Math.round(v)) + ' SAR';
const pc = v => (Math.round(v * 10) / 10) + '%';
const dayMs = d => new Date(d + 'T00:00:00').getTime();
function shareElapsed(start, finish, todayEnd) {
  if (!start || !finish) return 0;
  const s0 = dayMs(start), f0 = dayMs(finish) + 86400000;
  if (todayEnd <= s0) return 0;
  if (todayEnd >= f0) return 1;
  return (todayEnd - s0) / (f0 - s0);
}
async function loadDashData() {
  if (!state.dash) state.dash = await (await fetch('data/dashboard.json')).json();
  return state.dash;
}
function dashRows(list, keyFn) {
  const m = new Map();
  for (const r of list) {
    const k = keyFn(r) || 'Other';
    const t = m.get(k) || { k, total: 0, plan: 0, act: 0 };
    t.total += r.total; t.plan += r.plan; t.act += r.act; m.set(k, t);
  }
  return [...m.values()].sort((x, y) => y.total - x.total);
}
function barRow(t, unitLabel) {
  const pPct = t.total ? t.plan / t.total * 100 : 0, aPct = t.total ? t.act / t.total * 100 : 0;
  const behind = aPct + 0.05 < pPct;
  return `<div class="drow"><div class="top"><b>${esc(t.k)}</b><span>${unitLabel === '%' ? `${pc(aPct)} vs ${pc(pPct)} planned` : `${sar(t.act)} of ${sar(t.total)}`}</span></div>
    <div class="dbar"><i style="width:${Math.min(100, aPct)}%;${behind ? 'background:var(--warn)' : ''}"></i><s style="left:${Math.min(99.5, pPct)}%"></s></div>
    ${unitLabel === '%' ? '' : `<div class="hint">Planned to date ${sar(t.plan)} · ${t.total ? pc(t.act / t.total * 100) : '–'} of target achieved${behind ? ' · behind plan by ' + sar(t.plan - t.act) : ''}</div>`}</div>`;
}
async function renderDashboard() {
  const D = await loadDashData();
  if (state.tab !== 'dashboard') return;
  const today = todayISO(), todayEnd = dayMs(today) + 86400000;
  const view = state.dashView || (state.dashView = { split: 'area' });

  // 1) Overall value of work
  const ov = [];
  for (const [id, [v, bs, bf]] of Object.entries(D.values)) {
    const a = state.byId.get(id); if (!a) continue;
    ov.push({ a, total: v, plan: v * shareElapsed(bs, bf, todayEnd), act: v * Math.min(100, current(a).pct) / 100 });
  }
  const T = dashRows(ov, () => 'Whole project')[0] || { total: 0, plan: 0, act: 0 };
  const spi = T.plan ? T.act / T.plan : 0;

  // 2) Monthly lookahead
  const L = D.lookahead;
  const la = L.rows.map(([id, b, p0, t, st, fi, area, eng, trade]) => {
    const a = state.byId.get(id);
    const cur = a ? Math.min(100, current(a).pct) : p0;
    const inc = b * (t - p0) / 100;
    return { id, a, area, eng, trade, total: inc, plan: inc * shareElapsed(st, fi, todayEnd), act: Math.max(0, Math.min(inc, b * (cur - p0) / 100)), fi };
  });
  const LT = dashRows(la, () => 'all')[0] || { total: 0, plan: 0, act: 0 };
  const monthName = L.month ? new Date(L.month + '-01T00:00:00').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }) : 'Month';
  const splitKey = { area: r => r.area, eng: r => r.eng, trade: r => r.trade }[view.split];
  const behind = la.filter(r => r.plan - r.act > 1).sort((x, y) => (y.plan - y.act) - (x.plan - x.act)).slice(0, 15);

  $('#view').innerHTML = `<div class="dash">
    <div class="section"><h3>Overall progress (value of work)</h3>
      <div class="hint">Planned from the baseline to ${fmtDate(today)}; actual from P6 ${fmtDate(state.dataDate)} plus site updates on this phone.</div>
      <div class="kpis" style="margin-top:8px">
        <div class="kpi"><b>${pc(T.total ? T.act / T.total * 100 : 0)}</b><span>Actual · ${sar(T.act)}</span></div>
        <div class="kpi"><b>${pc(T.total ? T.plan / T.total * 100 : 0)}</b><span>Planned to date · ${sar(T.plan)}</span></div>
        <div class="kpi ${spi >= 0.95 ? 'good' : 'bad'}"><b>${spi.toFixed(2)}</b><span>SPI (actual ÷ planned)</span></div>
        <div class="kpi"><b>${sar(T.total)}</b><span>Total value of work</span></div>
      </div>
      <div class="dkey" style="margin-top:8px"><span><i></i>Actual</span><span><s></s>Planned to date</span></div>
      ${dashRows(ov, r => r.a.a).map(t => barRow(t, '%')).join('')}
    </div>
    <div class="section"><h3>${esc(monthName)} lookahead target</h3>
      <div class="hint">Agreed target from the ${esc(L.name)} sheet: ${la.length.toLocaleString()} activities. Planned to date is spread over each activity's lookahead dates.</div>
      <div class="kpis" style="margin-top:8px">
        <div class="kpi"><b>${sar(LT.total)}</b><span>Month target</span></div>
        <div class="kpi"><b>${sar(LT.plan)}</b><span>Planned to ${fmtDate(today)}</span></div>
        <div class="kpi ${LT.act + 1 >= LT.plan ? 'good' : 'bad'}"><b>${sar(LT.act)}</b><span>Actual so far</span></div>
        <div class="kpi"><b>${pc(LT.total ? LT.act / LT.total * 100 : 0)}</b><span>Of target achieved</span></div>
      </div>
      <div class="chips" style="margin:10px 0 2px">${[['area', 'By area'], ['eng', 'By engineer'], ['trade', 'By trade']].map(([k, l]) => `<button type="button" data-split="${k}" class="${view.split === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div class="dkey"><span><i></i>Actual</span><span><s></s>Planned to date</span><span>bar = month target</span></div>
      ${dashRows(la, splitKey).map(t => barRow(t, 'sar')).join('')}
    </div>
    <div class="section"><h3>Furthest behind the lookahead plan</h3>
      <div class="list">${behind.map(r => r.a ? `<button class="card" type="button" data-open="${esc(r.id)}"><div class="id">${esc(r.id)} · ${esc(r.eng)}</div><div class="name">${esc(r.a.n)}</div>
        <div class="meta"><span class="tag A">${sar(r.plan - r.act)} behind</span><span>target ${sar(r.total)}</span><span>finish ${fmtDate(r.fi)}</span></div></button>` : '').join('') || '<div class="empty">Nothing is behind the plan yet.</div>'}</div>
    </div>
  </div>`;
  $('#view').querySelectorAll('[data-split]').forEach(b => b.onclick = () => { view.split = b.dataset.split; renderDashboard(); });
}

// ---------- Areas of concern ----------
// Anyone can raise a concern, tagged with the areas (and optionally buildings) it affects,
// or as General for all buildings. The person who raised it, or a reviewer, can close it.
async function concernCtx() {
  const [list, people] = await Promise.all([store.all('concerns'), store.get('meta', 'people')]);
  const me = state.user?.id ? people?.[state.user.id] : null;
  return { list: list.sort((x, y) => y.created_at.localeCompare(x.created_at)), people: people || {}, canReview: ['reviewer', 'admin'].includes(me?.role) };
}
const scopeText = c => c.general ? 'General (all buildings)' : [...(c.areas || []), ...(c.buildings || []).map(b => b.split('|')[1] || b)].join(' · ');

async function renderConcerns() {
  const { list, people } = await concernCtx();
  if (state.tab !== 'concerns') return;
  const cf = state.cf || (state.cf = { area: '', status: 'open' });
  const areas = uniq(state.activities, 'a');
  const shown = list.filter(c => (cf.status === 'all' || c.status === cf.status) &&
    (!cf.area || (cf.area === '__general' ? c.general : c.general || (c.areas || []).includes(cf.area))));
  $('#view').innerHTML = `
    <div class="filters">
      <button class="btn primary block" id="newConcern" type="button">＋ New concern</button>
      <select id="cArea"><option value="">All areas</option><option value="__general" ${cf.area === '__general' ? 'selected' : ''}>General (all buildings) only</option>${areas.map(a => `<option ${a === cf.area ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select>
      <div class="chips">${[['open', 'Open'], ['closed', 'Closed'], ['all', 'All']].map(([k, l]) => `<button type="button" data-cs="${k}" class="${cf.status === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    </div>
    <div class="count">${shown.length} concern${shown.length === 1 ? '' : 's'}${cf.area && cf.area !== '__general' ? ' affecting ' + esc(cf.area) + ' (including general ones)' : ''}</div>
    <div class="list">${shown.map(c => `<button class="card" type="button" data-cid="${esc(c.id)}">
      <div class="id">${fmtTime(c.created_at)} · ${esc(people[c.user_id]?.name || (c.isNew ? 'me' : 'team'))}</div>
      <div class="name">${esc(c.title)}</div>
      <div class="meta"><span class="tag ${c.status === 'open' ? 'A' : 'C'}">${c.status === 'open' ? 'Open' : 'Closed'}</span><span>${esc(scopeText(c))}</span>
        ${(c.photo_count || c.photo_paths?.length) ? `<span>${c.photo_count || c.photo_paths.length} photo(s)</span>` : ''}${c.dirty ? '<span class="tag local">Not synced</span>' : ''}</div>
    </button>`).join('') || '<div class="empty">No concerns here yet. They appear after you add one or sync.</div>'}</div>`;
  $('#newConcern').onclick = () => openConcernForm();
  $('#cArea').onchange = e => { cf.area = e.target.value; renderConcerns(); };
  $('#view').querySelectorAll('[data-cs]').forEach(b => b.onclick = () => { cf.status = b.dataset.cs; renderConcerns(); });
  $('#view').querySelectorAll('[data-cid]').forEach(b => b.onclick = () => openConcern(list.find(c => c.id === b.dataset.cid)));
}

function openConcernForm() {
  const sheet = $('#sheet');
  const areas = uniq(state.activities, 'a');
  const sel = { general: false, areas: new Set(), buildings: new Set() };
  const photos = [];
  sheet.innerHTML = `<div class="head"><div style="flex:1"><h2>New area of concern</h2><div class="hint">Saved on this phone, shared with the team at the next sync.</div></div>
      <button class="close" type="button" aria-label="Close">×</button></div>
    <form class="body" id="cForm" novalidate>
      <label class="field">Concern<input id="cTitle" maxlength="200" placeholder="e.g. Clash between duct bank and foundation"></label>
      <label class="field">Details <span class="hint">optional</span><textarea id="cDetails" placeholder="What is the problem, what is needed, who should act"></textarea></label>
      <div class="field" style="display:grid;gap:6px"><b style="font-size:14px">Affected area</b>
        <div class="chips wrap"><button type="button" id="cGeneral">General (all buildings)</button>${areas.map(a => `<button type="button" data-ca="${esc(a)}">${esc(a)}</button>`).join('')}</div>
        <div id="cBuildings"></div>
      </div>
      <div class="field" style="display:grid;gap:6px"><b style="font-size:14px">Photos</b>
        <div class="thumbs" id="thumbs"></div>
        <div class="photo-add">
          <label class="btn">📷 Take photo<input type="file" id="cam" accept="image/*" capture="environment"></label>
          <label class="btn">🖼 From gallery<input type="file" id="gal" accept="image/*" multiple></label>
        </div>
      </div>
      <div class="err" id="formErr"></div>
      <button class="btn primary block" type="submit" id="saveBtn">Save concern</button>
    </form>`;
  const drawScope = () => {
    $('#cGeneral', sheet).classList.toggle('on', sel.general);
    sheet.querySelectorAll('[data-ca]').forEach(b => { b.classList.toggle('on', sel.areas.has(b.dataset.ca)); b.disabled = sel.general; });
    const groups = sel.general ? [] : [...sel.areas].map(a => [a, uniq(state.activities.filter(x => x.a === a), 'b')]);
    $('#cBuildings', sheet).innerHTML = groups.map(([a, bs]) => `<details class="bpick"><summary>${esc(a)}: ${[...sel.buildings].filter(k => k.startsWith(a + '|')).length || 'all'} building(s) <span class="hint">(optional, tap to narrow)</span></summary>
      ${bs.map(b => `<label><input type="checkbox" data-cb="${esc(a + '|' + b)}" ${sel.buildings.has(a + '|' + b) ? 'checked' : ''}> ${esc(b)}</label>`).join('')}</details>`).join('');
    sheet.querySelectorAll('[data-cb]').forEach(c => c.onchange = () => { c.checked ? sel.buildings.add(c.dataset.cb) : sel.buildings.delete(c.dataset.cb); const open = c.closest('details'); drawScope(); [...sheet.querySelectorAll('details.bpick')].find(d => d.querySelector('summary').textContent.startsWith(open.querySelector('summary').textContent.split(':')[0]))?.setAttribute('open', ''); });
  };
  $('#cGeneral', sheet).onclick = () => { sel.general = !sel.general; drawScope(); };
  sheet.querySelectorAll('[data-ca]').forEach(b => b.onclick = () => {
    const a = b.dataset.ca;
    if (sel.areas.has(a)) { sel.areas.delete(a); [...sel.buildings].filter(k => k.startsWith(a + '|')).forEach(k => sel.buildings.delete(k)); } else sel.areas.add(a);
    drawScope();
  });
  const drawThumbs = () => {
    $('#thumbs', sheet).innerHTML = photos.map((p, i) => `<figure><img src="${p.url}" alt=""><button type="button" data-rm="${i}" aria-label="Remove">×</button></figure>`).join('');
    sheet.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { URL.revokeObjectURL(photos[b.dataset.rm].url); photos.splice(Number(b.dataset.rm), 1); drawThumbs(); });
  };
  const addFiles = async files => { for (const file of files) { try { const blob = await compressPhoto(file); photos.push({ blob, url: URL.createObjectURL(blob) }); } catch { toast('Could not read that photo'); } } drawThumbs(); };
  $('#cam', sheet).onchange = e => { addFiles([...e.target.files]); e.target.value = ''; };
  $('#gal', sheet).onchange = e => { addFiles([...e.target.files]); e.target.value = ''; };
  const close = () => { photos.forEach(p => URL.revokeObjectURL(p.url)); sheet.close(); };
  $('.close', sheet).onclick = close;
  $('#cForm', sheet).onsubmit = async e => {
    e.preventDefault();
    const title = $('#cTitle', sheet).value.trim();
    const problem = !title ? 'Describe the concern in a few words.' : !sel.general && !sel.areas.size ? 'Pick the affected area, or General (all buildings).' : '';
    if (problem) { $('#formErr', sheet).textContent = problem; return; }
    $('#saveBtn', sheet).disabled = true; $('#saveBtn', sheet).textContent = 'Saving…';
    const pos = await getPosition();
    const c = {
      id: uuid(), title, details: $('#cDetails', sheet).value.trim(), general: sel.general,
      areas: sel.general ? [] : [...sel.areas], buildings: sel.general ? [] : [...sel.buildings],
      photo_count: photos.length, photo_paths: [], lat: pos?.lat ?? null, lng: pos?.lng ?? null,
      status: 'open', user_id: state.user?.id || null, created_at: new Date().toISOString(), dirty: true, isNew: true,
    };
    for (let i = 0; i < photos.length; i++) await store.put('photos', photos[i].blob, `c:${c.id}/${i}`);
    await store.put('concerns', c);
    close(); refreshSyncButton(); state.tab = 'concerns'; render();
    toast('Concern saved. It will be shared at the next sync.');
  };
  drawScope();
  sheet.showModal();
}

async function openConcern(c) {
  const { people, canReview } = await concernCtx();
  const mine = c.user_id && c.user_id === state.user?.id;
  const canClose = mine || canReview || c.isNew;
  const sheet = $('#sheet');
  sheet.innerHTML = `<div class="head"><div style="flex:1"><h2>${esc(c.title)}</h2>
      <div class="hint">Raised ${fmtTime(c.created_at)} by ${esc(people[c.user_id]?.name || (c.isNew ? 'me' : 'team'))}</div></div>
      <button class="close" type="button" aria-label="Close">×</button></div>
    <div class="body">
      <dl class="facts"><dt>Status</dt><dd><span class="tag ${c.status === 'open' ? 'A' : 'C'}">${c.status === 'open' ? 'Open' : 'Closed'}</span>${c.dirty ? ' <span class="tag local">Not synced</span>' : ''}</dd>
        <dt>Affects</dt><dd>${esc(scopeText(c))}</dd>
        ${c.closed_at ? `<dt>Closed</dt><dd>${fmtTime(c.closed_at)}${c.closed_by && people[c.closed_by] ? ' by ' + esc(people[c.closed_by].name) : ''}${c.close_note ? ' · ' + esc(c.close_note) : ''}</dd>` : ''}</dl>
      ${c.details ? `<p style="white-space:pre-wrap;margin:0">${esc(c.details)}</p>` : ''}
      <div class="thumbs" id="cPhotos"></div>
      ${canClose ? (c.status === 'open'
        ? `<label class="field">Closing note <span class="hint">optional</span><input id="cNote" placeholder="e.g. resolved by RFI-112"></label><button class="btn primary block" id="cToggle" type="button">Mark as closed</button>`
        : '<button class="btn block" id="cToggle" type="button">Reopen</button>') : ''}
    </div>`;
  $('.close', sheet).onclick = () => sheet.close();
  // photos: local ones before sync, otherwise from the server when online
  const host = $('#cPhotos', sheet);
  if (c.isNew) for (let i = 0; i < (c.photo_count || 0); i++) { const b = await store.get('photos', `c:${c.id}/${i}`); if (b) host.insertAdjacentHTML('beforeend', `<figure><img src="${URL.createObjectURL(b)}" alt=""></figure>`); }
  else if (c.photo_paths?.length && isConfigured && navigator.onLine) {
    const { data } = await supa.storage.from('progress-photos').createSignedUrls(c.photo_paths, 3600);
    (data || []).forEach(d => d.signedUrl && host.insertAdjacentHTML('beforeend', `<a href="${d.signedUrl}" target="_blank" rel="noopener"><figure><img src="${d.signedUrl}" alt=""></figure></a>`));
  } else if (c.photo_paths?.length) host.insertAdjacentHTML('beforeend', '<div class="hint">Photos show when you are online.</div>');
  $('#cToggle', sheet)?.addEventListener('click', async () => {
    const closing = c.status === 'open';
    const upd = { ...c, status: closing ? 'closed' : 'open', closed_at: closing ? new Date().toISOString() : null, closed_by: closing ? state.user?.id || null : null,
      close_note: closing ? ($('#cNote', sheet)?.value.trim() || null) : null, dirty: true, statusChanged: !c.isNew || c.statusChanged };
    if (c.isNew) upd.statusChanged = false; // a new concern is uploaded with its final status below
    if (c.isNew && closing) { upd.statusChanged = true; }
    await store.put('concerns', upd);
    sheet.close(); refreshSyncButton(); render();
    toast(closing ? 'Marked as closed. It updates for everyone at the next sync.' : 'Reopened.');
  });
  sheet.showModal();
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
    state._entries = await store.all('entries'); keepMapView(); sheet.close?.(); openActivity(b.dataset.act, b.dataset.elact);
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
  const all = el.a.map(x => state.byId.get(x[0])).filter(Boolean);
  const acts = all.filter(a => elState(el, a.id).status !== 'C');
  sheet.innerHTML = `<div class="head"><div style="flex:1"><h2>${esc(el.n)}</h2>
      <div class="hint">${esc(el.t)} · ${esc(el.net)} · ${esc(el.g)}${el.ax ? ' · position approximate' : ''}. ${acts.length} remaining of ${all.length} activities.</div></div>
    <button class="close" type="button" aria-label="Close">×</button></div>
    <div class="body"><div class="list">${acts.length ? '' : '<div class="empty">Everything for this element is complete.</div>'}${acts.map(a => {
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
// Layout from the Mourjan dashboard: area plans plus every building / foundation outline,
// each linked to its P6 activities. Network shapes (manholes, duct banks, pipes, drain
// points) are linked to their tracked element.
const PROGRESS_COLORS = [[0, '#9aa5b1', 'Not started'], [1, '#f0a640', 'Started'], [50, '#e0c341', 'Over half'], [100, '#2e9e5b', 'Complete']];
function buildingProgress(b) {
  const list = b.ids.map(id => state.byId.get(id)).filter(Boolean);
  if (!list.length) return null;
  return list.reduce((s, a) => s + Math.min(100, current(a).pct), 0) / list.length;
}
const colorFor = b => colorForPct(buildingProgress(b));
const colorForShape = (b, s) => { const el = state.net.byKey.get(s.el); return el ? colorForPct(netElProgress(el)) : colorFor(b); };

async function loadMapData() {
  if (!state.layout) {
    state.layout = await (await fetch('data/layout.json')).json();
    state.drawnEls = new Set(state.layout.buildings.flatMap(b => b.shapes.map(s => s.el).filter(Boolean)));
  }
  return state.layout;
}

async function renderMap() {
  const L = await loadMapData();
  if (state.tab !== 'map') return;
  const area = L.areas.find(x => x.name === state.mapArea);
  $('#view').innerHTML = `<div class="map-wrap" id="mapWrap">
    <div class="map-areas" id="mapAreas">${['Overall', ...L.areas.map(x => x.name)].map(n => `<button type="button" data-area="${esc(n)}" class="${(state.mapArea || 'Overall') === n ? 'on' : ''}">${esc(n === 'HV' ? 'High Voltage' : n)}</button>`).join('')}</div>
    <div id="mapHost" style="position:absolute;inset:0"></div>
    <div class="map-banner" id="mapBanner" hidden></div>
    <div class="map-legend">${PROGRESS_COLORS.map(([, c, l]) => `<div><i style="background:${c}"></i>${l}</div>`).join('')}</div>
    <div class="map-tools"><button class="btn primary" id="nearMe" type="button">📍 Near me</button></div>
  </div>`;
  const top = document.querySelector('.topbar').getBoundingClientRect().height + ($('#banner').hidden ? 0 : $('#banner').getBoundingClientRect().height);
  $('#mapWrap').style.setProperty('--top', top + 'px');
  state.mapView = createMapView($('#mapHost'), {
    bounds: [L.bounds[0], Math.min(L.bounds[1], ...L.areas.map(x => x.bounds[1])), L.bounds[2], Math.max(L.bounds[3], ...L.areas.map(x => x.bounds[3]))],
    buildings: L.buildings, areas: L.areas, lines: L.lines, colorFor, colorForShape,
    start: state.mapView0 || (area ? area.bounds : L.bounds),
    network: state.net.elements.filter(e => (e.p || e.l) && !state.drawnEls.has(e.k)), colorForNet: el => colorForPct(netElProgress(el)),
    onTapNet: el => openNetElement(el),
    onTapShape: (b, s) => { state.mapView.highlight(b.id, s.el ? b.shapes.indexOf(s) : null); s.el && state.net.byKey.has(s.el) ? openNetElement(state.net.byKey.get(s.el)) : openBuilding(b); },
    onTapPoint: (x, y) => state.calib?.onTap?.(x, y),
  });
  state.mapView0 = null;
  window.__mapView = state.mapView; // handy for testing
  $('#mapAreas').querySelectorAll('[data-area]').forEach(btn => btn.onclick = () => {
    state.mapArea = btn.dataset.area;
    $('#mapAreas').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === btn));
    const ar = L.areas.find(x => x.name === btn.dataset.area);
    state.mapView.fit(ar ? ar.bounds : L.bounds);
  });
  $('#nearMe').onclick = nearMe;
  if (state.calib) drawCalibBanner();
}

// Tapping a building lists the work still to do there (in progress or not started).
function openBuilding(b) {
  const acts = b.ids.map(id => state.byId.get(id)).filter(Boolean);
  const left = acts.filter(a => current(a).status !== 'C').sort((x, y) => (x.ps || '').localeCompare(y.ps || ''));
  const p = buildingProgress(b);
  const sheet = $('#sheet');
  sheet.innerHTML = `<div class="head"><div style="flex:1"><h2>${esc(b.name)}</h2>
      <div class="hint">${esc(b.area)} · ${left.length} remaining of ${acts.length} activities · average ${p == null ? '–' : Math.round(p) + '%'}</div></div>
      <button class="close" type="button" aria-label="Close">×</button></div>
    <div class="body"><div class="list">${left.map(activityCard).join('') || `<div class="empty">${acts.length ? 'Everything here is complete.' : 'No P6 activities are linked to this building.'}</div>`}</div></div>`;
  $('.close', sheet).onclick = () => sheet.close();
  sheet.querySelectorAll('[data-open]').forEach(btn => btn.addEventListener('click', ev => { ev.stopPropagation(); keepMapView(); sheet.close(); store.all('entries').then(en => { state._entries = en; openActivity(btn.dataset.open); }); }));
  sheet.showModal();
}
const keepMapView = () => { if (state.mapView) state.mapView0 = state.mapView.view(); };

async function nearMe() {
  const cal = await getCalibration();
  if (!cal) { toast('The map is not calibrated yet. Go to Settings > Calibrate map.'); return; }
  const btn = $('#nearMe'); btn.disabled = true; btn.textContent = 'Finding you…';
  try {
    const pos = await averagePosition(4);
    const [x, y] = gpsToGrid(cal, pos.lat, pos.lng);
    state.mapView?.showMe(x, y, pos.acc);
    state.mapView?.centerOn(x, y, Math.max(60, pos.acc * 6));
    const near = nearby(state.layout.buildings, x, y, Math.max(pos.acc, 5) + 10).slice(0, 12);
    const nearNet = nearbyNet(state.net.elements.filter(e => !state.drawnEls.has(e.k)), x, y, Math.max(pos.acc, 5) + 5).slice(0, 6);
    const dist = d => d < 0.5 ? 'You are inside its footprint' : Math.round(d) + ' m away';
    const sheet = $('#sheet');
    sheet.innerHTML = `<div class="head"><div style="flex:1"><h2>Near you</h2><div class="hint">GPS accuracy about ±${Math.round(pos.acc)} m. Closest first.</div></div>
      <button class="close" type="button" aria-label="Close">×</button></div>
      <div class="body"><div class="list">${near.map(({ b, s, d }) => {
        const el = s.el && state.net.byKey.get(s.el);
        if (el) { const p = netElProgress(el);
          return `<button class="card" type="button" data-netid="${esc(el.k)}"><div class="name">${esc(el.n)}</div>
            <div class="meta"><span>${esc(b.name)}</span><span>${dist(d)}</span><span>${p == null ? '' : Math.round(p) + '%'}</span></div></button>`; }
        const p = buildingProgress(b);
        return `<button class="card" type="button" data-bid="${esc(b.id)}"><div class="name">${esc(b.name)}${s.label ? ' · ' + esc(s.label) : ''}</div>
          <div class="meta"><span>${esc(b.area)}</span><span>${dist(d)}</span><span>${b.ids.length} activities</span><span>${p == null ? '' : Math.round(p) + '% average'}</span></div></button>`;
      }).join('')}${nearNet.map(({ e, d }) => {
        const p = netElProgress(e);
        return `<button class="card" type="button" data-netid="${esc(e.k)}"><div class="name">${esc(e.n)}</div>
          <div class="meta"><span>${esc(e.t)}</span><span>${Math.round(d)} m away</span><span>${p == null ? '' : Math.round(p) + '%'}</span></div></button>`;
      }).join('')}${near.length + nearNet.length ? '' : '<div class="empty">Nothing mapped within reach. You may be on a road or outside the mapped area.</div>'}</div></div>`;
    $('.close', sheet).onclick = () => sheet.close();
    sheet.querySelectorAll('[data-netid]').forEach(b => b.onclick = () => { sheet.close(); openNetElement(state.net.byKey.get(b.dataset.netid)); });
    sheet.querySelectorAll('[data-bid]').forEach(b => b.onclick = () => { const bd = state.layout.buildings.find(z => z.id === b.dataset.bid); sheet.close(); state.mapView?.highlight(bd.id); openBuilding(bd); });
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
