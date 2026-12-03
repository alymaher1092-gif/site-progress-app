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
  tab: 'review', user: null, role: null,
  acts: new Map(), actList: [], dataDate: '', project: '',
  entries: [], names: new Map(),
  f: { status: 'pending', area: '', building: '', trade: '', person: '', from: '', to: '', q: '' },
  sel: new Set(),
};

async function loadActivities() {
  const d = await (await fetch('data/activities.json')).json();
  S.actList = d.activities; S.dataDate = d.dataDate; S.project = d.project || '';
  S.acts = new Map(d.activities.map(a => [a.id, a]));
  const net = await (await fetch('data/network.json')).json();
  const byAct = new Map();
  for (const el of net.elements) for (const x of el.a) { if (!byAct.has(x[0])) byAct.set(x[0], []); byAct.get(x[0]).push(el); }
  S.net = { ...net, byAct, byKey: new Map(net.elements.map(e => [e.k, e])) };
}
const elName = e => e.element_id ? (S.net.byKey.get(e.element_id)?.n || e.element_id) : '';

async function loadEntries() {
  const all = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supa.from('progress_entries').select('*').order('recorded_at', { ascending: false }).range(from, from + 999);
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
    ${withStatus ? `<label>Review status<select data-f="status">${opts([['pending', 'Waiting for review'], ['approved', 'Approved'], ['rejected', 'Rejected']], f.status, 'All')}</select></label>` : ''}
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
function renderReview() {
  const list = filteredEntries();
  const shown = list.slice(0, 500);
  $('#view').innerHTML = `${filtersHtml()}
    <div class="bulk">
      <b>${list.length.toLocaleString()}</b> update${list.length === 1 ? '' : 's'}${list.length > 500 ? ' (showing the newest 500)' : ''}
      <button class="btn" id="selAll" type="button">Select all shown</button>
      <button class="btn primary" id="bulkOk" type="button" ${S.sel.size ? '' : 'disabled'}>Approve selected (${S.sel.size})</button>
      <button class="btn" id="bulkNo" type="button" ${S.sel.size ? '' : 'disabled'}>Reject selected</button>
      <button class="btn" id="reload" type="button">Refresh</button>
    </div>
    <div class="tablewrap"><table>
      <thead><tr><th></th><th>Recorded</th><th>Activity</th><th>Area / building</th><th>Actual start</th><th>Actual finish</th><th class="num">% complete</th><th>P6 now</th><th>Photos</th><th>Note</th><th>Status</th><th></th></tr></thead>
      <tbody>${shown.map(e => {
        const a = act(e);
        return `<tr class="${S.sel.has(e.id) ? 'sel' : ''}">
          <td><input type="checkbox" data-sel="${e.id}" ${S.sel.has(e.id) ? 'checked' : ''} aria-label="Select"></td>
          <td>${fmtTime(e.recorded_at)}<div class="sub">${esc(S.names.get(e.user_id) || '')}</div></td>
          <td><b>${esc(e.activity_id)}</b>${e.element_id ? `<div><b>Element: ${esc(elName(e))}</b></div>` : ''}<div class="sub">${esc(a.n)}</div></td>
          <td>${esc(a.a)}<div class="sub">${esc(a.b)} · ${esc(a.t)}</div></td>
          <td>${fmtDate(e.actual_start)}</td><td>${fmtDate(e.actual_finish)}</td>
          <td class="num"><b>${e.pct_complete}%</b></td>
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
  if (status === 'rejected') { note = prompt('Reason for rejecting (shown to the team):', ''); if (note === null) return; }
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

// ---------- Latest progress per activity ----------
// Uses the newest approved update per activity (optionally pending ones too).
function latestByActivity({ includePending = false, upTo = '' } = {}) {
  const m = new Map();
  for (const e of S.entries) { // newest first
    if (e.review_status === 'rejected') continue;
    if (e.review_status === 'pending' && !includePending) continue;
    if (upTo && isoDay(e.recorded_at) > upTo) continue;
    const k = e.element_id ? `${e.activity_id}|${e.element_id}` : e.activity_id;
    if (!m.has(k)) m.set(k, e);
  }
  return m;
}

// Progress of one activity from the chosen updates. Network activities roll up
// from their elements (latest update, else the tracking sheet), weighted by amount.
function stateFor(a, latest) {
  const els = S.net.byAct.get(a.id);
  if (els) {
    let W = 0, P = 0, anySite = false, allDone = true, starts = [], fins = [], last = null;
    const allZero = els.every(el => !(el.a.find(x => x[0] === a.id)?.[1]));
    for (const el of els) {
      const base = el.a.find(x => x[0] === a.id);
      const e = latest.get(`${a.id}|${el.k}`);
      const v = e ? { p: Number(e.pct_complete), s: e.actual_start, f: e.actual_finish } : { p: base[2], s: base[3], f: base[4] };
      if (e) { anySite = true; if (!last || e.recorded_at > last.recorded_at) last = e; }
      const w = allZero ? 1 : base[1];
      W += w; P += w * Math.min(100, v.p);
      if (v.s) starts.push(v.s);
      if (v.f) fins.push(v.f); else allDone = false;
    }
    const pct = Math.round((P / (W || 1)) * 10) / 10;
    return { p: pct, s: starts.sort()[0] || null, f: allDone ? fins.sort().pop() : null, upd: anySite, last, elements: els.length };
  }
  const e = latest.get(a.id);
  return e ? { p: Number(e.pct_complete), s: e.actual_start, f: e.actual_finish, upd: true, last: e } : { p: a.p || 0, s: a.as, f: a.af, upd: false };
}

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

// ---------- Export ----------
function renderExport() {
  const today = isoDay(new Date());
  $('#view').innerHTML = `<div class="exportbox">
    <div class="section">
      <h3>Excel for the P6 update</h3>
      <div class="hint">Takes the newest approved update for each activity, up to the cut-off date. Rejected updates are never exported.</div>
      <label class="field">Cut-off (data date)<input type="date" id="cut" value="${today}"></label>
      <label class="check"><input type="checkbox" id="incP"> Also include updates still waiting for review</label>
      <label class="check"><input type="checkbox" id="onlyChanged" checked> Only activities that differ from the P6 data (${fmtDate(S.dataDate)})</label>
      <button class="btn primary" id="go" type="button">Download Excel</button>
      <div id="exInfo" class="hint"></div>
    </div>
    <div class="section">
      <h3>What's in the file</h3>
      <ul>
        <li><b>TASK</b> sheet laid out for P6's Excel import: row 1 holds the P6 field names, row 2 the column titles. Activity ID, WBS code, status, actual start, actual finish, % complete.</li>
        <li><b>Progress</b> sheet: the same rows with activity name, area, building, trade, who recorded it and when, and the P6 values before the update, for checking.</li>
        <li>Network activities (manholes, duct banks, pipes, chambers) are worked out from all their elements, weighted by amount. Elements without a site update keep their tracking-sheet progress.</li>
        <li><b>All updates</b> sheet: every site update in the period, including photos count, GPS and notes.</li>
      </ul>
      <div class="hint">Before the first real import, test it on a copy of the project. Export a few activities from P6 to Excel once and check that the column names in row 1 match your P6 version.</div>
    </div>
  </div>`;
  $('#go').onclick = () => {
    const n = exportExcel({ upTo: $('#cut').value, includePending: $('#incP').checked, onlyChanged: $('#onlyChanged').checked });
    $('#exInfo').textContent = `${n} activit${n === 1 ? 'y' : 'ies'} exported.`;
  };
}

function p6Status(e) { return e.actual_finish ? 'Completed' : e.actual_start ? 'In Progress' : 'Not Started'; }
const xdate = d => d ? new Date(d + 'T08:00:00') : null; // 08:00 = typical P6 day start

export function exportExcel({ upTo, includePending, onlyChanged }) {
  const latest = latestByActivity({ includePending, upTo });
  let rows = S.actList.map(a => ({ a, st: stateFor(a, latest) })).filter(r => r.st.upd)
    .map(({ a, st }) => ({ a, st, e: { activity_id: a.id, pct_complete: st.p, actual_start: st.s, actual_finish: st.f, user_id: st.last?.user_id, recorded_at: st.last?.recorded_at, review_status: st.last?.review_status, note: st.elements ? `Rolled up from ${st.elements} elements` : (st.last?.note || '') } }));
  if (onlyChanged) rows = rows.filter(({ e, a }) => Number(e.pct_complete) !== Number(a.p) || (e.actual_start || null) !== (a.as || null) || (e.actual_finish || null) !== (a.af || null));
  rows.sort((x, y) => x.e.activity_id.localeCompare(y.e.activity_id));

  const task = [
    ['task_code', 'wbs_id', 'status_code', 'act_start_date', 'act_end_date', 'complete_pct'],
    ['Activity ID', 'WBS Code', 'Activity Status', 'Actual Start', 'Actual Finish', 'Activity % Complete'],
    ...rows.map(({ e, a }) => [e.activity_id, a.wc || '', p6Status(e), xdate(e.actual_start), xdate(e.actual_finish), Number(e.pct_complete)]),
  ];
  const progress = [
    ['Activity ID', 'Activity Name', 'Area', 'Building', 'Trade', 'Actual Start', 'Actual Finish', '% Complete',
      'P6 % (before)', 'P6 Actual Start (before)', 'P6 Actual Finish (before)', 'Planned Qty', 'Unit', 'Recorded By', 'Recorded At', 'Review Status', 'Note'],
    ...rows.map(({ e, a }) => [e.activity_id, a.n, a.a, a.b, a.t, xdate(e.actual_start), xdate(e.actual_finish), Number(e.pct_complete),
      a.p ?? null, xdate(a.as), xdate(a.af), a.q ?? null, a.u || '', S.names.get(e.user_id) || '', e.recorded_at ? new Date(e.recorded_at) : null, e.review_status || '', e.note || '']),
  ];
  const inPeriod = S.entries.filter(e => !upTo || isoDay(e.recorded_at) <= upTo);
  const allRows = [
    ['Recorded At', 'Recorded By', 'Activity ID', 'Element', 'Activity Name', 'Area', 'Building', 'Trade', 'Actual Start', 'Actual Finish', '% Complete',
      'Photos', 'Latitude', 'Longitude', 'GPS accuracy (m)', 'Note', 'Review Status', 'Review Note'],
    ...inPeriod.map(e => { const a = act(e); return [new Date(e.recorded_at), S.names.get(e.user_id) || '', e.activity_id, elName(e), a.n, a.a, a.b, a.t,
      xdate(e.actual_start), xdate(e.actual_finish), Number(e.pct_complete), e.photo_paths?.length || 0, e.lat, e.lng, e.gps_accuracy_m, e.note || '', e.review_status, e.review_note || '']; }),
  ];

  const wb = XLSX.utils.book_new();
  const add = (aoa, name, widths) => {
    const ws = XLSX.utils.aoa_to_sheet(aoa, { cellDates: true, dateNF: 'dd-mmm-yy' });
    ws['!cols'] = widths.map(w => ({ wch: w }));
    XLSX.utils.book_append_sheet(wb, ws, name);
  };
  add(task, 'TASK', [22, 30, 14, 14, 14, 12]);
  add(progress, 'Progress', [22, 50, 18, 26, 18, 12, 12, 10, 10, 12, 12, 10, 6, 18, 16, 12, 40]);
  add(allRows, 'All updates', [16, 18, 22, 22, 50, 18, 26, 18, 12, 12, 10, 8, 11, 11, 8, 40, 12, 30]);
  XLSX.writeFile(wb, `P6 progress update ${upTo || isoDay(new Date())}.xlsx`, { cellDates: true });
  return rows.length;
}

// ---------- Shell ----------
function render() {
  document.querySelectorAll('#otabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === S.tab));
  if (S.tab === 'review') renderReview(); else if (S.tab === 'summary') renderSummary(); else if (S.tab === 'concerns') renderConcerns(); else renderExport();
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
  const { data, error } = await supa.from('concerns').select('*').order('created_at', { ascending: false });
  if (error) throw error;
  S.concerns = data;
}
const cScope = c => c.general ? 'General (all buildings)' : [...(c.areas || []), ...(c.buildings || []).map(b => b.split('|')[1] || b)].join(' · ');
function shownConcerns() {
  const f = S.cf;
  return (S.concerns || []).filter(c => (f.status === 'all' || c.status === f.status) &&
    (!f.area || (f.area === '__general' ? c.general : c.general || (c.areas || []).includes(f.area))));
}
async function renderConcerns() {
  if (!S.concerns) { $('#view').innerHTML = '<div class="empty">Loading concerns…</div>'; try { await loadConcerns(); } catch (e) { $('#view').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; } }
  const areas = [...new Set(S.actList.map(a => a.a).filter(Boolean))].sort();
  const list = shownConcerns();
  $('#view').innerHTML = `<div class="filters">
      <label>Area <select id="cfa"><option value="">All areas</option><option value="__general" ${S.cf.area === '__general' ? 'selected' : ''}>General only</option>${areas.map(a => `<option ${a === S.cf.area ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select></label>
      <label>Status <select id="cfs">${[['open', 'Open'], ['closed', 'Closed'], ['all', 'All']].map(([k, l]) => `<option value="${k}" ${S.cf.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <button type="button" id="cRefresh">Refresh</button><button type="button" id="cExport">Export to Excel</button>
    </div>
    <div class="hint">${list.length} concern${list.length === 1 ? '' : 's'}. Filtering by an area also shows the general ones.</div>
    <div class="tablewrap"><table><thead><tr><th>Raised</th><th>By</th><th>Concern</th><th>Affects</th><th>Status</th><th>Photos</th><th></th></tr></thead><tbody>
      ${list.map(c => `<tr><td>${fmtTime(c.created_at)}</td><td>${esc(S.names.get(c.user_id) || '')}</td>
        <td><b>${esc(c.title)}</b>${c.details ? `<div class="hint" style="white-space:pre-wrap">${esc(c.details)}</div>` : ''}</td>
        <td>${esc(cScope(c))}</td>
        <td>${c.status === 'open' ? 'Open' : `Closed ${fmtDate(c.closed_at?.slice(0, 10))}${c.close_note ? '<div class="hint">' + esc(c.close_note) + '</div>' : ''}`}</td>
        <td>${c.photo_paths?.length ? `<button type="button" data-cph="${c.id}">${c.photo_paths.length} photo${c.photo_paths.length > 1 ? 's' : ''}</button>` : ''}</td>
        <td><button type="button" data-ctog="${c.id}">${c.status === 'open' ? 'Close' : 'Reopen'}</button></td></tr>`).join('') || '<tr><td colspan="7" class="empty">No concerns.</td></tr>'}
    </tbody></table></div>`;
  $('#cfa').onchange = e => { S.cf.area = e.target.value; renderConcerns(); };
  $('#cfs').onchange = e => { S.cf.status = e.target.value; renderConcerns(); };
  $('#cRefresh').onclick = async () => { S.concerns = null; renderConcerns(); };
  $('#cExport').onclick = () => {
    const rows = shownConcerns().map(c => ({ Raised: fmtTime(c.created_at), By: S.names.get(c.user_id) || '', Concern: c.title, Details: c.details || '',
      General: c.general ? 'Yes' : '', Areas: (c.areas || []).join(', '), Buildings: (c.buildings || []).map(b => b.split('|')[1] || b).join(', '),
      Status: c.status, Closed: c.closed_at ? fmtTime(c.closed_at) : '', 'Closing note': c.close_note || '', Photos: (c.photo_paths || []).length }));
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Concerns');
    XLSX.writeFile(wb, `Areas of concern ${isoDay(new Date())}.xlsx`);
  };
  $('#view').querySelectorAll('[data-cph]').forEach(b => b.onclick = () => { const c = S.concerns.find(x => x.id === b.dataset.cph); showPhotos({ activity_id: c.title, recorded_at: c.created_at, photo_paths: c.photo_paths }); });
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
  $('#who').innerHTML = `${esc(prof.full_name || user.email)} <button id="so" type="button">Sign out</button>`;
  $('#so').onclick = async () => { await supa.auth.signOut(); renderLogin(); };
  $('#otabs').hidden = false;
  $('#view').innerHTML = '<div class="empty">Loading updates…</div>';
  await loadEntries();
  render();
}

async function boot() {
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
