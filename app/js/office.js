import { PID, PROJECT, PROJECTS, dataUrl, switchProject, visibleProjects, loadMyProjects, forgetMyProjects } from './project.js';
import { makeExporter } from './p6export.js';
import { trackingHtml, bindTracking } from './trackexport.js';
import { renderDash } from './dashboard.js';
import { asOf, loadDataDate, openDataDate } from './datadate.js';
import { VOICE_BUCKET, concernFileName, fmtLen, NOTE_DAYS, voiceItems, renderVoiceList } from './voicenote.js';
import { weekOf, structuresOf, roundState, latestVisits } from './round.js';
import { loadPhotos, renderPhotoList } from './photolist.js';
// Office page: review site updates, see progress, export Excel for the P6 import.
const cfg = window.APP_CONFIG || {};
const configured = Boolean(cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY);
const supa = configured ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY) : null;
const BUCKET = 'progress-photos';

const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = d => d ? new Date(d + (d.length === 10 ? 'T00:00:00' : '')).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '';
const fmtTime = d => d ? new Date(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
const isoDay = d => new Date(new Date(d).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const toast = m => { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 3000); };

const S = {
  tab: 'dashboard', user: null, role: null,
  acts: new Map(), actList: [], dataDate: '', project: '',
  entries: [], names: new Map(),
  f: { status: 'pending', area: '', building: '', trade: '', person: '', from: '', to: '', q: '' },
  sel: new Set(),
};

async function loadActivities() {
  const d = await (await fetch(dataUrl('activities.json'))).json();
  S.actList = d.activities; S.dataDate = d.dataDate; S.project = d.project || '';
  S.acts = new Map(d.activities.map(a => [a.id, a]));
  const net = await (await fetch(dataUrl('network.json'))).json();
  const byAct = new Map();
  for (const el of net.elements) for (const x of el.a) { if (!byAct.has(x[0])) byAct.set(x[0], []); byAct.get(x[0]).push(el); }
  S.net = { ...net, byAct, byKey: new Map(net.elements.map(e => [e.k, e])) };
}
const elName = e => e.element_id ? (S.net.byKey.get(e.element_id)?.n || e.element_id) : '';

async function loadEntries() {
  const all = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supa.from('progress_entries').select('*').eq('project', PID).order('recorded_at', { ascending: false }).range(from, from + 999);
    if (error) throw error;
    all.push(...data);
    if (data.length < 1000) break;
  }
  S.entries = all;
  const { data: profs } = await supa.from('profiles').select('id, full_name, role');
  S.names = new Map((profs || []).map(p => [p.id, p.full_name || p.id.slice(0, 8)]));
}

const act = e => S.acts.get(e.activity_id) || { n: '(not in activity list)', a: '', b: '', t: '' };

function filteredEntries() {
  const f = S.f, words = f.q.toLowerCase().split(/\s+/).filter(Boolean);
  return S.entries.filter(e => {
    const a = act(e);
    if (f.status && e.review_status !== f.status) return false;
    if (f.area && a.a !== f.area) return false;
    if (f.building && a.b !== f.building) return false;
    if (f.trade && a.t !== f.trade) return false;
    if (f.person && e.user_id !== f.person) return false;
    const day = isoDay(e.recorded_at);
    if (f.from && day < f.from) return false;
    if (f.to && day > f.to) return false;
    if (words.length && !words.every(w => (e.activity_id + ' ' + a.n + ' ' + (e.note || '')).toLowerCase().includes(w))) return false;
    return true;
  });
}

const uniq = (arr, k) => [...new Set(arr.map(x => x[k]).filter(Boolean))].sort();
const opts = (vals, sel, all) => `<option value="">${all}</option>` + vals.map(v => {
  const [val, label] = Array.isArray(v) ? v : [v, v];
  return `<option value="${esc(val)}" ${val === sel ? 'selected' : ''}>${esc(label)}</option>`;
}).join('');

function filtersHtml(withStatus = true) {
  const f = S.f;
  const inArea = f.area ? S.actList.filter(a => a.a === f.area) : S.actList;
  const inB = f.building ? inArea.filter(a => a.b === f.building) : inArea;
  const people = [...S.names.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  return `<div class="ofilters">
    <label>Area<select data-f="area">${opts(uniq(S.actList, 'a'), f.area, 'All areas')}</select></label>
    <label>Building<select data-f="building">${opts(uniq(inArea, 'b'), f.building, 'All buildings')}</select></label>
    <label>Trade<select data-f="trade">${opts(uniq(inB, 't'), f.trade, 'All trades')}</select></label>
    ${withStatus ? `<label>Recorded by<select data-f="person">${opts(people, f.person, 'Everyone')}</select></label>
    <label>From<input type="date" data-f="from" value="${esc(f.from)}"></label>
    <label>To<input type="date" data-f="to" value="${esc(f.to)}"></label>
    <label>Search<input type="search" data-f="q" value="${esc(f.q)}" placeholder="Activity ID, name, note"></label>` : ''}
  </div>`;
}

function bindFilters() {
  $('#view').querySelectorAll('[data-f]').forEach(el => {
    el.addEventListener(el.type === 'search' ? 'change' : 'input', () => {
      const k = el.dataset.f; S.f[k] = el.value;
      if (k === 'area') { S.f.building = ''; S.f.trade = ''; }
      if (k === 'building') S.f.trade = '';
      S.sel.clear(); render();
    });
  });
}

// ---------- Review ----------
// What each update changes: the % before it (the update before it that was not rejected, otherwise P6 or the
// tracking sheet), and flags for updates that need a second look.
function reviewInfo() {
  const info = new Map(), last = new Map();
  for (const e of [...S.entries].sort((x, y) => x.recorded_at.localeCompare(y.recorded_at))) {
    const k = e.activity_id + '|' + (e.element_id || ''), el = e.element_id ? S.net.byKey.get(e.element_id) : null;
    const base = last.get(k) || { pct: Number((e.element_id ? el?.a.find(x => x[0] === e.activity_id)?.[2] : S.acts.get(e.activity_id)?.p) ?? 0), src: e.element_id ? 'tracking sheet' : 'P6' };
    const known = last.has(k) || isoDay(e.recorded_at) > ((e.element_id ? S.net.dataDate : S.dataDate) || ''); // the P6 % is newer than this update: it does not say what was there before
    const now = Number(e.pct_complete), flags = [];
    if (known && now < base.pct - 0.05) flags.push('% went down');
    if (now >= 100 && !(known && base.pct >= 100) && !e.photo_paths?.length) flags.push('Done, no photo');
    info.set(e.id, { old: known ? base.pct : null, src: base.src, flags });
    if (e.review_status !== 'rejected') last.set(k, { pct: now, src: fmtTime(e.recorded_at) });
  }
  return info;
}
const p1 = v => Math.round(v * 10) / 10;
function renderReview() {
  const info = reviewInfo(), odd = e => info.get(e.id)?.flags.length > 0;
  const all = filteredEntries(), nOdd = all.filter(odd).length, list = S.f.odd ? all.filter(odd) : all;
  const shown = list.slice(0, 500);
  $('#view').innerHTML = `${filtersHtml()}
    <div class="segs">${[['pending', 'Waiting for review'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['', 'All']].map(([k, l]) => `<button type="button" data-seg="${k}" class="${S.f.status === k ? 'on' : ''}">${l}<b>${(k ? S.entries.filter(e => e.review_status === k) : S.entries).length.toLocaleString()}</b></button>`).join('')}</div>
    <div class="bulk">
      <span class="cnt"><b>${list.length.toLocaleString()}</b> update${list.length === 1 ? '' : 's'} shown${list.length > 500 ? ' (newest 500)' : ''}</span>
      <button class="btn ${S.f.odd ? 'oddon' : ''}" id="oddOnly" type="button" aria-pressed="${!!S.f.odd}" ${nOdd || S.f.odd ? '' : 'disabled'}>⚠ ${S.f.odd ? 'Show all' : 'Only flagged'} (${S.f.odd ? all.length : nOdd})</button>
      <button class="btn" id="selAll" type="button">Select all shown</button>
      <button class="btn primary" id="bulkOk" type="button" ${S.sel.size ? '' : 'disabled'}>Approve selected (${S.sel.size})</button>
      <button class="btn" id="bulkNo" type="button" ${S.sel.size ? '' : 'disabled'}>Reject selected</button>
      <button class="btn" id="reload" type="button">Refresh</button>
    </div>
    <div class="tablewrap"><table>
      <thead><tr><th></th><th>Recorded</th><th>Activity</th><th>Area / building</th><th>Actual start</th><th>Actual finish</th><th class="num">% complete</th><th>P6 now</th><th>Photos</th><th>Note</th><th>Status</th><th></th></tr></thead>
      <tbody>${shown.map(e => {
        const a = act(e), i = info.get(e.id);
        return `<tr class="${S.sel.has(e.id) ? 'sel' : ''}">
          <td><input type="checkbox" data-sel="${e.id}" ${S.sel.has(e.id) ? 'checked' : ''} aria-label="Select"></td>
          <td>${fmtTime(e.recorded_at)}<div class="sub">${esc(S.names.get(e.user_id) || '')}</div></td>
          <td><b>${esc(e.activity_id)}</b>${e.element_id ? `<div><b>Element: ${esc(elName(e))}</b></div>` : ''}<div class="sub">${esc(a.n)}</div></td>
          <td>${esc(a.a)}<div class="sub">${esc(a.b)} · ${esc(a.t)}</div></td>
          <td>${fmtDate(e.actual_start)}</td><td>${fmtDate(e.actual_finish)}</td>
          <td class="num"><span class="chg">${i.old == null ? '' : `<span title="Before: from ${esc(i.src)}">${p1(i.old)}%</span> → `}<b>${e.pct_complete}%</b></span>${i.flags.map(f => `<div><span class="tag over">⚠ ${f}</span></div>`).join('')}${e.remaining_days != null ? `<div class="sub">${e.remaining_days} d left</div>` : ''}</td>
          <td class="sub">${a.p ?? ''}%${a.as ? '<br>S ' + fmtDate(a.as) : ''}</td>
          <td>${e.photo_paths?.length ? `<button class="linkbtn" data-photos="${e.id}" type="button">${e.photo_paths.length} 📷</button>` : ''}
              ${e.lat ? `<div class="sub"><a href="https://maps.google.com/?q=${e.lat},${e.lng}" target="_blank" rel="noopener">GPS ±${Math.round(e.gps_accuracy_m || 0)} m</a></div>` : ''}</td>
          <td>${esc(e.note || '')}${e.review_note ? `<div class="sub">Review: ${esc(e.review_note)}</div>` : ''}</td>
          <td><span class="tag ${e.review_status}">${e.review_status}</span></td>
          <td><div class="actions">
            ${e.review_status !== 'approved' ? `<button class="ok" data-ok="${e.id}" type="button">Approve</button>` : ''}
            ${e.review_status !== 'rejected' ? `<button class="no" data-no="${e.id}" type="button">Reject</button>` : ''}
          </div></td></tr>`;
      }).join('') || '<tr><td colspan="12" class="empty">No updates match these filters.</td></tr>'}</tbody>
    </table></div>`;
  bindFilters();
  const v = $('#view');
  v.querySelectorAll('[data-sel]').forEach(c => c.onchange = () => { c.checked ? S.sel.add(c.dataset.sel) : S.sel.delete(c.dataset.sel); render(); });
  v.querySelectorAll('[data-seg]').forEach(b => b.onclick = () => { S.f.status = b.dataset.seg; S.sel.clear(); render(); });
  $('#oddOnly').onclick = () => { S.f.odd = !S.f.odd; S.sel.clear(); render(); };
  $('#selAll').onclick = () => { shown.forEach(e => S.sel.add(e.id)); render(); };
  $('#bulkOk').onclick = () => review([...S.sel], 'approved');
  $('#bulkNo').onclick = () => review([...S.sel], 'rejected');
  $('#reload').onclick = async () => { await loadEntries(); render(); toast('Refreshed'); };
  v.querySelectorAll('[data-ok]').forEach(b => b.onclick = () => review([b.dataset.ok], 'approved'));
  v.querySelectorAll('[data-no]').forEach(b => b.onclick = () => review([b.dataset.no], 'rejected'));
  v.querySelectorAll('[data-photos]').forEach(b => b.onclick = () => showPhotos(S.entries.find(e => e.id === b.dataset.photos)));
}

async function review(ids, status) {
  if (!ids.length) return;
  let note = null;
  if (status === 'rejected') { note = prompt('Reason for rejecting (shown on the phone of the person who recorded it):', ''); if (note === null) return; }
  const patch = { review_status: status, reviewed_by: S.user.id, reviewed_at: new Date().toISOString(), review_note: note || null };
  for (let i = 0; i < ids.length; i += 200) {
    const { error } = await supa.from('progress_entries').update(patch).in('id', ids.slice(i, i + 200));
    if (error) { toast('Could not save: ' + error.message); return; }
  }
  S.entries.forEach(e => { if (ids.includes(e.id)) Object.assign(e, patch); });
  S.sel.clear(); render();
  toast(`${ids.length} update${ids.length > 1 ? 's' : ''} ${status}`);
}

async function showPhotos(e) {
  const sheet = $('#sheet');
  sheet.innerHTML = `<div class="head"><h2>${esc(e.activity_id)} · ${fmtTime(e.recorded_at)}</h2><button class="close" type="button">×</button></div>
    <div class="body"><div class="gallery" id="gal">Loading photos…</div></div>`;
  $('.close', sheet).onclick = () => sheet.close();
  sheet.showModal();
  const { data, error } = await supa.storage.from(BUCKET).createSignedUrls(e.photo_paths, 3600);
  $('#gal', sheet).innerHTML = error ? esc(error.message) :
    data.map(d => d.signedUrl ? `<a href="${d.signedUrl}" target="_blank" rel="noopener"><img src="${d.signedUrl}" alt="Site photo" loading="lazy"></a>` : '').join('');
}

// ---------- All voice notes (buildings and concerns) ----------
async function renderVoice() {
  $('#view').innerHTML = '<div class="empty">Loading voice notes…</div>';
  const { data, error } = await supa.from('voice_notes').select('*').eq('project', PID).order('recorded_at', { ascending: false }).limit(1000);
  let err = error;
  if (!err) try { await loadConcerns(); } catch (e) { err = e; }
  if (S.tab !== 'voice') return;
  if (err) { $('#view').innerHTML = `<div class="empty">Could not load the voice notes: ${esc(err.message)}</div>`; return; }
  const got = new Map(); // sounds already loaded on this page
  const src = async i => {
    if (!got.has(i.id)) {
      const r = await supa.storage.from(VOICE_BUCKET).download(i.path);
      if (r.error) throw new Error('Could not load the voice note. Please try again.');
      got.set(i.id, r.data);
    }
    return got.get(i.id);
  };
  renderVoiceList($('#view'), { items: voiceItems(data, S.concerns.filter(c => c.voice_path), id => S.names.get(id) || ''), view: S.vlView || (S.vlView = {}), src,
    hasLocal: i => got.has(i.id), projectName: PROJECT.name, toast, hint: `Building notes are deleted after ${NOTE_DAYS} days; concern notes are kept. Notes appear here after the phone that recorded them has synced.` });
}

// ---------- Photos taken from the map, with the structure's name on them ----------
async function renderPhotos() {
  $('#view').innerHTML = '<div class="empty">Loading photos…</div>';
  let photos;
  try { photos = await loadPhotos(supa, { local: false }); }
  catch (e) { if (S.tab === 'photos') $('#view').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (S.tab !== 'photos') return;
  renderPhotoList($('#view'), { photos, view: S.plView || (S.plView = {}), supa, uid: S.user?.id, nameOf: id => S.names.get(id) || '', projectName: PROJECT.name, toast, zipMax: 500,
    hint: 'Photos appear here after the phone that took them has synced.', onDeleted: () => { renderPhotos(); toast('Photo deleted.'); } });
}

async function playVoice(c) {
  const sheet = $('#sheet');
  sheet.innerHTML = `<div class="head"><h2>${esc(c.title)}</h2><button class="close" type="button">×</button></div>
    <div class="body"><div class="hint">Raised ${fmtTime(c.created_at)} by ${esc(S.names.get(c.user_id) || '')}</div><div id="vox">Loading the voice note…</div></div>`;
  const stop = () => { sheet.querySelector('audio')?.pause(); };
  sheet.addEventListener('close', stop, { once: true });
  $('.close', sheet).onclick = () => sheet.close();
  sheet.showModal();
  const { data, error } = await supa.storage.from(VOICE_BUCKET).download(c.voice_path);
  const vox = $('#vox', sheet); if (!vox) return;
  if (error) { vox.textContent = 'Could not load the voice note: ' + error.message; return; }
  const url = URL.createObjectURL(data);
  vox.className = 'vplayer';
  vox.innerHTML = `<div class="vslot"><audio controls src="${url}"></audio></div><a class="btn" href="${url}" download="${esc(concernFileName(c))}">⬇ Download</a>`;
}

// ---------- Latest progress per activity / P6 export (shared with the phone app) ----------
const X = () => makeExporter(S);
const latestByActivity = o => X().latestByActivity(o);
const stateFor = (a, latest) => X().stateFor(a, latest);

function renderSummary() {
  const latest = latestByActivity({ includePending: S._incPending ?? true });
  const f = S.f;
  const acts = S.actList.filter(a => (!f.area || a.a === f.area) && (!f.building || a.b === f.building) && (!f.trade || a.t === f.trade));
  const cur = a => stateFor(a, latest);
  const groupKey = f.building ? 't' : f.area ? 'b' : 'a';
  const groups = new Map();
  let done = 0, started = 0, updated = 0;
  for (const a of acts) {
    const c = cur(a);
    if (c.p >= 100) done++; else if (c.p > 0) started++;
    if (c.upd) updated++;
    const g = groups.get(a[groupKey]) || { n: 0, sum: 0, done: 0, upd: 0 };
    g.n++; g.sum += c.p; g.done += c.p >= 100 ? 1 : 0; g.upd += c.upd ? 1 : 0;
    groups.set(a[groupKey], g);
  }
  const pending = S.entries.filter(e => e.review_status === 'pending').length;
  const label = { a: 'Area', b: 'Building', t: 'Trade' }[groupKey];
  $('#view').innerHTML = `${filtersHtml(false)}
    <label class="check"><input type="checkbox" id="incPending" checked> Include updates still waiting for review</label>
    <div class="kpis" style="margin-top:10px">
      <div class="kpi"><div class="v">${acts.length.toLocaleString()}</div><div class="l">Activities in view</div></div>
      <div class="kpi"><div class="v">${done.toLocaleString()}</div><div class="l">Completed</div></div>
      <div class="kpi"><div class="v">${started.toLocaleString()}</div><div class="l">In progress</div></div>
      <div class="kpi"><div class="v">${updated.toLocaleString()}</div><div class="l">Updated from site since P6 ${fmtDate(S.dataDate)}</div></div>
      <div class="kpi"><div class="v">${pending.toLocaleString()}</div><div class="l">Updates waiting for review</div></div>
    </div>
    <div class="hint" style="margin-bottom:8px">Average % is a simple average of activity % complete (not weighted by cost or quantity). Choose an area to see buildings, and a building to see trades.</div>
    <div class="tablewrap"><table>
      <thead><tr><th>${label}</th><th class="num">Activities</th><th class="num">Completed</th><th class="num">Updated from site</th><th>Average % complete</th></tr></thead>
      <tbody>${[...groups.entries()].sort().map(([k, g]) => {
        const avg = g.sum / g.n;
        return `<tr><td>${esc(k || '(none)')}</td><td class="num">${g.n}</td><td class="num">${g.done}</td><td class="num">${g.upd}</td>
          <td><span class="meter"><i style="width:${avg.toFixed(1)}%"></i></span>${avg.toFixed(1)}%</td></tr>`;
      }).join('')}</tbody></table></div>`;
  bindFilters();
  $('#incPending').checked = S._incPending ?? true;
  $('#incPending').onchange = e => { S._incPending = e.target.checked; render(); };
}

// ---------- Dashboard (same as the phone app, actual = P6 + approved site updates) ----------
async function renderDashboard() {
  if (!S.dash) { $('#view').innerHTML = '<div class="empty">Loading dashboard…</div>'; S.dash = await (await fetch(dataUrl('dashboard.json'))).json(); }
  if (S.tab !== 'dashboard') return;
  if (!S.ddAsked) { S.ddAsked = true; await loadDataDate(supa); if (S.tab !== 'dashboard') return; }
  const latest = latestByActivity({ includePending: false });
  const X1 = X(), memo = new Map();
  const pctOf = a => { if (!memo.has(a.id)) memo.set(a.id, X1.stateFor(a, latest).p); return memo.get(a.id); };
  renderDash($('#view'), { D: S.dash, byId: S.acts, pctOf, segsOf: a => X1.segsOf(a, latest), today: asOf(), now: isoDay(new Date()), dataDate: S.dataDate,
    setDate: ['admin', 'reviewer'].includes(S.role) ? () => openDataDate({ sheet: $('#sheet'), supa, uid: S.user.id, p6Date: S.dataDate, onSaved: () => { toast('Data date saved for the team'); render(); } }) : null,
    source: 'approved site updates', view: S.dashView || (S.dashView = { split: 'area' }),
    onOpen: id => { S.tab = 'review'; S.f = { ...S.f, status: '', q: id }; render(); } });
}

// ---------- Weekly round: what was checked on site, with or without progress ----------
async function renderRound() {
  const V = S.rv || (S.rv = { back: 0, area: '', show: 'left', limit: 200 }), wk = weekOf(new Date(), V.back);
  if (!S.structs || !S.visits) {
    $('#view').innerHTML = '<div class="empty">Loading the weekly round…</div>';
    try {
      const layout = await fetch(dataUrl('layout.json')).then(r => r.ok ? r.json() : null);
      const visits = [], since = weekOf(new Date(), 7).from.toISOString();
      for (let from = 0; ; from += 1000) {
        const { data, error } = await supa.from('site_visits').select('*').eq('project', PID).gte('visited_at', since).order('visited_at').order('id').range(from, from + 999);
        if (error) throw error;
        visits.push(...data);
        if (data.length < 1000) break;
      }
      S.structs = structuresOf({ layout, net: S.net, activities: S.actList, byId: S.acts }); S.visits = visits;
    } catch (e) { if (S.tab === 'round') $('#view').innerHTML = `<div class="empty">Could not load the weekly round: ${esc(e.message)}</div>`; return; }
  }
  if (S.tab !== 'round') return;
  const inWeek = at => { const t = Date.parse(at); return t >= wk.from && t < wk.to; }, touched = new Map();
  for (const e of S.entries) { // newest first
    const k = e.element_id ? `${e.activity_id}|${e.element_id}` : e.activity_id;
    if (e.review_status !== 'rejected' && inWeek(e.recorded_at) && !touched.has(k)) touched.set(k, { at: e.recorded_at, by: S.names.get(e.user_id) || '' });
  }
  const latest = X().latestByActivity({ includePending: true, upTo: wk.last }); // as it stood at the end of that week
  const status = (a, el) => {
    const e = latest.get(el ? `${a.id}|${el.k}` : a.id), base = el?.a.find(x => x[0] === a.id);
    const [p, s, f] = e ? [Number(e.pct_complete), e.actual_start, e.actual_finish] : el ? [base[2], base[3], base[4]] : [a.p || 0, a.as, a.af];
    return f || p >= 100 ? 'C' : s || p > 0 ? 'A' : 'N';
  };
  const all = [...roundState(S.structs, { status, touched, visits: latestVisits(S.visits.filter(v => inWeek(v.visited_at)), id => S.names.get(id) || ''), last: wk.last }).values()];
  const areas = new Map();
  for (const r of all) { const g = areas.get(r.st.area) || { n: 0, update: 0, nochange: 0 }; g.n++; if (r.covered) g[r.how]++; areas.set(r.st.area, g); }
  const tot = [...areas.values()].reduce((t, g) => ({ n: t.n + g.n, update: t.update + g.update, nochange: t.nochange + g.nochange }), { n: 0, update: 0, nochange: 0 });
  const kinds = [['left', 'Not checked', r => !r.covered], ['nochange', 'Checked, no change', r => r.how === 'nochange'], ['update', 'Updated', r => r.how === 'update']];
  const inArea = all.filter(r => !V.area || r.st.area === V.area), list = inArea.filter(kinds.find(k => k[0] === V.show)[2])
    .sort((x, y) => x.st.area.localeCompare(y.st.area) || (x.st.sub || '').localeCompare(y.st.sub || '', undefined, { numeric: true }) || x.st.name.localeCompare(y.st.name, undefined, { numeric: true }));
  const row = (k, l, g) => `<tr class="${V.area === k ? 'sel' : ''}"><td><button type="button" class="linkbtn" data-ra="${esc(k)}">${esc(l)}</button></td><td class="num">${g.n}</td><td class="num">${g.update}</td><td class="num">${g.nochange}</td><td class="num"><b>${g.n - g.update - g.nochange}</b></td>
    <td><span class="meter"><i style="width:${(g.update + g.nochange) / (g.n || 1) * 100}%"></i></span>${Math.floor((g.update + g.nochange) / (g.n || 1) * 100)}%</td></tr>`;
  $('#view').innerHTML = `<div class="ofilters"><label>Week<select id="rWeek">${[0, 1, 2, 3, 4, 5, 6, 7].map(b => { const w = weekOf(new Date(), b); return `<option value="${b}" ${b === V.back ? 'selected' : ''}>${b ? '' : 'This week, '}${fmtDate(w.first)} to ${fmtDate(w.last)}</option>`; }).join('')}</select></label></div>
    <div class="hint" style="margin-bottom:8px">Structures with work under way or due to start in the week. <b>Updated</b>: progress was recorded. <b>Checked, no change</b>: someone was there and nothing moved. <b>Not checked</b>: nobody recorded anything. Phones send this after each save when they have internet. <button type="button" class="linkbtn" id="rLoad">Refresh</button></div>
    <div class="tablewrap" style="margin-bottom:14px"><table><thead><tr><th>Area</th><th class="num">Structures</th><th class="num">Updated</th><th class="num">No change</th><th class="num">Not checked</th><th>Covered</th></tr></thead>
      <tbody>${row('', 'All areas', tot)}${[...areas].sort().map(([k, g]) => row(k, k, g)).join('')}</tbody></table></div>
    <div class="segs">${kinds.map(([k, l, f]) => `<button type="button" data-rs="${k}" class="${V.show === k ? 'on' : ''}">${l}<b>${inArea.filter(f).length}</b></button>`).join('')}</div>
    <div class="tablewrap"><table><thead><tr><th>Structure</th><th>Area</th><th class="num">Open activities</th><th>Checked</th></tr></thead><tbody>${list.slice(0, V.limit).map(r => `<tr><td><b>${esc(r.st.name)}</b>${r.st.sub ? `<div class="sub">${esc(r.st.sub)}</div>` : ''}</td><td>${esc(r.st.area)}</td><td class="num">${r.due.length}</td>
      <td>${r.covered ? `${fmtTime(r.at)}<div class="sub">${esc(r.by)}</div>` : ''}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">None.</td></tr>'}</tbody></table></div>
    ${list.length > V.limit ? `<button type="button" class="btn more" id="rMore">Show more (${list.length - V.limit} left)</button>` : ''}`;
  $('#rWeek').onchange = e => { V.back = Number(e.target.value); V.limit = 200; renderRound(); };
  $('#rLoad').onclick = async () => { S.visits = null; await loadEntries(); render(); };
  $('#view').querySelectorAll('[data-ra]').forEach(b => b.onclick = () => { V.area = b.dataset.ra; V.limit = 200; renderRound(); });
  $('#view').querySelectorAll('[data-rs]').forEach(b => b.onclick = () => { V.show = b.dataset.rs; V.limit = 200; renderRound(); });
  $('#rMore')?.addEventListener('click', () => { V.limit += 200; renderRound(); });
}

// ---------- Export ----------
function renderExport() {
  const today = isoDay(new Date());
  $('#view').innerHTML = `<div class="exportbox">
    ${PID === 'mrj' ? `<div class="section" id="tsBox">${trackingHtml()}</div>` : ''}
    <div class="section">
      <h3>P6 update file (for the XER)</h3>
      <div class="hint">Takes the newest approved update for each activity, up to the cut-off date. Rejected updates are never exported.</div>
      <label class="field">Cut-off (data date)<input type="date" id="cut" value="${today}"></label>
      <label class="check"><input type="checkbox" id="incP"> Also include updates still waiting for review</label>
      <label class="check"><input type="checkbox" id="onlyChanged" checked> Only activities that differ from the P6 data (${fmtDate(S.dataDate)})</label>
      <button class="btn primary" id="go" type="button">Download P6 file</button>
      <div id="exInfo" class="hint"></div>
    </div>
    <div class="section">
      <h3>Import progress from Excel</h3>
      <div class="hint">Load progress from an Excel file: your tracking sheet, this page's P6 file (TASK sheet and the Infra / Raceways tabs) after editing it, a P6 activity export, the Infra / Raceways tracking sheets, or the import template. You see what will change and any errors before anything is saved. Only changed rows are saved, as updates in Review updates.</div>
      <button class="btn primary" id="impGo" type="button">Import from Excel…</button>
    </div>
    <div class="section">
      <h3>AutoCAD status drawing</h3>
      <div class="hint">One DXF file (opens in AutoCAD) with ${PID === 'yanbu' ? '6 layouts: 1 buildings substructure (up to RC foundations), 2 buildings superstructure, 3 raceways, 4 oily, 5 storm and 6 sewage networks' : '7 layouts: 1 buildings substructure (up to RC foundations), 2 buildings superstructure, 3 raceways, 4 oily, 5 chemical, 6 storm and 7 sea water networks'}. Plant-grid coordinates, with a legend and counts on each layout.</div>
      <div class="hint">Buildings, manholes, pits and chambers: grey excavation not complete, red excavation complete and PC not started, cyan PC started up to screed, yellow after-screed works in progress, green complete. Pipes and duct banks: grey not started, red excavation, yellow in progress, green completed.</div>
      <label class="check"><input type="checkbox" id="cadP"> Also include updates still waiting for review</label>
      <button class="btn primary" id="cadGo" type="button">Download AutoCAD (DXF)</button>
      <div id="cadInfo" class="hint"></div>
    </div>
    <div class="section">
      <h3>What's in the P6 file</h3>
      <ul>
        <li><b>TASK</b> sheet in P6's Excel import layout: row 1 holds the P6 field names, row 2 the column titles. Activity ID, status, actual start, actual finish, Activity % Complete and Remaining Duration (days; the site's value where one was entered, 0 when finished, otherwise P6's own value so it does not change). Import it in P6 with File, Import, Spreadsheet (XLS/XLSX).</li>
        <li><b>Infra - Element Activities</b>, <b>Infra - Sumps &amp; Valve Ch</b> and <b>Raceways - Activity Tracker</b>: the tracking sheets in their own layout, with Actual Start, Actual Finish and % filled from the site updates (other rows keep the tracking-sheet values). Status, Earned and the other formula columns recalculate.</li>
        <li><b>Progress</b> sheet: the same rows with activity name, area, building, trade, who recorded it and when, and the P6 values before the update, for checking.</li>
        <li>Network activities (manholes, duct banks, pipes, chambers) are worked out from all their elements, ${PID === 'yanbu' ? 'as the average of the elements (each manhole, chamber and pipe counts the same)' : 'weighted by amount'}. Elements without a site update keep their ${PID === 'yanbu' ? 'P6' : 'tracking-sheet'} progress.</li>
        <li><b>All updates</b> sheet: every site update in the period, including photos count, GPS and notes.</li>
      </ul>
      <div class="hint">Before the first real import, test it on a copy of the project. Export a few activities from P6 to Excel once and check that the column names in row 1 match your P6 version.</div>
    </div>
  </div>`;
  if ($('#tsBox')) bindTracking({ root: $('#tsBox'), supa, getCtx: async () => {
    await loadEntries();
    const x = X(), upTo = $('#cut').value;
    return { latest: x.latestByActivity({ upTo, includePending: $('#incP').checked }), stateFor: x.stateFor, acts: S.acts, net: S.net, label: upTo || isoDay(new Date()) };
  } });
  $('#cadGo').onclick = exportCadOffice;
  $('#impGo').onclick = async () => {
    const { openImport } = await import('./p6import.js');
    openImport({ supa, userId: S.user.id, canApprove: true,
      getCtx: async () => {
        if (!S.tracking) S.tracking = await fetch(dataUrl('tracking.json')).then(r => r.json()).catch(() => []);
        await loadEntries(); // newest progress, so only real changes are imported
        return S;
      },
      onDone: async () => { await loadEntries(); render(); } });
  };
  $('#go').onclick = async () => {
    $('#exInfo').textContent = 'Loading the tracking sheets…';
    if (!S.tracking) S.tracking = await fetch(dataUrl('tracking.json')).then(r => r.json()).catch(() => []);
    const n = exportExcel({ upTo: $('#cut').value, includePending: $('#incP').checked, onlyChanged: $('#onlyChanged').checked });
    $('#exInfo').textContent = `${n} activit${n === 1 ? 'y' : 'ies'} exported.`;
  };
}

export const exportExcel = o => X().exportExcel(o);

async function exportCadOffice() {
  $('#cadInfo').textContent = 'Preparing the drawing…';
  try {
    const { exportCad } = await import('./cadexport.js');
    const latest = latestByActivity({ includePending: $('#cadP').checked }), X1 = X();
    const elPct = (el, id) => { const e = latest.get(`${id}|${el.k}`); return e ? Number(e.pct_complete) : (el.a.find(x => x[0] === id)?.[2] || 0); };
    const c = await exportCad({ byId: S.acts, net: S.net, actPct: a => X1.stateFor(a, latest).p, elPct, dataDate: S.dataDate, today: isoDay(new Date()) });
    $('#cadInfo').textContent = `Drawing downloaded (${Object.values(c).reduce((t, n) => t + n, 0).toLocaleString()} items coloured).`;
  } catch (e) { $('#cadInfo').textContent = 'Export failed: ' + e.message; }
}

// ---------- Shell ----------
function render() {
  document.querySelectorAll('#otabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === S.tab));
  const rv = document.querySelector('#otabs [data-tab="review"]'), np = S.entries.filter(e => e.review_status === 'pending').length;
  if (rv) rv.innerHTML = 'Review updates' + (np ? ` <span class="badge">${np}</span>` : '');
  if (S.tab === 'dashboard') renderDashboard(); else if (S.tab === 'review') renderReview(); else if (S.tab === 'summary') renderSummary(); else if (S.tab === 'concerns') renderConcerns(); else if (S.tab === 'round') renderRound(); else if (S.tab === 'voice') renderVoice(); else if (S.tab === 'photos') renderPhotos(); else renderExport();
}

function renderLogin(msg = '') {
  $('#otabs').hidden = true; $('#who').innerHTML = '';
  $('#view').innerHTML = `<form class="login" id="lf"><h1>Sign in</h1>
    <div class="hint">Reviewer or admin account.</div>
    <input type="email" id="em" placeholder="Email" autocomplete="username" required>
    <input type="password" id="pw" placeholder="Password" autocomplete="current-password" required>
    <div class="err">${esc(msg)}</div><button class="btn primary" type="submit">Sign in</button></form>`;
  $('#lf').onsubmit = async e => {
    e.preventDefault();
    const { data, error } = await supa.auth.signInWithPassword({ email: $('#em').value.trim(), password: $('#pw').value });
    if (error) return renderLogin(error.message);
    start(data.user);
  };
}

// ---------- Areas of concern ----------
S.cf = { area: '', status: 'open' };
async function loadConcerns() {
  const { data, error } = await supa.from('concerns').select('*').eq('project', PID).order('created_at', { ascending: false });
  if (error) throw error;
  S.concerns = data;
}
const cScope = c => c.general ? 'General (all buildings)' : [...(c.areas || []), ...(c.buildings || []).map(b => b.split('|')[1] || b)].join(' · ');
const isOverdue = c => c.status === 'open' && c.due_date && c.due_date < isoDay(new Date());
const overDays = c => Math.round((new Date(isoDay(new Date())) - new Date(c.due_date)) / 86400000);
const ownerOf = c => c.owner_name || (c.owner_id && S.names.get(c.owner_id)) || '';
function shownConcerns() {
  const f = S.cf;
  return (S.concerns || []).filter(c => (f.status === 'all' || (f.status === 'overdue' ? isOverdue(c) : c.status === f.status)) &&
    (!f.area || (f.area === '__general' ? c.general : c.general || (c.areas || []).includes(f.area))))
    .sort((x, y) => (isOverdue(y) - isOverdue(x)) || ((x.status === 'open' && x.due_date) || '9999').localeCompare((y.status === 'open' && y.due_date) || '9999') || y.created_at.localeCompare(x.created_at));
}
function concernBadge() {
  const n = (S.concerns || []).filter(isOverdue).length;
  const b = document.querySelector('#otabs button[data-tab="concerns"]');
  if (b) b.innerHTML = 'Areas of concern' + (n ? ` <span class="badge">${n} overdue</span>` : '');
}
async function renderConcerns() {
  if (!S.concerns) { $('#view').innerHTML = '<div class="empty">Loading concerns…</div>'; try { await loadConcerns(); } catch (e) { $('#view').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; } }
  const areas = [...new Set(S.actList.map(a => a.a).filter(Boolean))].sort();
  const list = shownConcerns();
  $('#view').innerHTML = `<div class="filters">
      <label>Area <select id="cfa"><option value="">All areas</option><option value="__general" ${S.cf.area === '__general' ? 'selected' : ''}>General only</option>${areas.map(a => `<option ${a === S.cf.area ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select></label>
      <label>Status <select id="cfs">${[['open', 'Open'], ['overdue', 'Overdue'], ['closed', 'Closed'], ['all', 'All']].map(([k, l]) => `<option value="${k}" ${S.cf.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <button type="button" id="cRefresh">Refresh</button><button type="button" id="cExport">Export to Excel</button>
    </div>
    <div class="hint">${list.length} concern${list.length === 1 ? '' : 's'}. Filtering by an area also shows the general ones.</div>
    <div class="tablewrap"><table><thead><tr><th>Raised</th><th>By</th><th>Concern</th><th>Affects</th><th>Owner</th><th>Start date</th><th>Due date</th><th>Status</th><th>Photos / voice</th><th></th></tr></thead><tbody>
      ${list.map(c => `<tr class="${isOverdue(c) ? 'over' : ''}"><td>${fmtTime(c.created_at)}</td><td>${esc(S.names.get(c.user_id) || '')}</td>
        <td><b>${esc(c.title)}</b>${c.details ? `<div class="hint" style="white-space:pre-wrap">${esc(c.details)}</div>` : ''}</td>
        <td>${esc(cScope(c))}</td>
        <td><input type="text" list="oPeople" data-cown="${c.id}" value="${esc(ownerOf(c))}" placeholder="Set owner" maxlength="120" style="min-width:140px"></td>
        <td><input type="date" data-cstart="${c.id}" value="${esc(c.start_date || '')}"></td>
        <td><input type="date" data-cdue="${c.id}" value="${esc(c.due_date || '')}">${isOverdue(c) ? `<div><span class="tag over">Overdue ${overDays(c)} d</span></div>` : ''}</td>
        <td>${c.status === 'open' ? 'Open' : `Closed ${fmtDate(c.closed_at?.slice(0, 10))}${c.close_note ? '<div class="hint">' + esc(c.close_note) + '</div>' : ''}`}</td>
        <td>${c.photo_paths?.length ? `<button type="button" data-cph="${c.id}">${c.photo_paths.length} photo${c.photo_paths.length > 1 ? 's' : ''}</button>` : ''}${c.voice_path ? `<button type="button" data-cvoice="${c.id}">🎙 ${fmtLen(c.voice_seconds)}</button>` : ''}</td>
        <td><button type="button" data-ctog="${c.id}">${c.status === 'open' ? 'Close' : 'Reopen'}</button></td></tr>`).join('') || '<tr><td colspan="10" class="empty">No concerns.</td></tr>'}
    </tbody></table></div>
    <datalist id="oPeople">${[...new Set(S.names.values())].sort().map(n => `<option value="${esc(n)}">`).join('')}</datalist>`;
  concernBadge();
  const saveAssign = async (c, patch) => {
    const { error } = await supa.from('concerns').update(patch).eq('id', c.id);
    if (error) return toast(error.message);
    Object.assign(c, patch); renderConcerns(); toast('Saved');
  };
  $('#view').querySelectorAll('[data-cown]').forEach(i => i.onchange = () => {
    const c = S.concerns.find(x => x.id === i.dataset.cown), name = i.value.trim() || null;
    const hit = name && [...S.names.entries()].find(([, n]) => n.toLowerCase() === name.toLowerCase());
    saveAssign(c, { owner_name: name, owner_id: hit ? hit[0] : null });
  });
  $('#view').querySelectorAll('[data-cstart]').forEach(i => i.onchange = () => saveAssign(S.concerns.find(x => x.id === i.dataset.cstart), { start_date: i.value || null }));
  $('#view').querySelectorAll('[data-cdue]').forEach(i => i.onchange = () => saveAssign(S.concerns.find(x => x.id === i.dataset.cdue), { due_date: i.value || null }));
  $('#cfa').onchange = e => { S.cf.area = e.target.value; renderConcerns(); };
  $('#cfs').onchange = e => { S.cf.status = e.target.value; renderConcerns(); };
  $('#cRefresh').onclick = async () => { S.concerns = null; renderConcerns(); };
  $('#cExport').onclick = () => {
    const rows = shownConcerns().map(c => ({ Raised: fmtTime(c.created_at), By: S.names.get(c.user_id) || '', Concern: c.title, Details: c.details || '',
      General: c.general ? 'Yes' : '', Areas: (c.areas || []).join(', '), Buildings: (c.buildings || []).map(b => b.split('|')[1] || b).join(', '),
      Owner: ownerOf(c), 'Start date': c.start_date || '', 'Due date': c.due_date || '', Overdue: isOverdue(c) ? `${overDays(c)} days` : '',
      Status: c.status, Closed: c.closed_at ? fmtTime(c.closed_at) : '', 'Closing note': c.close_note || '', Photos: (c.photo_paths || []).length, 'Voice note': c.voice_path ? 'Yes' : '' }));
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Concerns');
    XLSX.writeFile(wb, `${PROJECT.name} areas of concern ${isoDay(new Date())}.xlsx`);
  };
  $('#view').querySelectorAll('[data-cph]').forEach(b => b.onclick = () => { const c = S.concerns.find(x => x.id === b.dataset.cph); showPhotos({ activity_id: c.title, recorded_at: c.created_at, photo_paths: c.photo_paths }); });
  $('#view').querySelectorAll('[data-cvoice]').forEach(b => b.onclick = () => playVoice(S.concerns.find(x => x.id === b.dataset.cvoice)));
  $('#view').querySelectorAll('[data-ctog]').forEach(b => b.onclick = async () => {
    const c = S.concerns.find(x => x.id === b.dataset.ctog), closing = c.status === 'open';
    const note = closing ? prompt('Closing note (optional)', '') : null;
    if (closing && note === null) return;
    const upd = { status: closing ? 'closed' : 'open', closed_by: closing ? S.user.id : null, closed_at: closing ? new Date().toISOString() : null, close_note: closing ? (note || null) : null };
    const { error } = await supa.from('concerns').update(upd).eq('id', c.id);
    if (error) return toast(error.message);
    Object.assign(c, upd); renderConcerns(); toast(closing ? 'Concern closed' : 'Concern reopened');
  });
}

async function start(user) {
  S.user = user;
  const { data: prof } = await supa.from('profiles').select('role, full_name').eq('id', user.id).maybeSingle();
  S.role = prof?.role;
  if (!['reviewer', 'admin'].includes(S.role)) {
    await supa.auth.signOut();
    return renderLogin('This account is not a reviewer. Ask the admin to set your role to reviewer in the profiles table.');
  }
  await loadMyProjects(supa, user.id);
  $('#projSel').innerHTML = visibleProjects().map(([k, p]) => `<option value="${k}" ${k === PID ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  $('#who').innerHTML = `${esc(prof.full_name || user.email)} <button id="so" type="button">Sign out</button>`;
  $('#so').onclick = async () => { await supa.auth.signOut(); forgetMyProjects(); renderLogin(); };
  $('#otabs').hidden = false;
  $('#view').innerHTML = '<div class="empty">Loading updates…</div>';
  await loadEntries();
  render();
  loadConcerns().then(concernBadge).catch(() => {});
}

async function boot() {
  const ps = $('#projSel');
  ps.innerHTML = visibleProjects().map(([k, p]) => `<option value="${k}" ${k === PID ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  ps.onchange = () => switchProject(ps.value);
  document.title = `Progress Review · ${PROJECT.name}`;
  document.querySelectorAll('#otabs button').forEach(b => b.onclick = () => { S.tab = b.dataset.tab; render(); });
  await loadActivities();
  if (!configured) {
    $('#view').innerHTML = '<div class="empty">The server is not set up yet. Fill in config.js with the Supabase details, then reload this page.</div>';
    return;
  }
  const { data: { session } } = await supa.auth.getSession();
  session ? start(session.user) : renderLogin();
}

boot().catch(e => { $('#view').innerHTML = `<div class="empty">Could not start: ${esc(e.message)}</div>`; });
