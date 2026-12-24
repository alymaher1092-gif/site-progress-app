import { store } from './store.js';
import { PID, PROJECT, PROJECTS, dataUrl, lsKey, switchProject, visibleProjects, loadMyProjects, forgetMyProjects, superseded } from './project.js';
import { compressPhoto } from './photos.js';
import { renderDash, sar, baselineOf, piece } from './dashboard.js';
import { asOf, loadDataDate, openDataDate } from './datadate.js';
import { voiceSupported, listen, parseProgress, parseBuilding } from './voice.js';
import { isConfigured, supa, syncNow, isAutoSyncDue, lastSyncAt, pendingCount, checkRejected, removeSent } from './sync.js';
import { weekOf, structuresOf, roundState, latestVisits, areaName } from './round.js';
import { openConfirm, confirmQuestions } from './confirm.js';
import { canRecord, recordVoice, mountPlayer, getAudio, noteFileName, concernFileName, buildingNotes, dropNote, dropExpiredNotes, daysLeft, fmtLen, NOTE_DAYS, voiceItems, renderVoiceList } from './voicenote.js';
import { createTracker } from './mylocation.js';
import { createMapView, solveCalibration, gpsToGrid, averagePosition, getCalibration, setCalibration, nearby, nearbyNet } from './map.js';
import { openPhotoLabel } from './photolabel.js';
import { loadPhotos, renderPhotoList } from './photolist.js';
import { stepOf, workType, WORK_TYPES } from './steps.js';
import { makeBackdate } from './backdate.js';
import { makeIrs, irTag, irFacts, irColor, IR_COLORS } from './irs.js';
import { satelliteKey, SAT_CREDIT } from './satellite.js';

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
  tab: 'mywork',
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
  const base = { area: '', building: '', trade: '', net: '', grp: '', el: '', q: '', chip: 'due', kind: '' };
  try { return { ...base, ...JSON.parse(localStorage.getItem(lsKey('filters')) || '{}') }; }
  catch { return base; }
}
function saveFilters() { try { localStorage.setItem(lsKey('filters'), JSON.stringify(state.f)); } catch { /* private mode */ } }

// Opens the bottom sheet. On the map, building / element details open as a "peek" panel
// over the lower part of the map: tapping the map elsewhere closes it, tapping another shape replaces it.
function showSheet(peek = false) {
  const sheet = $('#sheet');
  if (sheet.open) sheet.close();
  sheet.classList.toggle('peek', peek);
  if (peek) { sheet.show(); sheet.scrollTop = 0; } else sheet.showModal();
}
function toast(msg, action = null) { // action: { label, run }, a button in the message
  const t = $('#toast'); t.textContent = msg; t.classList.add('show'); t.classList.toggle('act', !!action);
  if (action) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = action.label;
    b.onclick = () => { t.classList.remove('show', 'act'); action.run(); };
    t.append(b);
  }
  clearTimeout(toast.timer); toast.timer = setTimeout(() => t.classList.remove('show', 'act'), action ? 9000 : 2800);
}

// Network activities (manholes, duct banks, pipes...) are tracked per element and
// rolled up to the P6 activity, weighted by each element's amount.
const elKey = (actId, elId) => `${actId}|${elId}`;
function elState(el, actId) {
  const base = el.a.find(x => x[0] === actId);
  let cur = { pct: base ? base[2] : 0, start: base?.[3] || null, finish: base?.[4] || null, at: null, source: 'tracking sheet', w: base ? base[1] : 0 };
  const r = state.remote.get(elKey(actId, el.k));
  if (r && !superseded(r, base?.[2], state.net.dataDate)) cur = { ...cur, pct: Number(r.pct_complete), start: r.actual_start, finish: r.actual_finish, at: r.recorded_at, source: r.recorded_by || 'team', rem: r.remaining_days ?? null };
  const l = state.localEl.get(elKey(actId, el.k));
  if (l && (!cur.at || l.recorded_at > cur.at) && !(l.synced && superseded(l, base?.[2], state.net.dataDate))) cur = { ...cur, pct: l.pct_complete, start: l.actual_start, finish: l.actual_finish, at: l.recorded_at, source: 'me', local: !l.synced, rem: l.remaining_days ?? null };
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
  if (r && !superseded(r, a.p, state.dataDate)) cur = { pct: Number(r.pct_complete), start: r.actual_start, finish: r.actual_finish, at: r.recorded_at, source: r.recorded_by || 'team', rem: r.remaining_days ?? null };
  const l = state.local.get(a.id);
  if (l && !l._el && (!cur.at || l.recorded_at > cur.at) && !(l.synced && superseded(l, a.p, state.dataDate))) cur = { pct: l.pct_complete, start: l.actual_start, finish: l.actual_finish, at: l.recorded_at, source: 'me', local: !l.synced, rem: l.remaining_days ?? null };
  cur.status = cur.finish || cur.pct >= 100 ? 'C' : (cur.start || cur.pct > 0 ? 'A' : 'N');
  return cur;
}

async function loadLocal() {
  const [entries, remote, rejected, visits, notYet] = await Promise.all([store.all('entries'), store.all('remote'), store.get('meta', 'rejected'), store.all('visits'), store.get('meta', 'notYet')]);
  state.local.clear(); state.localEl.clear(); state.rollCache.clear();
  state.round = null; state.visits = visits; state.notYet = notYet || {};
  state.rejected = new Map((rejected || []).map(e => [e.id, e]));
  for (const e of entries) {
    if (state.rejected.has(e.id)) continue; // sent back by the office: the progress before it counts again
    const m = e.element_id ? state.localEl : state.local;
    const k = e.element_id ? elKey(e.activity_id, e.element_id) : e.activity_id;
    const prev = m.get(k);
    if (!prev || e.recorded_at > prev.recorded_at) m.set(k, e);
    if (e.element_id) state.local.set(e.activity_id, state.local.get(e.activity_id) || { ...e, _el: true });
  }
  state.remote = new Map(remote.map(r => [r.element_id ? elKey(r.activity_id, r.element_id) : r.activity_id, r]));
  // Still to correct: no newer update on the same activity, and not put aside on this phone
  const seen = new Set(seenRejected()), listed = new Set();
  state.sentBack = (rejected || []).filter(e => { // newest first; one per activity
    const k = keyOf(e), at = Date.parse(e.recorded_at), l = (e.element_id ? state.localEl : state.local).get(k), r = state.remote.get(k);
    if (seen.has(e.id) || listed.has(k) || !state.byId.has(e.activity_id) || [l && !l._el && l, r].some(x => x && Date.parse(x.recorded_at) > at)) return false;
    listed.add(k); return true;
  });
  const b = document.querySelector('#tabs button[data-tab="updates"] .badge');
  if (b) { b.textContent = state.sentBack.length; b.hidden = !state.sentBack.length; }
}
const keyOf = e => e.element_id ? elKey(e.activity_id, e.element_id) : e.activity_id;
function seenRejected() { try { return JSON.parse(localStorage.getItem(lsKey('rejectedSeen')) || '[]'); } catch { return []; } }

// ---------- Saving ----------
// One tap on Save = one save id on all its records, so that "Undo" can take the whole save back. The save does not wait for
// the GPS: the position is added when it arrives, before the upload, which starts by itself when there is internet.
const newSave = () => ({ id: uuid(), at: new Date().toISOString() });
async function putEntry(save, e, photos = []) {
  const id = uuid();
  for (let i = 0; i < photos.length; i++) await store.put('photos', photos[i], `${id}/${i}`);
  await store.put('entries', { id, element_id: null, remaining_days: null, ...e, note: (e.note || '').trim(), photo_count: photos.length, lat: null, lng: null, gps_accuracy_m: null,
    recorded_at: save.at, synced: false, user_email: state.user?.email || null, save_id: save.id, prev: state.remote.get(keyOf(e)) || null });
}
const waitingFixes = new Set();
function addPosition(name, pick, posP) { // posP: a position already asked for while the form was open
  const p = (async () => {
    const pos = (await posP) || await getPosition();
    if (!pos) return;
    for (const x of (await store.all(name)).filter(pick)) await store.update(name, x.id, y => y.synced || y.tried ? null : { ...y, lat: pos.lat, lng: pos.lng, ...(name === 'entries' ? { gps_accuracy_m: pos.acc } : {}) });
  })().catch(() => {}).finally(() => waitingFixes.delete(p));
  waitingFixes.add(p);
}
const willSend = () => isConfigured && state.user && navigator.onLine;
const sendText = many => willSend() ? 'Sending to the office…' : `${many ? 'They upload' : 'It uploads'} when there is internet.`;
async function afterSave(save, n, { posP, text = '', back = false } = {}) {
  addPosition('entries', e => e.save_id === save.id, posP);
  await loadLocal(); refreshSyncButton(); if (!back) { keepMapView(); render(); }
  toast(`Saved ${n} update${n === 1 ? '' : 's'}. ${text || sendText(n > 1)}`, { label: 'Undo', run: () => undoSave(save.id) });
  push();
}
// Uploads what is waiting, quietly: no message, and the open form or list is left alone.
async function push() {
  if (!willSend()) return;
  if (state.syncing || state.undoing) { state.pushNext = true; return; }
  state.syncing = true; state.pushNext = false; refreshSyncButton();
  let ok = false;
  try {
    await Promise.all([...waitingFixes]);
    const res = await syncNow(() => {}, { pushOnly: true });
    state.syncError = res.warning || null; state.checkedAt = Date.now(); ok = true;
  } catch (e) { state.syncError = e.message; }
  finally {
    await loadLocal(); state.syncing = false; refreshSyncButton(); softRender();
    if (ok) tellSentBack();
    if (state.pushNext) push();
  }
}
// Tags and counts changed: redraw the simple lists when nobody is typing or has a panel open.
function softRender() {
  if ($('#sheet').open || document.activeElement?.matches?.('input, select, textarea')) return;
  if (state.tab === 'map') { if (!state.multi && !state.calib) { state.mapView?.redraw(); drawRound(); } }
  else if (state.tab !== 'settings' && !(state.tab === 'updates' && state.updView)) render();
}
// When the app comes back to the screen or online: send what is waiting, otherwise look for updates the office sent back.
async function lightSync() {
  if (!willSend() || state.syncing) return;
  if (await pendingCount()) return push();
  if (Date.now() - (state.checkedAt || 0) < 10 * 60000) return;
  state.checkedAt = Date.now();
  try { if (await checkRejected()) { await loadLocal(); softRender(); tellSentBack(); } } catch { /* tried again later */ }
}
function tellSentBack() { // once per rejected update
  if ($('#toast').classList.contains('act')) return void setTimeout(tellSentBack, 9500); // the Undo message stays first
  const told = new Set(state.toldBack || (() => { try { return JSON.parse(localStorage.getItem(lsKey('rejectedTold')) || '[]'); } catch { return []; } })());
  const fresh = state.sentBack.filter(e => !told.has(e.id));
  state.toldBack = state.sentBack.map(e => e.id);
  try { localStorage.setItem(lsKey('rejectedTold'), JSON.stringify(state.toldBack)); } catch { /* private mode */ }
  if (fresh.length) toast(`The office sent back ${fresh.length} of your updates.`, { label: 'See why', run: () => { if ($('#sheet').open) $('#sheet').close(); state.tab = 'updates'; state.updView = ''; render(); window.scrollTo(0, 0); } });
}

// ---------- Undo ----------
// The newest save of the last 24 hours (the server allows it that long): { id, at, entries, visits }
async function lastSave() {
  const all = [...(await store.all('entries')).map(e => ({ e, at: e.recorded_at })), ...(await store.all('visits')).map(v => ({ v, at: v.visited_at }))]
    .filter(x => (x.e || x.v).save_id && !state.rejected.has(x.e?.id));
  const top = all.reduce((m, x) => !m || x.at > m.at ? x : m, null);
  if (!top || Date.now() - Date.parse(top.at) > 24 * 3600000) return null;
  const id = (top.e || top.v).save_id;
  return { id, at: top.at, entries: all.filter(x => x.e?.save_id === id).map(x => x.e), visits: all.filter(x => x.v?.save_id === id).map(x => x.v) };
}
const undoSave = id => takeBack(x => x.save_id === id, id);
async function takeBack(pick, saveId = null) {
  if (state.undoing) return;
  state.undoing = true;
  try {
    while (state.syncing) await new Promise(r => setTimeout(r, 150)); // an upload under way is finished first
    const entries = (await store.all('entries')).filter(pick), visits = (await store.all('visits')).filter(pick);
    const sentE = entries.filter(e => e.synced || e.tried).map(e => e.id), sentV = visits.filter(v => !v.dirty || v.tried).map(v => v.id);
    if ((sentE.length || sentV.length) && !willSend()) return toast('These were already sent to the office. Undo needs internet: try again when you have signal.');
    const goneV = sentV.length ? await removeSent('site_visits', sentV) : new Set(), goneE = sentE.length ? await removeSent('progress_entries', sentE) : new Set();
    let n = 0, kept = 0;
    for (const e of entries) {
      if (sentE.includes(e.id) && !goneE.has(e.id)) { kept++; continue; }
      for (let i = 0; i < (e.photo_count || 0); i++) await store.del('photos', `${e.id}/${i}`);
      await store.del('entries', e.id);
      const k = keyOf(e), r = state.remote.get(k); // the team's list may already hold it: put back what was there before
      if (r && Date.parse(r.recorded_at) === Date.parse(e.recorded_at)) { if (e.prev) await store.put('remote', e.prev); else await store.del('remote', k); }
      n++;
    }
    for (const v of visits) if (!sentV.includes(v.id) || goneV.has(v.id)) { await store.del('visits', v.id); n++; } else kept++;
    if (saveId) await store.put('meta', Object.fromEntries(Object.entries(state.notYet).filter(([, x]) => x.save !== saveId)), 'notYet');
    await loadLocal(); refreshSyncButton(); keepMapView(); render();
    toast(kept ? `${n ? `${n} taken back. ` : ''}${kept} ${kept === 1 ? 'was' : 'were'} already reviewed by the office and stay${kept === 1 ? 's' : ''}. Record the right value instead.` : `Undone. ${n} ${n === 1 ? 'record' : 'records'} taken back.`);
  } catch (e) { toast('Undo did not work: ' + e.message); }
  finally { state.undoing = false; if (state.pushNext) push(); }
}

// ---------- Sync status ----------
async function refreshSyncButton() {
  const n = await pendingCount();
  const dot = $('#syncDot'), label = $('#syncLabel');
  dot.className = 'dot' + (state.syncing ? ' busy' : '') + (state.syncError ? ' error' : n ? ' pending' : '');
  label.textContent = state.syncing ? 'Syncing…' : !isConfigured ? (n ? `Demo (${n})` : 'Demo') : n ? `Sync (${n})` : 'Synced';
}

async function runSync({ auto = false } = {}) {
  if (state.syncing || state.undoing) { if (!auto) toast('Already syncing. Try again in a moment.'); return; }
  if (!isConfigured) { if (!auto) toast('Demo mode: updates stay on this phone until the server is set up.'); return; }
  state.syncing = true; state.syncError = null; refreshSyncButton();
  try {
    await Promise.all([...waitingFixes]);
    const res = await syncNow(msg => { $('#syncLabel').textContent = msg; });
    await loadLocal();
    setTimeout(() => concernReminder().catch(() => {}), 3200); // after the sync message
    if (res.warning) state.syncError = res.warning;
    toast(res.warning ? res.warning : res.uploaded ? `Synced ${res.uploaded} update${res.uploaded > 1 ? 's' : ''}` : 'Up to date');
  } catch (e) {
    state.syncError = e.message;
    if (!auto || navigator.onLine) toast(e.message);
  } finally {
    state.checkedAt = Date.now(); state.syncing = false; refreshSyncButton(); keepMapView();
    if (auto) softRender(); else render();
    if (state.pushNext) push();
  }
}

async function maybeAutoSync() {
  if (isConfigured && state.user && navigator.onLine && await isAutoSyncDue() && Date.now() - (state.autoTried || 0) > 15 * 60000) { state.autoTried = Date.now(); runSync({ auto: true }); }
  else lightSync();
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
// A row of buttons wider than the screen: slide it so the chosen one shows.
function showOn(row) {
  const b = row?.querySelector('.on');
  if (b && b.offsetLeft + b.offsetWidth > row.offsetLeft + row.clientWidth) row.scrollLeft = b.offsetLeft - row.offsetLeft - (row.clientWidth - b.offsetWidth) / 2;
}
// Completed work the IR log has nothing for. A network activity counts when one of its elements is complete without an IR.
const irDone = c => c.pct >= 99.95; // a finish date alone (0% with a finish left over from a correction) is not enough
// Work whose IRs are not counted (Aly, 24-Dec): backfilling of buildings and raceways, and excavation of the Gas Turbine and HRSG buildings.
const IR_NO_EXC = /^(Gas Turbine and Generator|Heat Recovery Steam Generator)$/i; // P6 building
const irLeftOut = (a, el, ir) => ir?.step === 'Backfilling' ? (el ? /^Raceways/i.test(el.net) : !kindsOf(a).has('i'))
  : ir?.step === 'Excavation' && !el && IR_NO_EXC.test(a.b);
function irFor(a, el = null) { // the IR result that counts for the filter and the map colours
  const ir = state.irs.of(a.id, el?.k);
  return irLeftOut(a, el, ir) ? null : ir;
}
function noIr(a, el = null, c = null) {
  if (!state.irs) return false;
  if (el) return irFor(a, el)?.state === 'none' && irDone(c || elState(el, a.id));
  if (state.net?.byAct.has(a.id)) return state.net.byAct.get(a.id).some(e => noIr(a, e));
  return irFor(a)?.state === 'none' && irDone(c || current(a));
}
// The status chip (Due now, Remaining, ...) also narrows every drop list.
function chipOk(a, el = null) {
  const chip = state.f.chip;
  if (chip === 'all') return true;
  if (chip === 'mine') return state.local.has(a.id);
  const c = el ? elState(el, a.id) : current(a);
  if (chip === 'due') return c.status !== 'C' && a.ps && a.ps <= todayISO();
  if (chip === 'rem') return c.status !== 'C';
  if (chip === 'behind') return !!blOf(a, c.pct)?.behind;
  if (chip === 'noir') return noIr(a, el, c);
  return c.status === chip;
}
// Buildings / Raceways / Infra works, as on the site map: from the map outlines and networks an activity belongs to,
// otherwise from its P6 building.
const KINDS = [['', 'All works'], ['b', 'Buildings'], ['r', 'Raceways'], ['i', 'Infra works']];
function kindsOf(a) {
  if (!state.kinds && state.layout) {
    state.kinds = new Map();
    const add = (id, x) => { if (!state.kinds.has(id)) state.kinds.set(id, new Set()); state.kinds.get(id).add(x); };
    for (const b of state.layout.buildings) for (const id of b.ids) add(id, b.kind);
    for (const e of state.net.elements) for (const x of e.a) add(x[0], e.kind);
  }
  return state.kinds?.get(a.id) || new Set([/raceway|trench|duct ?bank|manhole/i.test(a.b) ? 'r' : a.a === 'Infrastructure' || /^infra|network|circulating water-|sump|septic|storm/i.test(a.b) ? 'i' : 'b']);
}
function kindOk(a, k = state.f.kind) {
  return !k || !state.layout || kindsOf(a).has(k); // without the map data yet: everything; the list is drawn again when it is here
}
// The area and works chosen on the map become the filters of the Activities tab. A map area is matched to the P6 area
// most of its activities have, and to the P6 building too where two map areas share one P6 area (cooling towers 10 and 20).
function mapAreaFilter(name) {
  const L = state.layout, ar = L.areas.find(x => x.name === name);
  if (!ar) return { area: '', building: '' };
  const most = (list, key) => { const n = new Map(); for (const a of list) n.set(a[key], (n.get(a[key]) || 0) + 1); return [...n].sort((x, y) => y[1] - x[1])[0]?.[0] || ''; };
  const actsOf = n => L.buildings.filter(b => b.area === n).flatMap(b => b.ids).map(id => state.byId.get(id)).filter(Boolean);
  let acts = actsOf(name);
  if (!acts.length) { // an area that only frames a part of the site
    const [x0, y0, x1, y1] = ar.bounds;
    acts = L.buildings.filter(b => { const x = (b.bb[0] + b.bb[2]) / 2, y = (b.bb[1] + b.bb[3]) / 2; return x > x0 && x < x1 && y > y0 && y < y1; }).flatMap(b => b.ids).map(id => state.byId.get(id)).filter(Boolean);
  }
  const area = most(acts, 'a'), shared = L.areas.some(x => x.name !== name && most(actsOf(x.name), 'a') === area);
  return { area, building: area && shared && new Set(acts.map(a => a.b)).size === 1 ? acts[0].b : '' };
}
function mapToFilters() {
  Object.assign(state.f, mapAreaFilter(state.mapArea), { kind: state.mapKind || '', trade: '', net: '', grp: '', el: '', q: '' });
  state.limit = PAGE; saveFilters();
}
function netFilterSets() {
  const { area, building, trade, net, grp } = state.f;
  if (!building) return null;
  const acts = state.activities.filter(a => (!area || a.a === area) && a.b === building && (!trade || a.t === trade) && kindOk(a));
  const byId = new Set(acts.map(a => a.id));
  const els = netScope(acts).filter(el => el.a.some(x => byId.has(x[0]) && chipOk(state.byId.get(x[0]), el)));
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
    if (!kindOk(a)) return false;
    if (allowed && !allowed.has(a.id)) return false;
    if (words.length) {
      const hay = (a.id + ' ' + a.n + ' ' + a.w).toLowerCase();
      if (!words.every(w => hay.includes(w))) return false;
    }
    if (!words.length && !chipOk(a, el)) return false; // a search looks across every status
    return true;
  });
}

function options(values, selected, label) {
  return `<option value="">${label}</option>` + values.map(v => `<option ${v === selected ? 'selected' : ''}>${esc(v)}</option>`).join('');
}

const blOf = (a, pct) => state.dash ? baselineOf(state.dash, a, asOf(), pct) : null;
// Shown only where IRs are being looked at: the "Completed without IR" list and the IRs view of the map.
function irCardTag(a, el, c) {
  if (!state.irs || !irDone(c) && !(state.net?.byAct.has(a.id) && !el) || !(isIR() || state.tab === 'activities' && state.f.chip === 'noir')) return '';
  const parts = !el && state.net?.byAct.get(a.id);
  if (!parts) return irTag(irFor(a, el));
  const n = parts.filter(e => noIr(a, e)).length;
  return n ? `<span class="tag noir">${n} of ${parts.length} without IR</span>` : '';
}
function activityCard(a, el = null) {
  const c = el ? elState(el, a.id) : current(a);
  const bl = blOf(a, c.pct);
  return `<button class="card" type="button" ${el ? `data-elact="${esc(el.k)}" data-act="${esc(a.id)}"` : `data-open="${esc(a.id)}"`}>
    <div class="ctop"><span class="id">${esc(a.id)}</span><span class="tag ${c.status}">${STATUS[c.status]}</span></div>
    <div class="name">${esc(a.n)}</div>
    <div class="meta">
      <span>${esc(a.b || a.a)}</span>
      <span>${fmtDate(a.ps)} → ${fmtDate(a.pf)}</span>
      ${c.local ? '<span class="tag local">Not synced</span>' : ''}
      ${bl?.slip > 0 ? `<span class="tag slip">+${bl.slip} d vs baseline</span>` : ''}${bl?.behind ? `<span class="tag over">${Math.round(bl.pl)}% planned</span>` : ''}${irCardTag(a, el, c)}
    </div>
    <div class="pbar"><div class="bar"><i style="width:${Math.min(100, c.pct)}%"></i></div><b>${Math.round(c.pct)}%</b></div>
  </button>`;
}

function renderActivities() {
  const f = state.f;
  if (f.kind && !state.layout && !state.kindTried) { state.kindTried = true; loadMapData().then(() => { if (state.tab === 'activities') render(); }).catch(() => {}); }
  const pool = state.activities.filter(a => kindOk(a) && chipOk(a));
  const keep = (list, k) => f[k] && !list.includes(f[k]) ? [...list, f[k]].sort() : list; // keep a chosen value visible
  const inArea = f.area ? pool.filter(a => a.a === f.area) : pool;
  const inBuilding = f.building ? inArea.filter(a => a.b === f.building) : inArea;
  const list = filtered();
  const chips = [['due', 'Due now'], ['rem', 'Remaining'], ['A', 'In progress'], ['N', 'Not started'], ['C', 'Completed'], ['behind', 'Behind baseline'], ...(state.irs || f.chip === 'noir' ? [['noir', 'Completed without IR']] : []), ['mine', 'Updated by me'], ['all', 'All']];
  const nf = netFilterSets();
  const isRw = nf && nf.types.every(t => t === 'Manholes' || t === 'Duct banks');
  const el = f.el ? state.net.byKey.get(f.el) : null;
  const nActive = ['area', 'kind', 'building', 'trade', 'net', 'grp', 'el'].filter(k => f[k]).length;
  const netHtml = !nf ? '' : `<div class="row">
      ${nf.types.length > 1 ? `<select id="fNet"><option value="">${isRw ? 'Manholes & duct banks' : 'All network types'}</option>${nf.types.map(t => `<option ${t === f.net ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>` : ''}
      <select id="fGrp"><option value="">All groups</option>${nf.groups.map(g => `<option value="${esc(g)}" ${g === f.grp ? 'selected' : ''}>${esc(groupLabel(g))}</option>`).join('')}</select>
    </div>
    ${nf.inGroup ? `<select id="fEl"><option value="">${isRw ? (f.net === 'Duct banks' ? 'All duct banks in this group' : f.net === 'Manholes' ? 'All manholes in this group' : 'All manholes & duct banks') : 'All elements in this group'}</option>${[...nf.inGroup].sort((x, y) => natural(x.n, y.n)).map(e => `<option value="${esc(e.k)}" ${e.k === f.el ? 'selected' : ''}>${esc(e.n)}${isRw ? '' : ' · ' + esc(e.t)}</option>`).join('')}</select>` : ''}`;
  $('#view').innerHTML = `
    <div class="filters">
      <div class="qrow"><input type="search" id="q" placeholder="Search activity ID or name" value="${esc(f.q)}" autocomplete="off">${voiceSupported ? '<button type="button" class="btn mic" id="vFind" aria-label="Speak the progress">🎤</button>' : ''}</div>
      <details class="fpanel" ${state.fOpen ? 'open' : ''}><summary><span>Area, building, trade</span>${nActive ? `<span class="fcount">${nActive} set</span>` : ''}<span class="fsel">${esc([f.area, f.kind && KINDS.find(k => k[0] === f.kind)?.[1], f.building, f.trade].filter(Boolean).join(' › ') || 'All')}</span></summary>
      <div class="fbody"><div class="row"><select id="fArea">${options(keep(uniq(pool, 'a'), 'area'), f.area, 'All areas')}</select>
        <select id="fKind" aria-label="Works">${KINDS.map(([k, l]) => `<option value="${k}" ${k === f.kind ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <div class="row">
        <select id="fBuilding">${options(keep(uniq(inArea, 'b'), 'building'), f.building, 'All buildings')}</select>
        <select id="fTrade">${options(keep(uniq(inBuilding, 't'), 'trade'), f.trade, 'All trades')}</select>
      </div>
      ${netHtml}${nActive ? '<button type="button" class="linkbtn" id="fClear">Clear filters</button>' : ''}</div></details>
      <div class="chips">${chips.map(([k, l]) => `<button type="button" data-chip="${k}" class="${f.chip === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    </div>
    <div class="count">${list.length.toLocaleString()} activit${list.length === 1 ? 'y' : 'ies'}${f.chip === 'due' && !f.q.trim() ? ' planned to have started by today and not finished' : ''}${f.chip === 'behind' && !f.q.trim() ? (state.dash ? ' with less done than the baseline plans for today' : ' (loading the baseline…)') : ''}</div>
    ${el ? `<div class="hint" style="margin:0 2px 8px">Updates here are for <b>${esc(el.n)}</b> only. The P6 activity % is worked out from all its elements.</div>` : ''}
    <div class="list">${list.slice(0, state.limit).map(a => activityCard(a, el)).join('') || '<div class="empty">No activities match these filters.</div>'}</div>
    ${list.length > state.limit ? `<button class="btn more" id="more" type="button">Show more (${(list.length - state.limit).toLocaleString()} left)</button>` : ''}`;

  const set = (k, v, reset = []) => { if (k !== 'chip') state.fOpen = true; f[k] = v; reset.forEach(r => f[r] = ''); state.limit = PAGE; saveFilters(); render(); };
  $('#fArea').onchange = e => set('area', e.target.value, ['building', 'trade', 'net', 'grp', 'el']);
  $('#fKind').onchange = e => set('kind', e.target.value, ['building', 'trade', 'net', 'grp', 'el']);
  $('#fBuilding').onchange = e => set('building', e.target.value, ['trade', 'net', 'grp', 'el']);
  $('#fTrade').onchange = e => set('trade', e.target.value, ['net', 'grp', 'el']);
  $('#fNet')?.addEventListener('change', e => set('net', e.target.value, ['grp', 'el']));
  $('#fGrp')?.addEventListener('change', e => set('grp', e.target.value, ['el']));
  $('#fEl')?.addEventListener('change', e => set('el', e.target.value));
  bindElCards($('#view'));
  let tmr; $('#q').oninput = e => { clearTimeout(tmr); tmr = setTimeout(() => { f.q = e.target.value; state.limit = PAGE; saveFilters(); render(); $('#q').focus(); const v = $('#q').value; $('#q').setSelectionRange(v.length, v.length); }, 250); };
  $('#view').querySelectorAll('[data-chip]').forEach(b => b.onclick = () => set('chip', b.dataset.chip));
  showOn($('#view .chips'));
  $('#more')?.addEventListener('click', () => { state.limit += PAGE; render(); });
  $('#vFind')?.addEventListener('click', e => voiceFind(e.currentTarget));
  $('.fpanel')?.addEventListener('toggle', e => { state.fOpen = e.target.open; });
  $('#fClear')?.addEventListener('click', () => set('area', '', ['kind', 'building', 'trade', 'net', 'grp', 'el']));
}

// ---------- Voice: "manhole MH-12 forty percent started yesterday" ----------
// Finds the element or activity from the words, opens its form and fills the fields; the user checks and taps Save.
const compact = x => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
async function voiceHear(btn) {
  btn.classList.add('on'); btn.disabled = true;
  try { return await listen(); }
  catch (e) { toast(e.message); return null; }
  finally { btn.classList.remove('on'); btn.disabled = false; }
}
async function voiceFind(btn) {
  toast('Listening… e.g. “MH-12 forty percent started yesterday”');
  const heard = await voiceHear(btn);
  if (!heard) return;
  const today = todayISO();
  let best = null;
  for (const text of heard) {
    const p = parseProgress(text, today), key = compact(p.rest);
    if (!key) { best = best || { text, p, els: [], acts: [] }; continue; }
    const scope = filtered();
    const ids = new Set(scope.map(a => a.id));
    // elements in the current filters first (names like MH-12 repeat across groups), then everywhere
    const elHits = pool => pool.filter(el => compact(el.n).length >= 3 && key.includes(compact(el.n)));
    let els = elHits(netScope(scope));
    if (!els.length) els = elHits(state.net.elements);
    const longest = Math.max(0, ...els.map(el => compact(el.n).length));
    els = els.filter(el => compact(el.n).length === longest && !el.hide);
    if (els.length > 1) { // same name in several places: keep the ones whose area / group words were also said ("GT-13 group 7 MH-01")
      const said = compact(p.rest.replace(/\bgroup\s*0?(\d+)/g, (_, n) => 'g' + n.padStart(2, '0')));
      const hits = el => el.k.toLowerCase().replace(/-(\d)/g, '$1').split(/[-\s]+/).filter(t => t.length >= 2 && said.includes(compact(t))).length;
      const top = Math.max(...els.map(hits));
      els = els.filter(el => hits(el) === top);
    }
    const acts = els.length ? [] : state.activities.filter(a => key.includes(compact(a.id)) || (key.length >= 4 && compact(a.id).includes(key)));
    const cand = { text, p, els, acts };
    if (!best || (cand.els.length || cand.acts.length) && (!(best.els.length || best.acts.length) || cand.els.length + cand.acts.length < best.els.length + best.acts.length)) best = cand;
    if (els.length === 1 || acts.length === 1) break;
  }
  const { text, p, els, acts } = best;
  state.voicePending = { p, text, at: Date.now() };
  state._entries = await store.all('entries');
  if (els.length === 1) {
    const el = els[0], inScope = el.a.filter(x => state.byId.has(x[0]));
    if (inScope.length === 1) return openActivity(inScope[0][0], el.k);
    openNetElement(el); return toast(`Heard “${text}”. Pick the activity for ${el.n}; the values you said will be filled in.`);
  }
  if (acts.length === 1) return openActivity(acts[0].id);
  state.f.q = els.length ? '' : p.rest; state.limit = PAGE; saveFilters(); render();
  toast(els.length > 1 ? `Heard “${text}”: ${els.length} elements are called that. Choose the area and building, then tap the mic again.`
    : `Heard “${text}”. Pick the activity; the values you said will be filled in.`);
}
// Apply spoken values to the open form (from the form's mic, or carried over from the Activities tab mic).
function applyVoice(sheet, v, setPct) {
  const { p, text } = v;
  if (p.start) $('#aStart', sheet).value = p.start;
  if (p.pct != null) setPct(p.pct);
  if (p.finish) { $('#aFinish', sheet).value = p.finish; setPct(100); }
  if (p.note) $('#note', sheet).value = p.note;
  const said = [p.pct != null && p.pct + '%', p.start && 'start ' + fmtDate(p.start), p.finish && 'finish ' + fmtDate(p.finish), p.note && 'note'].filter(Boolean);
  $('#vHeard', sheet).innerHTML = `Heard “${esc(text)}”. ${said.length ? 'Filled in: ' + esc(said.join(', ')) + '. Check, then tap Save.' : 'Nothing to fill in. Try e.g. “60 percent started yesterday”.'}`;
}

// Updates tab: my progress updates, or every voice note the team recorded.
const updSwitch = () => `<div class="chips" style="margin-bottom:12px"><button type="button" data-uv="" class="${state.updView ? '' : 'on'}">My updates</button><button type="button" data-uv="voice" class="${state.updView === 'voice' ? 'on' : ''}">🎙 Voice notes</button><button type="button" data-uv="photos" class="${state.updView === 'photos' ? 'on' : ''}">📷 Photos</button></div>`;
const bindUpdSwitch = () => $('#view').querySelectorAll('[data-uv]').forEach(b => b.onclick = () => { state.updView = b.dataset.uv; render(); });
async function renderVoiceNotes() {
  const [notes, { list, people }, last] = await Promise.all([store.all('voice'), concernCtx(), lastSyncAt()]);
  const items = voiceItems(notes, list, id => people[id || state.user?.id]?.name || (!id || id === state.user?.id ? 'me' : 'team'));
  const local = new Set();
  for (const i of items) if (await store.get('audio', i.id)) local.add(i.id);
  if (state.tab !== 'updates' || state.updView !== 'voice') return;
  $('#view').innerHTML = `${updSwitch()}<div id="vAll"></div>`;
  bindUpdSwitch();
  renderVoiceList($('#vAll'), { items, view: state.vlView || (state.vlView = {}), src: i => getAudio(supa, i.id, i.path), hasLocal: i => local.has(i.id), projectName: PROJECT.name, toast,
    hint: `As of the last sync (${fmtTime(last)}). Building notes are deleted after ${NOTE_DAYS} days; concern notes are kept.` });
}
async function renderPhotos() {
  $('#view').innerHTML = `${updSwitch()}<div id="pAll"><div class="empty">Loading photos…</div></div>`;
  bindUpdSwitch();
  const people = state._people || {};
  let photos, problem = '';
  try { photos = await loadPhotos(state.user ? supa : null); } catch (e) { problem = e.message; photos = await loadPhotos(null); }
  if (state.tab !== 'updates' || state.updView !== 'photos') return;
  renderPhotoList($('#pAll'), { photos, view: state.plView || (state.plView = {}), supa, uid: state.user?.id, nameOf: id => id === state.user?.id ? 'me' : people[id]?.name || 'team', projectName: PROJECT.name, toast, zipMax: 200,
    hint: problem || (navigator.onLine ? 'Photos taken from the map by the whole team.' : 'No internet connection: only the photos waiting on this phone are shown.'),
    onDeleted: () => { refreshSyncButton(); renderPhotos(); toast('Photo deleted.'); } });
}
async function renderUpdates() {
  if (state.updView === 'photos') return renderPhotos();
  if (state.updView) return renderVoiceNotes();
  const entries = (await store.all('entries')).sort((a, b) => b.recorded_at.localeCompare(a.recorded_at));
  const pending = entries.filter(e => !e.synced);
  const [last, save] = await Promise.all([lastSyncAt(), lastSave()]);
  if (state.tab !== 'updates' || state.updView) return;
  const saveText = !save ? '' : [save.entries.length && `${save.entries.length} update${save.entries.length === 1 ? '' : 's'}`, save.visits.length && `${save.visits.length} “no change”`].filter(Boolean).join(' and ');
  const row = e => {
    const a = state.byId.get(e.activity_id) || { n: '(activity not in list)' };
    return `<div class="card" ${e.element_id ? `data-elact="${esc(e.element_id)}" data-act="${esc(e.activity_id)}"` : `data-open="${esc(e.activity_id)}"`} role="button" tabindex="0">
      <div class="id">${esc(e.activity_id)} · ${fmtTime(e.recorded_at)}</div>
      <div class="name">${e.element_id ? esc(state.net.byKey.get(e.element_id)?.n || e.element_id) + ' · ' : ''}${esc(a.n)}</div>
      <div class="meta">
        ${state.rejected.has(e.id) ? '<span class="tag over">Sent back by the office</span>' : `<span class="tag ${e.synced ? 'synced' : 'local'}">${e.synced ? 'Synced' : 'Waiting to sync'}</span>`}
        <span>${e.pct_complete}%</span>
        <span>Start ${fmtDate(e.actual_start)}</span><span>Finish ${fmtDate(e.actual_finish)}</span>
        ${e.photo_count ? `<span>${e.photo_count} photo${e.photo_count > 1 ? 's' : ''}</span>` : ''}
      </div>
      ${!e.synced ? `<div style="margin-top:8px"><button class="btn" type="button" data-del="${esc(e.id)}">Delete</button></div>` : ''}
    </div>`;
  };
  $('#view').innerHTML = `${updSwitch()}
    ${sentBackHtml()}
    ${save ? `<div class="section undo" style="margin-bottom:12px"><div><b>Last save</b><span class="hint">${saveText} · ${fmtTime(save.at)}</span></div><button class="btn" id="undoLast" type="button">Undo last save</button></div>` : ''}
    <div class="section" style="margin-bottom:12px">
      <div><b>${pending.length}</b> update${pending.length === 1 ? '' : 's'} waiting to sync · last sync ${fmtTime(last)}</div>
      <button class="btn primary block" id="syncHere" type="button">Sync now</button>
    </div>
    <div class="list">${entries.map(row).join('') || '<div class="empty">You have not recorded any progress yet.</div>'}</div>`;
  bindUpdSwitch(); bindSentBack();
  $('#undoLast')?.addEventListener('click', () => { if (confirm(`Undo the last save (${saveText})?`)) undoSave(save.id); });
  $('#syncHere').onclick = () => runSync();
  $('#view').querySelectorAll('[data-elact]').forEach(c => c.addEventListener('click', async ev => { if (ev.target.closest('[data-del]')) return; state._entries = await store.all('entries'); openActivity(c.dataset.act, c.dataset.elact); }));
  $('#view').querySelectorAll('[data-del]').forEach(b => b.onclick = async ev => {
    ev.stopPropagation();
    if (!confirm('Delete this update?')) return;
    takeBack(x => x.id === b.dataset.del);
  });
}
// ---------- Updates the office sent back ----------
function sentBackHtml() {
  if (!state.sentBack.length) return '';
  return `<div class="section back" style="margin-bottom:12px"><h3>Sent back by the office (${state.sentBack.length})</h3>
    <div class="hint">These do not count. The activity shows its progress from before. Correct it with a new update, or dismiss it.</div>
    ${state.sentBack.slice(0, 30).map(e => `<div class="bk"><div class="name">${e.element_id ? esc(state.net.byKey.get(e.element_id)?.n || e.element_id) + ' · ' : ''}${esc(state.byId.get(e.activity_id).n)}</div>
      <div class="why">${e.review_note ? `“${esc(e.review_note)}”` : 'No reason was given.'}</div>
      <div class="hint">You recorded ${Number(e.pct_complete)}% on ${fmtTime(e.recorded_at)}${e.reviewed_at ? ` · sent back ${fmtTime(e.reviewed_at)}${state._people?.[e.reviewed_by]?.name ? ' by ' + esc(state._people[e.reviewed_by].name) : ''}` : ''}</div>
      <div class="bkb"><button type="button" class="btn primary" data-fix="${esc(e.id)}">Correct it</button><button type="button" class="btn" data-drop="${esc(e.id)}">Dismiss</button></div></div>`).join('')}
    ${state.sentBack.length > 30 ? `<div class="hint">and ${state.sentBack.length - 30} more</div>` : ''}</div>`;
}
function bindSentBack() {
  $('#view').querySelectorAll('[data-fix]').forEach(b => b.onclick = async () => { const e = state.rejected.get(b.dataset.fix); state._entries = await store.all('entries'); openActivity(e.activity_id, e.element_id); });
  $('#view').querySelectorAll('[data-drop]').forEach(b => b.onclick = async () => {
    try { localStorage.setItem(lsKey('rejectedSeen'), JSON.stringify([...seenRejected().filter(id => state.rejected.has(id)), b.dataset.drop])); } catch { /* private mode */ }
    await loadLocal(); render();
  });
}

async function renderSettings() {
  const last = await lastSyncAt();
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  $('#view').innerHTML = `<div class="settings">
    <div class="section"><h3>Project</h3>
      <div class="chips">${visibleProjects().map(([k, p]) => `<button type="button" data-proj="${k}" class="${k === PID ? 'on' : ''}">${esc(p.name)}</button>`).join('')}</div>
      <div class="hint">Each project keeps its own activities, updates, photos and concerns. Updates not yet synced stay on this phone and sync next time you open that project.</div>
    </div>
    <div class="section"><h3>Account</h3>
      <div>${isConfigured ? (state.user ? `Signed in as <b>${esc(state.user.email)}</b>` : 'Not signed in') : 'Demo mode. Updates stay on this phone until the server is set up.'}</div>
      ${isConfigured && state.user ? '<button class="btn" id="signOut" type="button">Sign out</button>' : ''}
    </div>
    <div class="section"><h3>Sync</h3>
      <div>Last sync: <b>${fmtTime(last)}</b></div>
      <div class="hint">Your updates upload by themselves after each save when there is internet. The team's progress downloads once a day, or when you tap Sync now.</div>
      <button class="btn primary" id="syncHere" type="button">Sync now</button>
    </div>
    <div class="section"><h3>Site map</h3>
      <div id="calInfo" class="hint">Checking calibration…</div>
      <button class="btn" id="calBtn" type="button">Calibrate map</button>
    </div>
    <div class="section" id="exportSec" hidden><h3>Export for P6 (reviewers)</h3>
      <div class="hint">For the P6 (XER) update. Same Excel as the office page: newest approved update per activity up to the cut-off, laid out for the P6 import. Needs internet.</div>
      <label class="field">Cut-off (data date)<input type="date" id="exCut" value="${todayISO()}"></label>
      <label class="check"><input type="checkbox" id="exPend"> Also include updates still waiting for review</label>
      <label class="check"><input type="checkbox" id="exChanged" checked> Only activities that differ from P6 (${fmtDate(state.dataDate)})</label>
      <button class="btn primary" id="exGo" type="button">Download P6 file</button>
      <div class="hint" id="exInfo"></div>
      ${PID === 'mrj' ? '<div id="tsBox" style="display:grid;gap:10px;margin-top:8px"></div>' : ''}
      <h3 style="margin-top:8px">AutoCAD status drawing</h3>
      <div class="hint">One DXF file with ${PID === 'yanbu' ? '6 layouts: buildings substructure and superstructure, raceways, oily, storm and sewage networks' : '7 layouts: buildings substructure and superstructure, raceways, oily, chemical, storm and sea water networks'}, coloured by status. Uses the progress shown on this phone.</div>
      <button class="btn" id="cadGo" type="button">Download AutoCAD (DXF)</button>
      <div class="hint" id="cadInfo"></div>
      <h3 style="margin-top:8px">Import progress from Excel</h3>
      <div class="hint">Load progress from an Excel file (your tracking sheet, the P6 file above after editing, a P6 export, the tracking sheets or the import template). Shows what will change before saving. Needs internet.</div>
      <button class="btn" id="impGo" type="button">Import from Excel…</button>
      <div class="hint" id="impInfo"></div>
    </div>
    <div class="section"><h3>Schedule data</h3>
      <div>${state.activities.length.toLocaleString()} site activities from the P6 update of <b>${fmtDate(state.dataDate)}</b>.</div>
    </div>
    ${standalone ? '' : `<div class="section"><h3>Add to home screen</h3>
      <div class="hint"><b>iPhone (Safari):</b> tap the Share button, then "Add to Home Screen".<br>
      <b>Android (Chrome):</b> tap the ⋮ menu, then "Install app" or "Add to Home screen".</div></div>`}
  </div>`;
  $('#view').querySelectorAll('[data-proj]').forEach(b => b.onclick = () => switchProject(b.dataset.proj));
  $('#syncHere').onclick = () => runSync();
  $('#calBtn').onclick = startCalibration;
  myRole().then(r => { if (['admin', 'reviewer'].includes(r) && $('#exportSec')) { $('#exportSec').hidden = false; $('#exGo').onclick = exportFromPhone; $('#cadGo').onclick = cadFromPhone; $('#impGo').onclick = importFromPhone; trackFromPhone(); } });
  getCalibration().then(c => { const el = $('#calInfo'); if (el) el.textContent = c ? `Calibrated ${fmtTime(c.savedAt)} from ${c.points?.length || 2} points${c.points?.length > 2 && c.rms != null ? ` (average error ${c.rms.toFixed(1)} m)` : ` (${c.gridDist.toFixed(0)} m apart)`}. Recalibrate only if "Near me" looks wrong.` : 'Not calibrated yet. Stand at two or more known points on site to line up GPS with the drawing.'; });
  $('#signOut')?.addEventListener('click', async () => {
    if (await pendingCount() && !confirm('Some updates are not synced yet. They stay on this phone. Sign out anyway?')) return;
    await supa.auth.signOut(); state.user = null; state.role = null; state.ddAsked = false; forgetMyProjects(); render();
  });
}

// Role of the signed-in user (admin sees the P6 export). Cached for use offline.
async function myRole() {
  if (!isConfigured || !state.user) return null;
  const key = 'role:' + state.user.id;
  if (navigator.onLine) {
    const { data } = await supa.from('profiles').select('role').eq('id', state.user.id).maybeSingle();
    if (data?.role) { try { localStorage.setItem(key, data.role); } catch { /* private mode */ } return data.role; }
  }
  try { return localStorage.getItem(key); } catch { return null; }
}
function loadScript(src) {
  return new Promise((res, rej) => { const t = document.createElement('script'); t.src = src; t.onload = res; t.onerror = () => rej(new Error('Could not load ' + src)); document.head.appendChild(t); });
}
async function cadFromPhone() {
  const info = $('#cadInfo'); info.textContent = 'Preparing the drawing…';
  try {
    const { exportCad } = await import('./cadexport.js');
    const c = await exportCad({ byId: state.byId, net: state.net, actPct: a => current(a).pct, elPct: (el, id) => elState(el, id).pct, dataDate: state.dataDate, today: todayISO() });
    info.textContent = `Drawing downloaded (${Object.values(c).reduce((t, n) => t + n, 0).toLocaleString()} items coloured).`;
  } catch (e) { info.textContent = 'Export failed: ' + e.message; }
}
async function allEntries() {
  const entries = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supa.from('progress_entries').select('*').eq('project', PID).order('recorded_at', { ascending: false }).range(from, from + 999);
    if (error) throw error;
    entries.push(...data);
    if (data.length < 1000) break;
  }
  return entries;
}
async function importFromPhone() {
  const info = $('#impInfo');
  if (!navigator.onLine) { info.textContent = 'No internet. The import saves straight to the server.'; return; }
  try {
    info.textContent = '';
    if (!window.XLSX) await loadScript('vendor/xlsx.full.min.js');
    const { openImport } = await import('./p6import.js');
    openImport({ supa, userId: state.user.id, canApprove: true,
      getCtx: async () => ({ actList: state.activities, acts: state.byId, dataDate: state.dataDate, net: state.net, entries: await allEntries(),
        tracking: await fetch(dataUrl('tracking.json')).then(r => r.json()).catch(() => []) }),
      onDone: () => runSync() });
  } catch (e) { info.textContent = 'Import failed: ' + e.message; }
}
// Tracking sheet in the team's own layout, filled with the progress (same cut-off and pending choice as the P6 file).
async function trackFromPhone() {
  const box = $('#tsBox'); if (!box) return;
  const { trackingHtml, bindTracking } = await import('./trackexport.js');
  box.innerHTML = trackingHtml();
  bindTracking({ root: box, supa, getCtx: async () => {
    const upTo = $('#exCut').value, includePending = $('#exPend').checked;
    const { makeExporter } = await import('./p6export.js');
    const x = makeExporter({ entries: await allEntries(), actList: state.activities, acts: state.byId, dataDate: state.dataDate, net: state.net });
    return { latest: x.latestByActivity({ upTo, includePending }), stateFor: x.stateFor, acts: state.byId, net: state.net, label: upTo || todayISO() };
  } });
}
async function exportFromPhone() {
  const info = $('#exInfo'), btn = $('#exGo');
  if (!navigator.onLine) { info.textContent = 'No internet. The export reads everyone\'s updates from the server.'; return; }
  btn.disabled = true;
  try {
    info.textContent = 'Downloading updates…';
    const entries = await allEntries();
    const { data: profs } = await supa.from('profiles').select('id, full_name');
    if (!window.XLSX) await loadScript('vendor/xlsx.full.min.js');
    const { makeExporter } = await import('./p6export.js');
    info.textContent = 'Loading the tracking sheets…';
    const tracking = await fetch(dataUrl('tracking.json')).then(r => r.json()).catch(() => []);
    const n = makeExporter({ entries, actList: state.activities, acts: state.byId, dataDate: state.dataDate, net: state.net, tracking,
      names: new Map((profs || []).map(p => [p.id, p.full_name || p.id.slice(0, 8)])) })
      .exportExcel({ upTo: $('#exCut').value, includePending: $('#exPend').checked, onlyChanged: $('#exChanged').checked });
    info.textContent = `${n} activit${n === 1 ? 'y' : 'ies'} exported from ${entries.length} updates.`;
  } catch (e) { info.textContent = 'Export failed: ' + e.message; }
  finally { btn.disabled = false; }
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
    state.user = data.user; state.checkedAt = 0; await loadMyProjects(supa, data.user.id); render(); maybeAutoSync();
  };
}

function render() {
  if (isConfigured && !state.user) return renderLogin();
  $('#tabs').hidden = false;
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === state.tab));
  document.body.classList.toggle('map-mode', state.tab === 'map');
  if (state.tab !== 'map') { state.mapView = null; tracker.stop(); } else if (state.mapView && !state.mapView0) state.mapView0 = state.mapView.view();
  if (state.tab === 'activities') renderActivities();
  else if (state.tab === 'map') renderMap();
  else if (state.tab === 'updates') renderUpdates();
  else if (state.tab === 'concerns') renderConcerns();
  else if (state.tab === 'mywork') renderMyWork();
  else if (state.tab === 'dashboard') renderDashboard();
  else renderSettings();
}

// ---------- My work: the opening screen ----------
// The user's buildings (P6 area + building): the ones they recorded progress on in the last 30 days, plus
// the ones they ticked, minus the ones they unticked. The choice is kept on this phone, per project.
const DAY = 86400000, MW_FRESH = 7, MW_RECENT = 30;
const groupKey = a => `${a.a}|${a.b}`;
function myPicks() { try { return { add: [], hide: [], ...JSON.parse(localStorage.getItem(lsKey('myBuildings')) || '{}') }; } catch { return { add: [], hide: [] }; } }
function myBuildings(people) {
  const picks = myPicks(), since = new Date(Date.now() - MW_RECENT * DAY).toISOString(), me = people?.[state.user?.id]?.name;
  const keys = new Set(picks.add);
  const seen = id => { const a = state.byId.get(id); if (a?.b) keys.add(groupKey(a)); };
  for (const e of [...state.local.values(), ...state.localEl.values()]) if (e.recorded_at > since) seen(e.activity_id);
  if (me) for (const r of state.remote.values()) if (r.recorded_by === me && r.recorded_at > since) seen(r.activity_id);
  picks.hide.forEach(k => keys.delete(k));
  return keys;
}
// Due = in progress, or expected to have started by today, and not finished.
const isDue = (a, c) => c.status === 'A' || (c.status === 'N' && !!a.ps && a.ps <= todayISO());
function workGroups(keys) {
  const m = new Map([...keys].map(k => [k, { key: k, area: k.split('|')[0], name: k.split('|')[1], acts: [], due: [], stale: 0, left: 0, at: null }]));
  const fresh = new Date(Date.now() - MW_FRESH * DAY).toISOString();
  for (const a of state.activities) {
    const g = m.get(groupKey(a)); if (!g) continue;
    const c = current(a);
    g.acts.push(a);
    if (c.at && (!g.at || c.at > g.at)) g.at = c.at;
    if (c.status === 'C') continue;
    g.left++;
    if (isDue(a, c)) { g.due.push(a); if (!c.at || c.at < fresh) g.stale++; }
  }
  const R = roundNow();
  for (const r of R?.values() || []) { const g = m.get(groupKey(r.st.items[0].a)); if (g) { g.rn = (g.rn || 0) + 1; if (r.covered) g.rc = (g.rc || 0) + 1; } }
  return [...m.values()].filter(g => g.acts.length).sort((x, y) => y.stale - x.stale || y.due.length - x.due.length || natural(x.name, y.name));
}
function agoText(at) {
  if (!at) return 'No site update yet';
  const d = dayNum(todayISO()) - dayNum(new Date(new Date(at).getTime() - new Date(at).getTimezoneOffset() * 60000).toISOString().slice(0, 10));
  return 'Last updated ' + (d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`);
}
async function renderMyWork() {
  const { list, people } = await concernCtx();
  if (state.tab !== 'mywork') return;
  if (!roundReady()) loadMapData().then(() => { if (state.tab === 'mywork' && roundReady()) renderMyWork(); }).catch(() => {});
  const groups = workGroups(myBuildings(people)), mine = new Set(groups.map(g => g.key)), inMine = st => !mine.size || mine.has(groupKey(st.items[0].a));
  const R = roundNow(), round = R && [...R.values()].filter(r => inMine(r.st)), asks = R && questions().filter(q => inMine(q.st)).length;
  const over = list.filter(c => isOverdue(c) && isMine(c)).length;
  $('#view').innerHTML = `<div class="mywork">
    <h1>My work</h1>
    <div class="two"><button type="button" class="btn primary" id="mwNear">📍 Where I am</button><button type="button" class="btn" id="mwFind">🔍 Find activity</button></div>
    ${state.sentBack.length ? `<button type="button" class="card mwback" id="mwBack"><b>${state.sentBack.length} update${state.sentBack.length === 1 ? '' : 's'} sent back by the office</b><span>See why and correct ${state.sentBack.length === 1 ? 'it' : 'them'}</span></button>` : ''}
    <div class="two mwtiles">
      <button type="button" class="card" id="mwRound"><b>${round ? `${round.filter(r => r.covered).length} of ${round.length}` : '…'}</b><span>structures covered this week${groups.length ? ' in my buildings' : ''}</span></button>
      <button type="button" class="card" id="mwAsk"><b>${asks ?? '…'}</b><span>quick question${asks === 1 ? '' : 's'}: finished or started by now?</span></button>
      ${groups.length || over ? `<button type="button" class="card wide" id="mwCon"><b class="${over ? 'bad' : ''}">${over}</b><span>of my concerns overdue</span></button>` : ''}</div>
    <div class="mwhead"><h2>My buildings</h2>${groups.length ? '<button type="button" class="linkbtn" id="mwPick">Add or remove</button>' : ''}</div>
    ${groups.length ? `<div class="list">${groups.map(g => `<button type="button" class="card mwb" data-g="${esc(g.key)}"><span><span class="name">${esc(g.name)}</span><span class="hint">${esc(g.area)} · ${agoText(g.at)}${g.rn ? `<br>${g.rc === g.rn ? '✓ All covered this week' : `${g.rc || 0} of ${g.rn} covered this week`}` : ''}</span></span>
        <span class="tag ${g.due.length ? 'A' : g.left ? 'N' : 'C'}">${g.due.length ? g.due.length + ' due' : g.left ? 'Nothing due' : 'Complete'}</span></button>`).join('')}</div>`
      : `<div class="section"><div>Choose the buildings you follow, and what is due in them shows here. A building you record progress on is added by itself.</div><button type="button" class="btn primary block" id="mwPick">Choose my buildings</button></div>`}
  </div>`;
  $('#mwNear').onclick = () => { state.nearOnOpen = true; state.tab = 'map'; render(); };
  $('#mwFind').onclick = () => { state.tab = 'activities'; render(); window.scrollTo(0, 0); $('#q')?.focus(); };
  $('#mwBack')?.addEventListener('click', () => { state.tab = 'updates'; state.updView = ''; render(); window.scrollTo(0, 0); });
  $('#mwRound').onclick = () => { if (roundNow()) { state.rv = null; openRound(mine.size ? '__mine' : ''); } else toast('The site map is still loading.'); };
  $('#mwAsk').onclick = () => roundNow() ? openAsk() : toast('The site map is still loading.');
  $('#mwCon')?.addEventListener('click', () => { state.cf = { area: '', status: 'mine' }; state.tab = 'concerns'; render(); });
  $('#mwPick').onclick = () => openPickBuildings(people);
  $('#view').querySelectorAll('[data-g]').forEach(b => b.onclick = () => openWorkGroup(groups.find(g => g.key === b.dataset.g)));
}
function openWorkGroup(g) {
  const sheet = $('#sheet'), due = byStart(g.due), own = bulkActs(due), more = g.left - due.length, MAX = 60;
  sheet.innerHTML = `<div class="head"><div style="flex:1"><h2>${esc(g.name)}</h2><div class="hint">${esc(g.area)} · ${due.length} due of ${g.left} remaining · ${agoText(g.at)}</div></div><button class="close" type="button" aria-label="Close">×</button></div>
    <div class="body">${own.length ? `<div><button type="button" class="btn primary block" id="gBulk">✎ Update all due activities (${own.length})</button>${state.bulk?.get('g:' + g.key)?.rows.size ? '<div class="hint">You have changes here that are not saved yet.</div>' : ''}</div>` : ''}
      <div class="list">${due.slice(0, MAX).map(a => activityCard(a)).join('') || '<div class="empty">Nothing is due here today.</div>'}</div>
      ${g.left > Math.min(due.length, MAX) ? `<button type="button" class="btn block" id="gAll">Show all ${g.left.toLocaleString()} remaining${more > 0 ? `, ${more.toLocaleString()} not due yet` : ''}</button>` : ''}</div>`;
  $('.close', sheet).onclick = () => sheet.close();
  $('#gBulk', sheet)?.addEventListener('click', () => openBulk({ id: 'g:' + g.key, name: g.name }, due, null, state.activities.filter(a => a.a === g.area && a.b === g.name)));
  $('#gAll', sheet)?.addEventListener('click', () => { sheet.close(); Object.assign(state.f, { area: g.area, building: g.name, trade: '', net: '', grp: '', el: '', q: '', chip: 'rem', kind: '' }); state.limit = PAGE; saveFilters(); state.tab = 'activities'; render(); window.scrollTo(0, 0); });
  showSheet();
}
function openPickBuildings(people) {
  const sheet = $('#sheet'), mine = myBuildings(people), areas = uniq(state.activities, 'a');
  sheet.innerHTML = `<div class="head"><div style="flex:1"><h2>My buildings</h2><div class="hint">Tick the ones you follow. Kept on this phone.</div></div><button class="close" type="button" aria-label="Close">×</button></div>
    <div class="body mwpick"><input type="search" id="mwQ" placeholder="Search building or area" autocomplete="off">
      ${areas.map(ar => { const bs = uniq(state.activities.filter(a => a.a === ar), 'b'), n = bs.filter(b => mine.has(ar + '|' + b)).length;
        return `<details class="bpick" ${n ? 'open' : ''}><summary><b>${esc(ar)}</b> <span class="hint">${bs.length} building${bs.length === 1 ? '' : 's'}</span></summary>${bs.map(b => `<label><input type="checkbox" data-mb="${esc(ar + '|' + b)}" ${mine.has(ar + '|' + b) ? 'checked' : ''}> <span>${esc(b)}</span></label>`).join('')}</details>`; }).join('')}
      <div class="savebar"><button type="button" class="btn primary block" id="mwDone">Done</button></div></div>`;
  const was = new Map([...sheet.querySelectorAll('details')].map(d => [d, d.open]));
  $('#mwQ', sheet).oninput = e => {
    const words = e.target.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    for (const [d, open] of was) {
      let hit = 0;
      d.querySelectorAll('label').forEach(l => { const ok = words.every(w => l.querySelector('input').dataset.mb.toLowerCase().includes(w)); l.hidden = !ok; if (ok) hit++; });
      d.hidden = !hit; d.open = words.length ? hit > 0 : open || !!d.querySelector('input:checked');
    }
  };
  sheet.querySelectorAll('[data-mb]').forEach(c => c.onchange = () => { // saved at once, so closing the panel any way keeps it
    const p = myPicks(), k = c.dataset.mb;
    p.add = p.add.filter(x => x !== k); p.hide = p.hide.filter(x => x !== k); (c.checked ? p.add : p.hide).push(k);
    try { localStorage.setItem(lsKey('myBuildings'), JSON.stringify(p)); } catch { /* private mode */ }
    renderMyWork();
  });
  $('.close', sheet).onclick = $('#mwDone', sheet).onclick = () => sheet.close();
  showSheet();
}

// ---------- Weekly round (round.js) ----------
const roundReady = () => !!(state.layout || state.noMap);
const allStructures = () => state.structs || (state.structs = structuresOf({ layout: state.layout, net: state.net, activities: state.activities, byId: state.byId }));
function roundNow() { // structure key -> { st, due, covered, how, at, by }; null while the map data is loading
  if (!roundReady()) return null;
  if (state.round && state.roundDay === todayISO()) return state.round;
  const wk = weekOf(), from = wk.from.toISOString(), touched = new Map();
  for (const [k, e] of state.remote) if (Date.parse(e.recorded_at) >= wk.from) touched.set(k, { at: e.recorded_at, by: e.recorded_by || 'team' });
  for (const m of [state.local, state.localEl]) for (const [k, e] of m) if (!e._el && e.recorded_at >= from && !(touched.get(k)?.at > e.recorded_at)) touched.set(k, { at: e.recorded_at, by: 'me' });
  const visits = latestVisits(state.visits.filter(v => Date.parse(v.visited_at) >= wk.from), id => !id || id === state.user?.id ? 'me' : state._people?.[id]?.name || 'team');
  state.roundDay = todayISO();
  return state.round = roundState(allStructures(), { status: (a, el) => progressOf(a, el).status, touched, visits, last: wk.last });
}
const roundText = r => `${r.how === 'nochange' ? 'No change' : 'Updated'} ${fmtTime(r.at)}${r.by ? ` by ${r.by}` : ''}`;
// The structures behind an outline or element on the map; a building with parts stands for all its parts.
function roundOf({ el, b, s }) {
  const R = roundNow(); if (!R) return [];
  if (el) return [R.get('e:' + el.k)].filter(Boolean);
  if (s?.ids) return [R.get(`p:${b.id}:${s.part}`)].filter(Boolean);
  return [...R.values()].filter(r => r.st.b?.id === b.id);
}
function roundHtml(it) {
  const list = roundOf(it), left = list.filter(r => !r.covered);
  if (!list.length) return '';
  if (left.length) return `<div><button type="button" class="btn block" id="rNo">✓ No change this week</button><div class="hint">For the weekly round: checked, and nothing moved${left.length > 1 ? ` in its ${left.length} parts` : ''}. The progress stays as it is.</div></div>`;
  return `<div class="rok">✓ Covered this week <span class="hint">${esc(roundText(list.reduce((m, r) => r.at > m.at ? r : m)))}</span></div>`;
}
function bindRound(sheet, it) {
  $('#rNo', sheet)?.addEventListener('click', () => { const left = roundOf(it).filter(r => !r.covered).map(r => r.st); sheet.close(); noChange(left); });
}
const visitOf = (st, save) => ({ id: uuid(), structure: st.key, name: st.name, area: st.area || null, user_id: state.user?.id || null, visited_at: save.at, dirty: true, save_id: save.id });
async function noChange(sts, quiet = false) {
  if (!sts.length) return null;
  const save = newSave();
  await store.putMany('visits', sts.map(st => visitOf(st, save)));
  await loadLocal(); refreshSyncButton(); state.mapView?.redraw(); drawRound();
  if (!quiet) toast(`${sts.length === 1 ? sts[0].name : `${sts.length} structures`}: no change this week.`, { label: 'Undo', run: () => undoSave(save.id) });
  if (state.tab === 'mywork') renderMyWork();
  push();
  return save;
}
async function openStructure(st) {
  state._entries = await store.all('entries');
  if (st.el) return openNetElement(st.el);
  if (st.b) return openBuilding(st.s ? asPart(st.b, st.s) : st.b, st.s || null);
  const acts = st.items.map(i => i.a);
  openBulk({ id: st.key, name: st.name }, acts);
}
const myGroups = () => { const k = myBuildings(state._people); return k.size ? st => k.has(groupKey(st.items[0].a)) : null; };
const roundAreas = () => uniq(allStructures(), 'area');
// The list behind the counts: what is left first, with No change on each line.
function openRound(scope) {
  const V = state.rv || (state.rv = { scope, view: 'left', limit: 60 }), sheet = $('#sheet'), wk = weekOf(), mine = myGroups(), kept = new Set();
  if (V.scope === '__mine' && !mine) V.scope = '';
  const draw = () => {
    const all = [...roundNow().values()].filter(r => V.scope === '__mine' ? mine(r.st) : !V.scope || r.st.area === V.scope);
    const cov = all.filter(r => r.covered), left = all.length - cov.length;
    const list = (V.view === 'left' ? all.filter(r => !r.covered || kept.has(r.st.key)) : cov).sort((x, y) => natural(x.st.area, y.st.area) || !!x.st.el - !!y.st.el || natural(x.st.sub || '', y.st.sub || '') || natural(x.st.name, y.st.name));
    const top = sheet.scrollTop;
    sheet.innerHTML = `<div class="head"><div style="flex:1"><h2>Weekly round</h2><div class="hint">${fmtDate(wk.first)} to ${fmtDate(wk.last)}. Structures with work under way or due to start this week.</div></div><button class="close" type="button" aria-label="Close">×</button></div>
      <div class="body round"><select id="rArea" aria-label="Area">${[mine && ['__mine', 'My buildings'], ['', 'All areas'], ...roundAreas().map(a => [a, a])].filter(Boolean).map(([k, l]) => `<option value="${esc(k)}" ${k === V.scope ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <div class="rsum"><b>${cov.length} of ${all.length} covered</b><div class="bar"><i style="width:${all.length ? cov.length / all.length * 100 : 0}%"></i></div></div>
        <div class="chips"><button type="button" data-rv="left" class="${V.view === 'left' ? 'on' : ''}">Left (${left})</button><button type="button" data-rv="cov" class="${V.view === 'cov' ? 'on' : ''}">Covered (${cov.length})</button></div>
        <div class="hint">The team's checks are as of your last sync.</div>
        <div class="list">${list.slice(0, V.limit).map(r => `<div class="card rrow"><button type="button" class="ropen" data-ro="${esc(r.st.key)}"><span class="name">${esc(r.st.name)}</span><span class="hint">${esc([r.st.area, r.st.sub].filter(Boolean).join(' · '))}<br>${r.covered ? '✓ ' + esc(roundText(r)) : `${r.due.length} activit${r.due.length === 1 ? 'y' : 'ies'} open`}</span></button>
          ${!r.covered ? `<button type="button" class="btn" data-rn="${esc(r.st.key)}">No change</button>` : kept.has(r.st.key) ? `<button type="button" class="btn" data-ru="${esc(r.st.key)}">Undo</button>` : ''}</div>`).join('') || `<div class="empty">${V.view === 'left' ? 'Everything here is covered this week.' : 'Nothing is covered yet this week.'}</div>`}</div>
        ${list.length > V.limit ? `<button type="button" class="btn block" id="rMore">Show more (${list.length - V.limit} left)</button>` : ''}</div>`;
    sheet.scrollTop = top;
    $('.close', sheet).onclick = () => sheet.close();
    $('#rArea', sheet).onchange = e => { V.scope = e.target.value; V.limit = 60; kept.clear(); draw(); };
    sheet.querySelectorAll('[data-rv]').forEach(b => b.onclick = () => { V.view = b.dataset.rv; V.limit = 60; kept.clear(); draw(); });
    $('#rMore', sheet)?.addEventListener('click', () => { V.limit += 60; draw(); });
    sheet.querySelectorAll('[data-ro]').forEach(b => b.onclick = () => openStructure(roundNow().get(b.dataset.ro).st));
    sheet.querySelectorAll('[data-rn]').forEach(b => b.onclick = async () => { b.disabled = true; const k = b.dataset.rn; kept.add(k); await noChange([roundNow().get(k).st], true); if (sheet.contains(b)) draw(); });
    sheet.querySelectorAll('[data-ru]').forEach(b => b.onclick = async () => { b.disabled = true; const k = b.dataset.ru, v = state.visits.filter(x => x.structure === k && x.save_id).sort((x, y) => y.visited_at.localeCompare(x.visited_at))[0]; if (v) await undoSave(v.save_id); if (sheet.contains(b)) draw(); });
  };
  draw(); showSheet();
}

// ---------- Quick confirm (confirm.js) ----------
const questions = () => confirmQuestions(allStructures(), { prog: progressOf, notYet: state.notYet, today: todayISO(), weekFrom: weekOf().from.toISOString() });
function openAsk() {
  openConfirm({ sheet: $('#sheet'), show: () => showSheet(), view: state.askView || (state.askView = {}), all: questions, areas: roundAreas(), mine: myGroups(), fmtDate,
    near: async () => {
      const cal = await getCalibration();
      if (!cal) throw new Error('The map is not calibrated yet. Go to Settings > Calibrate map.');
      const pos = await averagePosition(4), [x, y] = gpsToGrid(cal, pos.lat, pos.lng), R = 50;
      const near = [...nearby(state.layout?.buildings || [], x, y, R).flatMap(({ b, s, d }) => (s.el ? ['e:' + s.el] : s.ids ? [`p:${b.id}:${s.part}`] : ['b:' + b.id]).map(k => [k, d])), ...nearbyNet(state.net.elements, x, y, R).map(({ e, d }) => ['e:' + e.k, d])];
      return [...new Set(near.sort((p, q) => p[1] - q[1]).map(n => n[0]))];
    },
    onSave: async (list, done) => {
      const save = newSave(), notYet = { ...state.notYet }, hit = new Set(), checked = new Map(); let n = 0;
      for (const { q, r, v } of list) {
        if (v.none) { checked.set(q.st.key, q.st); continue; }
        await putBulkEntry(save, q.a, q.el, { c: q.c, pct: v.pct, start: v.start, finish: v.finish }, {});
        hit.add(q.st.key); done(q); n++;
      }
      // "Not yet": somebody looked, so the structure is covered for the week and the question comes back next week
      const seen = [...checked.values()].filter(st => !hit.has(st.key));
      await store.putMany('visits', seen.map(st => visitOf(st, save)));
      const from = weekOf().from.toISOString();
      for (const k in notYet) if (notYet[k].at < from) delete notYet[k];
      for (const { q, r } of list) if (r.ans === 'no') notYet[q.key] = { at: save.at, save: save.id };
      await store.put('meta', notYet, 'notYet');
      state.askView.ans.clear(); $('#sheet').close();
      if (n) await afterSave(save, n);
      else { await loadLocal(); refreshSyncButton(); render(); toast(`${list.length} answer${list.length === 1 ? '' : 's'} saved. Nothing changed in the progress.`, { label: 'Undo', run: () => undoSave(save.id) }); push(); }
    } });
}

// ---------- Dashboard (shared with the office page: js/dashboard.js) ----------
async function loadDashData() {
  if (!state.dash) state.dash = await (await fetch(dataUrl('dashboard.json'))).json();
  return state.dash;
}
// When an activity's progress was made (see piece in js/dashboard.js); network activities have one piece per element.
function segsOf(a) {
  const c = current(a);
  if (!c.parts) return [piece(c, 1, a, state.dataDate)];
  const sum = c.parts.reduce((t, p) => t + (p.s.w || 0), 0);
  return c.parts.map(p => piece(p.s, sum ? (p.s.w || 0) / sum : 1 / c.parts.length, a, state.net.dataDate));
}
async function renderDashboard() {
  const D = await loadDashData();
  if (state.tab !== 'dashboard') return;
  const admin = isConfigured && state.user && ['admin', 'reviewer'].includes(state.role);
  // once per opening: the project's data date from the server, and whether this user may change it
  if (isConfigured && state.user && !state.ddAsked) {
    state.ddAsked = true;
    Promise.all([loadDataDate(supa), myRole().catch(() => null)]).then(([changed, role]) => {
      const first = role !== state.role; state.role = role;
      if ((changed || first) && state.tab === 'dashboard') renderDashboard();
    });
  }
  renderDash($('#view'), { D, byId: state.byId, pctOf: a => current(a).pct, segsOf, today: asOf(), now: todayISO(), dataDate: state.dataDate,
    setDate: admin ? () => openDataDate({ sheet: $('#sheet'), supa, uid: state.user.id, p6Date: state.dataDate,
      onSaved: () => { toast('Data date saved for the team'); render(); } }) : null,
    source: 'site updates on this phone', view: state.dashView || (state.dashView = { split: 'area' }) });
}

// ---------- Areas of concern ----------
// Anyone can raise a concern, tagged with the areas (and optionally buildings) it affects,
// or as General for all buildings. The person who raised it, or a reviewer, can close it.
async function concernCtx() {
  const [list, people] = await Promise.all([store.all('concerns'), store.get('meta', 'people')]);
  const me = state.user?.id ? people?.[state.user.id] : null;
  state._people = people || {};
  return { list: list.sort((x, y) => y.created_at.localeCompare(x.created_at)), people: people || {}, canReview: ['reviewer', 'admin'].includes(me?.role) };
}
const isOverdue = c => c.status === 'open' && c.due_date && c.due_date < todayISO();
const dueSoon = c => c.status === 'open' && c.due_date && !isOverdue(c) && (dayNum(c.due_date) - dayNum(todayISO())) <= 3;
const dayNum = d => Math.round(new Date(d + 'T00:00:00').getTime() / 86400000);
const isMine = c => state.user?.id && (c.owner_id === state.user.id || (!c.owner_id && c.user_id === state.user.id));
const dueTag = c => !c.due_date ? '' : isOverdue(c) ? `<span class="tag over">Overdue ${dayNum(todayISO()) - dayNum(c.due_date)} d</span>`
  : c.status === 'open' ? `<span class="tag ${dueSoon(c) ? 'A' : 'N'}">Due ${fmtDate(c.due_date)}</span>` : '';
const ownerText = (c, people) => c.owner_name || (c.owner_id && people[c.owner_id]?.name) || '';
// Badge on the Concerns tab: open concerns that are overdue and mine (owner, or raised by me with no owner).
async function refreshConcernBadge() {
  const n = (await store.all('concerns')).filter(c => isOverdue(c) && isMine(c)).length;
  const b = document.querySelector('#tabs button[data-tab="concerns"]');
  const bd = b?.querySelector('.badge'); if (bd) { bd.textContent = n; bd.hidden = !n; }
  return n;
}
// Reminder once a day when the app opens or after a sync.
async function concernReminder() {
  const n = await refreshConcernBadge();
  let last = ''; try { last = localStorage.getItem(lsKey('concernRemind')) || ''; } catch { /* private mode */ }
  if (!n || last === todayISO()) return;
  try { localStorage.setItem(lsKey('concernRemind'), todayISO()); } catch { /* private mode */ }
  toast(`Reminder: ${n} concern${n > 1 ? 's' : ''} assigned to you ${n > 1 ? 'are' : 'is'} overdue. See the Concerns tab.`);
}
const scopeText = c => c.general ? 'General (all buildings)' : [...(c.areas || []), ...(c.buildings || []).map(b => b.split('|')[1] || b)].join(' · ');

async function renderConcerns() {
  const { list, people } = await concernCtx();
  if (state.tab !== 'concerns') return;
  const cf = state.cf || (state.cf = { area: '', status: 'open' });
  const areas = uniq(state.activities, 'a');
  const stOk = c => cf.status === 'all' ? true : cf.status === 'overdue' ? isOverdue(c) : cf.status === 'mine' ? c.status === 'open' && isMine(c) : c.status === cf.status;
  const shown = list.filter(c => stOk(c) &&
    (!cf.area || (cf.area === '__general' ? c.general : c.general || (c.areas || []).includes(cf.area))));
  // overdue first, then by due date, then newest
  shown.sort((x, y) => (isOverdue(y) - isOverdue(x)) || ((x.status === 'open' && x.due_date) || '9999').localeCompare((y.status === 'open' && y.due_date) || '9999') || y.created_at.localeCompare(x.created_at));
  const nOver = list.filter(isOverdue).length;
  $('#view').innerHTML = `
    <div class="filters">
      <button class="btn primary block" id="newConcern" type="button">＋ New concern</button>
      <select id="cArea"><option value="">All areas</option><option value="__general" ${cf.area === '__general' ? 'selected' : ''}>General (all buildings) only</option>${areas.map(a => `<option ${a === cf.area ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select>
      <div class="chips">${[['open', 'Open'], ['overdue', `Overdue${nOver ? ' (' + nOver + ')' : ''}`], ['mine', 'Mine'], ['closed', 'Closed'], ['all', 'All']].map(([k, l]) => `<button type="button" data-cs="${k}" class="${cf.status === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    </div>
    <div class="count">${shown.length} concern${shown.length === 1 ? '' : 's'}${cf.area && cf.area !== '__general' ? ' affecting ' + esc(cf.area) + ' (including general ones)' : ''}</div>
    <div class="list">${shown.map(c => `<button class="card" type="button" data-cid="${esc(c.id)}">
      <div class="id">${fmtTime(c.created_at)} · ${esc(people[c.user_id]?.name || (c.isNew ? 'me' : 'team'))}</div>
      <div class="name">${esc(c.title)}</div>
      <div class="meta"><span class="tag ${c.status === 'open' ? 'A' : 'C'}">${c.status === 'open' ? 'Open' : 'Closed'}</span>${dueTag(c)}<span>${esc(scopeText(c))}</span>${ownerText(c, people) ? `<span>Owner: ${esc(ownerText(c, people))}</span>` : ''}
        ${(c.photo_count || c.photo_paths?.length) ? `<span>${c.photo_count || c.photo_paths.length} photo(s)</span>` : ''}${c.voice_seconds ? `<span>🎙 Voice note ${fmtLen(c.voice_seconds)}</span>` : ''}${c.dirty ? '<span class="tag local">Not synced</span>' : ''}</div>
    </button>`).join('') || '<div class="empty">No concerns here yet. They appear after you add one or sync.</div>'}</div>`;
  refreshConcernBadge();
  $('#newConcern').onclick = () => openConcernForm();
  $('#cArea').onchange = e => { cf.area = e.target.value; renderConcerns(); };
  $('#view').querySelectorAll('[data-cs]').forEach(b => b.onclick = () => { cf.status = b.dataset.cs; renderConcerns(); });
  $('#view').querySelectorAll('[data-cid]').forEach(b => b.onclick = () => openConcern(list.find(c => c.id === b.dataset.cid)));
}

// Owner (a team member from the list, or any name, e.g. a subcontractor) and due date.
function ownerDueFields(c, people = state._people || {}) {
  const names = Object.values(people).map(p => p.name).filter(Boolean).sort();
  return `<label class="field">Owner <span class="hint">who must act</span><input type="text" id="cOwner" list="cPeople" maxlength="120" value="${esc(c.owner_name || '')}" placeholder="Name"></label>
    <div class="row2">
      <label class="field">Start date<input type="date" id="cStart" value="${esc(c.start_date || (c.created_at ? c.created_at.slice(0, 10) : todayISO()))}"></label>
      <label class="field">Due date<input type="date" id="cDue" value="${esc(c.due_date || '')}"></label>
    </div><datalist id="cPeople">${names.map(n => `<option value="${esc(n)}">`).join('')}</datalist>`;
}
function readOwnerDue(root, people = state._people || {}) {
  const owner_name = $('#cOwner', root).value.trim() || null;
  const hit = owner_name && Object.entries(people).find(([, p]) => (p.name || '').toLowerCase() === owner_name.toLowerCase());
  return { owner_name, owner_id: hit ? hit[0] : null, due_date: $('#cDue', root).value || null, start_date: $('#cStart', root).value || todayISO() };
}
function openConcernForm() {
  const sheet = $('#sheet');
  const areas = uniq(state.activities, 'a');
  const sel = { general: false, areas: new Set(), buildings: new Set() };
  const photos = [];
  sheet.innerHTML = `<div class="head"><div style="flex:1"><h2>New area of concern</h2><div class="hint">Saved on this phone and shared with the team when there is internet.</div></div>
      <button class="close" type="button" aria-label="Close">×</button></div>
    <form class="body cform" id="cForm" novalidate>
      ${canRecord ? '<div class="field" style="display:grid;gap:6px"><button class="btn block" id="cRec" type="button">🎙 Record this concern as a voice note</button><div id="cVoice"></div></div>' : ''}
      <label class="field"><span>Concern <span class="hint" id="cTitleHint"></span></span><input type="text" id="cTitle" maxlength="200" placeholder="e.g. Clash between duct bank and foundation"></label>
      <label class="field">Details <span class="hint">optional</span><textarea id="cDetails" placeholder="What is the problem, what is needed, who should act"></textarea></label>
      ${ownerDueFields({})}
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
  let voice = null; // { blob, mime, seconds }
  const drawVoice = () => {
    const host = $('#cVoice', sheet); host.className = ''; host.innerHTML = '';
    $('#cRec', sheet).textContent = voice ? '🎙 Record again' : '🎙 Record this concern as a voice note';
    $('#cTitleHint', sheet).textContent = voice ? 'optional with a voice note' : '';
    if (!voice) return;
    const url = URL.createObjectURL(voice.blob);
    host.className = 'vplayer';
    host.innerHTML = `<div class="vslot"><audio controls src="${url}"></audio></div><button type="button" class="btn" id="cVoiceRm">Remove</button>`;
    $('#cVoiceRm', sheet).onclick = () => { URL.revokeObjectURL(url); voice = null; drawVoice(); };
  };
  $('#cRec', sheet)?.addEventListener('click', async e => {
    const b = e.currentTarget; b.disabled = true;
    try { const v = await recordVoice('New area of concern'); if (v) { voice = v; drawVoice(); } } catch (err) { toast(err.message); }
    b.disabled = false;
  });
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
    let title = $('#cTitle', sheet).value.trim();
    const problem = !title && !voice ? (canRecord ? 'Describe the concern in a few words, or record a voice note.' : 'Describe the concern in a few words.') : !sel.general && !sel.areas.size ? 'Pick the affected area, or General (all buildings).' : '';
    if (problem) { $('#formErr', sheet).textContent = problem; return; }
    $('#saveBtn', sheet).disabled = true; $('#saveBtn', sheet).textContent = 'Saving…';
    if (!title) title = `Voice note: ${scopeText({ general: sel.general, areas: [...sel.areas], buildings: [...sel.buildings] })}`.slice(0, 200);
    const c = {
      id: uuid(), title, details: $('#cDetails', sheet).value.trim(), general: sel.general,
      areas: sel.general ? [] : [...sel.areas], buildings: sel.general ? [] : [...sel.buildings],
      photo_count: photos.length, photo_paths: [], lat: null, lng: null,
      status: 'open', user_id: state.user?.id || null, created_at: new Date().toISOString(), dirty: true, isNew: true,
      ...readOwnerDue(sheet), ...(voice ? { voice_mime: voice.mime, voice_seconds: voice.seconds } : {}),
    };
    if (voice) await store.put('audio', voice.blob, c.id);
    for (let i = 0; i < photos.length; i++) await store.put('photos', photos[i].blob, `c:${c.id}/${i}`);
    await store.put('concerns', c);
    addPosition('concerns', x => x.id === c.id && x.isNew);
    close(); refreshSyncButton(); state.tab = 'concerns'; render(); push();
    toast(willSend() ? 'Concern saved. Sharing it with the team…' : 'Concern saved. It is shared when there is internet.');
  };
  drawScope();
  showSheet();
}

async function openConcern(c) {
  const { people, canReview } = await concernCtx();
  const mine = c.user_id && c.user_id === state.user?.id;
  const canClose = mine || canReview || c.isNew || (c.owner_id && c.owner_id === state.user?.id);
  const sheet = $('#sheet');
  sheet.innerHTML = `<div class="head"><div style="flex:1"><h2>${esc(c.title)}</h2>
      <div class="hint">Raised ${fmtTime(c.created_at)} by ${esc(people[c.user_id]?.name || (c.isNew ? 'me' : 'team'))}</div></div>
      <button class="close" type="button" aria-label="Close">×</button></div>
    <div class="body">
      <dl class="facts"><dt>Status</dt><dd><span class="tag ${c.status === 'open' ? 'A' : 'C'}">${c.status === 'open' ? 'Open' : 'Closed'}</span>${c.dirty ? ' <span class="tag local">Not synced</span>' : ''}</dd>
        <dt>Affects</dt><dd>${esc(scopeText(c))}</dd>
        <dt>Owner</dt><dd>${esc(ownerText(c, people)) || '<span class="hint">not set</span>'}</dd>
        <dt>Started</dt><dd>${c.start_date ? fmtDate(c.start_date) + (c.status === 'open' ? ` <span class="hint">open ${Math.max(0, dayNum(todayISO()) - dayNum(c.start_date))} days</span>` : '') : '<span class="hint">not set</span>'}</dd>
        <dt>Due</dt><dd>${c.due_date ? fmtDate(c.due_date) + ' ' + dueTag(c) : '<span class="hint">not set</span>'}</dd>
        ${c.closed_at ? `<dt>Closed</dt><dd>${fmtTime(c.closed_at)}${c.closed_by && people[c.closed_by] ? ' by ' + esc(people[c.closed_by].name) : ''}${c.close_note ? ' · ' + esc(c.close_note) : ''}</dd>` : ''}</dl>
      ${c.details ? `<p style="white-space:pre-wrap;margin:0">${esc(c.details)}</p>` : ''}
      ${c.voice_seconds ? '<div id="cVoice"></div>' : ''}
      <div class="thumbs" id="cPhotos"></div>
      ${canClose && c.status === 'open' ? `<details class="bpick"><summary>Change owner, start or due date</summary>${ownerDueFields(c, people)}
        <button class="btn block" id="cAssign" type="button">Save owner and dates</button></details>` : ''}
      ${canClose ? (c.status === 'open'
        ? `<label class="field">Closing note <span class="hint">optional</span><input type="text" id="cNote" placeholder="e.g. resolved by RFI-112"></label><button class="btn primary block" id="cToggle" type="button">Mark as closed</button>`
        : '<button class="btn block" id="cToggle" type="button">Reopen</button>') : ''}
    </div>`;
  $('.close', sheet).onclick = () => sheet.close();
  if (c.voice_seconds) mountPlayer($('#cVoice', sheet), { has: Boolean(await store.get('audio', c.id)), src: () => getAudio(supa, c.id, c.voice_path),
    name: concernFileName(c), seconds: c.voice_seconds, onError: toast });
  // photos: local ones before sync, otherwise from the server when online
  const host = $('#cPhotos', sheet);
  if (c.isNew) for (let i = 0; i < (c.photo_count || 0); i++) { const b = await store.get('photos', `c:${c.id}/${i}`); if (b) host.insertAdjacentHTML('beforeend', `<figure><img src="${URL.createObjectURL(b)}" alt=""></figure>`); }
  else if (c.photo_paths?.length && isConfigured && navigator.onLine) {
    const { data } = await supa.storage.from('progress-photos').createSignedUrls(c.photo_paths, 3600);
    (data || []).forEach(d => d.signedUrl && host.insertAdjacentHTML('beforeend', `<a href="${d.signedUrl}" target="_blank" rel="noopener"><figure><img src="${d.signedUrl}" alt=""></figure></a>`));
  } else if (c.photo_paths?.length) host.insertAdjacentHTML('beforeend', '<div class="hint">Photos show when you are online.</div>');
  $('#cAssign', sheet)?.addEventListener('click', async () => {
    await store.put('concerns', { ...c, ...readOwnerDue(sheet, people), dirty: true, assignChanged: !c.isNew });
    sheet.close(); refreshSyncButton(); render(); push(); toast('Saved. It updates for everyone when there is internet.');
  });
  $('#cToggle', sheet)?.addEventListener('click', async () => {
    const closing = c.status === 'open';
    const upd = { ...c, status: closing ? 'closed' : 'open', closed_at: closing ? new Date().toISOString() : null, closed_by: closing ? state.user?.id || null : null,
      close_note: closing ? ($('#cNote', sheet)?.value.trim() || null) : null, dirty: true, statusChanged: !c.isNew || c.statusChanged };
    if (c.isNew) upd.statusChanged = false; // a new concern is uploaded with its final status below
    if (c.isNew && closing) { upd.statusChanged = true; }
    await store.put('concerns', upd);
    sheet.close(); refreshSyncButton(); render(); push();
    toast(closing ? 'Marked as closed. It updates for everyone when there is internet.' : 'Reopened.');
  });
  showSheet();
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
      ${(e => !e ? '' : `<div class="section back"><b>Sent back by the office</b><div class="why">${e.review_note ? `“${esc(e.review_note)}”` : 'No reason was given.'}</div>
        <div class="hint">You recorded ${Number(e.pct_complete)}%${e.actual_start ? `, start ${fmtDate(e.actual_start)}` : ''}${e.actual_finish ? `, finish ${fmtDate(e.actual_finish)}` : ''}. It does not count: the values below are from before it.</div></div>`)(state.sentBack.find(e => e.activity_id === a.id && (e.element_id || null) === elId))}
      <dl class="facts">
        <dt>Area</dt><dd>${esc(a.a)}</dd>
        <dt>Building</dt><dd>${esc(a.b)}</dd>
        <dt>Trade</dt><dd>${esc(a.t)}</dd>
        <dt>WBS</dt><dd>${esc(state.wbsPath?.[a.wc] || a.w)}</dd>
        <dt>Expected</dt><dd>${fmtDate(a.ps)} → ${fmtDate(a.pf)}</dd>
        ${a.q ? `<dt>Quantity</dt><dd>${a.q.toLocaleString()} ${esc(a.u || '')}</dd>` : ''}
        ${(() => { const bl = blOf(a, c.pct); if (!bl) return '';
          return `<dt>Planned</dt><dd>${fmtDate(bl.bs)} → ${fmtDate(bl.bf)}${bl.slip > 0 ? ` <span class="tag slip">finish +${bl.slip} d</span>` : bl.slip < 0 ? ` <span class="tag C">${-bl.slip} d early</span>` : ''}</dd>
          <dt>${asOf() === todayISO() ? 'Planned today' : 'Planned to date'}</dt><dd>${Math.round(bl.pl)}% planned by ${asOf() === todayISO() ? 'today' : fmtDate(asOf())}${bl.behind ? ` <span class="tag over">${Math.round(bl.pl - c.pct)} pts behind</span>` : ''}</dd>
          ${bl.mp ? `<dt>Manpower</dt><dd>${bl.mp} ${bl.mp === 1 ? 'person' : 'people'} per day on average <span class="hint">(baseline labour hours ÷ duration)</span></dd>` : ''}`; })()}
        ${state.irs ? irFacts(state.irs.of(a.id, el?.k), irDone(c), state.irs.log, { esc, fmtDate, leftOut: irLeftOut(a, el, state.irs.of(a.id, el?.k)) }) : ''}
        <dt>Now</dt><dd><span class="tag ${c.status}">${STATUS[c.status]} · ${Math.round(c.pct)}%</span>
          <span class="hint">${c.source === 'P6' ? 'from P6 ' + fmtDate(state.dataDate) : c.source === 'tracking sheet' ? 'from tracking sheet ' + fmtDate(state.net.dataDate) : 'updated ' + fmtTime(c.at) + ' by ' + esc(c.source)}</span></dd>
        ${el ? `<dt>Network</dt><dd>${esc(el.net)} · ${esc(el.g)}</dd>` : ''}
        ${shopDrawingsHtml(a)}
      </dl>
      <div class="two">
        <label class="field">Actual start<input type="date" id="aStart" value="${esc(c.start || '')}" max="${todayISO()}"></label>
        <label class="field">Actual finish<input type="date" id="aFinish" value="${esc(c.finish || '')}" max="${todayISO()}"></label>
      </div>
      ${voiceSupported ? `<div class="voice"><button type="button" class="btn mic" id="vForm">🎤 Say it</button><span class="hint" id="vHeard">e.g. “60 percent, started yesterday” or “finished today”</span></div>` : ''}
      <label class="field">% complete
        <div class="pct"><input type="range" id="pctRange" min="0" max="100" step="5" value="${Math.round(c.pct)}">
        <input type="number" id="pct" min="0" max="100" step="0.5" inputmode="decimal" value="${c.pct}"></div>
        <div class="quick">${[0, 25, 50, 75, 100].map(v => `<button type="button" data-pct="${v}">${v}%</button>`).join('')}</div>
      </label>
      ${el ? '' : `<label class="field" id="remField">Remaining duration <span class="hint">optional, working days${a.rd != null ? ` · now ${a.rd} d in P6` : ''}</span>
        <input type="number" id="remDays" min="0" max="2000" step="1" inputmode="numeric" placeholder="days left to finish" value="${c.rem ?? ''}"></label>`}
      <div class="field" style="display:grid;gap:6px"><b style="font-size:14px">Photos</b>
        <div class="thumbs" id="thumbs"></div>
        <div class="photo-add">
          <label class="btn">📷 Take photo<input type="file" id="cam" accept="image/*" capture="environment"></label>
          <label class="btn">🖼 From gallery<input type="file" id="gal" accept="image/*" multiple></label>
        </div>
      </div>
      <label class="field">Note <span class="hint">optional</span><textarea id="note" placeholder="e.g. waiting for inspection, rebar 80% fixed"></textarea></label>
      ${historyHtml(a.id, elId)}
      <div class="savebar"><div class="err" id="formErr"></div><button class="btn primary block" type="submit" id="saveBtn">Save update</button></div>
    </form>`;

  const pct = $('#pct', sheet), range = $('#pctRange', sheet), start = $('#aStart', sheet), finish = $('#aFinish', sheet);
  const rem = $('#remDays', sheet);
  const setPct = v => { pct.value = v; range.value = v; if (Number(v) > 0 && !start.value) start.value = todayISO(); if (Number(v) >= 100 && !finish.value) finish.value = todayISO(); if (Number(v) >= 100 && rem) rem.value = ''; };
  range.oninput = () => setPct(range.value);
  pct.oninput = () => { range.value = pct.value; };
  sheet.querySelectorAll('[data-pct]').forEach(b => b.onclick = () => setPct(b.dataset.pct));
  finish.onchange = () => { if (finish.value) setPct(100); };
  $('#vForm', sheet)?.addEventListener('click', async e => {
    $('#vHeard', sheet).textContent = 'Listening…';
    const heard = await voiceHear(e.currentTarget);
    if (heard) applyVoice(sheet, { text: heard[0], p: parseProgress(heard[0], todayISO()) }, setPct);
    else $('#vHeard', sheet).textContent = 'Tap the mic and speak.';
  });
  if (state.voicePending && Date.now() - state.voicePending.at < 120000) { applyVoice(sheet, state.voicePending, setPct); state.voicePending = null; }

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
    const rd = !rem || rem.value.trim() === '' || p >= 100 ? null : Number(rem.value);
    const problem =
      Number.isNaN(p) || p < 0 || p > 100 ? '% complete must be between 0 and 100.' :
      rd !== null && (Number.isNaN(rd) || rd < 0 || rd > 2000) ? 'Remaining duration must be a number of days from 0 to 2000.' :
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
    const save = newSave();
    await putEntry(save, { activity_id: a.id, element_id: elId || null, actual_start: start.value || null, actual_finish: finish.value || null, pct_complete: p,
      remaining_days: rd, note: $('#note', sheet).value }, photos.map(x => x.blob));
    close();
    await afterSave(save, 1);
  };
  showSheet();
}

// Shop drawing status from the engineering (E1) log, tools/shop_drawings.py
const SD_STATUS = { A: ['Approved', 'C'], B: ['Approved with comments', 'C'], C: ['Revise & resubmit', 'over'], D: ['Rejected', 'over'], R: ['Submitted, awaiting reply', 'A'], N: ['Not submitted', 'N'] };
function shopDrawingsHtml(a) {
  const sd = state.sd, ix = sd?.a?.[a.id];
  if (!ix?.length) return sd ? `<dt>Shop drawings</dt><dd><span class="hint">none linked in the engineering log of ${fmtDate(sd.date)}</span></dd>` : '';
  return `<dt>Shop drawings</dt><dd><div class="sdl">${ix.map(i => sd.d[i]).map(d => { const [lab, cls] = SD_STATUS[d[2]] || [d[2], 'N'];
    return `<div class="sdi"><span class="tag ${cls}">${d[2] === 'N' || d[2] === 'R' ? '' : esc(d[2]) + ' · '}${lab}</span> ${esc(d[1])}<span class="hint">${
      d[5] ? ' · reply ' + fmtDate(d[5]) : d[4] ? ' · submitted ' + fmtDate(d[4]) : d[3] ? ' · due ' + fmtDate(d[3]) : ''}</span></div>`; }).join('')}
    <div class="hint">Engineering log of ${fmtDate(sd.date)}</div></div></dd>`;
}

function historyHtml(id, elId = null) {
  const mine = [...(state._entries || [])].filter(e => e.activity_id === id && (e.element_id || null) === elId);
  if (!mine.length) return '';
  return `<div class="field" style="display:grid;gap:6px"><b style="font-size:14px">My earlier updates</b><div class="history">${
    mine.map(e => `<div class="item">${fmtTime(e.recorded_at)} · ${e.pct_complete}%${e.remaining_days != null ? ` · ${e.remaining_days} d left` : ''} · ${state.rejected.has(e.id) ? 'sent back by the office' : e.synced ? 'synced' : 'not synced'}${e.note ? ' · ' + esc(e.note) : ''}</div>`).join('')}</div></div>`;
}

function getPosition() {
  const live = tracker.pos; // the map follows the position already
  if (live && Date.now() - live.at < 30000) return Promise.resolve({ lat: live.lat, lng: live.lng, acc: live.acc });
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
      ${noIr({ id: actId }, el, s) ? '<span class="tag noir">No IR found</span>' : ''}${s.local ? '<span class="tag local">Not synced</span>' : ''}${!el.p && !el.l ? '<span>not on map</span>' : el.ax ? '<span>approx. on map</span>' : ''}</div>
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
      <div class="hint">Tracked per element. Tap an element to update it. ${STATUS[c.status]} · ${c.pct}% overall, ${c.parts.every(x => !x.s.w) ? 'the average of its ' + c.parts.length + ' elements' : 'weighted by amount'}.</div></div>
    <button class="close" type="button" aria-label="Close">×</button></div>
    <div class="body"><dl class="facts"><dt>Expected</dt><dd>${fmtDate(a.ps)} → ${fmtDate(a.pf)}</dd>
      <dt>Actual</dt><dd>${fmtDate(c.start)} → ${fmtDate(c.finish)}</dd></dl>
      <div class="list">${c.parts.map(p => elCard(p.el, a.id)).join('')}</div></div>`;
  $('.close', sheet).onclick = () => sheet.close();
  bindElCards(sheet);
  showSheet();
}
// The pipe or chamber of a whole-zone item (HRSG Oily / Storm zones, tracked per zone) under the tap, with its drawing name.
function zonePiece(el, at) {
  const seg = (p, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0; return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy); };
  const line = (p, l) => l.slice(1).reduce((d, q, i) => Math.min(d, seg(p, l[i], q)), Infinity);
  let best = null;
  (el.ps || []).forEach((q, i) => { const d = Math.hypot(at[0] - q[0], at[1] - q[1]); if (!best || d < best.d) best = { d, kind: 'Chamber', q, n: el.pn?.[i] }; });
  (el.ls || []).forEach((l, i) => { const d = line(at, l); if (!best || d < best.d) best = { d, kind: 'Pipe', l, n: el.ln?.[i] }; });
  if (!best) return null;
  if (!best.n && state.dnames) { // fall back to the nearest name on the annotated drawing
    const c = best.q ? (state.dnames.c || []).map(d => [Math.hypot(d[0] - best.q[0], d[1] - best.q[1]), d[2]])
      : (state.dnames.p || []).map(d => [line([d[0], d[1]], best.l), d[3]]);
    const m = c.filter(x => x[0] < 2.5).sort((a, b) => a[0] - b[0])[0];
    if (m) best.n = m[1];
  }
  return best;
}
// ---------- Photo with the structure's name written under it (photolabel.js) ----------
const PHOTO_BTN = '<label class="btn block pbtn">📷 Take a photo with its name<input type="file" id="bPhoto" accept="image/*" capture="environment"></label>';
function bindPhoto(sheet, { area, name, left, all, el = null }) {
  $('#bPhoto', sheet).onchange = async e => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    try { await openPhotoLabel(file, { id: uuid(), area, name, activities: [...left, ...byStart(all.filter(a => !left.includes(a)), el)].map(a => a.n), toast, onKept: () => { refreshSyncButton(); push(); } }); }
    catch { toast('Could not read that photo'); }
  };
}
const elArea = el => (state.byId.get(el.a.find(x => state.byId.has(x[0]))?.[0])?.a || '').replace(/ Area$/, '').replace(/^Circulating$/, 'Circulating Water');
// The element's name on a photo. Where the same area has another element of that name (MH-30 of Raceways and of Oily),
// the network is added, and the group when both are in the same network.
function elPhotoName(el, piece = null) {
  const name = String(piece?.n || el.n).replace(/-?\s*\(no label\)/, '');
  if (piece?.n) return name;
  const area = elArea(el), twins = state.net.elements.filter(e => e !== el && e.n === el.n && elArea(e) === area);
  const extra = [twins.some(e => e.net !== el.net) && el.net.split(' ')[0], twins.some(e => e.net === el.net) && el.g].filter(Boolean);
  return extra.length ? `${name} (${extra.join(', ')})` : name;
}
function openNetElement(el, at = null) {
  const sheet = $('#sheet');
  const piece = el.z && at ? zonePiece(el, at) : null;
  const all = el.a.map(x => state.byId.get(x[0])).filter(Boolean);
  const acts = byStart(all.filter(a => elState(el, a.id).status !== 'C'), el);
  const zname = `${el.g} (${el.net.split(' - ').pop()})`;
  sheet.innerHTML = `<div class="head"><div style="flex:1"><h2>${piece ? esc(piece.n || piece.kind) : esc(el.n)}</h2>
      ${piece ? `<div class="hint"><b>${piece.kind} in ${esc(zname)}.</b> The tracking sheet tracks this zone's ${piece.kind === 'Pipe' ? 'pipes' : 'manholes and chambers'} as one item, so the progress below is for all of them together.</div>` : ''}
      <div class="hint">${esc(el.t)} · ${esc(el.net)} · ${esc(el.g)}${el.z && !piece ? ' · whole zone shown: its pipes and chambers on that side of the HRSG' : el.ax ? ' · position approximate' : el.m ? ' · no label on the drawing, placed by matching its length and type' : ''}${el.n0 ? ` · tracking sheet: ${esc(el.n0)}` : ''}${el.dn ? ` · <b>the drawing names it ${esc(el.dn)}</b>` : ''}${el.df ? ` · the drawing shows this name ${el.df} m away` : ''}. ${acts.length} remaining of ${all.length} activities${(() => { const p = netElProgress(el); return p == null ? '' : ` · ${Math.round(p)}% done overall`; })()}.</div>${(t => t && `<div class="hint">${t}</div>`)(outNote(o => netElProgress(el, o)))}</div>
    <button class="close" type="button" aria-label="Close">×</button></div>
    <div class="body">${PHOTO_BTN}${roundHtml({ el })}${acts.length ? `<div class="ebulk"><button type="button" class="btn primary block" id="eBulk">✎ Update all activities (${acts.length})</button>${state.bulk?.get(el.k)?.rows.size ? '<div class="hint">You have changes here that are not saved yet.</div>' : ''}</div>` : ''}
      ${isIR() ? irGapList(all, el) : ''}
      <div class="list">${acts.length ? '' : '<div class="empty">Everything for this element is complete.</div>'}${acts.map(a => {
      const s = elState(el, a.id);
      return `<button class="card" type="button" data-elact="${esc(el.k)}" data-act="${esc(a.id)}">
        <div class="id">${esc(a.id)}</div><div class="name">${esc(a.n.split('#')[0])}</div>
        <div class="meta"><span class="tag ${s.status}">${STATUS[s.status]} · ${Math.round(s.pct)}%</span><span>${startText(a, el)}</span>${s.local ? '<span class="tag local">Not synced</span>' : ''}</div>
        <div class="bar"><i style="width:${Math.min(100, s.pct)}%"></i></div></button>`;
    }).join('')}</div></div>`;
  if (!el.z) { // a pipe / chamber of an HRSG zone: its zone earthworks are still one item for the whole zone
    const ew = state.net.elements.find(e => e.z && e.net === el.net && e.g === el.g && / EW$/.test(e.n));
    if (ew) sheet.querySelector('.body').insertAdjacentHTML('afterbegin', `<div class="chips" style="margin-bottom:10px"><button type="button" data-sib="${esc(ew.k)}">Zone earthworks (whole ${esc(el.g)})</button></div>`);
    sheet.querySelectorAll('[data-sib]').forEach(b => b.onclick = () => openNetElement(state.net.byKey.get(b.dataset.sib)));
  }
  if (el.z) {
    const sib = state.net.elements.filter(e => e.z && e.net === el.net && e.g === el.g && e.k !== el.k);
    if (sib.length) sheet.querySelector('.body').insertAdjacentHTML('afterbegin', `<div class="chips" style="margin-bottom:10px">${sib.map(e => `<button type="button" data-sib="${esc(e.k)}">${esc(e.n.split(' ').pop() === 'EW' ? 'Earthworks' : e.n.split(' ').pop() === 'MH-CH' ? 'Manholes & chambers' : 'Pipes')}</button>`).join('')}</div>`);
    sheet.querySelectorAll('[data-sib]').forEach(b => b.onclick = () => openNetElement(state.net.byKey.get(b.dataset.sib)));
  }
  $('.close', sheet).onclick = () => sheet.close();
  bindRound(sheet, { el });
  bindPhoto(sheet, { area: elArea(el), name: elPhotoName(el, piece), left: acts, all, el });
  $('#eBulk', sheet)?.addEventListener('click', () => { keepMapView(); openBulk({ id: el.k, name: el.n }, all, el); });
  bindElCards(sheet);
  showSheet(state.tab === 'map');
}
function netElProgress(el, out = null) { // out: activities left out of the status, see "Status without some activities"
  const parts = el.a.filter(x => state.byId.has(x[0]) && !out?.has(stepKey(x[0]))).map(x => ({ w: x[1], s: elState(el, x[0]) }));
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
// A shape with its own P6 links (from Aly's link drawings) opens as its own part of the building.
const asPart = (b, s) => s && s.ids ? { ...b, name: `${b.name} · ${s.part}`, ids: s.ids, shapes: [s], whole: b, range: s.range, part_note: s.note } : b;
function buildingProgress(b, out = null) {
  const list = b.ids.map(id => state.byId.get(id)).filter(a => a && !out?.has(stepKey(a.id)));
  if (!list.length) return null;
  const p = list.reduce((s, a) => s + Math.min(100, current(a).pct), 0) / list.length;
  // a shape that stands for a share of its building's progress (Yanbu septic tanks: Tank 1 = first 50%, Tank 2 = the rest)
  return b.range ? Math.max(0, Math.min(100, (p - b.range[0]) / (b.range[1] - b.range[0]) * 100)) : p;
}
// Lookahead mode: colour by how much of this month's lookahead target is achieved; work not in the lookahead is faded.
const LA_COLORS = [['#e6e9ee', 'Not in this month'], ['#d9534f', 'Not started'], ['#f0a640', 'Under way'], ['#2e9e5b', 'Target reached']];
function laIndex() {
  if (!state.dash?.lookahead) return null;
  if (!state._la) state._la = new Map(state.dash.lookahead.rows.map(([id, b, p0, t, st, fi]) => [id, { p0, t, st, fi }]));
  return state._la;
}
function laAchieved(id) { // 0..100 of the month increment
  const r = laIndex()?.get(id), a = state.byId.get(id);
  if (!r || !a) return null;
  const cur = Math.min(100, current(a).pct);
  return r.t <= r.p0 ? (cur >= r.t ? 100 : 0) : Math.max(0, Math.min(100, (cur - r.p0) / (r.t - r.p0) * 100));
}
function laColorIds(ids) {
  const v = ids.map(laAchieved).filter(x => x != null);
  if (!v.length) return LA_COLORS[0][0];
  const p = v.reduce((t, x) => t + x, 0) / v.length;
  return p >= 99.9 ? LA_COLORS[3][0] : p > 0 ? LA_COLORS[2][0] : LA_COLORS[1][0];
}
const isLA = () => state.tab === 'map' && (state.mapMode === 'la');
// IRs mode: completed work against the IR log.
const isIR = () => state.tab === 'map' && state.mapMode === 'ir' && !!state.irs;
const irListEl = el => el.a.filter(x => state.byId.has(x[0]) && irDone(elState(el, x[0]))).map(x => irFor(state.byId.get(x[0]), el));
const irList = ids => ids.map(id => state.byId.get(id)).filter(Boolean).flatMap(a => state.net.byAct.has(a.id)
  ? state.net.byAct.get(a.id).filter(el => irDone(elState(el, a.id))).map(el => irFor(a, el)) : irDone(current(a)) ? [irFor(a)] : []);
// Weekly round mode: covered this week or not; "only left" fades what is covered.
const isWk = () => state.tab === 'map' && state.mapMode === 'wk';
const WK_COLORS = [['#d9534f', 'Not checked yet'], ['#2e9e5b', '✓ Covered this week'], ['#dfe3e9', 'Nothing due this week']];
function wkColor(it) {
  const l = roundOf(it);
  return !l.length ? WK_COLORS[2][0] : l.some(r => !r.covered) ? WK_COLORS[0][0] : state.onlyLeft ? WK_COLORS[2][0] : WK_COLORS[1][0];
}
const mapRound = () => { // the structures in the area and works chosen on the map
  const all = [...roundNow()?.values() || []], kind = state.mapKind || '', ar = areaName(state.mapArea), some = roundAreas().includes(ar);
  return { name: some ? state.mapArea === 'HV' ? 'High Voltage' : state.mapArea : 'All areas', area: some ? ar : '', list: all.filter(r => (!some || r.st.area === ar) && (!kind || (r.st.el || r.st.b)?.kind === kind)) };
};
function drawRound() { // ticks on the map, and the bar with the count
  if (state.tab !== 'map' || !state.mapView) return;
  const marks = [];
  if (isWk() && !state.onlyLeft) for (const r of roundNow()?.values() || []) {
    if (!r.covered) continue;
    const { el, b, s } = r.st;
    if (el) {
      const at = el.p || (el.l || el.ls?.[0])?.reduce((m, q, i, l) => i === l.length >> 1 ? (l.length === 2 ? [(l[0][0] + l[1][0]) / 2, (l[0][1] + l[1][1]) / 2] : q) : m, null) || el.ps?.[0];
      if (at && !el.hide) marks.push({ x: at[0], y: at[1], k: el.kind, net: true });
    } else if (b) {
      const pts = s ? s.pts : b.shapes.flatMap(q => q.ids ? [] : q.pts);
      if (pts.length) marks.push({ x: Math.max(...pts.map(q => q[0])), y: Math.max(...pts.map(q => q[1])), k: b.kind });
    }
  }
  state.mapView.marks(marks);
  drawOutBar();
}
const colorFor = b => isIR() ? irColor(irList(b.ids)) : isWk() ? wkColor({ b }) : isLA() ? laColorIds(b.ids) : colorOf(o => buildingProgress(b, o));
const colorForShape = (b, s) => { const el = state.net.byKey.get(s.el); if (isIR() && el) return irColor(irListEl(el)); if (isWk()) return wkColor(el ? { el } : { b, s }); return el ? (isLA() ? laColorIds(el.a.map(x => x[0])) : colorOf(o => netElProgress(el, o))) : colorFor(asPart(b, s)); };

// ---------- Status without some activities ----------
// state.mapOut holds the work steps (steps.js) left out when the map works out a status, so that a manhole missing only
// its ladder shows as complete. It changes the map colours only, and is not remembered after the app is closed.
const OUT_COLOR = '#d5dae1'; // every activity of the structure is left out
const mapOut = () => state.mapOut?.size ? state.mapOut : null;
function stepKey(id) {
  state._steps ??= new Map();
  if (!state._steps.has(id)) state._steps.set(id, stepOf(state.byId.get(id).n).key);
  return state._steps.get(id);
}
function colorOf(progress) {
  const out = mapOut(), p = progress(out);
  return p == null && out && progress(null) != null ? OUT_COLOR : colorForPct(p);
}
// Every step found on the map, by work type: how many of its activities are not finished yet.
function mapStepGroups() {
  const ids = new Set([...state.layout.buildings.flatMap(b => [...b.ids, ...b.shapes.flatMap(s => s.ids || [])]), ...state.net.elements.flatMap(e => e.a.map(x => x[0]))]);
  const steps = new Map();
  for (const id of ids) {
    const a = state.byId.get(id);
    if (!a) continue;
    const { key, label } = stepOf(a.n);
    if (!steps.has(key)) steps.set(key, { key, labels: new Map(), left: 0 });
    const st = steps.get(key);
    st.labels.set(label, (st.labels.get(label) || 0) + 1);
    if (current(a).status !== 'C') st.left++;
  }
  const groups = new Map(WORK_TYPES.map(t => [t, []]));
  for (const st of steps.values()) { st.label = [...st.labels].sort((x, y) => y[1] - x[1])[0][0]; groups.get(workType(st.label)).push(st); }
  return [...groups].filter(([, l]) => l.length).map(([name, l]) => ({ name, steps: l.sort((x, y) => y.left - x.left || natural(x.label, y.label)), left: l.reduce((t, s) => t + s.left, 0) }));
}
function outNames(out, groups = mapStepGroups()) {
  return groups.flatMap(g => { const on = g.steps.filter(s => out.has(s.key)); return on.length === g.steps.length ? [g.name] : on.map(s => s.label); });
}
// Structures that are complete only because of the activities left out, among the works shown (Buildings / Raceways / Infra).
function moreComplete(out) {
  const kind = state.mapKind || '', full = p => p != null && p >= 99.9;
  const gain = f => !full(f(null)) && full(f(out));
  let n = state.net.elements.filter(e => (!kind || e.kind === kind) && gain(o => netElProgress(e, o))).length;
  for (const b of state.layout.buildings) {
    if ((kind && b.kind !== kind) || b.ids.some(id => state.net.byAct.has(id))) continue; // a network outline: its elements are counted
    const parts = b.shapes.filter(s => s.ids).map(s => asPart(b, s));
    n += (parts.length ? parts : [b]).filter(x => gain(o => buildingProgress(x, o))).length;
  }
  return n;
}
const moreText = n => `${n} more complete`;
function drawOutBar() {
  const bar = $('#mapOut');
  if (!bar) return;
  if (isWk()) {
    const { name, area, list } = mapRound(), n = list.filter(r => r.covered).length, left = list.length - n;
    bar.hidden = !!state.calib;
    bar.innerHTML = `<button type="button" id="wkList"><b>${esc(name)}: ${n} of ${list.length} covered</b> · List</button><button type="button" id="wkLeft" class="${state.onlyLeft ? 'on' : ''}" aria-pressed="${!!state.onlyLeft}">Show only the ${left} left</button>`;
    $('#wkList').onclick = () => { state.rv = null; openRound(area); };
    $('#wkLeft').onclick = () => { state.onlyLeft = !state.onlyLeft; state.mapView?.redraw(); drawRound(); };
    return;
  }
  if (isIR()) {
    const { area, building } = mapAreaFilter(state.mapArea), kind = state.mapKind;
    const n = state.activities.filter(a => (!area || a.a === area) && (!building || a.b === building)).reduce((t, a) => t + irGaps(a, kind), 0);
    bar.hidden = !!state.calib;
    bar.innerHTML = `<button type="button" id="irOpen"><b>${n.toLocaleString()} completed item${n === 1 ? '' : 's'} without IR</b> · List</button>`;
    $('#irOpen').onclick = () => { if ($('#sheet').open) $('#sheet').close(); mapToFilters(); state.f.chip = 'noir'; saveFilters(); keepMapView(); state.tab = 'activities'; render(); window.scrollTo(0, 0); };
    return;
  }
  const out = mapOut(), names = out ? outNames(out) : [];
  bar.hidden = isLA() || !!state.calib;
  bar.innerHTML = `<button type="button" id="outOpen" class="${out ? 'on' : ''}">${out ? `Without ${esc(names.slice(0, 2).join(', '))}${names.length > 2 ? ` + ${names.length - 2}` : ''} · ${moreText(moreComplete(out))}` : 'Status without…'}</button>${out ? '<button type="button" id="outClear" aria-label="Count all activities again">×</button>' : ''}`;
  $('#outOpen').onclick = openMapOut;
  $('#outClear')?.addEventListener('click', () => setMapOut(new Set()));
  const lg = $('#outLegend'); if (lg) lg.hidden = !out;
}
// How many completed items of an activity have no IR (its elements, or itself), for the works chosen on the map.
function irGaps(a, kind) {
  const els = state.net.byAct.get(a.id);
  if (els) return els.filter(e => (!kind || e.kind === kind) && noIr(a, e)).length;
  return kindOk(a, kind) && noIr(a) ? 1 : 0;
}
function setMapOut(out) { state.mapOut = out; state.mapView?.redraw(); drawOutBar(); }
function openMapOut() {
  const groups = mapStepGroups(), out = new Set(state.mapOut || []), sheet = $('#sheet');
  sheet.innerHTML = `<div class="head"><div style="flex:1"><h2>Status without…</h2><div class="hint">Tick the activities to leave out. The map then shows each structure as if they were not there. Recorded progress does not change.</div></div>
      <button class="close" type="button" aria-label="Close">×</button></div>
    <div class="body outpick"><input type="search" id="outQ" placeholder="Search, e.g. ladder" aria-label="Search activities">
      <div>${groups.map((g, i) => `<details data-g="${i}"><summary><input type="checkbox" data-all="${i}" aria-label="${esc(g.name)}"><b>${esc(g.name)}</b><span class="hint">${g.left ? g.left + ' left' : 'all done'}</span></summary>
        ${g.steps.map(s => `<label data-l="${esc((g.name + ' ' + s.label).toLowerCase())}"><input type="checkbox" data-step="${esc(s.key)}"><span>${esc(s.label)}</span><span class="hint">${s.left ? s.left + ' left' : 'done'}</span></label>`).join('')}</details>`).join('')}</div>
      <div class="empty" id="outNone" hidden>No activity with this name on the map.</div>
      <div class="savebar"><button class="btn" id="outNoneOf" type="button">Clear</button><button class="btn primary" id="outGo" type="button"></button></div></div>`;
  const draw = () => {
    sheet.querySelectorAll('[data-step]').forEach(c => { c.checked = out.has(c.dataset.step); });
    groups.forEach((g, i) => { const c = sheet.querySelector(`[data-all="${i}"]`), n = g.steps.filter(s => out.has(s.key)).length; c.checked = n === g.steps.length; c.indeterminate = n > 0 && !c.checked; });
    $('#outGo', sheet).textContent = out.size ? `Show on map · ${moreText(moreComplete(out))}` : 'Show all activities';
    $('#outNoneOf', sheet).disabled = !out.size;
  };
  sheet.querySelectorAll('[data-step]').forEach(c => c.onchange = () => { c.checked ? out.add(c.dataset.step) : out.delete(c.dataset.step); draw(); });
  sheet.querySelectorAll('[data-all]').forEach(c => c.onchange = () => { for (const s of groups[c.dataset.all].steps) c.checked ? out.add(s.key) : out.delete(s.key); draw(); });
  $('#outQ', sheet).oninput = e => {
    const words = e.target.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    let any = false;
    sheet.querySelectorAll('[data-g]').forEach(d => {
      let n = 0;
      d.querySelectorAll('[data-l]').forEach(l => { l.hidden = !words.every(w => l.dataset.l.includes(w)); if (!l.hidden) n++; });
      d.hidden = !n; d.open = words.length > 0 && n > 0; if (n) any = true;
    });
    $('#outNone', sheet).hidden = any;
  };
  $('#outNoneOf', sheet).onclick = () => { out.clear(); draw(); };
  $('#outGo', sheet).onclick = () => { sheet.close(); setMapOut(out); };
  $('.close', sheet).onclick = () => sheet.close();
  draw(); showSheet();
}
// The same figure on a structure opened from the map, so that its colour is explained.
function outNote(progress) {
  const out = state.tab === 'map' && !isLA() && !isIR() && mapOut();
  if (!out) return '';
  const p = progress(out);
  return `<b>${p == null ? 'Only has activities left out' : `${p >= 99.9 ? 'Complete' : Math.floor(p) + '%'}`}</b>${p == null ? '' : ' without'}: ${esc(outNames(out).join(', '))}`;
}

async function loadMapData() {
  await loadDashData().catch(() => {});
  if (!state.layout) {
    const lr = await fetch(dataUrl('layout.json'));
    if (!lr.ok) { state.noMap = lr.status === 404; return null; } // project without a map yet
    const L = await lr.json();
    state.dnames = await fetch(dataUrl('dxf-names.json')).then(r => r.ok ? r.json() : null).catch(() => null);
    state.drawnEls = new Set(L.buildings.flatMap(b => b.shapes.map(s => s.el).filter(Boolean)));
    // Layer of each shape for the Buildings / Raceways / Infra filter
    for (const b of L.buildings) b.kind = /^(Manholes|Duct bank|Handholes|Joint bay|Direct buried)|Duct Banks and Manholes|Trench/i.test(b.name) ? 'r' : /(network|sump|Valve chamber|Pit Pump|Septic|^Circulating water \d)/i.test(b.name) ? 'i' : 'b';
    for (const e of state.net.elements) e.kind = /^Raceways/i.test(e.net) ? 'r' : 'i';
    state.layout = L; state.structs = state.round = null;
  }
  return state.layout;
}

async function renderMap() {
  const L = await loadMapData();
  if (state.tab !== 'map') return;
  if (!L) { $('#view').innerHTML = `<div class="empty">The ${esc(PROJECT.name)} site map is not added yet. It will appear here once the coordination drawing is linked to the schedule. Use the Activities tab meanwhile.</div>`; return; }
  const area = L.areas.find(x => x.name === state.mapArea);
  $('#view').innerHTML = `<div class="map-wrap ${isLA() ? 'la' : ''}" id="mapWrap">
    <div class="map-areas map-mode" id="mapMode">${[['', 'Site progress'], ['la', esc(state.dash?.lookahead?.name?.replace(/^\w+\s*-\s*/, '') || 'Lookahead') + ' · ' + (state.dash?.lookahead?.month ? new Date(state.dash.lookahead.month + '-01T00:00:00').toLocaleDateString('en-GB', { month: 'short' }) : '')], ['wk', 'Weekly round'], ...(state.irs ? [['ir', 'IRs']] : [])].map(([k, l]) => `<button type="button" data-mode="${k}" class="${(state.mapMode || '') === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="map-areas" id="mapAreas">${['Overall', ...L.areas.filter(x => !x.plan).map(x => x.name)].map(n => `<button type="button" data-area="${esc(n)}" class="${(state.mapArea || 'Overall') === n ? 'on' : ''}">${esc(n === 'HV' ? 'High Voltage' : n)}</button>`).join('')}</div>
    <div class="map-areas map-kinds" id="mapKinds">${KINDS.filter(([k]) => !k || L.buildings.some(b => b.kind === k) || state.net.elements.some(e => e.kind === k)).map(([k, l]) => `<button type="button" data-kind="${k}" class="${(state.mapKind || '') === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="map-areas map-out" id="mapOut"></div>
    <div id="mapHost" style="position:absolute;inset:0"></div>
    <div class="map-banner" id="mapBanner" hidden></div>
    <div class="map-legend">${isIR() ? IR_COLORS.map(([c, l]) => `<div><i style="background:${c}"></i>${l}</div>`).join('') : isWk() ? WK_COLORS.map(([c, l]) => `<div><i style="background:${c}"></i>${l}</div>`).join('') : isLA() ? `<div><b>${esc(state.dash?.lookahead?.name || 'Lookahead')}</b></div>` + LA_COLORS.map(([c, l]) => `<div><i style="background:${c}"></i>${l}</div>`).join('') : PROGRESS_COLORS.map(([, c, l]) => `<div><i style="background:${c}"></i>${l}</div>`).join('') + `<div id="outLegend" hidden><i style="background:${OUT_COLOR}"></i>Only left-out work</div>`}</div>
    <div class="map-credit" id="mapCredit" hidden>${esc(SAT_CREDIT)}</div>
    <div class="map-pick" id="mapPick" hidden></div>
    <div class="map-tools"><button class="me-note" id="meNote" type="button" hidden></button><button class="btn" id="pickBtn" type="button">Select several</button>${satelliteKey() ? '<button class="btn" id="satBtn" type="button" aria-pressed="false">Satellite</button>' : ''}<button class="btn primary" id="nearMe" type="button">📍 Near me</button></div>
  </div>`;
  const top = document.querySelector('.topbar').getBoundingClientRect().height + ($('#banner').hidden ? 0 : $('#banner').getBoundingClientRect().height);
  $('#mapWrap').style.setProperty('--top', top + 'px');
  state.mapView = createMapView($('#mapHost'), {
    bounds: [L.bounds[0], Math.min(L.bounds[1], ...L.areas.map(x => x.bounds[1])), L.bounds[2], Math.max(L.bounds[3], ...L.areas.map(x => x.bounds[3]))],
    buildings: L.buildings, areas: L.areas, lines: L.lines, colorFor, colorForShape, dnames: state.dnames,
    start: state.mapView0 || (area ? area.bounds : L.bounds),
    network: state.net.elements.filter(e => (e.p || e.l) && !e.hide && !state.drawnEls.has(e.k)), colorForNet: el => isIR() ? irColor(irListEl(el)) : isWk() ? wkColor({ el }) : colorOf(o => netElProgress(el, o)),
    onTapNet: (el, x, y) => state.multi ? pickStructure({ el }) : openNetElement(el, x == null ? null : [x, y]),
    onTapShape: (b, s) => { if (state.multi) return pickStructure(s.el && state.net.byKey.has(s.el) ? { el: state.net.byKey.get(s.el) } : { b, s }); state.mapView.highlight(b.id, s.el || s.ids ? b.shapes.indexOf(s) : null); s.el && state.net.byKey.has(s.el) ? openNetElement(state.net.byKey.get(s.el)) : openBuilding(asPart(b, s), s); },
    onTapPoint: (x, y) => state.calib?.onTap?.(x, y),
    onTapEmpty: () => { const sh = $('#sheet'); if (sh.open && sh.classList.contains('peek')) { sh.close(); state.mapView?.highlight(null); } },
  });
  state.mapView0 = null;
  state.mapView.show(state.mapKind);
  $('#mapKinds').querySelectorAll('[data-kind]').forEach(btn => btn.onclick = () => {
    state.mapKind = btn.dataset.kind;
    $('#mapKinds').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === btn));
    state.mapView.show(state.mapKind);
    drawOutBar();
    mapToFilters();
  });
  window.__mapView = state.mapView; // handy for testing
  window.__calTap = (x, y) => state.calib?.onTap?.(x, y);
  $('#mapAreas').querySelectorAll('[data-area]').forEach(btn => btn.onclick = () => {
    state.mapArea = btn.dataset.area;
    $('#mapAreas').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === btn));
    const ar = L.areas.find(x => x.name === btn.dataset.area);
    state.mapView.fit(ar ? ar.bounds : L.bounds);
    drawOutBar();
    mapToFilters();
  });
  $('#nearMe').onclick = nearMe;
  trackMe();
  $('#pickBtn').onclick = startPicking;
  drawPickBar();
  drawRound();
  if ($('#satBtn')) {
    $('#satBtn').onclick = () => { const on = !satOn(); try { localStorage.setItem(lsKey('satellite'), on ? '1' : ''); } catch { /* private mode */ } state.satOn = on; applySatellite(true); };
    applySatellite(false);
  }
  showOn($('#mapMode'));
  $('#mapMode').querySelectorAll('[data-mode]').forEach(btn => btn.onclick = async () => {
    if (btn.dataset.mode === 'la' && !state.dash) { try { await loadDashData(); } catch { return toast('The lookahead is not loaded yet. Try again online.'); } }
    state.mapMode = btn.dataset.mode; keepMapView(); renderMap();
  });
  if (state.calib) drawCalibBanner();
  if (state.nearOnOpen) { state.nearOnOpen = false; nearMe(); } // opened with "Where I am" on My work
}

// The manholes, ducts, pipes and chambers that carry the network activities among acts, those with work left. An outline that
// stands for a whole group has no progress of its own: its update goes to these items.
function groupItems(acts) {
  const els = new Set(acts.flatMap(a => state.net?.byAct.get(a.id) || []));
  return [...els].filter(el => bulkActs(pickActs({ el }), el).length).sort((x, y) => natural(x.n, y.n));
}
// Tapping a building lists the work still to do there (in progress or not started).
// IRs view: the completed activities without an IR (or with one to check), above the remaining ones.
function irGapList(acts, el = null) {
  const done = acts.filter(a => irDone(el ? elState(el, a.id) : current(a)) || !el && state.net.byAct.has(a.id));
  const isNet = a => !el && state.net.byAct.has(a.id);
  const gap = done.filter(a => noIr(a, el)), rest = done.filter(a => !isNet(a) && ['check', 'open'].includes(irFor(a, el)?.state));
  const part = (t, l) => l.length ? `<b style="font-size:15px">${t} (${l.length})</b><div class="list">${l.map(a => activityCard(a, el)).join('')}</div>` : '';
  return (part('Completed without IR', gap) + part('IR not closed or to check', rest) || '<div class="hint">No completed activity here is without an IR.</div>') + `<div class="hint">IR log up to ${fmtDate(state.irs.log)}. Steps the log never covers (curing, scaffolding, polyethylene...) are left out, and so are backfilling of buildings and raceways and excavation of the Gas Turbine and HRSG buildings.</div>`;
}
function openBuilding(b, at = null) { // at: the outline that was tapped
  const acts = b.ids.map(id => state.byId.get(id)).filter(Boolean);
  const cur = new Map(acts.map(a => [a.id, current(a)]));
  const left = byStart(acts.filter(a => cur.get(a.id).status !== 'C'));
  const n = st => acts.filter(a => cur.get(a.id).status === st).length;
  const p = buildingProgress(b);
  const today = todayISO();
  const late = left.filter(a => a.pf && a.pf < today).length;
  const dates = k => acts.map(a => a[k]).filter(Boolean).sort();
  const ps = dates('ps'), pf = dates('pf');
  const starts = acts.map(a => cur.get(a.id).start).filter(Boolean).sort();
  const trades = [...new Set(left.map(a => a.t).filter(Boolean))].sort();
  const els = new Set(b.shapes.map(s => s.el).filter(Boolean)).size;
  const val = state.dash?.values;
  const vTot = val ? acts.reduce((t, a) => t + (val[a.id]?.[0] || 0), 0) : 0;
  const vAct = val ? acts.reduce((t, a) => t + (val[a.id]?.[0] || 0) * Math.min(100, cur.get(a.id).pct) / 100, 0) : 0;
  const items = groupItems(acts), own = bulkActs(acts).length, rit = b.whole ? { b: b.whole, s: b.shapes[0] } : { b };
  const piece = items.length && at && !at.ids && !at.el && at.label && !/\(drawing\)/.test(at.label) ? at.label : '';
  const sheet = $('#sheet');
  sheet.innerHTML = `<div class="head"><div style="flex:1"><h2>${esc(piece || b.name)}</h2>
      ${items.length && at && !at.ids ? `<div class="hint"><b>${piece ? 'This item' : 'This outline'} has no line of its own in the tracking sheet.</b> Below is its whole group: ${esc(b.name)}.</div>` : ''}
      <div class="hint">${esc(b.area)}${b.whole ? ` · part of ${esc(b.whole.name)} <button class="link" type="button" data-whole>show all ${b.whole.shapes.length} parts</button>` : ''}${!b.whole && b.shapes.length > 1 ? ' · ' + b.shapes.length + (b.kind === 'i' ? ' chambers / pits on the layout' : ' foundations on the layout') : ''}${els ? ' · ' + els + ' network elements' : ''}</div></div>
      <button class="close" type="button" aria-label="Close">×</button></div>
    <div class="body">
      ${PHOTO_BTN}${roundHtml(rit)}
      ${items.length ? `<div><button type="button" class="btn ${own ? '' : 'primary'} block" id="bGroup">✎ Update all activities of its ${items.length} network item${items.length === 1 ? '' : 's'}</button><div class="hint">${state.groups?.get(b.id)?.rows.size ? 'You have changes here that are not saved yet.' : 'One % and date per activity. You choose which items take it.'}</div></div>` : ''}
      <dl class="facts">
        <dt>Progress</dt><dd><b>${p == null ? '–' : Math.round(p) + '%'}</b> ${b.range ? `(${b.part_note || `${b.range[0]}–${b.range[1]}% of the activities' average`})` : `average of ${acts.length} activities`}
          <div class="bar" style="margin-top:4px"><i style="width:${Math.min(100, p || 0)}%"></i></div>${(t => t && `<div class="hint">${t}</div>`)(outNote(o => buildingProgress(b, o)))}</dd>
        <dt>Status</dt><dd><span class="tag C">${n('C')} completed</span> <span class="tag A">${n('A')} in progress</span> <span class="tag N">${n('N')} not started</span>${late ? ` <span class="tag local">${late} past planned finish</span>` : ''}</dd>
        <dt>Expected</dt><dd>${fmtDate(ps[0])} → ${fmtDate(pf[pf.length - 1])}</dd>
        <dt>Actual start</dt><dd>${fmtDate(starts[0])}</dd>
        ${vTot ? `<dt>Value</dt><dd>${sar(vAct)} earned of ${sar(vTot)}</dd>` : ''}
        ${trades.length ? `<dt>Trades left</dt><dd>${esc(trades.join(', '))}</dd>` : ''}
      </dl>
      ${own ? `<button type="button" class="btn primary block" id="bBulk">✎ Update all activities (${own})</button>${state.bulk?.get(b.id)?.rows.size ? '<div class="hint">You have changes here that are not saved yet.</div>' : ''}` : ''}
      ${voiceSupported && acts.length ? `<div class="bvoice"><button type="button" class="btn" id="bVoice">🎤 Speak progress for this building</button>
        <div class="langs">${[['en-US', 'EN'], ['ar-SA', 'عربي']].map(([k, l]) => `<button type="button" data-lang="${k}" class="${voiceLang() === k ? 'on' : ''}">${l}</button>`).join('')}</div>
        <div class="hint" style="grid-column:1/-1">${voiceLang() === 'ar-SA' ? 'مثال: «الحفر خلص امبارح والنظافة خمسين في المية»' : 'e.g. “Excavation finished yesterday, blinding 50 percent, formwork started today”'}. ${voiceLang() === 'ar-SA' ? 'سجّل حتى ٥ دقائق للمبنى كله ثم اضغط تم.' : 'Record up to 5 minutes for the whole building, then tap Done.'} You will see what will change before anything is saved.</div></div>` : ''}
      <div class="vnotes" id="vNotes"></div>
      ${isIR() ? irGapList(acts) : ''}
      ${isLA() ? laListHtml(acts) : `<b style="font-size:15px">Remaining activities (${left.length})</b>
      <div class="list">${left.map(a => activityCard(a)).join('') || `<div class="empty">${acts.length ? 'Everything here is complete.' : 'No P6 activities are linked to this building.'}</div>`}</div>`}</div>`;
  $('.close', sheet).onclick = () => sheet.close();
  const w = sheet.querySelector('[data-whole]');
  if (w) w.onclick = () => { state.mapView?.highlight(b.whole.id); openBuilding(b.whole); };
  sheet.querySelectorAll('[data-open]').forEach(btn => btn.addEventListener('click', ev => { ev.stopPropagation(); keepMapView(); sheet.close(); store.all('entries').then(en => { state._entries = en; openActivity(btn.dataset.open); }); }));
  sheet.querySelectorAll('[data-lang]').forEach(x => x.onclick = () => { try { localStorage.setItem('voiceLang', x.dataset.lang); } catch { /* private mode */ } openBuilding(b, at); });
  $('#bBulk', sheet)?.addEventListener('click', () => { keepMapView(); openBulk(b, acts); });
  $('#bGroup', sheet)?.addEventListener('click', () => {
    state.groups ??= new Map();
    const M = state.groups.get(b.id) || { day: todayISO(), rows: new Map(), group: b };
    M.items = new Map(items.map(el => ['e:' + el.k, { el }]));
    M.finished = [...new Set(acts.flatMap(a => state.net.byAct.get(a.id) || []))].filter(el => !items.includes(el)).map(el => ({ el }));
    state.groups.set(b.id, M); keepMapView(); openMulti(M);
  });
  bindRound(sheet, rit);
  bindPhoto(sheet, { area: b.area === 'HV' ? 'High Voltage' : b.area, name: piece || b.name, left, all: acts });
  $('#bVoice', sheet)?.addEventListener('click', e => buildingVoice(b, acts, e.currentTarget));
  drawBuildingNotes(b);
  showSheet(state.tab === 'map');
}

// ---------- Building voice notes ----------
// A plain recording on the building, separate from speaking the progress: listen, download, gone after NOTE_DAYS days.
async function drawBuildingNotes(b) {
  const host = $('#vNotes'), whole = b.whole || b;
  if (!host) return;
  const notes = await buildingNotes(whole.id), people = state._people || {};
  const has = await Promise.all(notes.map(n => store.get('audio', n.id).then(Boolean)));
  if (!host.isConnected) return; // another panel was opened meanwhile
  const mine = n => !n.uploaded || (state.user?.id && n.user_id === state.user.id);
  host.innerHTML = `${canRecord ? '<button type="button" class="btn block" id="vnRec">🎙 Record a voice note</button>' : ''}
    ${notes.length ? `<b style="font-size:15px">Voice notes (${notes.length})</b>` : ''}
    ${canRecord || notes.length ? `<div class="hint">Only a recording, it does not change the progress. Deleted after ${NOTE_DAYS} days.</div>` : ''}
    ${notes.map(n => `<div class="card vnote"><div class="meta"><b>${fmtTime(n.recorded_at)}</b><span>${esc(mine(n) ? 'me' : people[n.user_id]?.name || 'team')}</span><span>${fmtLen(n.seconds)}</span>
        ${n.building_name !== b.name ? `<span>${esc(n.building_name)}</span>` : ''}<span>${daysLeft(n)} day${daysLeft(n) === 1 ? '' : 's'} left</span>${n.dirty ? '<span class="tag local">Not synced</span>' : ''}</div>
      <div data-vp="${esc(n.id)}"></div>${mine(n) ? `<button type="button" class="linkbtn" data-vdel="${esc(n.id)}">Delete</button>` : ''}</div>`).join('')}`;
  notes.forEach((n, i) => mountPlayer(host.querySelector(`[data-vp="${n.id}"]`), { has: has[i], src: () => getAudio(supa, n.id, n.path),
    name: noteFileName(n), seconds: n.seconds, onError: toast }));
  $('#vnRec', host)?.addEventListener('click', async e => {
    const btn = e.currentTarget; btn.disabled = true;
    try {
      const v = await recordVoice(b.name);
      if (v) {
        const n = { id: uuid(), building_id: whole.id, building_name: b.name, area: b.area || null, mime: v.mime, seconds: v.seconds,
          user_id: state.user?.id || null, recorded_at: new Date().toISOString(), uploaded: false, dirty: true };
        await store.put('audio', v.blob, n.id);
        await store.put('voice', n);
        refreshSyncButton(); push(); toast(willSend() ? 'Voice note saved. Sending it to the team…' : 'Voice note saved. The team hears it when there is internet.');
        return drawBuildingNotes(b);
      }
    } catch (err) { toast(err.message || 'The voice note could not be saved.'); }
    btn.disabled = false;
  });
  host.querySelectorAll('[data-vdel]').forEach(x => x.onclick = async () => {
    if (!confirm('Delete this voice note?')) return;
    const n = await store.get('voice', x.dataset.vdel);
    if (n?.uploaded) { await store.put('voice', { ...n, deleted: true, dirty: true }); await store.del('audio', n.id); }
    else if (n) await dropNote(n.id);
    refreshSyncButton(); push(); drawBuildingNotes(b);
  });
}
function laListHtml(acts) {
  const la = laIndex(), rows = byStart(acts.filter(a => la?.has(a.id)));
  return `<b style="font-size:15px">This month's lookahead (${rows.length})</b>
    <div class="list">${rows.map(a => { const r = la.get(a.id), c = current(a), ach = laAchieved(a.id);
      return `<button class="card" type="button" data-open="${esc(a.id)}"><div class="ctop"><span class="id">${esc(a.id)}</span><span class="tag ${ach >= 99.9 ? 'C' : ach > 0 ? 'A' : 'N'}">${ach >= 99.9 ? 'Target reached' : ach > 0 ? 'Under way' : 'Not started'}</span></div>
        <div class="name">${esc(a.n)}</div><div class="meta"><span>Target ${Math.round(r.t)}% (from ${Math.round(r.p0)}%)</span><span>${startText(a)}</span><span>by ${fmtDate(r.fi)}</span></div>
        <div class="pbar"><div class="bar"><i style="width:${Math.min(100, c.pct)}%"></i></div><b>${Math.round(c.pct)}%</b></div></button>`; }).join('') || '<div class="empty">Nothing from this building is in this month\'s lookahead.</div>'}</div>`;
}

// ---------- Whole building on one screen ----------
// Every remaining activity of a building, or of one manhole / duct bank / pipe (el), with % buttons, saved together. Dates follow the %:
// above 0% fills the start, 100% fills the finish, from the "Work done on" date at the top. An activity marked Done with no
// recorded start gets one counted back with its baseline duration, and the earlier activities nobody updated get suggested
// dates counted back from it (backdate.js). A suggestion is saved only after OK (rows: ok), and can be left out (rows: no).
// A recorded start stays, and either date can be changed per activity. Changes not saved yet are kept while the
// app stays open (state.bulk: building id or element key -> { day, rows: activity id -> what the user changed }).
const progressOf = (a, el) => el ? elState(el, a.id) : current(a);
// Pop-up lists run by start date, earliest first: the actual start where there is one, otherwise the schedule's.
const startOf = (a, el = null) => progressOf(a, el).start || a.ps || '';
const startText = (a, el = null) => `${progressOf(a, el).start ? 'Started' : 'Expected start'} ${fmtDate(startOf(a, el))}`;
const byStart = (acts, el = null) => acts.map(a => [startOf(a, el) || '9999', a.pf || '9999', a])
  .sort((x, y) => x[0].localeCompare(y[0]) || x[1].localeCompare(y[1]) || natural(x[2].id, y[2].id)).map(x => x[2]);
function bulkActs(acts, el = null) {
  if (el) return byStart(acts.filter(a => elState(el, a.id).status !== 'C'), el);
  return byStart(acts.filter(a => !state.net?.byAct.has(a.id) && current(a).status !== 'C' && (!isLA() || laIndex()?.has(a.id))));
}
function bulkValues(a, r = {}, day, el = null, sug = null, startFor = null) {
  const c = progressOf(a, el), pct = r.pct ?? (r.ok && sug ? 100 : c.pct);
  const touched = r.ok || r.pct != null || r.start !== undefined || r.finish !== undefined || r.note || r.photos?.length;
  // A completed activity stays as recorded (even with no finish date, or a finish below 100%) until the user touches it.
  const finish = c.status === 'C' && !touched ? c.finish : pct < 100 ? null : r.finish !== undefined ? r.finish : c.finish || sug?.finish || day;
  const start = r.start !== undefined ? r.start : c.start || (touched && pct > 0 ? sug?.start || (pct >= 100 && finish && startFor?.(finish)) || day : null);
  const today = todayISO();
  const changed = Number(pct) !== Number(c.pct) || (start || null) !== (c.start || null) || (finish || null) !== (c.finish || null) || !!r.note?.trim() || !!r.photos?.length;
  const problem = !changed ? '' :
    r.pct === '' || Number.isNaN(Number(pct)) || pct < 0 || pct > 100 ? '% complete must be between 0 and 100.' :
    pct > 0 && !start ? 'Enter the actual start date.' :
    pct >= 100 && !finish ? 'Enter the actual finish date.' :
    start > today || finish > today ? 'Dates cannot be in the future.' :
    finish && finish < start ? `Finish ${fmtDate(finish)} is before the start ${fmtDate(start)}. Change one of the dates.` : '';
  return { c, pct, start, finish, changed, problem };
}
const putBulkEntry = (save, a, el, { c, pct, start, finish }, { note, photos = [] }) => putEntry(save, { activity_id: a.id, element_id: el ? el.k : null,
  actual_start: start || null, actual_finish: finish || null, pct_complete: Number(pct), remaining_days: pct >= 100 ? null : c.rem ?? null, note }, photos);
// Links and baseline durations for the suggested dates, fetched once.
const loadBackdate = () => state.backP || (state.backP = fetch(dataUrl('links.json')).then(r => { if (!r.ok) throw new Error('links'); return r.json(); }).then(makeBackdate).catch(() => { state.backP = null; return null; }));
// The filter at the top of the update screens: [key, label, count] each. on(key) runs when one is tapped.
const updFilterHtml = (opts, now) => `<div class="chips updf" role="group" aria-label="Show">${opts.map(([k, l, n]) => `<button type="button" data-show="${k}" class="${k === now ? 'on' : ''}" aria-pressed="${k === now}">${l} (${n})</button>`).join('')}</div>`;
function bindUpdFilter(sheet, on) {
  const btns = [...sheet.querySelectorAll('[data-show]')];
  const set = k => { btns.forEach(b => { b.classList.toggle('on', b.dataset.show === k); b.setAttribute('aria-pressed', String(b.dataset.show === k)); }); on(k); };
  btns.forEach(b => b.onclick = () => { set(b.dataset.show); sheet.scrollTop = 0; });
  return set;
}
// all: the activities to list; scope: every activity of the structure, for the suggested dates
function openBulk(b, all, el = null, scope = all) {
  const own = bulkActs(all, el), listed = new Set(own);
  // Completed ones wait behind the filter, where a wrong % or date can still be corrected.
  const done = new Set(scope.filter(a => progressOf(a, el).status === 'C' && (el || !state.net?.byAct.has(a.id) && (!isLA() || laIndex()?.has(a.id)))));
  // Earlier activities that are not in this list (not due, or not in this month's lookahead) show only when they get a date.
  const acts = byStart([...own, ...scope.filter(a => !listed.has(a) && (el || !state.net?.byAct.has(a.id)) && progressOf(a, el).status !== 'C'), ...done], el);
  const inScope = new Map(scope.filter(a => el || !state.net?.byAct.has(a.id)).map(a => [a.id, a]));
  const nNet = el ? 0 : all.filter(a => state.net?.byAct.has(a.id) && current(a).status !== 'C').length;
  const drafts = state.bulk || (state.bulk = new Map());
  const D = drafts.get(b.id) || { day: todayISO(), rows: new Map() };
  drafts.set(b.id, D);
  let posP = null, saving = false, back = null, sugs = new Map(), show = 'rem';
  const save = newSave();
  const share = id => el ? state.net.byAct.get(id)?.length || 1 : 1;
  const own1 = (a, sug) => bulkValues(a, D.rows.get(a.id), D.day, el, sug, back && (f => back.startFor(a.id, f, share(a.id))));
  const val = a => own1(a, sugs.get(a.id));
  const pending = a => { const r = D.rows.get(a.id); return sugs.has(a.id) && !r?.no && !r?.ok && r?.pct == null; };
  // What the count back sees for each activity: what is recorded or marked here, otherwise the suggestion.
  const node = (id, sug) => {
    const a = inScope.get(id);
    if (!a) return sug ? { done: true, ...sug } : { done: false };
    const c = progressOf(a, el), v = own1(a, sug), r = D.rows.get(id);
    if (c.status === 'C') return { done: !v.changed || v.pct >= 100, start: v.start || sug?.start, finish: v.finish || sug?.finish };
    if (r?.ok || r?.pct != null) return { done: v.pct >= 100 && !v.problem, start: v.start, finish: v.finish };
    return sug ? { done: true, ...fit(sug, c) } : { done: false };
  };
  const fit = (sug, c) => c.start ? { ...sug, start: c.start, finish: sug.finish < c.start ? c.start : sug.finish } : sug; // a recorded start stays
  const recount = () => {
    if (!back) return;
    const m = back.suggest(inScope.keys(), node, { share, through: id => el && state.byId.has(id) && !state.net.byAct.has(id), today: todayISO() });
    sugs = new Map(acts.filter(a => m.has(a.id) && !done.has(a)).map(a => [a.id, fit(m.get(a.id), progressOf(a, el))]));
  };
  // An earlier activity that finished on or after this one's counted start: worth a look before OK.
  const clash = a => {
    const v = val(a), r = D.rows.get(a.id), sug = sugs.get(a.id), start = pending(a) ? sug.start : v.start;
    if (!back || !start || v.c.start || r?.start !== undefined || !(pending(a) || v.pct >= 100)) return '';
    for (const { p, type } of back.preds(a.id)) {
      const q = type === 'FS' && inScope.get(p), n = q && node(p, sugs.get(p));
      if (n?.done && n.finish >= start) return `${q.n.split('#')[0].trim()} finished on ${fmtDate(n.finish)}, after this start.`;
    }
    return '';
  };
  const sheet = $('#sheet');
  sheet.innerHTML = `<div class="head"><div style="flex:1"><h2>${esc(b.name)}</h2><div class="hint">${el ? `${esc(el.t)} · ${esc(el.g)}<br>` : isLA() ? "This month's lookahead: " : ''}${own.length} remaining activit${own.length === 1 ? 'y' : 'ies'}. Tap the % for each, then save once.</div></div>
      <button class="close" type="button" aria-label="Close">×</button>${updFilterHtml([['rem', 'Remaining', own.length], ['done', 'Completed', done.size], ['all', 'All', own.length + done.size]], show)}</div>
    <div class="body bulk-up">
      <label class="bday"><span><b>Work done on</b><span class="hint">Finish date for Done, start date for work under way</span></span><input type="date" id="bDay" value="${esc(D.day)}" max="${todayISO()}"></label>
      <div class="list">${acts.map(a => `<div class="card" data-row="${esc(a.id)}">
        <button type="button" class="btop" data-more><span class="id">${esc(a.id)}</span><span class="hint">${done.has(a) ? `${fmtDate(progressOf(a, el).start)} → ${fmtDate(progressOf(a, el).finish)}` : startText(a, el)}</span><span class="name">${esc(el ? a.n.split('#')[0] : a.n)}</span></button><div class="bnow"></div>
        <div class="bsug" hidden><div class="bsdates"></div><div class="bsbtn"><button type="button" class="btn primary" data-ok>OK</button><button type="button" class="btn" data-change>Change</button><button type="button" class="btn" data-no>Leave out</button></div></div>
        <div class="bpct">${[0, 25, 50, 75, 100].map(p => `<button type="button" data-p="${p}">${p === 100 ? 'Done' : p + '%'}</button>`).join('')}</div>
        <div class="bopen" hidden><div class="bmore"><label>%<input type="number" data-f="pct" min="0" max="100" step="0.5" inputmode="decimal"></label>
            <label data-w="start">Start<input type="date" data-f="start" max="${todayISO()}"></label><label data-w="finish">Finish<input type="date" data-f="finish" max="${todayISO()}"></label></div>
          <div class="bextra"><input type="text" data-f="note" placeholder="Note (optional)" aria-label="Note" maxlength="500"><label class="btn"><span class="bcam">📷</span><input type="file" data-cam accept="image/*" aria-label="Add photo"></label></div>
          <button type="button" class="linkbtn" data-undo>Undo this change</button></div>
        <button type="button" class="linkbtn" data-use hidden></button><div class="bwarn" hidden></div><div class="err" hidden></div></div>`).join('')}</div>
      <div class="empty" id="bNone" hidden></div>
      ${nNet ? `<div class="hint">${nNet} network activit${nNet === 1 ? 'y is' : 'ies are'} not listed here, because each manhole, duct bank and pipe has its own progress. Tap it on the map to update its activities.</div>` : ''}
      <div class="savebar"><div class="err" id="bErr"></div><div class="bsall" id="bSug" hidden><button type="button" class="linkbtn" id="bSee"></button><button type="button" class="btn" id="bOkAll">OK to all</button></div>
        <button class="btn primary block" id="bSave" type="button"></button></div>
    </div>`;
  const rowEl = id => sheet.querySelector(`[data-row="${CSS.escape(id)}"]`);
  // The row's fields stay in place and are only shown, hidden or refilled, so a tap that also ends typing is never lost.
  const drawRow = a => {
    const row = rowEl(a.id), r = D.rows.get(a.id) || {}, v = val(a), q = sel => row.querySelector(sel);
    const sug = sugs.get(a.id), wait = pending(a), open = r.open || v.changed && !(wait && !r.open);
    row.hidden = done.has(a) ? show === 'rem' : show === 'done' || !listed.has(a) && !sug && !v.changed;
    row.classList.toggle('sug', wait);
    q('.bsug').hidden = !wait || r.open; q('.bpct').hidden = (wait || done.has(a)) && !open;
    if (wait) q('.bsdates').innerHTML = `<b>${v.c.start ? `Started ${fmtDate(sug.start)}, finish` : `${fmtDate(sug.start)} →`} ${fmtDate(sug.finish)}</b><span class="hint">${v.c.start ? 'Finish' : `${sug.days} working day${sug.days === 1 ? '' : 's'}`} counted back from ${esc((state.byId.get(sug.after)?.n || 'the next activity').split('#')[0].trim())}</span>`;
    q('[data-use]').hidden = !(sug && r.no && !v.changed);
    if (sug) q('[data-use]').textContent = `Use the suggested dates: ${fmtDate(sug.start)} → ${fmtDate(sug.finish)}`;
    const w = clash(a); q('.bwarn').hidden = !w; q('.bwarn').textContent = w;
    q('.btop').setAttribute('aria-expanded', String(!!open));
    q('.bnow').classList.toggle('ch', v.changed);
    q('.bnow').innerHTML = wait ? '<span class="tag local">Suggested</span>' : Number(v.pct) !== Number(v.c.pct) ? `${Math.round(v.c.pct)}% → <b>${Number(v.pct)}%</b>` : done.has(a) ? '<span class="tag C">Completed</span>' : `${Math.round(v.c.pct)}% now`;
    row.querySelectorAll('[data-p]').forEach(b => { const hit = Number(b.dataset.p) === Number(v.pct) && v.pct !== '';
      b.classList.toggle('on', hit && r.pct != null); b.classList.toggle('was', hit && r.pct == null); b.setAttribute('aria-pressed', String(hit)); });
    q('.bopen').hidden = !open;
    const fill = (f, x) => { const inp = q(`[data-f="${f}"]`); if (inp.value !== String(x)) inp.value = x; };
    const x = wait ? { pct: 100, start: sug.start, finish: sug.finish } : v;
    fill('pct', x.pct); fill('start', x.start || ''); fill('finish', x.finish || ''); fill('note', r.note || '');
    q('[data-w="start"]').hidden = !(x.pct > 0 || x.start); q('[data-w="finish"]').hidden = !(x.pct >= 100);
    q('.bcam').textContent = r.photos?.length ? `📷 ${r.photos.length}` : '📷';
    q('[data-undo]').hidden = !v.changed;
    q('.err').textContent = v.problem; q('.err').hidden = !v.problem;
  };
  const drawSave = () => {
    const n = acts.filter(a => val(a).changed).length;
    $('#bSave', sheet).textContent = n ? `Save ${n} update${n === 1 ? '' : 's'}` : 'Nothing changed yet';
    $('#bSave', sheet).disabled = !n || saving;
    $('#bErr', sheet).textContent = '';
    const m = acts.filter(pending).length;
    $('#bSug', sheet).hidden = !m; $('#bSee', sheet).textContent = `${m} suggested date${m === 1 ? '' : 's'} to check`;
  };
  const drawNone = () => {
    $('#bNone', sheet).hidden = acts.some(a => !rowEl(a.id).hidden);
    $('#bNone', sheet).textContent = show === 'done' ? 'Nothing is completed here yet.' : 'Nothing is left to do here.';
  };
  const setShow = bindUpdFilter(sheet, k => { show = k; acts.forEach(drawRow); drawNone(); });
  const reveal = (a, how) => { if (rowEl(a.id).hidden) setShow('all'); rowEl(a.id).scrollIntoView(how); };
  // One change can move the dates counted back from it, above and below: redraw all, and keep the tapped row where it is.
  const drawAll = a => {
    const row = a && rowEl(a.id), at = row?.getBoundingClientRect().top;
    recount(); acts.forEach(drawRow); drawNone(); drawSave();
    if (row) sheet.scrollTop += row.getBoundingClientRect().top - at;
  };
  const tidy = () => { for (const a of acts) if (!val(a).changed) D.rows.delete(a.id); if (!D.rows.size) drafts.delete(b.id); };
  const edit = (a, f) => { const r = D.rows.get(a.id) || {}; if (pending(a)) r.ok = true; Object.assign(r, f); D.rows.set(a.id, r); posP = posP || getPosition(); drawAll(a); };
  const target = e => { const row = e.target.closest('[data-row]'); return row && state.byId.get(row.dataset.row); };
  const list = $('.list', sheet);
  list.onclick = e => {
    const a = target(e); if (!a || saving) return;
    const p = e.target.closest('[data-p]');
    if (p) return edit(a, { pct: Number(p.dataset.p) });
    if (e.target.closest('[data-undo]')) { D.rows.delete(a.id); return drawAll(a); }
    if (e.target.closest('[data-ok]')) return edit(a, {});
    if (e.target.closest('[data-use]')) return edit(a, { no: false, ok: true });
    if (e.target.closest('[data-no]')) { D.rows.set(a.id, { no: true }); return drawAll(a); }
    if (e.target.closest('[data-change]')) { D.rows.set(a.id, { ...D.rows.get(a.id), open: true }); return drawAll(a); }
    if (e.target.closest('[data-more]') && !val(a).changed) { const r = D.rows.get(a.id) || {}; if (r.open) D.rows.delete(a.id); else D.rows.set(a.id, { ...r, open: true }); drawRow(a); }
  };
  list.onchange = async e => {
    const a = target(e); if (!a || saving) return;
    if (e.target.matches('[data-cam]')) {
      const file = e.target.files[0]; if (!file) return; e.target.value = '';
      try { const blob = await compressPhoto(file); edit(a, { photos: [...(D.rows.get(a.id)?.photos || []), blob] }); } catch { toast('Could not read that photo'); }
      return;
    }
    const f = e.target.dataset.f; if (!f) return;
    const x = e.target.value;
    edit(a, { [f]: f === 'pct' ? (x === '' ? '' : Number(x)) : f === 'note' ? x : x || null });
  };
  list.oninput = e => { // % and note count while typing, so the date boxes and Save follow at once
    const a = target(e), f = e.target.dataset.f; if (!a || saving || (f !== 'pct' && f !== 'note')) return;
    edit(a, { [f]: f === 'note' ? e.target.value : e.target.value === '' ? '' : Number(e.target.value) });
  };
  $('#bDay', sheet).onchange = e => { D.day = e.target.value && e.target.value <= todayISO() ? e.target.value : todayISO(); e.target.value = D.day; drawAll(); };
  $('#bOkAll', sheet).onclick = () => { if (saving) return; for (const a of acts.filter(pending)) D.rows.set(a.id, { ...D.rows.get(a.id), ok: true }); posP = posP || getPosition(); drawAll(); };
  $('#bSee', sheet).onclick = () => { const a = acts.find(pending); if (a) reveal(a, { block: 'center', behavior: 'smooth' }); };
  $('.close', sheet).onclick = () => {
    const n = acts.filter(a => val(a).changed).length;
    tidy(); if (n) toast(`${n} change${n === 1 ? ' is' : 's are'} not saved yet. Open ${el ? el.n : 'this building'} again to save.`);
    sheet.close();
  };
  $('#bSave', sheet).onclick = async () => {
    const pick = acts.map(a => ({ a, r: D.rows.get(a.id) || {}, ...val(a) })).filter(x => x.changed);
    const bad = pick.find(x => x.problem);
    if (bad) { $('#bErr', sheet).textContent = 'Check the activity marked in red.'; reveal(bad.a, { block: 'center' }); return; }
    if (!pick.length || saving) return;
    const skipped = acts.filter(pending).length;
    saving = true; $('#bSave', sheet).disabled = true; $('#bSave', sheet).textContent = 'Saving…';
    try {
      save.at = new Date().toISOString();
      for (const { a, r, c, pct, start, finish } of pick) {
        await putBulkEntry(save, a, el, { c, pct, start, finish }, r);
        D.rows.delete(a.id); // saved: a retry after a failure must not save it twice
      }
      tidy(); sheet.close();
      await afterSave(save, pick.length, { posP, text: skipped ? `${skipped} suggested date${skipped === 1 ? ' was' : 's were'} not saved: open this screen again to check ${skipped === 1 ? 'it' : 'them'}.` : '' });
    } catch (err) {
      saving = false; await loadLocal(); drawAll();
      $('#bErr', sheet).textContent = 'Could not save everything: ' + (err?.message || 'storage error') + '. Tap Save to try again.';
    }
  };
  drawAll();
  loadBackdate().then(x => { if (!x || saving || !sheet.contains(list)) return; back = x; drawAll(); });
  showSheet();
  sheet.scrollTop = 0; // not where the panel before it was scrolled to
}

// ---------- Several structures, one update ----------
// "Select several" on the map: tap manholes, duct banks, pipes or buildings, then give a step (e.g. Excavation) one %
// and date for all of them. The same step is found in each structure by its name (steps.js).
// state.multi = { items: key -> { el } or { b, s }, day, rows: step key -> { pct, start, finish, note, open, pick: target key -> true / false } }
function startPicking() {
  state.multi = { items: new Map(), day: todayISO(), rows: new Map() };
  if ($('#sheet').open) $('#sheet').close();
  $('#toast').classList.remove('show', 'act'); // it would cover the bar at the bottom
  drawPickBar();
}
const pickName = it => it.el ? it.el.n : asPart(it.b, it.s).name;
const pickActs = it => (it.el ? it.el.a.map(x => x[0]) : asPart(it.b, it.s).ids).map(id => state.byId.get(id)).filter(Boolean);
const pickedLeft = () => [...new Map([...state.multi.items.values()].flatMap(roundOf).filter(r => !r.covered).map(r => [r.st.key, r.st])).values()];
function drawPickBar() {
  const M = state.multi, bar = $('#mapPick');
  if (!bar) return;
  $('#mapWrap').classList.toggle('picking', !!M);
  bar.hidden = !M;
  state.mapView?.select(M ? M.items.keys() : []);
  if (!M) return;
  const n = M.items.size;
  bar.innerHTML = `<div><b>${n ? `${n} selected` : 'Tap the structures that take the same update'}</b>
      <span class="hint">${n ? esc([...M.items.values()].map(pickName).join(', ')) : 'Manholes, duct banks, pipes or buildings. Tap one again to remove it.'}</span></div>
    <div class="row"><button type="button" class="btn" id="pickCancel">Cancel</button><button type="button" class="btn" id="pickNo" ${n && pickedLeft().length ? '' : 'disabled'}>No change</button><button type="button" class="btn primary" id="pickGo" ${n ? '' : 'disabled'}>Update ${n || ''} together</button></div>`;
  $('#pickCancel').onclick = () => { state.multi = null; drawPickBar(); };
  $('#pickNo').onclick = () => { const l = pickedLeft(); state.multi = null; drawPickBar(); noChange(l); };
  $('#pickGo').onclick = () => { keepMapView(); openMulti(); };
}
function pickStructure({ el, b, s }) {
  const M = state.multi;
  state.mapView?.highlight(null);
  const key = el ? 'e:' + el.k : s?.ids ? `p:${b.id}:${b.shapes.indexOf(s)}` : 'b:' + b.id;
  const it = { el, b, s };
  if (M.items.delete(key)) return drawPickBar();
  const all = pickActs(it);
  if (!bulkActs(all, el).length) {
    const left = !el && all.some(a => state.net.byAct.has(a.id) && current(a).status !== 'C');
    return toast(left ? 'This outline is a whole group. Zoom in and tap each manhole, duct bank or pipe.' : `Nothing left to update in ${pickName(it)}.`);
  }
  M.items.set(key, it);
  drawPickBar();
}
// The steps of the selected structures: those found in all of them first, each part in work order.
function multiSteps(items) {
  const steps = new Map(), seen = new Set();
  for (const it of items) {
    const all = pickActs(it), left = bulkActs(all, it.el);
    const put = (a, i) => {
      const k = `${a.id}|${it.el?.k || ''}`, { key, label } = stepOf(a.n);
      if (seen.has(k)) return; // a building and one of its parts can hold the same activity
      seen.add(k);
      if (!steps.has(key)) steps.set(key, { key, label, targets: [], done: 0, at: [], its: new Set() });
      const st = steps.get(key);
      st.its.add(it);
      if (i < 0) st.done++; else { st.targets.push({ k, a, el: it.el || null, name: pickName(it) }); st.at.push(i / left.length); }
    };
    left.forEach(put);
    all.filter(a => progressOf(a, it.el).status === 'C' && (it.el || !state.net.byAct.has(a.id))).forEach(a => put(a, -1));
  }
  const mean = st => st.at.reduce((t, x) => t + x, 0) / st.at.length;
  return [...steps.values()].filter(st => st.targets.length).sort((x, y) => mean(x) - mean(y));
}
// The completed side of the same screen: step -> the structures where it is done. Group items with nothing left (M.finished) count too.
function doneSteps(items) {
  const steps = new Map(), seen = new Set();
  for (const it of items) for (const a of byStart(pickActs(it).filter(a => it.el || !state.net.byAct.has(a.id)), it.el)) {
    const c = progressOf(a, it.el), k = `${a.id}|${it.el?.k || ''}`;
    if (c.status !== 'C' || seen.has(k)) continue;
    seen.add(k);
    const { key, label } = stepOf(a.n);
    if (!steps.has(key)) steps.set(key, { label, at: c.start || '9999', rows: [] });
    const st = steps.get(key);
    st.rows.push({ a, c, name: pickName(it) });
    if (c.start && c.start < st.at) st.at = c.start;
  }
  return [...steps.values()].sort((x, y) => x.at.localeCompare(y.at));
}
function openMulti(M = state.multi) { // the structures selected on the map, or the items of one group (M.group)
  const items = [...M.items.values()], steps = multiSteps(items), byKey = new Map(steps.map(s => [s.key, s]));
  const common = steps.filter(s => s.its.size === items.length), some = steps.filter(s => s.its.size < items.length);
  const finished = doneSteps([...items, ...(M.finished || [])]);
  const saved = new Set(), save = newSave();
  let posP = null, saving = false;
  // What the step's shared % and dates do to one structure. A recorded start stays; one already at or above the % is left out unless ticked.
  const plan = (st, t) => {
    const r = M.rows.get(st.key) || {}, c = progressOf(t.a, t.el), set = r.pct != null && r.pct !== '';
    const v = bulkValues(t.a, { pct: set ? r.pct : undefined, start: c.start ? undefined : r.start, finish: r.finish }, M.day, t.el);
    const on = set && v.changed && !saved.has(t.k) && (r.pick?.[t.k] ?? Number(r.pct) >= Number(c.pct));
    return { ...v, t, set, on };
  };
  const picks = () => steps.flatMap(st => st.targets.map(t => ({ st, ...plan(st, t) })).filter(p => p.on));
  const card = st => `<div class="card" data-step="${esc(st.key)}">
      <button type="button" class="btop" data-more><span class="name">${esc(st.label)}</span><span class="hint">${st.its.size === items.length ? `All ${items.length} structures` : `${st.its.size} of ${items.length} structures`}${st.targets.length > st.its.size ? ` · ${st.targets.length} activities left` : ''}${st.done ? ` · ${st.done} already done` : ''}</span></button><div class="bnow"></div>
      <div class="bpct">${[25, 50, 75, 100].map(p => `<button type="button" data-p="${p}">${p === 100 ? 'Done' : p + '%'}</button>`).join('')}<button type="button" data-p="">Other</button></div>
      <div class="bopen" hidden><div class="bvals"><div class="bmore"><label>%<input type="number" data-f="pct" min="0" max="100" step="0.5" inputmode="decimal"></label>
          <label data-w="start">Start<input type="date" data-f="start" max="${todayISO()}"></label><label data-w="finish">Finish<input type="date" data-f="finish" max="${todayISO()}"></label></div>
        <input type="text" data-f="note" placeholder="Note for all (optional)" aria-label="Note" maxlength="500" style="margin-top:8px"></div>
        <div class="mts">${st.targets.map((t, i) => `<label class="mt" data-t="${i}"><input type="checkbox"><span><b>${esc(t.name)}</b><span class="hint">${esc(t.a.id)}${st.targets.filter(x => x.name === t.name).length > 1 ? ' · ' + esc(t.a.n) : ''}</span><span class="mv"></span></span></label>`).join('')}</div>
        <button type="button" class="linkbtn" data-undo>Undo this step</button></div>
      <div class="err" hidden></div></div>`;
  const sheet = $('#sheet');
  sheet.innerHTML = `<div class="head"><div style="flex:1"><h2>${M.group ? esc(M.group.name) : `Update ${items.length} structure${items.length === 1 ? '' : 's'}`}</h2><div class="hint">${esc(items.slice(0, 6).map(pickName).join(', '))}${items.length > 6 ? ` and ${items.length - 6} more` : ''}</div></div>
      <button class="close" type="button" aria-label="Close">×</button>${updFilterHtml([['rem', 'Remaining', steps.length], ['done', 'Completed', finished.length]], 'rem')}</div>
    <div class="body bulk-up multi-up">
      <div class="mside" id="mDone" hidden>${finished.length ? `<div class="hint">To correct one of these, tap that structure on the map and open its own update screen.</div><div class="list">${finished.map(st => { const n = new Set(st.rows.map(x => x.name)).size;
        return `<details class="card mdone"><summary><span class="name">${esc(st.label)}</span><span class="tag C">${n} completed</span></summary>${st.rows.map(({ a, c, name }) => `<div class="mdr"><b>${esc(name)}</b><span class="hint">${esc(a.id)} · ${fmtDate(c.start)} → ${fmtDate(c.finish)}</span></div>`).join('')}</details>`; }).join('')}</div>` : '<div class="empty">Nothing is completed here yet.</div>'}</div>
      <div class="mside" id="mRem">
      <label class="bday"><span><b>Work done on</b><span class="hint">Fills the start and finish dates for all</span></span><input type="date" id="bDay" value="${esc(M.day)}" max="${todayISO()}"></label>
      ${common.length ? `${some.length ? '<h3>Steps in all of them</h3>' : ''}<div class="list">${common.map(card).join('')}</div>` : ''}
      ${some.length ? `<h3>${common.length ? 'Steps in some of them only' : 'No step is common to all of them'}</h3><div class="list">${some.map(card).join('')}</div>` : ''}
      </div>
      <div class="savebar"><div class="err" id="bErr"></div><button class="btn primary block" id="bSave" type="button"></button></div>
    </div>`;
  const setShow = bindUpdFilter(sheet, k => { $('#mDone', sheet).hidden = k !== 'done'; $('#mRem', sheet).hidden = k === 'done'; });
  const rowEl = key => sheet.querySelector(`[data-step="${CSS.escape(key)}"]`);
  const drawRow = st => {
    const row = rowEl(st.key), r = M.rows.get(st.key) || {}, q = sel => row.querySelector(sel);
    const ps = st.targets.map(t => plan(st, t)), on = ps.filter(p => p.on), now = ps.map(p => Math.round(p.c.pct));
    const lo = Math.min(...now), hi = Math.max(...now), set = ps[0].set, open = !!r.open || r.pct != null;
    q('.btop').setAttribute('aria-expanded', String(open));
    q('.bnow').classList.toggle('ch', on.length > 0);
    q('.bnow').textContent = set ? `${on.length} of ${ps.length} → ${Number(r.pct)}%` : `${lo === hi ? lo : `${lo}–${hi}`}% now`;
    row.querySelectorAll('[data-p]').forEach(b => { const std = [25, 50, 75, 100].includes(Number(r.pct)) && r.pct !== '';
      const hit = r.pct != null && (b.dataset.p === '' ? !std : r.pct !== '' && Number(b.dataset.p) === Number(r.pct));
      b.classList.toggle('on', hit); b.setAttribute('aria-pressed', String(hit)); });
    q('.bopen').hidden = !open; q('.bvals').hidden = r.pct == null; q('[data-undo]').hidden = r.pct == null;
    const fill = (f, x) => { const inp = q(`[data-f="${f}"]`); if (inp.value !== String(x)) inp.value = x; };
    fill('pct', r.pct ?? ''); fill('start', r.start !== undefined ? r.start || '' : M.day); fill('finish', r.finish !== undefined ? r.finish || '' : M.day); fill('note', r.note || '');
    q('[data-w="start"]').hidden = !(set && r.pct > 0 && ps.some(p => !p.c.start)); q('[data-w="finish"]').hidden = !(set && r.pct >= 100);
    row.querySelectorAll('[data-t]').forEach((l, i) => {
      const p = ps[i], box = l.querySelector('input'), mv = l.querySelector('.mv');
      box.checked = p.on; box.disabled = !p.set || !p.changed; box.style.visibility = p.set ? '' : 'hidden';
      l.classList.toggle('off', p.set && !p.on);
      const at = `${Math.round(p.c.pct)}%`;
      mv.textContent = !p.set ? `${at} now${p.c.start ? `, started ${fmtDate(p.c.start)}` : ''}` : !p.changed ? `Already ${at}` : !p.on ? `Stays at ${at}`
        : p.problem || `${at} → ${Number(p.pct)}%${p.start ? ` · start ${fmtDate(p.start)}` : ''}${p.finish ? ` · finish ${fmtDate(p.finish)}` : ''}`;
      mv.classList.toggle('bad', p.on && !!p.problem);
    });
    const bad = on.filter(p => p.problem).length;
    q('.err').textContent = bad ? `${bad} structure${bad === 1 ? ' needs' : 's need'} a different date. Change it, or untick the one marked in red.` : ''; q('.err').hidden = !bad;
  };
  const drawSave = () => {
    const n = picks().length, b = $('#bSave', sheet);
    b.textContent = n ? `Save ${n} update${n === 1 ? '' : 's'}` : 'Nothing changed yet';
    b.disabled = !n || saving; $('#bErr', sheet).textContent = '';
  };
  const edit = (st, f) => { M.rows.set(st.key, { ...M.rows.get(st.key), ...f }); posP = posP || getPosition(); drawRow(st); drawSave(); };
  const target = e => byKey.get(e.target.closest('[data-step]')?.dataset.step);
  const body = $('.body', sheet);
  body.onclick = e => {
    const st = target(e); if (!st || saving) return;
    const p = e.target.closest('[data-p]');
    if (p) { edit(st, { pct: p.dataset.p === '' ? '' : Number(p.dataset.p) }); if (p.dataset.p === '') rowEl(st.key).querySelector('[data-f="pct"]').focus(); return; }
    if (e.target.closest('[data-undo]')) { M.rows.delete(st.key); drawRow(st); return drawSave(); }
    if (e.target.closest('[data-more]') && M.rows.get(st.key)?.pct == null) { M.rows.set(st.key, { open: !M.rows.get(st.key)?.open }); drawRow(st); }
  };
  body.onchange = e => {
    const st = target(e); if (!st || saving) return;
    const l = e.target.closest('[data-t]');
    if (l) return edit(st, { pick: { ...M.rows.get(st.key)?.pick, [st.targets[Number(l.dataset.t)].k]: e.target.checked } });
    const f = e.target.dataset.f, x = e.target.value;
    if (f === 'start' || f === 'finish') edit(st, { [f]: x || null });
  };
  body.oninput = e => {
    const st = target(e), f = e.target.dataset.f; if (!st || saving || (f !== 'pct' && f !== 'note')) return;
    edit(st, { [f]: f === 'note' ? e.target.value : e.target.value === '' ? '' : Number(e.target.value) });
  };
  $('#bDay', sheet).onchange = e => { M.day = e.target.value && e.target.value <= todayISO() ? e.target.value : todayISO(); e.target.value = M.day; steps.forEach(drawRow); drawSave(); };
  $('.close', sheet).onclick = () => {
    const n = picks().length;
    if (n) toast(`${n} change${n === 1 ? ' is' : 's are'} not saved yet. Tap Update again to save.`);
    sheet.close();
  };
  $('#bSave', sheet).onclick = async () => {
    const list = picks(), bad = list.find(p => p.problem);
    if (bad) { $('#bErr', sheet).textContent = 'Check the step marked in red.'; setShow('rem'); rowEl(bad.st.key).scrollIntoView({ block: 'center' }); return; }
    if (!list.length || saving) return;
    saving = true; $('#bSave', sheet).disabled = true; $('#bSave', sheet).textContent = 'Saving…';
    try {
      save.at = new Date().toISOString();
      for (const p of list) {
        await putBulkEntry(save, p.t.a, p.t.el, p, { note: M.rows.get(p.st.key).note });
        saved.add(p.t.k); // a retry after a failure must not save it twice
      }
      if (M.group) state.groups.delete(M.group.id); else state.multi = null; sheet.close();
      await afterSave(save, list.length, { posP });
    } catch (err) {
      saving = false; await loadLocal(); steps.forEach(drawRow); drawSave();
      $('#bErr', sheet).textContent = 'Could not save everything: ' + (err?.message || 'storage error') + '. Tap Save to try again.';
    }
  };
  steps.forEach(drawRow); drawSave();
  showSheet();
  sheet.scrollTop = 0;
}


// ---------- Building-level voice ----------
// Say the progress for the whole building (Arabic or English). The AI service (Gemini, through the
// voice-progress server function) maps it to the building's activities; if it is not available or the
// day's free limit is used, keyword rules do it. The user sees every change and confirms before saving.
const voiceLang = () => { try { return localStorage.getItem('voiceLang') || 'en-US'; } catch { return 'en-US'; } };
async function buildingVoice(b, acts, btn) {
  const own = acts.filter(a => !state.net?.byAct.has(a.id)); // network activities are recorded per element
  if (!own.length) return toast('This building only has network activities. Open each manhole, duct bank or pipe to record them.');
  btn.disabled = true; const label = btn.textContent; btn.textContent = voiceLang() === 'ar-SA' ? '🎤 تكلم الآن…' : '🎤 Listening…'; btn.classList.add('on');
  let heard;
  try { heard = await listen({ lang: voiceLang(), long: true }); } catch (e) { toast(e.message); }
  btn.disabled = false; btn.textContent = label; btn.classList.remove('on');
  if (!heard) return;
  const text = heard[0], today = todayISO();
  btn.textContent = 'Working out the changes…'; btn.disabled = true;
  let res = null, how = 'ai', why = '';
  if (isConfigured && state.user && navigator.onLine) {
    try {
      const { data, error } = await supa.functions.invoke('voice-progress', { body: { text, lang: voiceLang(), today, building: b.name,
        activities: own.map(a => { const c = current(a); return { id: a.id, name: a.n, trade: a.t, wbs: a.w, pct: Math.round(c.pct), start: c.start, finish: c.finish }; }) } });
      if (error) { const st = error.context?.status; why = st === 429 ? 'the AI free limit for today is used up' : st === 503 ? 'the AI key is not set up yet' : 'the AI service did not answer'; }
      else res = data;
    } catch { why = 'the AI service did not answer'; }
  } else why = !isConfigured ? 'demo mode' : !state.user ? 'not signed in' : 'no signal';
  if (!res) { how = 'rules'; res = parseBuilding(text, own, today); }
  btn.textContent = label; btn.disabled = false;
  showVoicePlan(b, own, text, res, how, why);
}
function planRow(u) {
  const a = state.byId.get(u.id); if (!a) return null;
  const c = current(a), today = todayISO();
  if (c.pct >= 100 && (u.finish || (u.pct ?? 100) >= 100)) return null; // already complete: keep its dates
  let pct = u.finish ? 100 : u.pct ?? c.pct;
  pct = Math.max(0, Math.min(100, Number(pct)));
  const start = u.start || c.start || (pct > 0 ? today : null);
  const finish = pct >= 100 ? (u.finish || c.finish || today) : null;
  const same = pct === Number(c.pct) && (start || null) === (c.start || null) && (finish || null) === (c.finish || null);
  return same ? null : { a, c, pct, start: start && finish && start > finish ? finish : start, finish, why: u.why || '' };
}
function showVoicePlan(b, own, text, res, how, why) {
  const plan = (res.updates || []).map(planRow).filter(Boolean);
  const sheet = $('#sheet');
  const arrow = (x, y) => x === y ? esc(y) : `<s>${esc(x)}</s> → <b>${esc(y)}</b>`;
  sheet.innerHTML = `<div class="head"><div style="flex:1"><h2>Check before saving</h2><div class="hint">${esc(b.name)}</div></div><button class="close" type="button" aria-label="Close">×</button></div>
    <div class="body">
      <div class="heard" dir="auto">“${esc(text)}”</div>
      <div class="hint">${how === 'ai' ? 'Understood by AI. ' : `Understood with keyword rules${why ? ' (' + esc(why) + ')' : ''}. `}${plan.length ? `${plan.length} activit${plan.length === 1 ? 'y' : 'ies'} will change. Untick any that are wrong.` : ''}</div>
      <div class="list">${plan.map((r, i) => `<label class="card plan"><input type="checkbox" data-pi="${i}" checked>
        <div><div class="id">${esc(r.a.id)}</div><div class="name">${esc(r.a.n)}</div>
        <div class="meta"><span>% ${arrow(Math.round(r.c.pct) + '%', Math.round(r.pct) + '%')}</span><span>Start ${arrow(fmtDate(r.c.start), fmtDate(r.start))}</span><span>Finish ${arrow(fmtDate(r.c.finish), fmtDate(r.finish))}</span></div>
        ${r.why ? `<div class="hint" dir="auto">${esc(r.why)}</div>` : ''}</div></label>`).join('') || '<div class="empty">Nothing to change was found in what you said. Try naming the work and its progress, e.g. “excavation finished, backfilling 40 percent”.</div>'}</div>
      ${res.unclear?.length ? `<div class="hint"><b>Not understood:</b> ${res.unclear.map(x => `<span dir="auto">“${esc(x)}”</span>`).join(', ')}</div>` : ''}
      <div class="savebar"><button class="btn primary block" id="vApply" type="button" ${plan.length ? '' : 'disabled'}>Save ${plan.length} update${plan.length === 1 ? '' : 's'}</button>
        <div class="row2"><button class="btn" id="vAgain" type="button">Speak again</button><button class="btn" id="vBack" type="button">Back to building</button></div></div>
    </div>`;
  const count = () => { const n = sheet.querySelectorAll('[data-pi]:checked').length; $('#vApply', sheet).textContent = `Save ${n} update${n === 1 ? '' : 's'}`; $('#vApply', sheet).disabled = !n; };
  sheet.querySelectorAll('[data-pi]').forEach(c => c.onchange = count);
  $('.close', sheet).onclick = () => sheet.close();
  $('#vBack', sheet).onclick = () => openBuilding(b);
  $('#vAgain', sheet).onclick = e => buildingVoice(b, own, e.currentTarget);
  $('#vApply', sheet).onclick = async () => {
    const pick = [...sheet.querySelectorAll('[data-pi]:checked')].map(c => plan[Number(c.dataset.pi)]);
    $('#vApply', sheet).disabled = true; $('#vApply', sheet).textContent = 'Saving…';
    const save = newSave();
    for (const r of pick) await putEntry(save, { activity_id: r.a.id, actual_start: r.start, actual_finish: r.finish, pct_complete: r.pct, note: `Voice (building): ${text}`.slice(0, 500) });
    sheet.close();
    await afterSave(save, pick.length);
  };
  showSheet();
}
const keepMapView = () => { if (state.mapView) state.mapView0 = state.mapView.view(); };

// Satellite background: on or off is remembered on this phone. It needs signal and a calibrated map.
const satOn = () => { if (state.satOn == null) { try { state.satOn = localStorage.getItem(lsKey('satellite')) === '1'; } catch { state.satOn = false; } } return state.satOn; };
async function applySatellite(tapped) {
  const view = state.mapView, cal = satOn() ? await getCalibration() : null;
  if (view !== state.mapView || !$('#satBtn')) return; // the map was redrawn meanwhile
  if (satOn() && !cal) {
    state.satOn = false; try { localStorage.removeItem(lsKey('satellite')); } catch { /* private mode */ }
    if (tapped) toast('Satellite needs a calibrated map. Go to Settings > Calibrate map.');
  }
  let told = false;
  view.satellite(cal, () => { if (told) return; told = true; toast(navigator.onLine ? 'The satellite picture could not be loaded.' : 'No signal. The satellite picture needs internet.'); });
  $('#satBtn').classList.toggle('on', !!cal); $('#satBtn').setAttribute('aria-pressed', String(!!cal));
  $('#mapCredit').hidden = !cal;
}

// My location: always on the map while it is open. The phone's GPS stops when another tab or app is opened.
const tracker = createTracker(() => drawMe());
const FAR = 3000; // metres outside the map from which the position is told in words only
async function trackMe() {
  if (state.tab !== 'map' || document.visibilityState !== 'visible') return tracker.stop();
  state.cal = await getCalibration();
  if (state.tab !== 'map' || document.visibilityState !== 'visible') return;
  if (state.cal) tracker.start(); // without a calibration there is no place on the drawing, so location is not asked for
  drawMe();
}
function drawMe() {
  const note = $('#meNote'), { pos, state: st } = tracker;
  if (!state.mapView || !note) return;
  let say = '', tap = null;
  if (!state.cal) { say = state.calib || state.calNoteSeen ? '' : 'Your location: map not calibrated'; tap = () => { state.calNoteSeen = true; drawMe(); toast('A reviewer calibrates the map once on site: Settings > Calibrate map.'); }; state.mapView.showMe(null); }
  else {
    const xy = pos && gpsToGrid(state.cal, pos.lat, pos.lng), b = state.layout.bounds;
    const out = xy ? Math.hypot(Math.max(b[0] - xy[0], 0, xy[0] - b[2]), Math.max(b[1] - xy[1], 0, xy[1] - b[3])) : 0;
    if (xy && out < FAR) state.mapView.showMe(...xy, pos.acc, st !== 'ok'); else state.mapView.showMe(null);
    if (st === 'off') { say = 'Location is off. Tap to turn on'; tap = () => { toast('If nothing happens, allow location for this app in the phone settings.'); trackMe(); }; }
    else if (st === 'wait') say = 'Finding your location…';
    else if (st === 'lost') say = `No GPS signal. Last seen ${new Date(pos.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
    else if (out >= FAR) say = `You are ${Math.round(out / 1000).toLocaleString('en-GB')} km from the site`;
    else if (pos.acc > 100) say = `Weak GPS, about ±${Math.round(pos.acc)} m`;
  }
  note.hidden = !say; note.textContent = say; note.onclick = tap; note.disabled = !tap;
}

async function nearMe() {
  const cal = await getCalibration();
  if (!cal) { toast('The map is not calibrated yet. Go to Settings > Calibrate map.'); return; }
  const btn = $('#nearMe'); btn.disabled = true; btn.textContent = 'Finding you…';
  try {
    // the position followed on the map answers at once when it is recent and precise
    const { pos: live, state: st } = tracker, now = st === 'ok' && live;
    const pos = now && Date.now() - now.at < 5000 && now.acc <= 20 ? now
      : await averagePosition(4).catch(err => { if (now) return now; throw err; });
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
        const pb = asPart(b, s), p = buildingProgress(pb);
        return `<button class="card" type="button" data-bid="${esc(b.id)}" data-si="${b.shapes.indexOf(s)}"><div class="name">${esc(pb.name)}${s.label ? ' · ' + esc(s.label) : ''}</div>
          <div class="meta"><span>${esc(b.area)}</span><span>${dist(d)}</span><span>${pb.ids.length} activities</span><span>${p == null ? '' : Math.round(p) + '% average'}</span></div></button>`;
      }).join('')}${nearNet.map(({ e, d }) => {
        const p = netElProgress(e);
        return `<button class="card" type="button" data-netid="${esc(e.k)}"><div class="name">${esc(e.n)}</div>
          <div class="meta"><span>${esc(e.t)}</span><span>${Math.round(d)} m away</span><span>${p == null ? '' : Math.round(p) + '%'}</span></div></button>`;
      }).join('')}${near.length + nearNet.length ? '' : '<div class="empty">Nothing mapped within reach. You may be on a road or outside the mapped area.</div>'}</div></div>`;
    $('.close', sheet).onclick = () => sheet.close();
    sheet.querySelectorAll('[data-netid]').forEach(b => b.onclick = () => { sheet.close(); openNetElement(state.net.byKey.get(b.dataset.netid)); });
    sheet.querySelectorAll('[data-bid]').forEach(b => b.onclick = () => { const bd = state.layout.buildings.find(z => z.id === b.dataset.bid), s = bd.shapes[Number(b.dataset.si)];
      sheet.close(); state.mapView?.highlight(bd.id, s.ids ? bd.shapes.indexOf(s) : null); openBuilding(asPart(bd, s), s); });
    showSheet();
  } catch (err) { toast(err.message); }
  finally { if ($('#nearMe')) { btn.disabled = false; btn.textContent = '📍 Near me'; } }
}

// Calibration: 2 or more points, each tapped on the map and measured by GPS on site
// (readings averaged for 30 s). More points give a best fit and show which point is off.
const calSeconds = () => window.__calSecs || 30; // tests shorten it
function startCalibration() {
  state.calib = { points: [], tap: null, redo: null };
  state.calib.onTap = (x, y) => { const c = state.calib; if (c.busy || (c.result && c.redo == null && !c.adding)) return true; c.tap = [x, y]; drawCalibPins(); drawCalibBanner(); return true; };
  state.tab = 'map'; render();
}
function drawCalibPins() {
  const c = state.calib;
  const list = c.points.map((p, i) => ({ x: p.grid[0], y: p.grid[1], label: i + 1 }));
  if (c.tap) list.push({ x: c.tap[0], y: c.tap[1], label: c.redo != null ? c.redo + 1 : c.points.length + 1 });
  state.mapView?.pins(list);
}
function calibCheck(r) {
  const scaleOk = r.scale > 0.95 && r.scale < 1.05;
  const tol = p => Math.max(3, (p.acc || 5) * 1.2); // allowed miss on the drawing, from the point's GPS accuracy
  // flag only the point that misses most: an error at one point spreads a little onto the others
  const worst = r.residuals.reduce((w, d, i) => d / tol(state.calib.points[i]) > r.residuals[w] / tol(state.calib.points[w]) ? i : w, 0);
  const bad = r.residuals.map((d, i) => i === worst && d > tol(state.calib.points[i]));
  return { scaleOk, bad, ok: scaleOk && !bad.some(Boolean) };
}
function drawCalibBanner() {
  const c = state.calib, b = $('#mapBanner');
  if (!b) return;
  b.hidden = false;
  const measuring = c.redo != null || c.adding || c.points.length < 2;
  if (c.result && !measuring) {
    const r = c.result, chk = calibCheck(r);
    b.innerHTML = `<div><b>Check the calibration (${r.n} points).</b> Farthest points ${r.gridDist.toFixed(0)} m apart on the drawing, ${r.gpsDist.toFixed(0)} m by GPS. Grid rotated ${r.rotation.toFixed(1)}° from north.</div>
      <table class="caltab"><tr><th>Point</th><th>GPS ±</th><th>Fit error</th><th></th></tr>${c.points.map((p, i) => `<tr class="${chk.bad[i] ? 'bad' : ''}"><td>${i + 1}</td><td>${Math.round(p.acc)} m</td>
        <td>${r.n > 2 ? r.residuals[i].toFixed(1) + ' m' : '–'}</td><td><button class="btn" type="button" data-redo="${i}">Redo</button></td></tr>`).join('')}</table>
      ${chk.bad.some(Boolean) ? `<div class="err">Point ${chk.bad.indexOf(true) + 1} does not agree with the others. Redo it${r.n === 3 ? ', or add a fourth point to confirm which one is off' : ''}.</div>`
        : !chk.scaleOk ? '<div class="err">Drawing and GPS distances differ by more than 5%. A point was probably tapped in the wrong place: redo it.</div>'
        : `<div class="hint">${r.n > 2 ? `The points agree (average error ${r.rms.toFixed(1)} m).` : 'The distances agree. A third point far from the first two checks the fit and improves it.'}</div>`}
      <div class="row"><button class="btn primary" id="cSave" type="button" ${chk.ok ? '' : 'disabled'}>Save for everyone</button><button class="btn" id="cAdd" type="button">Add a point</button><button class="btn" id="cCancel" type="button">Cancel</button></div>`;
    $('#cSave').onclick = saveCalibration;
    $('#cAdd').onclick = () => { c.adding = true; c.tap = null; drawCalibPins(); drawCalibBanner(); };
    b.querySelectorAll('[data-redo]').forEach(x => x.onclick = () => { c.redo = Number(x.dataset.redo); c.tap = null; drawCalibPins(); drawCalibBanner(); });
  } else {
    const k = c.redo != null ? c.redo + 1 : c.points.length + 1;
    const hint = c.redo != null ? `Go back to point ${k} (or choose a new spot), tap it on the map and measure again.`
      : k === 1 ? 'Stand on a spot you can find exactly on the drawing, such as a foundation corner.'
      : k === 2 ? 'Walk to a second spot far from the first, ideally 100 m or more away.'
      : 'Pick a spot away from the line between the other points, so it checks the fit.';
    b.innerHTML = `<div><b>Calibrate map, point ${k}${c.points.length < 2 ? ' of at least 2' : ''}.</b> ${hint} Zoom in and tap that spot on the map, then measure. Hold the phone still for ${calSeconds()} seconds.</div>
      <div class="row"><button class="btn primary" id="cMeasure" type="button" ${c.tap && !c.busy ? '' : 'disabled'}>${c.busy || 'Measure GPS here'}</button>
        ${c.result ? '<button class="btn" id="cBack" type="button">Back</button>' : ''}<button class="btn" id="cCancel" type="button">Cancel</button></div>`;
    $('#cMeasure').onclick = measurePoint;
    $('#cBack')?.addEventListener('click', () => { c.redo = null; c.adding = false; c.tap = null; drawCalibPins(); drawCalibBanner(); });
  }
  $('#cCancel').onclick = () => { state.calib = null; state.mapView?.pins([]); render(); };
}

async function measurePoint() {
  const c = state.calib;
  c.busy = 'Hold still…'; drawCalibBanner();
  tracker.stop(); // the measurement reads the GPS on its own
  try {
    const t0 = Date.now();
    const secs = calSeconds();
    const pos = await averagePosition(secs, (n, acc) => { c.busy = `Measuring… ${Math.max(0, secs - Math.round((Date.now() - t0) / 1000))} s · ±${Math.round(acc)} m`; drawCalibBanner(); });
    const pt = { grid: c.tap, gps: [pos.lat, pos.lng], acc: pos.acc };
    if (c.redo != null) c.points[c.redo] = pt; else c.points.push(pt);
    c.tap = null; c.busy = null; c.redo = null; c.adding = false;
    c.result = c.points.length >= 2 ? solveCalibration(c.points) : null;
  } catch (err) { c.busy = null; c.result = c.points.length >= 2 ? c.result : null; toast(err.message); }
  trackMe();
  drawCalibPins(); drawCalibBanner();
}

async function saveCalibration() {
  const c = state.calib;
  const cal = { ...c.result, points: c.points, savedAt: new Date().toISOString() };
  await setCalibration(cal);
  if (isConfigured && navigator.onLine) {
    const { error } = await supa.from('map_calibration').insert({ points: c.points, project: PID });
    if (error) toast('Saved on this phone only. Only reviewers can save it for everyone: ' + error.message);
    else toast('Calibration saved for everyone');
  } else toast('Calibration saved on this phone');
  state.calib = null; render();
}

// ---------- Boot ----------
function openProjectPicker() {
  const sheet = $('#sheet');
  sheet.innerHTML = `<div class="head"><div style="flex:1"><h2>Choose project</h2></div><button class="close" type="button" aria-label="Close">×</button></div>
    <div class="body"><div class="list">${visibleProjects().map(([k, p]) => `<button class="card" type="button" data-proj="${k}"><div class="name">${esc(p.full)}</div>${k === PID ? '<div class="meta"><span class="tag C">Open now</span></div>' : ''}</button>`).join('')}</div>
    <div class="hint" style="margin-top:8px">Each project keeps its own activities, updates, photos and concerns.</div></div>`;
  sheet.querySelector('.close').onclick = () => sheet.close();
  sheet.querySelectorAll('[data-proj]').forEach(b => b.onclick = () => { sheet.close(); switchProject(b.dataset.proj); });
  showSheet();
}

async function boot() {
  $('#projName').textContent = PROJECT.name;
  $('#projBtn').onclick = openProjectPicker;
  document.title = `Site Progress · ${PROJECT.name}`;
  document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => { state.tab = b.dataset.tab; render(); window.scrollTo(0, 0); });
  document.addEventListener('click', async e => {
    const el = e.target.closest('[data-open]');
    if (el && !e.target.closest('[data-del]')) { state._entries = await store.all('entries'); openActivity(el.dataset.open); }
  });
  $('#syncBtn').onclick = () => runSync();
  $('#sheet').addEventListener('click', e => { if (e.target === e.currentTarget) e.currentTarget.close(); }); // tap outside the panel
  $('#sheet').addEventListener('close', e => { if (state.tab === 'map' && !e.currentTarget.open) state.mapView?.highlight(null); });
  if (!isConfigured) { const b = $('#banner'); b.hidden = false; b.textContent = 'Demo mode: not connected to the server yet. Updates are kept on this phone.'; }

  $('#view').innerHTML = '<div class="empty">Loading activities…</div>';
  const res = await fetch(dataUrl('activities.json'));
  const data = await res.json();
  state.activities = data.activities; state.dataDate = data.dataDate; state.wbsPath = data.wbsPath || {};
  fetch(dataUrl('irs.json')).then(r => r.ok ? r.json() : null).then(d => { if (d?.items) { state.irs = makeIrs(d); if (state.tab === 'activities' || state.tab === 'map' && !state.multi) { keepMapView(); render(); } } }).catch(() => {}); // Mourjan only
  fetch(dataUrl('shopdrawings.json')).then(r => r.ok ? r.json() : null).then(d => { state.sd = d; }).catch(() => {});
  state.byId = new Map(state.activities.map(a => [a.id, a]));
  const net = await (await fetch(dataUrl('network.json'))).json();
  const byAct = new Map();
  for (const el of net.elements) for (const x of el.a) { if (!byAct.has(x[0])) byAct.set(x[0], []); byAct.get(x[0]).push(el); }
  state.net = { ...net, byAct, byKey: new Map(net.elements.map(e => [e.k, e])) };
  await loadLocal();
  dropExpiredNotes().catch(() => {});
  loadDashData().then(() => { if (state.tab === 'activities') render(); }).catch(() => {});

  if (isConfigured) {
    const { data: { session } } = await supa.auth.getSession();
    state.user = session?.user || null;
    supa.auth.onAuthStateChange((_ev, s) => { state.user = s?.user || null; });
    if (state.user) loadMyProjects(supa, state.user.id);
  }
  render();
  refreshSyncButton();
  store.get('meta', 'people').then(p => { state._people = p || {}; }).catch(() => {});
  setTimeout(() => concernReminder().catch(() => {}), 1500);
  maybeAutoSync();
  document.addEventListener('visibilitychange', () => { trackMe(); if (document.visibilityState === 'visible') maybeAutoSync(); });
  window.addEventListener('online', maybeAutoSync);
  setInterval(maybeAutoSync, 60 * 1000); // an upload that failed is tried again within a minute

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
}

boot().catch(err => { $('#view').innerHTML = `<div class="empty">Could not start: ${esc(err.message)}</div>`; });
