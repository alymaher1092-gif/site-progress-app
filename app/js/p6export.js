import { PROJECT, supersededIn } from './project.js';
import { piece } from './dashboard.js';
// P6 export: the Excel file for the P6 update, shared by the office page and the phone app (admin).
// ctx = { entries (newest first), actList, acts (Map id -> activity), dataDate, net {byAct, byKey, dataDate}, names (Map user id -> name) }
const isoDay = d => new Date(new Date(d).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

export function makeExporter(S) {
const act = e => S.acts.get(e.activity_id) || { n: '(not in activity list)', a: '', b: '', t: '' };
const elName = e => e.element_id ? (S.net.byKey.get(e.element_id)?.n || e.element_id) : '';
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
  for (const [k, e] of m) if (supersededIn(e, S)) m.delete(k); // older than the P6 / tracking-sheet data and behind it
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

// When the progress was made: one piece per element (or one for the activity), for the dashboard's months and data date.
function segsOf(a, latest) {
  const from = (e, v) => e ? { pct: Number(e.pct_complete), start: e.actual_start, finish: e.actual_finish, at: e.recorded_at } : v;
  const els = S.net.byAct.get(a.id);
  if (!els) return [piece(from(latest.get(a.id), { pct: a.p, start: a.as, finish: a.af }), 1, a, S.dataDate)];
  const bases = els.map(el => el.a.find(x => x[0] === a.id)), sum = bases.reduce((t, b) => t + (b[1] || 0), 0);
  return els.map((el, i) => piece(from(latest.get(`${a.id}|${el.k}`), { pct: bases[i][2], start: bases[i][3], finish: bases[i][4] }),
    sum ? (bases[i][1] || 0) / sum : 1 / els.length, a, S.net.dataDate));
}

function p6Status(e) { return e.actual_finish ? 'Completed' : e.actual_start ? 'In Progress' : 'Not Started'; }
const xdate = d => d ? new Date(d + 'T08:00:00') : null; // 08:00 = typical P6 day start
const day = d => d ? new Date(d + 'T00:00:00') : null; // tracking sheets hold plain dates

function exportExcel({ upTo, includePending, onlyChanged }) {
  const latest = latestByActivity({ includePending, upTo });
  let rows = S.actList.map(a => ({ a, st: stateFor(a, latest) })).filter(r => r.st.upd)
    .map(({ a, st }) => ({ a, st, e: { activity_id: a.id, pct_complete: st.p, actual_start: st.s, actual_finish: st.f, user_id: st.last?.user_id, recorded_at: st.last?.recorded_at, review_status: st.last?.review_status, remaining_days: st.elements ? null : st.last?.remaining_days ?? null, note: st.elements ? `Rolled up from ${st.elements} elements` : (st.last?.note || '') } }));
  if (onlyChanged) rows = rows.filter(({ e, a }) => Number(e.pct_complete) !== Number(a.p) || (e.actual_start || null) !== (a.as || null) || (e.actual_finish || null) !== (a.af || null));
  rows.sort((x, y) => x.e.activity_id.localeCompare(y.e.activity_id));

  // P6 spreadsheet import layout: sheet TASK, row 1 = P6 field names, row 2 = captions, one row per activity.
  // Only the fields being updated are included (Activity ID identifies the row; no WBS, so nothing moves).
  // Remaining duration (days): the value entered on site; 0 when finished; otherwise P6's own value from the update XER (unchanged).
  const remOf = (e, a) => e.actual_finish ? 0 : e.remaining_days ?? a.rd ?? null;
  const task = [
    ['task_code', 'status_code', 'act_start_date', 'act_end_date', 'complete_pct', 'remain_drtn_hr_cnt'],
    ['Activity ID', 'Activity Status', 'Actual Start', 'Actual Finish', 'Activity % Complete', 'Remaining Duration'],
    ...rows.map(({ e, a }) => [e.activity_id, p6Status(e), xdate(e.actual_start), xdate(e.actual_finish), Number(e.pct_complete), remOf(e, a)]),
  ];
  const progress = [
    ['Activity ID', 'Activity Name', 'Area', 'Building', 'Trade', 'Actual Start', 'Actual Finish', '% Complete', 'Remaining Duration (d, from site)',
      'P6 % (before)', 'P6 Actual Start (before)', 'P6 Actual Finish (before)', 'Planned Qty', 'Unit', 'Recorded By', 'Recorded At', 'Review Status', 'Note'],
    ...rows.map(({ e, a }) => [e.activity_id, a.n, a.a, a.b, a.t, xdate(e.actual_start), xdate(e.actual_finish), Number(e.pct_complete), e.remaining_days ?? null,
      a.p ?? null, xdate(a.as), xdate(a.af), a.q ?? null, a.u || '', S.names.get(e.user_id) || '', e.recorded_at ? new Date(e.recorded_at) : null, e.review_status || '', e.note || '']),
  ];
  const inPeriod = S.entries.filter(e => !upTo || isoDay(e.recorded_at) <= upTo);
  const allRows = [
    ['Recorded At', 'Recorded By', 'Activity ID', 'Element', 'Activity Name', 'Area', 'Building', 'Trade', 'Actual Start', 'Actual Finish', '% Complete', 'Remaining Duration (d)',
      'Photos', 'Latitude', 'Longitude', 'GPS accuracy (m)', 'Note', 'Review Status', 'Review Note'],
    ...inPeriod.map(e => { const a = act(e); return [new Date(e.recorded_at), S.names.get(e.user_id) || '', e.activity_id, elName(e), a.n, a.a, a.b, a.t,
      xdate(e.actual_start), xdate(e.actual_finish), Number(e.pct_complete), e.remaining_days ?? null, e.photo_paths?.length || 0, e.lat, e.lng, e.gps_accuracy_m, e.note || '', e.review_status, e.review_note || '']; }),
  ];

  const wb = XLSX.utils.book_new();
  // Updated tracking sheets (same layout as the tracking workbooks), per element and activity.
  const trackTabs = (S.tracking || []).map(T => {
    const aoa = [...T.top, T.head];
    let changed = 0;
    const toCell = v => v && typeof v === 'object' && v.d ? new Date(v.d + 'T00:00:00') : v;
    for (const r of T.rows) {
      const row = T.head.map((_, i) => toCell(r[i] ?? null));
      const e = latest.get(`${r[T.cols.act]}|${r[T.cols.el]}`);
      if (e) {
        row[T.cols.s] = day(e.actual_start); row[T.cols.f] = day(e.actual_finish);
        row[T.cols.p] = Math.min(100, Number(e.pct_complete)) / 100; changed++;
      }
      aoa.push(row);
    }
    const ws = XLSX.utils.aoa_to_sheet(aoa, { cellDates: true, dateNF: 'dd-mmm-yy' });
    const first = T.top.length + 2; // first data row (1-based)
    T.rows.forEach((_, i) => {
      const rn = first + i;
      for (const [c, f] of Object.entries(T.formulas)) ws[XLSX.utils.encode_cell({ r: rn - 1, c: Number(c) })] = { t: 'n', f: f.slice(1).replaceAll('{r}', rn) };
      const pc = ws[XLSX.utils.encode_cell({ r: rn - 1, c: T.cols.p })]; if (pc) pc.z = '0%';
    });
    ws['!cols'] = T.head.map(h => ({ wch: Math.min(40, Math.max(9, String(h || '').length + 2)) }));
    return { ws, name: T.tab, changed };
  });
  const add = (aoa, name, widths) => {
    const ws = XLSX.utils.aoa_to_sheet(aoa, { cellDates: true, dateNF: 'dd-mmm-yy' });
    ws['!cols'] = widths.map(w => ({ wch: w }));
    XLSX.utils.book_append_sheet(wb, ws, name);
  };
  add(task, 'TASK', [22, 14, 14, 14, 12, 12]);
  for (const t of trackTabs) XLSX.utils.book_append_sheet(wb, t.ws, t.name);
  add(progress, 'Progress', [22, 50, 18, 26, 18, 12, 12, 10, 12, 10, 12, 12, 10, 6, 18, 16, 12, 40]);
  add(allRows, 'All updates', [16, 18, 22, 22, 50, 18, 26, 18, 12, 12, 10, 10, 8, 11, 11, 8, 40, 12, 30]);
  XLSX.writeFile(wb, `${PROJECT.name} P6 progress update ${upTo || isoDay(new Date())}.xlsx`, { cellDates: true });
  return rows.length;
}


return { latestByActivity, stateFor, segsOf, exportExcel };
}
