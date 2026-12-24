import { PID, PROJECT, supersededIn } from './project.js';
// Import progress from Excel: shared by the office page and the phone app (reviewers and admin).
// Reads activity rows (the export's TASK / Progress sheets, a P6 export, or any sheet with an
// "Activity ID" column) and per-element rows (the Infra / Raceways tracking tabs), compares them
// with the current progress and saves only the changes as normal site updates (waiting for review).
//
// ctx = { actList, acts (Map id -> activity), net {byAct, byKey}, tracking (tracking.json), entries (all, newest first) }

const norm = s => String(s ?? '').toLowerCase().replace(/[\s_]+/g, ' ').replace(/[^a-z0-9%() ]/g, '').trim();
const HEAD = {
  id: ['activity id', 'task code', 'act id', 'activity code', 'xer activity id', 'p6 activity id'],
  s: ['actual start', 'act start date', 'actual start date', 'start actual'],
  f: ['actual finish', 'act end date', 'actual finish date', 'finish actual', 'actual end'],
  p: ['% complete', 'activity % complete', 'complete pct', 'physical % complete', 'percent complete', 'progress %', '% actual', 'actual % complete', 'pct complete', 'phys complete pct'],
  rem: ['remaining duration', 'remain drtn hr cnt', 'remaining duration (d from site)', 'remaining duration (d)', 'remaining duration (days)', 'remaining days'],
  note: ['note', 'notes', 'remarks', 'comment', 'comments'],
};
const HEADN = Object.fromEntries(Object.entries(HEAD).map(([k, v]) => [k, v.map(norm)]));
// The export's history sheet (one row per old update), and the tabs of the full tracking sheet that only repeat other tabs.
const SKIP_SHEETS = new Set(['all updates', 'exdaily', 'group activities', 'workshop mh (raceways)', 'workshop pits (infra)']);
// The Buildings tab of the full tracking sheet: "Activity ID_DIV" twice (the last one is the P6 ID), % as 0..1, "-" for no
// date, and expected dates in the same columns as actual ones.
const BLD = { id: norm('Activity ID_DIV'), s: norm('(Actual / Expected)Start'), f: norm('(Actual / Expected)Finish'), p: norm('Actual%') };
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = n => String(n).padStart(2, '0');
const localISO = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayISO = () => localISO(new Date());

// Excel cell -> 'YYYY-MM-DD' | null (blank) | undefined (not a date)
function toDate(cell) {
  if (!cell || cell.v == null || cell.v === '') return null;
  const v = cell.v;
  if (v instanceof Date && v.getFullYear() < 2000) return null; // a 0 formatted as a date
  if (v instanceof Date) return isNaN(v) ? undefined : localISO(new Date(v.getTime() + 30000)); // SheetJS dates can be a few seconds early
  if (typeof v === 'number') { // date serial that was not formatted as a date
    if (v < 20000 || v > 80000) return undefined;
    return localISO(new Date(Math.round((v - 25569) * 86400000) + new Date().getTimezoneOffset() * 60000));
  }
  let s = String(v).trim().replace(/\s*[A*]$/i, '').trim(); // P6 marks actual dates "03-Dec-26 A"
  if (!s || s === '-') return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return mk(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-\s/.]([A-Za-z]{3})[A-Za-z]*[-\s/.,]*(\d{2,4})/);
  if (m && MON[m[2].toLowerCase()]) return mk(yr(m[3]), MON[m[2].toLowerCase()], +m[1]);
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/); // day first (Saudi / UK style)
  if (m) return mk(yr(m[3]), +m[2], +m[1]);
  return undefined;
}
const yr = y => y.length === 2 ? 2000 + Number(y) : Number(y);
function mk(y, mo, d) {
  const t = new Date(y, mo - 1, d);
  return t.getFullYear() === y && t.getMonth() === mo - 1 && t.getDate() === d ? `${y}-${pad(mo)}-${pad(d)}` : undefined;
}
// Excel cell -> percent 0..100 | null | undefined. fraction: the column holds 0..1 (tracking sheets).
function toPct(cell, fraction) {
  if (!cell || cell.v == null || cell.v === '') return null;
  let v = cell.v, frac = fraction || /%/.test(cell.z || '');
  if (typeof v === 'string') {
    const s = v.trim(); if (!s) return null;
    if (s.endsWith('%')) { v = Number(s.slice(0, -1)); frac = false; } else v = Number(s);
  }
  if (typeof v !== 'number' || !isFinite(v)) return undefined;
  if (fraction && v > 1.0001 && !/%/.test(cell.z || '')) frac = false; // typed 45 in a fraction column
  return Math.round((frac ? v * 100 : v) * 10) / 10;
}
const toNum = cell => {
  if (!cell || cell.v == null || cell.v === '') return null;
  const n = Number(String(cell.v).trim());
  return isFinite(n) ? n : undefined;
};
const text = cell => cell && cell.v != null ? String(cell.v instanceof Date ? localISO(cell.v) : cell.v).trim() : '';

function sheetRows(ws) {
  if (!ws || !ws['!ref']) return { rows: [], r0: 0 };
  const R = XLSX.utils.decode_range(ws['!ref']);
  const rows = [];
  for (let r = R.s.r; r <= R.e.r; r++) {
    const row = [];
    for (let c = 0; c <= R.e.c; c++) row.push(ws[XLSX.utils.encode_cell({ r, c })]);
    rows.push(row);
  }
  return { rows, r0: R.s.r };
}

// Latest non-rejected update (pending ones too) per activity / element, else the P6 / tracking-sheet value.
function currentFn(ctx) {
  const latest = new Map();
  for (const e of ctx.entries || []) {
    if (e.review_status === 'rejected') continue;
    const k = e.element_id ? `${e.activity_id}|${e.element_id}` : e.activity_id;
    if (!latest.has(k)) latest.set(k, e);
  }
  for (const [k, e] of latest) if (supersededIn(e, ctx)) latest.delete(k);
  return (actId, el) => {
    const e = latest.get(el ? `${actId}|${el.k}` : actId);
    const rd = el ? null : ctx.acts.get(actId)?.rd ?? null; // P6's remaining duration (days)
    if (e) return { p: Number(e.pct_complete), s: e.actual_start || null, f: e.actual_finish || null, rem: e.remaining_days ?? rd, src: 'site update' };
    if (el) { const b = el.a.find(x => x[0] === actId) || []; return { p: Number(b[2] || 0), s: b[3] || null, f: b[4] || null, rem: null, src: 'tracking sheet' }; }
    const a = ctx.acts.get(actId); return { p: Number(a?.p || 0), s: a?.as || null, f: a?.af || null, rem: rd, src: 'P6' };
  };
}

// Reads the workbook and works out what would change. Nothing is saved here.
export function analyse(wb, ctx, { progressDate = todayISO() } = {}) {
  const cur = currentFn(ctx);
  const items = []; // every data row looked at: { sheet, row, actId, elId, elName, status: change|same|error|skip, msg[], old, neu }
  const seen = new Map();
  const sheetsUsed = [];
  const tracking = ctx.tracking || [];

  const check = (it, v, old) => {
    // Blank cells keep the current value (an import never clears a date).
    const neu = { p: v.p ?? old.p, s: v.s ?? old.s, f: v.f ?? old.f, rem: v.rem ?? null };
    it.old = old; it.neu = neu;
    if (v.p === undefined) return err(it, '% complete is not a number');
    if (v.s === undefined) return err(it, 'Actual start is not a date');
    if (v.f === undefined) return err(it, 'Actual finish is not a date');
    if (v.rem === undefined || (neu.rem != null && (neu.rem < 0 || neu.rem > 2000))) return err(it, 'Remaining duration must be 0 to 2000 days');
    if (neu.p < 0 || neu.p > 100) return err(it, '% complete must be 0 to 100');
    if (neu.f && !neu.s) return err(it, 'Actual finish without an actual start');
    if (neu.s && neu.f && neu.f < neu.s) return err(it, 'Actual finish is before actual start');
    if (neu.s && neu.s > progressDate) return err(it, `Actual start ${neu.s} is after the progress date`);
    if (neu.f && neu.f > progressDate) return err(it, `Actual finish ${neu.f} is after the progress date`);
    if (neu.p > 0 && !neu.s) return err(it, '% complete above 0 needs an actual start');
    const same = Math.abs(neu.p - old.p) < 0.05 && (neu.s || null) === (old.s || null) && (neu.f || null) === (old.f || null) && (neu.rem == null || neu.rem === old.rem);
    if (same) { it.status = 'same'; return; }
    it.status = 'change';
    if (neu.p < old.p - 0.05) { it.lower = true; it.msg.push(`Lowers % complete (now ${old.p}%)`); }
    if (old.f && neu.f !== old.f) it.msg.push('Changes the actual finish');
    if (old.s && neu.s !== old.s) it.msg.push('Changes the actual start');
    if (neu.f && neu.p < 100) it.msg.push('Has a finish date but is below 100%');
    if (neu.p >= 100 && !neu.f) it.msg.push('100% but no actual finish');
  };
  const err = (it, m) => { it.status = 'error'; it.msg.unshift(m); };
  // Per tracking tab: the values each element row may already hold (tracking sheet, or any site update of it).
  const sig3 = v => `${v.s || ''}|${v.f || ''}|${v.p == null ? '' : Math.round(v.p * 10) / 10}`;
  let known = null;
  const untouched = () => {
    if (known) return known;
    const m = known = new Map(), add = (k, v) => { if (!m.has(k)) m.set(k, new Set()); m.get(k).add(sig3(v)); };
    for (const T of tracking) for (const r of T.rows) add(`${r[T.cols.act]}|${r[T.cols.el]}`, { s: r[T.cols.s]?.d, f: r[T.cols.f]?.d, p: r[T.cols.p] == null ? null : Number(r[T.cols.p]) * 100 });
    for (const e of ctx.entries || []) if (e.element_id) add(`${e.activity_id}|${e.element_id}`, { s: e.actual_start, f: e.actual_finish, p: Number(e.pct_complete) });
    return m;
  };
  const dup = (it, key, sig) => {
    const prev = seen.get(key);
    if (!prev) { seen.set(key, { it, sig }); return false; }
    if (prev.sig === sig) { items.splice(items.indexOf(it), 1); return true; } // the same row again (the export's Progress sheet repeats TASK)
    it.status = 'skip';
    it.msg.push(`Also in ${prev.it.sheet} row ${prev.it.row} with other values; that row is used`);
    return true;
  };

  for (const name of wb.SheetNames) {
    if (SKIP_SHEETS.has(norm(name))) continue;
    const { rows, r0 } = sheetRows(wb.Sheets[name]);
    // 1) A tracking tab (Infra / Raceways): its header row matches tracking.json.
    let T = null, hr = -1;
    for (const t of [...tracking].sort((x, y) => (y.tab === name) - (x.tab === name))) { // same tab name first
      for (let r = 0; r < Math.min(rows.length, 12) && hr < 0; r++) {
        const h = rows[r].map(c => norm(text(c)));
        if (['act', 'el', 's', 'f', 'p'].every(k => h[t.cols[k]] === norm(t.head[t.cols[k]]))) { T = t; hr = r; }
      }
      if (T) break;
    }
    if (T) {
      sheetsUsed.push(`${name} (elements)`);
      for (let r = hr + 1; r < rows.length; r++) {
        const row = rows[r], actId = text(row[T.cols.act]), elId = text(row[T.cols.el]);
        if (!actId && !elId) continue;
        const it = { sheet: name, row: r0 + r + 1, actId, elId, msg: [] };
        items.push(it);
        const v = { s: toDate(row[T.cols.s]), f: toDate(row[T.cols.f]), p: toPct(row[T.cols.p], true), rem: null };
        // A row as the export writes it (tracking-sheet values, or a site update) is not an edit: leave it alone.
        if (untouched().get(`${actId}|${elId}`)?.has(sig3(v))) { items.pop(); continue; }
        const el = ctx.net.byKey.get(elId);
        if (!el && /^HRSG-1\d-(OILY|STOR)-\w+ZoneG1\d-(LINES|MH-CH)$/.test(elId)) { it.status = 'skip'; it.msg.push('One row for the whole zone: the app follows its pipes and chambers one by one. Update them in the app.'); continue; }
        if (!el) { err(it, `Element "${elId}" is not in the app's ${PROJECT.name} list`); continue; }
        it.elName = el.n;
        if (!el.a.some(x => x[0] === actId)) { err(it, `Activity ${actId} is not linked to this element in the app`); continue; }
        if (dup(it, `${actId}|${elId}`, JSON.stringify(v))) continue;
        check(it, v, cur(actId, el));
      }
      continue;
    }
    // 2) An activity sheet: a header row with "Activity ID" and at least one progress column.
    let cols = null;
    for (let r = 0; r < Math.min(rows.length, 12) && !cols; r++) {
      const h = rows[r].map(c => norm(text(c)));
      const find = k => h.findIndex(x => HEADN[k].includes(x));
      if (Object.values(BLD).every(x => h.includes(x))) { cols = { id: h.lastIndexOf(BLD.id), s: h.indexOf(BLD.s), f: h.indexOf(BLD.f), p: h.indexOf(BLD.p), rem: -1, note: -1, bld: true }; hr = r; break; }
      const c = { id: find('id'), s: find('s'), f: find('f'), p: find('p'), rem: find('rem'), note: find('note') };
      if (c.id >= 0 && (c.s >= 0 || c.f >= 0 || c.p >= 0)) { cols = c; hr = r; }
    }
    if (!cols) continue;
    sheetsUsed.push(name);
    for (let r = hr + 1; r < rows.length; r++) {
      const row = rows[r], actId = text(row[cols.id]);
      if (!actId || HEADN.id.includes(norm(actId))) continue; // blank or a second title row (P6: field names, then captions)
      const it = { sheet: name, row: r0 + r + 1, actId, elId: '', msg: [] };
      items.push(it);
      const a = ctx.acts.get(actId);
      if (!a) { err(it, `Activity ${actId} is not in the ${PROJECT.name} activity list`); continue; }
      if (ctx.net.byAct.has(actId)) {
        if (seen.has(actId)) { items.pop(); continue; }
        seen.set(actId, { it, sig: 'net' });
        it.status = 'skip';
        it.msg.push(`Network activity: its % comes from its ${ctx.net.byAct.get(actId).length} elements. Update the elements in the Infra / Raceways tabs.`);
        continue;
      }
      const v = {
        s: cols.s >= 0 ? toDate(row[cols.s]) : null, f: cols.f >= 0 ? toDate(row[cols.f]) : null,
        p: cols.p >= 0 ? toPct(row[cols.p], !!cols.bld) : null, rem: cols.rem >= 0 ? toNum(row[cols.rem]) : null,
      };
      if (cols.bld) { // expected dates are not progress
        if (!v.p) { v.s = null; v.f = null; } else if (v.p < 100) v.f = null;
        if (!v.p && !cur(actId, null).p) { items.pop(); continue; }
      }
      it.note = cols.note >= 0 ? text(row[cols.note]).slice(0, 500) : '';
      if (dup(it, actId, JSON.stringify(v))) continue;
      check(it, v, cur(actId, null));
      // Buildings tab: the sheet's own dates often differ from P6's by a few days. Without a different % that is not progress.
      if (cols.bld && it.status === 'change' && Math.abs(it.neu.p - it.old.p) < 0.05 && it.old.src === 'P6') { it.status = 'same'; it.msg = []; }
      // P6 keeps the remaining duration of a finished activity at 0: not a change by itself.
      if (it.status === 'change' && it.neu.f && it.neu.rem === 0 && Math.abs(it.neu.p - it.old.p) < 0.05 && it.neu.s === it.old.s && it.neu.f === it.old.f) it.status = 'same';
    }
  }
  const count = st => items.filter(i => i.status === st).length;
  return { items, sheetsUsed, progressDate, n: { change: count('change'), same: count('same'), error: count('error'), skip: count('skip'), lower: items.filter(i => i.lower).length } };
}

// Saves the changes as site updates. Returns the number saved.
export async function save(res, { supa, userId, fileName, skipLower = true, approve = false, onProgress = () => {} }) {
  const pick = res.items.filter(i => i.status === 'change' && !(skipLower && i.lower));
  const today = todayISO();
  const at = res.progressDate >= today ? new Date().toISOString() : new Date(res.progressDate + 'T12:00:00').toISOString();
  const uuid = () => crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16); });
  const rows = pick.map(i => ({
    id: uuid(), activity_id: i.actId, element_id: i.elId || null, user_id: userId,
    actual_start: i.neu.s || null, actual_finish: i.neu.f || null, pct_complete: i.neu.p,
    remaining_days: i.neu.f ? (i.neu.rem != null ? 0 : null) : i.neu.rem,
    note: `Imported from Excel (${fileName}, ${i.sheet} row ${i.row})${i.note ? ': ' + i.note : ''}`.slice(0, 1000),
    photo_paths: [], recorded_at: at, project: PID,
  }));
  let done = 0;
  for (let k = 0; k < rows.length; k += 500) {
    onProgress(`Saving ${Math.min(k + 500, rows.length)} of ${rows.length}…`);
    const { error } = await supa.from('progress_entries').upsert(rows.slice(k, k + 500), { onConflict: 'id', ignoreDuplicates: true });
    if (error) throw new Error(`Saved ${done} of ${rows.length}, then: ${error.message}`);
    done += rows.slice(k, k + 500).length;
  }
  if (approve && rows.length) {
    const patch = { review_status: 'approved', reviewed_by: userId, reviewed_at: new Date().toISOString(), review_note: 'Approved on Excel import' };
    for (let k = 0; k < rows.length; k += 200) {
      onProgress(`Approving ${Math.min(k + 200, rows.length)} of ${rows.length}…`);
      const { error } = await supa.from('progress_entries').update(patch).in('id', rows.slice(k, k + 200).map(r => r.id));
      if (error) throw new Error(`All ${done} saved (waiting for review), but approving failed: ${error.message}`);
    }
  }
  return { saved: done, rows };
}

// Check report: every row read, with what happens to it.
export function reportWorkbook(res, fileName) {
  const st = { change: 'Will import', same: 'No change', error: 'Error (not imported)', skip: 'Skipped' };
  const aoa = [['Sheet', 'Row', 'Activity ID', 'Element ID', 'Element', 'Result', 'Message',
    'Start now', 'Finish now', '% now', 'Start in file', 'Finish in file', '% in file', 'Remaining duration (d)']];
  for (const i of res.items) aoa.push([i.sheet, i.row, i.actId, i.elId || '', i.elName || '', i.lower ? 'Lowers % (check)' : st[i.status], i.msg.join('; '),
    i.old?.s || '', i.old?.f || '', i.old?.p ?? '', i.neu?.s || '', i.neu?.f || '', i.neu?.p ?? '', i.neu?.rem ?? '']);
  const wb = XLSX.utils.book_new(), ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [18, 6, 22, 26, 22, 16, 60, 11, 11, 7, 11, 11, 7, 10].map(w => ({ wch: w }));
  XLSX.utils.book_append_sheet(wb, ws, 'Import check');
  XLSX.writeFile(wb, `Import check - ${fileName.replace(/\.[^.]+$/, '')}.xlsx`);
}

// Template: every activity tracked per activity (not network), with its current progress, ready to fill in.
export function templateWorkbook(ctx) {
  const cur = currentFn(ctx);
  const xd = d => d ? new Date(d + 'T00:00:00') : null;
  const aoa = [['Activity ID', 'Activity Name', 'Area', 'Building', 'Trade', 'Actual Start', 'Actual Finish', '% Complete', 'Remaining Duration', 'Note']];
  for (const a of [...ctx.actList].sort((x, y) => x.id.localeCompare(y.id))) {
    if (ctx.net.byAct.has(a.id)) continue;
    const c = cur(a.id, null);
    aoa.push([a.id, a.n, a.a, a.b, a.t, xd(c.s), xd(c.f), c.p, null, null]);
  }
  const wb = XLSX.utils.book_new(), ws = XLSX.utils.aoa_to_sheet(aoa, { cellDates: true, dateNF: 'dd-mmm-yy' });
  ws['!cols'] = [22, 50, 16, 26, 18, 12, 12, 11, 12, 30].map(w => ({ wch: w }));
  XLSX.utils.book_append_sheet(wb, ws, 'Progress import');
  XLSX.writeFile(wb, `${PROJECT.name} progress import template ${todayISO()}.xlsx`, { cellDates: true });
}

// ---------- Screen (in the page's #sheet dialog) ----------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fd = d => d ? new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit' }) : '–';
const diff = (o, n, f = x => x) => (o ?? null) === (n ?? null) ? `<span class="sub">${f(n)}</span>` : `<span class="sub"><s>${f(o)}</s></span> <b>${f(n)}</b>`;

// getCtx: async () => ctx (loads entries, tracking...). canApprove: reviewer/admin. onDone: after saving.
export function openImport({ supa, userId, getCtx, canApprove = false, onDone = () => {} }) {
  const sheet = document.getElementById('sheet');
  let res = null, fileName = '', ctx = null;
  sheet.classList.remove('peek');
  sheet.innerHTML = `<div class="head"><div style="flex:1"><h2>Import progress from Excel</h2><div class="hint">${esc(PROJECT.name)}</div></div><button class="close" type="button" aria-label="Close">×</button></div>
    <div class="body imp">
      <div class="hint">Use your <b>tracking sheet</b> (Buildings, raceways and infra tabs), the P6 file from <b>Export</b> (TASK sheet and the Infra / Raceways tabs), a P6 activity export, or the template below. Any sheet with an <b>Activity ID</b> column and <b>Actual Start</b>, <b>Actual Finish</b> or <b>% Complete</b> is read; manholes, pipes and other network elements are read from the tracking tabs. Blank cells keep the current value. Only rows that differ from the current progress are saved, as updates waiting for review.</div>
      <label class="field">Progress date (recorded on)<input type="date" id="impDate" value="${todayISO()}" max="${todayISO()}"></label>
      <label class="field">Excel file<input type="file" id="impFile" accept=".xlsx,.xlsm,.xls,.csv"></label>
      <div><button class="btn" id="impTpl" type="button">Download template</button></div>
      <div id="impOut"></div>
    </div>`;
  sheet.querySelector('.close').onclick = () => sheet.close();
  sheet.showModal();
  const out = sheet.querySelector('#impOut');
  const ensureCtx = async () => { if (!ctx) { out.innerHTML = '<div class="hint">Loading the current progress…</div>'; ctx = await getCtx(); } return ctx; };
  sheet.querySelector('#impTpl').onclick = async () => { try { templateWorkbook(await ensureCtx()); out.innerHTML = ''; } catch (e) { out.innerHTML = `<div class="err">${esc(e.message)}</div>`; } };
  const run = async () => {
    const f = sheet.querySelector('#impFile').files[0];
    if (!f) return;
    fileName = f.name;
    try {
      await ensureCtx();
      out.innerHTML = '<div class="hint">Reading the file…</div>';
      const wb = XLSX.read(await f.arrayBuffer(), { cellDates: true, cellNF: true });
      res = analyse(wb, ctx, { progressDate: sheet.querySelector('#impDate').value || todayISO() });
      show();
    } catch (e) { out.innerHTML = `<div class="err">Could not read the file: ${esc(e.message)}</div>`; }
  };
  sheet.querySelector('#impFile').onchange = run;
  sheet.querySelector('#impDate').onchange = () => { if (res) run(); };

  function show() {
    const n = res.n;
    if (!res.sheetsUsed.length) { out.innerHTML = '<div class="err">No sheet with an "Activity ID" column and progress columns (Actual Start, Actual Finish, % Complete) was found, and no Infra / Raceways tracking tab.</div>'; return; }
    const changes = res.items.filter(i => i.status === 'change');
    const probs = res.items.filter(i => i.status === 'error' || i.status === 'skip');
    out.innerHTML = `<div class="hint">Read: ${res.sheetsUsed.map(esc).join(', ')}.</div>
      <div class="impk"><span><b>${n.change.toLocaleString()}</b> to import</span><span><b>${n.same.toLocaleString()}</b> no change</span>
        <span class="${n.error ? 'bad' : ''}"><b>${n.error.toLocaleString()}</b> errors</span><span><b>${n.skip.toLocaleString()}</b> skipped</span>${n.lower ? `<span class="bad"><b>${n.lower}</b> lower the %</span>` : ''}</div>
      ${n.lower ? '<label class="check"><input type="checkbox" id="impSkipLow" checked> Leave out rows that would lower % complete</label>' : ''}
      ${canApprove ? '<label class="check"><input type="checkbox" id="impApprove"> Approve them right away (otherwise they wait in Review updates)</label>' : ''}
      <div class="impbtns"><button class="btn primary" id="impGo" type="button" ${n.change ? '' : 'disabled'}>Import ${n.change.toLocaleString()} update${n.change === 1 ? '' : 's'}</button>
        <button class="btn" id="impRep" type="button">Download check report</button></div>
      <div id="impMsg" class="hint"></div>
      ${changes.length ? `<h3>Changes${changes.length > 300 ? ' (first 300; all are in the check report)' : ''}</h3>
      <div class="impwrap"><table class="imptab"><thead><tr><th>Activity / element</th><th>Start</th><th>Finish</th><th>%</th><th>Note</th></tr></thead><tbody>
      ${changes.slice(0, 300).map(i => `<tr class="${i.lower ? 'low' : ''}"><td><b>${esc(i.actId)}</b>${i.elId ? `<div class="sub">${esc(i.elName || i.elId)}</div>` : `<div class="sub">${esc(ctx.acts.get(i.actId)?.n || '')}</div>`}</td>
        <td>${diff(i.old.s, i.neu.s, fd)}</td><td>${diff(i.old.f, i.neu.f, fd)}</td><td>${diff(i.old.p, i.neu.p, x => x + '%')}</td><td class="sub">${esc(i.msg.join('; '))}</td></tr>`).join('')}
      </tbody></table></div>` : ''}
      ${probs.length ? `<h3>Errors and skipped rows${probs.length > 200 ? ' (first 200)' : ''}</h3>
      <div class="impwrap"><table class="imptab"><thead><tr><th>Sheet / row</th><th>Activity / element</th><th>Reason</th></tr></thead><tbody>
      ${probs.slice(0, 200).map(i => `<tr><td>${esc(i.sheet)} <span class="sub">row ${i.row}</span></td><td>${esc(i.actId)}${i.elId ? `<div class="sub">${esc(i.elId)}</div>` : ''}</td><td class="${i.status === 'error' ? 'bad' : 'sub'}">${esc(i.msg.join('; '))}</td></tr>`).join('')}
      </tbody></table></div>` : ''}`;
    out.querySelector('#impRep').onclick = () => reportWorkbook(res, fileName);
    const skipBox = out.querySelector('#impSkipLow'), go = out.querySelector('#impGo');
    const label = () => { const k = n.change - (skipBox?.checked ? n.lower : 0); go.textContent = `Import ${k.toLocaleString()} update${k === 1 ? '' : 's'}`; go.disabled = !k; };
    if (skipBox) { skipBox.onchange = label; label(); }
    go.onclick = async () => {
      const msg = out.querySelector('#impMsg');
      go.disabled = true;
      try {
        const r = await save(res, { supa, userId, fileName, skipLower: skipBox ? skipBox.checked : true, approve: out.querySelector('#impApprove')?.checked, onProgress: t => { msg.textContent = t; } });
        const approved = out.querySelector('#impApprove')?.checked;
        msg.innerHTML = `<b>${r.saved.toLocaleString()} update${r.saved === 1 ? '' : 's'} saved${approved ? ' and approved' : ', waiting for review'}.</b>`;
        res.items.forEach(i => { if (i.status === 'change') i.status = 'done'; });
        onDone(r);
      } catch (e) { msg.innerHTML = `<span class="bad">${esc(e.message)}</span>`; go.disabled = false; }
    };
  }
}
