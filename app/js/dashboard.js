import { lsKey } from './project.js';
// Dashboard, shared by the phone app and the office page.
// 1) Whole project, value of work: planned to date from the baseline (value x elapsed share of
//    baseline dates) against earned (value x current %).
//    Both are read up to the project's data date (js/datadate.js); so is everything below.
// 2) The agreed monthly lookahead target: increment from the start-of-month % to the target %,
//    planned to date spread over the lookahead dates, actual = increment earned so far.
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = d => d ? new Date(d + (d.length === 10 ? 'T00:00:00' : '')).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '–';
const pc = v => (Math.round(v * 10) / 10) + '%';
const dayCache = new Map(); // the same few hundred days come back for thousands of activities
const dayMs = d => { let t = dayCache.get(d); if (t === undefined) dayCache.set(d, t = new Date(d + 'T00:00:00').getTime()); return t; };
function shareElapsed(start, finish, todayEnd) {
  if (!start || !finish) return 0;
  const s0 = dayMs(start), f0 = dayMs(finish) + 86400000;
  if (todayEnd <= s0) return 0;
  if (todayEnd >= f0) return 1;
  return (todayEnd - s0) / (f0 - s0);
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
  const gap = pPct - aPct;
  return `<div class="drow ${behind ? 'behind' : ''}"><div class="top"><b>${esc(t.k)}</b><span>${unitLabel === '%' ? `<em>${pc(aPct)}</em> of ${pc(pPct)} planned${gap >= 1 ? ` <span class="gap">−${Math.round(gap)} pts</span>` : ''}` : `<em>${sar(t.act)}</em> of ${sar(t.total)}`}</span></div>
    <div class="dbar"><i style="width:${Math.min(100, aPct)}%;${behind ? 'background:var(--warn)' : ''}"></i><s style="left:${Math.min(99.5, pPct)}%"></s></div>
    ${unitLabel === '%' ? '' : `<div class="hint">Planned to date ${sar(t.plan)} · ${t.total ? pc(t.act / t.total * 100) : '–'} of target achieved${behind ? ' · behind plan by ' + sar(t.plan - t.act) : ''}</div>`}</div>`;
}
// ---- baseline helpers (dashboard.json values {id: [value, baseline start, baseline finish]}, mp {id: people per day}) ----
const dayDiff = (a, b) => Math.round((dayMs(a) - dayMs(b)) / 86400000);
// Planned % to date from the baseline, days the current finish is after the baseline finish, average manpower.
export function baselineOf(D, a, today, pct) {
  const v = D?.values?.[a.id];
  if (!v) return null;
  const pl = shareElapsed(v[1], v[2], dayMs(today) + 86400000) * 100;
  const fin = pct >= 99.9 ? (a.af || null) : a.pf;
  return { pl, bs: v[1], bf: v[2], slip: fin && v[2] ? dayDiff(fin, v[2]) : null, mp: D.mp?.[a.id] ?? null,
    behind: pct < 99.9 && pl - pct >= 1 };
}
const monthKey = d => d.slice(0, 7);
function addMonths(m, n) { const t = Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1 + n; return `${Math.floor(t / 12)}-${String(t % 12 + 1).padStart(2, '0')}`; }
// Spread value v evenly over the days start..finish into months (cumulative curve built by the caller).
// With upTo (ms, end of a day) only the days before it are counted; the value per day stays the same.
function spread(acc, v, s, f, upTo = Infinity) {
  if (!v || !s || !f) return;
  const s0 = dayMs(s), f0 = dayMs(f) + 86400000, n = Math.max(1, (f0 - s0) / 86400000), end = Math.min(f0, upTo);
  let m = monthKey(s);
  while (true) {
    const ms = dayMs(m + '-01'), me = dayMs(addMonths(m, 1) + '-01');
    const o = Math.max(0, Math.min(end, me) - Math.max(s0, ms)) / 86400000;
    if (o > 0) acc.set(m, (acc.get(m) || 0) + v * o / n);
    if (me >= end) break;
    m = addMonths(m, 1);
  }
}
// ---- when the actual progress was made ----
// P6 and the updates hold dates and the latest %, not a % for every past month. So each piece of progress is spread
// evenly from its actual start to its actual finish (or, while still open, to the day its % was recorded).
// One piece: p = points of the activity's %, s..e = the days it was made in. x = { pct, start, finish, at (recorded) },
// share = the piece's weight in the activity, base = the day the P6 / tracking-sheet % belongs to.
export function piece(x, share, a, base) {
  const p = Math.min(100, x.pct || 0) * share;
  const e = x.finish || (x.at ? isoLocal(x.at) : x.pct >= 100 && a.af ? a.af : base);
  let s = x.start || a.as || a.ps || e;
  if (s > e) s = e;
  return { p, s, e };
}
const isoLocal = t => { const d = new Date(t); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const MON = m => new Date(m + '-01T00:00:00').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });

// Planned and actual value of work per month. rows = [{ v, bs, bf, segs }]; planned = the whole month, plannedTo = up to the data date.
export function monthlyValues(rows, endMs) {
  const plan = new Map(), planTo = new Map(), act = new Map();
  let total = 0;
  for (const r of rows) {
    total += r.v; spread(plan, r.v, r.bs, r.bf); spread(planTo, r.v, r.bs, r.bf, endMs);
    for (const g of r.segs) spread(act, r.v * g.p / 100, g.s, g.e, endMs);
  }
  const keys = [...new Set([...plan.keys(), ...act.keys()])].sort(), months = [];
  let cp = 0, cpt = 0, ca = 0;
  for (let m = keys[0]; m && m <= keys[keys.length - 1]; m = addMonths(m, 1)) {
    const p = plan.get(m) || 0, pt = planTo.get(m) || 0, ac = act.get(m) || 0;
    cp += p; cpt += pt; ca += ac;
    months.push({ m, plan: p, planTo: pt, act: ac, cumPlan: cp, cumPlanTo: cpt, cumAct: ca });
  }
  return { total, months };
}
function niceMax(v) { const e = 10 ** Math.floor(Math.log10(v || 1)); return [1, 2, 3, 4, 5, 8, 10].map(k => k * e).find(k => k >= v) || 10 * e; }
const p1 = v => v.toFixed(1) + '%';

// Section body: bars per month, the chosen month in figures and by area (or building), and every month as a table.
function monthlyHtml(all, view, today, areas, now) {
  const cur = monthKey(today), endMs = dayMs(today) + 86400000;
  const lastAct = now < today ? monthKey(now) : cur; // no actual yet in the months after this one
  const rows = view.mArea ? all.filter(r => r.a.a === view.mArea) : all;
  const { total, months } = monthlyValues(rows, endMs);
  const pick = `<label class="mfilter">Show <select id="mArea"><option value="">Whole project</option>${areas.map(a => `<option ${a === view.mArea ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select></label>`;
  if (!total || !months.length) return pick + '<div class="empty">No value of work here.</div>';
  const pct = v => v / total * 100;
  const sel = months.find(x => x.m === view.month) || months.find(x => x.m === cur) || (cur < months[0].m ? months[0] : months[months.length - 1]);
  const lastDay = localEnd(sel.m), partial = sel.m === cur && today < lastDay, future = sel.m > lastAct;

  const step = 38, bw = 13, H = 176, T = 10, B = 34, max = niceMax(Math.max(...months.map(x => Math.max(pct(x.plan), pct(x.act)))));
  const y = v => T + (H - T - B) * (1 - v / max), h0 = y(0), W = months.length * step;
  const bar = (x, v, cls) => { const t = y(v), h = h0 - t; if (h < .4) return ''; const r = Math.min(3, h); return `<path class="${cls}" d="M${x},${h0}V${(t + r).toFixed(1)}q0,-${r} ${r},-${r}h${bw - 2 * r}q${r},0 ${r},${r}V${h0}z"/>`; };
  const ticks = [0, max / 2, max];
  const chart = `<div class="mchart"><svg class="maxis" width="34" height="${H}" aria-hidden="true">${ticks.map(v => `<text x="30" y="${y(v) + 3}" text-anchor="end">${+v.toFixed(2)}%</text>`).join('')}</svg>
    <div class="mscroll" tabindex="0" aria-label="Months, scroll sideways"><svg width="${W}" height="${H}" role="group" aria-label="Planned and actual progress for each month">
      ${ticks.map(v => `<line x1="0" x2="${W}" y1="${y(v)}" y2="${y(v)}" class="grid"/>`).join('')}
      ${months.map((x, i) => { const x0 = i * step, on = x === sel, jan = x.m.endsWith('-01') || i === 0;
        return `<g class="mcol${on ? ' on' : ''}" data-month="${x.m}" tabindex="0" role="button" aria-pressed="${on}" aria-label="${MON(x.m)}: planned ${p1(pct(x.plan))}, actual ${x.m > lastAct ? 'not yet' : p1(pct(x.act))}"><title>${MON(x.m)}
Planned ${p1(pct(x.plan))}${x.m > lastAct ? '' : `\nActual ${p1(pct(x.act))}`}</title>
          <rect x="${x0 + 1}" y="0" width="${step - 2}" height="${H}" rx="6" class="hit"/>
          ${bar(x0 + 5, pct(x.plan), 'mp rest')}${bar(x0 + 5, pct(x.planTo), 'mp')}${bar(x0 + 5 + bw + 2, pct(x.act), 'ma')}
          <text x="${x0 + step / 2}" y="${H - 19}" text-anchor="middle">${SHORT(x.m)}</text>
          ${jan ? `<text x="${x0 + step / 2}" y="${H - 6}" text-anchor="middle" class="yr">${x.m.slice(0, 4)}</text>` : ''}</g>`; }).join('')}
    </svg></div></div>
    <div class="dkey"><span><i class="kp"></i>Planned</span><span><i class="kr"></i>Planned after the data date</span><span><i class="ka"></i>Actual</span></div>`;

  // the chosen month, split by area (whole project) or by building (one area)
  const by = new Map(), plan1 = partial ? 'planTo' : 'plan';
  for (const r of rows) {
    const k = (view.mArea ? r.a.b : r.a.a) || 'Other', g = by.get(k) || []; g.push(r); by.set(k, g);
  }
  const split = [...by].map(([k, list]) => { const x = monthlyValues(list, endMs).months.find(z => z.m === sel.m); return { k, plan: x?.[plan1] || 0, act: x?.act || 0 }; })
    .filter(t => t.plan >= 1 || t.act >= 1).sort((a, b) => (b.plan - b.act) - (a.plan - a.act));
  const big = Math.max(1, ...split.map(t => Math.max(t.plan, t.act)));
  const P = sel[plan1], A = sel.act, diff = pct(A - P);
  const fig = (l, v, s, c = '') => `<div class="kpi ${c}"><b>${v}</b><span>${l}</span><span>${s}</span></div>`;
  const shown = split.slice(0, view.mAll ? 999 : 6);
  const month = `<div class="mhead"><b>${MON(sel.m)}</b>${partial ? `<span>up to ${fmtDate(today)}</span>` : ''}</div>
    <div class="kpis mkpis">${fig('Planned', p1(pct(P)), sar(P))}${future ? fig('Actual', '–', sel.m > cur ? 'after the data date' : 'not yet') : fig('Actual', p1(pct(A)), sar(A))}
      ${future ? '' : fig('Difference', (diff > 0 ? '+' : diff < 0 ? '−' : '') + Math.abs(diff).toFixed(1) + ' pts', P ? `${Math.round(A / P * 100)}% of the month's plan` : 'nothing planned', diff >= -0.05 ? 'good' : 'bad')}</div>
    ${partial ? `<div class="hint">Full month planned: ${p1(pct(sel.plan))} (${sar(sel.plan)}).</div>` : ''}
    <div class="qhead">${view.mArea ? 'By building' : 'By area'}${future ? '' : ', largest shortfall first'}</div>
    ${shown.map(t => `<div class="mrow"><div class="top"><b>${esc(t.k)}</b><span>${future ? '' : `<em>${sar(t.act)}</em> of `}${sar(t.plan)} planned</span></div>
      <div class="mbars"><i class="kp" style="width:${t.plan / big * 100}%"></i>${future ? '' : `<i class="ka" style="width:${t.act / big * 100}%"></i>`}</div></div>`).join('') || '<div class="hint">No work planned or done in this month.</div>'}
    ${split.length > 6 ? `<button type="button" class="mmore" id="mAll">${view.mAll ? 'Show fewer' : `Show all ${split.length}`}</button>` : ''}`;

  const table = `<details class="mtable" ${view.mTable ? 'open' : ''}><summary>All months as a table</summary><div class="mtw"><table>
    <thead><tr><th rowspan="2">Month</th><th colspan="3">In the month</th><th colspan="3">Total to date</th></tr><tr><th>Planned</th><th>Actual</th><th>Diff.</th><th>Planned</th><th>Actual</th><th>Diff.</th></tr></thead>
    <tbody>${months.map(x => { const at = x.m === cur, fut = x.m > lastAct, pl = at ? x.planTo : x.plan, cpl = at ? x.cumPlanTo : x.cumPlan;
      const d = (a, b) => { const v = pct(a - b); return `<td class="${v < -0.05 ? 'neg' : ''}">${v > 0.05 ? '+' : v < -0.05 ? '−' : ''}${Math.abs(v).toFixed(1)}</td>`; };
      return `<tr class="${at ? 'now' : fut ? 'fut' : ''}"><td>${SHORT(x.m)} ${x.m.slice(0, 4)}${at && today < localEnd(x.m) ? ` (to ${Number(today.slice(8))})` : ''}</td><td>${p1(pct(pl))}</td>${fut ? '<td>–</td><td>–</td>' : `<td>${p1(pct(x.act))}</td>${d(x.act, pl)}`}<td>${p1(pct(cpl))}</td>${fut ? '<td>–</td><td>–</td>' : `<td>${p1(pct(x.cumAct))}</td>${d(x.cumAct, cpl)}`}</tr>`; }).join('')}</tbody></table></div></details>`;
  return `${pick}${chart}<div class="hint">Tap a month for its figures. % = share of the value of work of ${view.mArea ? esc(view.mArea) : 'the whole project'} (${sar(total)}).</div>${month}${table}
    <div class="hint">Planned is from the baseline dates. Actual is spread evenly between each activity's actual start and finish, because P6 keeps only the latest %, not one for each month.</div>`;
}
const SHORT = m => new Date(m + '-01T00:00:00').toLocaleDateString('en-GB', { month: 'short' }).slice(0, 3);
const localEnd = m => { const d = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0); return `${m}-${String(d.getDate()).padStart(2, '0')}`; };

function sCurve(D, byId, pctOf, today, now, V) {
  const base = new Map(), fc = new Map();
  let total = 0;
  for (const [id, [v, bs, bf]] of Object.entries(D.values)) {
    const a = byId.get(id); if (!a || !v) continue;
    total += v; spread(base, v, bs, bf);
    const p = Math.min(100, pctOf(a));
    spread(fc, v, a.as || a.ps, p >= 99.9 ? (a.af || a.pf) : (a.pf < now && p < 99.9 ? now : a.pf));
  }
  if (!total) return '';
  const months = [...new Set([...base.keys(), ...fc.keys()])].sort();
  const cum = m => { let c = 0; return months.map(k => (c += m.get(k) || 0) / total * 100); };
  const B = cum(base), F = cum(fc), n = months.length;
  const W = 340, H = 170, L = 30, R = 8, T = 10, Bm = 22;
  const x = i => L + (W - L - R) * i / Math.max(1, n - 1), y = v => T + (H - T - Bm) * (1 - v / 100);
  const path = arr => arr.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const ti = months.indexOf(monthKey(today));
  const tx = ti < 0 ? null : x(ti - 1 + (new Date(today + 'T00:00:00').getDate() / 30));
  const act = V.act / total * 100, plNow = V.plan / total * 100;
  // actual to date, month by month, ending at the data date
  const cumA = new Map(V.months.map(x => [x.m, x.cumAct / total * 100]));
  const made = months.map((m, i) => i < ti && cumA.has(m) ? [x(i), y(cumA.get(m))] : null).filter(Boolean);
  if (tx != null) made.push([tx, y(act)]);
  const ticks = months.map((m, i) => (m.endsWith('-01') || i === 0) ? `<text x="${x(i)}" y="${H - 6}" text-anchor="middle">${m.slice(0, 4)}</text><line x1="${x(i)}" x2="${x(i)}" y1="${T}" y2="${H - Bm}" class="grid"/>` : '').join('');
  const grid = [0, 25, 50, 75, 100].map(v => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${L - 4}" y="${y(v) + 3}" text-anchor="end">${v}</text>`).join('');
  return `<svg class="scurve" viewBox="0 0 ${W} ${H}" role="img" aria-label="Planned and forecast progress by month">
      ${grid}${ticks}
      <path d="${path(B)}" class="base"/><path d="${path(F)}" class="fc"/>
      <path d="${made.map(([a, b], i) => `${i ? 'L' : 'M'}${a.toFixed(1)},${b.toFixed(1)}`).join('')}" class="done"/>
      ${tx != null ? `<line x1="${tx}" x2="${tx}" y1="${T}" y2="${H - Bm}" class="today"/><circle cx="${tx}" cy="${y(act)}" r="4" class="act"/>` : ''}
    </svg>
    <div class="dkey"><span><i style="background:var(--head)"></i>Baseline planned</span><span><i style="background:#d98b2b"></i>Current schedule</span><span><i style="background:var(--accent);border-radius:50%"></i>Actual ${pc(act)}</span></div>
    <div class="hint">Baseline planned to ${fmtDate(today)} ${pc(plNow)}, actual ${pc(act)}${act + 0.05 < plNow ? ', ' + Math.round(plNow - act) + ' pts behind' : ''}. The current-schedule line spreads each activity's value over its P6 dates (actual dates once started).</div>`;
}
// Quantities section lines (Aly, 7-Dec): concrete in m3 as one line; insulation in m2 as one line;
// no concrete in m2 / m; no Ladder, Girder (m3), Finishes (m2, m), Metal Works, Fence (m); no "No." section.
const CONCRETE = /^(PC Concrete|RC-Foundation|RC-Wall\/Pedestal|RC -Slab|SOG|Grout)$/;
function qtyLine(t, u, Q) {
  t = t || 'Other';
  if (Q) { // project rules from dashboard.json (Yanbu): concrete trades merged, some trades left out per unit
    if (Q.drop?.[u]?.includes(t)) return null;
    if (u === 'm3' && Q.concrete?.includes(t)) return 'Concrete';
    if (u === 'm2' && Q.insulation && /insulation/i.test(t)) return 'Insulation';
    return ['m3', 'm2', 'm', 'Ton'].includes(u) ? t : null;
  }
  if (u === 'm3') return CONCRETE.test(t) ? 'Concrete' : /^(Ladder|Girder)$/.test(t) ? null : t;
  if (u === 'm2') return /insulation/i.test(t) ? 'Insulation' : (CONCRETE.test(t) || /^RC|Finishes/.test(t)) ? null : t;
  if (u === 'm') return (CONCRETE.test(t) || /^RC|^(Metal Works|Finishes|Fence)$/.test(t)) ? null : t;
  if (u === 'Ton') return t;
  return null;
}
function dashOpen() { try { return JSON.parse(localStorage.getItem(lsKey('dashOpen2')) || '{}'); } catch { return {}; } }

// el: container. o = { D (dashboard.json), byId (Map id -> activity), pctOf(a) = % now, segsOf(a) = pieces (see piece above),
//   today = the data date, now = the real today, setDate() = change the data date (absent when not allowed), dataDate = P6 update,
//   source (text for "actual from ..."), view {split}, onOpen(id) }
export const sar = v => (Math.abs(v) >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : Math.abs(v) >= 1e3 ? Math.round(v / 1e3) + 'k' : Math.round(v)) + ' SAR';
export function renderDash(el, o) {
  const { D, byId, today, view } = o, pctNow = o.pctOf, now = o.now || today;
  const todayEnd = dayMs(today) + 86400000;
  // % at the data date: the current % from today on, otherwise the pieces made by then
  const pctOf = a => today >= now ? pctNow(a) : o.segsOf(a).reduce((t, g) => t + g.p * shareElapsed(g.s, g.e, todayEnd), 0);
  const byToday = today === now ? 'today' : fmtDate(today);
  const ov = [], areaNames = () => [...new Set(ov.map(r => r.a.a).filter(Boolean))].sort();
  for (const [id, [v, bs, bf]] of Object.entries(D.values)) {
    const a = byId.get(id); if (!a) continue;
    ov.push({ a, total: v, plan: v * shareElapsed(bs, bf, todayEnd), act: v * Math.min(100, pctOf(a)) / 100, v, bs, bf, segs: o.segsOf(a) });
  }
  const T = dashRows(ov, () => 'Whole project')[0] || { total: 0, plan: 0, act: 0 };
  const spi = T.plan ? T.act / T.plan : 0;

  const L = D.lookahead;
  const la = L.rows.map(([id, b, p0, t, st, fi, area, eng, trade]) => {
    const a = byId.get(id);
    const cur = a ? Math.min(100, pctOf(a)) : p0;
    const inc = b * (t - p0) / 100;
    return { id, a, area, eng, trade, total: inc, plan: inc * shareElapsed(st, fi, todayEnd), act: Math.max(0, Math.min(inc, b * (cur - p0) / 100)), fi };
  });
  const LT = dashRows(la, () => 'all')[0] || { total: 0, plan: 0, act: 0 };
  const monthName = L.month ? new Date(L.month + '-01T00:00:00').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }) : 'Month';
  const splitKey = { area: r => r.area, eng: r => r.eng, trade: r => r.trade }[view.split];
  const behind = la.filter(r => r.plan - r.act > 1).sort((x, y) => (y.plan - y.act) - (x.plan - x.act)).slice(0, 15);

  // slippage and quantities, from every activity with a baseline
  const slips = [], qty = new Map();
  for (const [id, [v, bs, bf]] of Object.entries(D.values)) {
    const a = byId.get(id); if (!a) continue;
    const p = Math.min(100, pctOf(a));
    if (pctNow(a) < 99.9 && a.pf && bf) slips.push({ a, d: Math.round((dayMs(a.pf) - dayMs(bf)) / 86400000), v, bf });
    const qt = a.q && a.u ? qtyLine(a.t, a.u, D.qty) : null;
    if (qt) {
      const k = qt + '|' + a.u;
      const t = qty.get(k) || { trade: qt, u: a.u, total: 0, plan: 0, act: 0 };
      t.total += a.q; t.plan += a.q * shareElapsed(bs, bf, todayEnd); t.act += a.q * p / 100; qty.set(k, t);
    }
  }
  // Yanbu (Aly, 8-Dec): quantities from the QS master sheet, progress from the matching P6 activities
  let boqAmt = null;
  if (D.boq) {
    qty.clear(); boqAmt = { total: 0, plan: 0, act: 0 };
    const setShare = D.boq.sets.map(ids => {
      let w = 0, pl = 0, ac = 0;
      for (const id of ids) {
        const a = byId.get(id), r = D.values[id]; if (!a || !r) continue;
        const wt = r[0] || 1; w += wt;
        pl += wt * shareElapsed(r[1], r[2], todayEnd); ac += wt * Math.min(100, pctOf(a)) / 100;
      }
      return w ? [pl / w, ac / w] : [0, 0];
    });
    for (const [name, u, q, amt, si] of D.boq.rows) {
      const [sp, sa] = setShare[si] || [0, 0], k = name + '|' + u;
      const t = qty.get(k) || { trade: name, u, total: 0, plan: 0, act: 0 };
      t.total += q; t.plan += q * sp; t.act += q * sa; qty.set(k, t);
      boqAmt.total += amt; boqAmt.plan += amt * sp; boqAmt.act += amt * sa;
    }
  }
  const late30 = slips.filter(r => r.d > 30).length;
  const topSlip = slips.filter(r => r.d > 0).sort((x, y) => (y.d - x.d) || (y.v - x.v)).slice(0, 15);
  const UNITS = ['m3', 'm2', 'm', 'Ton'];
  const qrows = [...qty.values()].filter(t => t.total > 0 && (t.plan >= 1 || t.act >= 1))
    .sort((x, y) => ((UNITS.indexOf(x.u) + 9) % 9 - (UNITS.indexOf(y.u) + 9) % 9) || (y.plan - x.plan));
  const n1 = v => Math.round(v).toLocaleString();
  const bl = D.baseline || {};

  const gapOf = t => t.total ? (t.plan - t.act) / t.total * 100 : 0; // points behind plan
  const areaRows = dashRows(ov, r => r.a.a).sort((x, y) => gapOf(y) - gapOf(x)), late = areaRows.filter(t => gapOf(t) >= 0.1);
  const open = dashOpen();
  const sec = (id, title, body, first = false) => `<details class="section dsec" data-sec="${id}" ${open[id] ?? first ? 'open' : ''}><summary><h3>${title}</h3></summary>${body}</details>`;
  const kpi = (v, l, cls = '') => `<div class="kpi ${cls}"><b>${v}</b><span>${l}</span></div>`;
  el.innerHTML = `<div class="dash">
    <div class="ddbar"><div><span>Data date</span><b>${fmtDate(today)}</b><span>${today === now ? 'today' : today > now ? 'planned to this date, actual to today' : 'planned and actual to this date'}</span></div>${o.setDate ? '<button type="button" id="dDate">Change</button>' : ''}</div>
    <div class="section"><h3>Overall progress (value of work)</h3>
      <div class="hero">
        <div class="hrow"><div><span>Actual</span><b>${pc(T.total ? T.act / T.total * 100 : 0)}</b></div>
          <div class="hright"><span class="spi ${spi >= 0.95 ? 'good' : 'bad'}">SPI ${spi.toFixed(2)}</span><span>Planned ${pc(T.total ? T.plan / T.total * 100 : 0)}</span></div></div>
        <div class="hbar"><i style="width:${Math.min(100, T.total ? T.act / T.total * 100 : 0)}%"></i><s style="left:${Math.min(99.5, T.total ? T.plan / T.total * 100 : 0)}%"></s></div>
        <div class="hfoot"><span>${sar(T.act)} earned of ${sar(T.total)}</span><span>${sar(T.plan)} planned</span></div>
      </div>
      ${la.length ? `<div class="drow"><div class="top"><b>${esc(monthName)} target</b><span><em>${pc(LT.total ? LT.act / LT.total * 100 : 0)}</em> achieved · ${pc(LT.total ? LT.plan / LT.total * 100 : 0)} planned by ${byToday}</span></div>
        <div class="dbar"><i style="width:${Math.min(100, LT.total ? LT.act / LT.total * 100 : 0)}%"></i><s style="left:${Math.min(99.5, LT.total ? LT.plan / LT.total * 100 : 0)}%"></s></div></div>` : ''}
      <div class="qhead">Areas furthest behind</div>
      ${late.slice(0, 3).map(t => barRow(t, '%')).join('') || '<div class="hint">No area is behind its plan.</div>'}
      <div class="dkey"><span><i></i>On plan</span><span><i style="background:#d98b2b"></i>Behind plan</span><span><s></s>Planned to date</span></div>
    </div>
    ${sec('monthly', 'Month by month: planned and actual', `<div id="mBody">${monthlyHtml(ov, view, today, areaNames(), now)}</div>`, true)}
    <div class="dtools"><span>More details</span><button type="button" id="dExpand">Expand all</button><button type="button" id="dCollapse">Collapse all</button></div>
    ${sec('areas', 'All areas', `
      <div class="hint">Furthest behind first. Planned from the baseline to ${fmtDate(today)}; actual from P6 ${fmtDate(o.dataDate)} plus ${esc(o.source)}.</div>
      ${areaRows.map(t => barRow(t, '%')).join('')}`)}
    ${sec('scurve', 'Progress curve: baseline against current schedule', `
      <div class="hint">Baseline ${esc(bl.baseline_name || '')}${bl.fallback_count ? ` (${bl.fallback_count} re-coded activities still from ${esc(bl.fallback_name || 'the previous baseline')})` : ''}${bl.update_count ? `. ${bl.update_count} new activities are not in it: their planned dates are the dates of ${esc(bl.update_name || 'the update')}` : ''}.</div>
      ${sCurve(D, byId, pctNow, today, now, { ...T, months: monthlyValues(ov, todayEnd).months })}`)}
    ${sec('qty', 'Quantities: planned to date and done', `
      <div class="hint">${boqAmt ? `Quantities from the QS master sheet${D.boq.source ? ' (' + esc(D.boq.source) + ')' : ''}; progress from the matching P6 activities (baseline dates for planned, current % for done). BOQ value earned ${sar(boqAmt.act)} of ${sar(boqAmt.total)}, ${sar(boqAmt.plan)} planned to date.` : `Trades with work planned or done to date. Planned spreads each activity's quantity over its baseline dates; done = quantity × current %.`}</div>
      ${qrows.map((t, i) => { const head = i === 0 || qrows[i - 1].u !== t.u ? `<div class="qhead">${esc(t.u === 'm3' ? 'Cubic metres (m³)' : t.u === 'm2' ? 'Square metres (m²)' : t.u === 'm' ? 'Metres' : t.u === 'Ton' ? 'Tonnes' : t.u === 'No.' ? 'Numbers' : t.u)}</div>` : ''; const pP = t.plan / t.total * 100, aP = t.act / t.total * 100, behind = aP + 0.05 < pP;
        return `${head}<div class="drow ${behind ? 'behind' : ''}"><div class="top"><b>${esc(t.trade)}</b><span><em>${n1(t.act)}</em> of ${n1(t.plan)} planned · total ${n1(t.total)}</span></div>
          <div class="dbar"><i style="width:${Math.min(100, aP)}%;${behind ? 'background:var(--warn)' : ''}"></i><s style="left:${Math.min(99.5, pP)}%"></s></div></div>`; }).join('') || '<div class="empty">No quantities.</div>'}`)}
    ${sec('slip', 'Biggest slippage against the baseline', `
      <div class="hint">${slips.length.toLocaleString()} open activities: ${late30.toLocaleString()} finish more than 30 days after their baseline finish, going by the P6 update of ${fmtDate(o.dataDate)}.</div>
      <div class="list">${topSlip.map(r => `<button class="card" type="button" data-open="${esc(r.a.id)}"><div class="id">${esc(r.a.id)} · ${esc(r.a.b || r.a.a)}</div><div class="name">${esc(r.a.n)}</div>
        <div class="meta"><span class="tag A">+${r.d} days</span><span>baseline finish ${fmtDate(r.bf)}</span><span>now ${fmtDate(r.a.pf)}</span>${r.v ? `<span>${sar(r.v)}</span>` : ''}</div></button>`).join('') || '<div class="empty">Nothing is later than the baseline.</div>'}</div>`)}
    ${sec('lookahead', esc(monthName) + ' lookahead target', `
      <div class="hint">${L.source ? `Target worked out from ${esc(L.source)}:` : `Agreed target from the ${esc(L.name)} sheet:`} ${la.length.toLocaleString()} activities. Planned to date is spread over each activity's lookahead dates.</div>
      <div class="kpis" style="margin-top:8px">
        ${kpi(sar(LT.total), 'Month target')}
        ${kpi(sar(LT.plan), 'Planned to ' + fmtDate(today))}
        ${kpi(sar(LT.act), 'Actual so far', LT.act + 1 >= LT.plan ? 'good' : 'bad')}
        ${kpi(pc(LT.total ? LT.act / LT.total * 100 : 0), 'Of target achieved')}
      </div>
      <div class="chips" style="margin:10px 0 2px">${[['area', 'By area'], ['eng', L.eng_label || 'By engineer'], ['trade', 'By trade']].map(([k, l]) => `<button type="button" data-split="${k}" class="${view.split === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div class="dkey"><span><i></i>Actual</span><span><s></s>Planned to date</span><span>bar = month target</span></div>
      ${dashRows(la, splitKey).map(t => barRow(t, 'sar')).join('')}`)}
    ${sec('behind', 'Furthest behind the lookahead plan', `
      <div class="list">${behind.map(r => r.a ? `<button class="card" type="button" data-open="${esc(r.id)}"><div class="id">${esc(r.id)} · ${esc(r.eng)}</div><div class="name">${esc(r.a.n)}</div>
        <div class="meta"><span class="tag A">${sar(r.plan - r.act)} behind</span><span>target ${sar(r.total)}</span><span>finish ${fmtDate(r.fi)}</span></div></button>` : '').join('') || '<div class="empty">Nothing is behind the plan yet.</div>'}</div>`)}
  </div>`;
  const q = s => el.querySelectorAll(s);
  const saveOpen = () => { const s = {}; q('[data-sec]').forEach(d => { s[d.dataset.sec] = d.open; }); try { localStorage.setItem(lsKey('dashOpen2'), JSON.stringify(s)); } catch { /* private mode */ } };
  q('[data-sec]').forEach(d => d.addEventListener('toggle', saveOpen));
  el.querySelector('#dExpand').onclick = () => { q('[data-sec]').forEach(d => { d.open = true; }); saveOpen(); };
  el.querySelector('#dCollapse').onclick = () => { q('[data-sec]').forEach(d => { d.open = false; }); saveOpen(); };
  q('[data-split]').forEach(b => b.onclick = () => { view.split = b.dataset.split; renderDash(el, o); });
  const dd = el.querySelector('#dDate'); if (dd) dd.onclick = o.setDate;
  // the monthly section redraws on its own; the rest of the dashboard does not depend on it
  const again = () => { const x = el.querySelector('.mscroll')?.scrollLeft; el.querySelector('#mBody').innerHTML = monthlyHtml(ov, view, today, areaNames(), now); bindMonthly(); const s = el.querySelector('.mscroll'); if (s && x != null) s.scrollLeft = x; };
  const bindMonthly = () => {
    const ma = el.querySelector('#mArea'); if (ma) ma.onchange = () => { view.mArea = ma.value; view.mAll = false; again(); };
    const mm = el.querySelector('#mAll'); if (mm) mm.onclick = () => { view.mAll = !view.mAll; again(); };
    const mt = el.querySelector('.mtable'); if (mt) mt.ontoggle = () => { view.mTable = mt.open; };
    q('[data-month]').forEach(g => {
      const go = () => { view.month = g.dataset.month; view.mAll = false; again(); };
      g.onclick = go; g.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); el.querySelector(`[data-month="${view.month}"]`)?.focus(); } };
    });
  };
  bindMonthly();
  // open with the data date's month in view
  const show = () => { const sc = el.querySelector('.mscroll'), at = el.querySelector('.mcol.on rect'); if (sc && at) sc.scrollLeft = Number(at.getAttribute('x')) - sc.clientWidth * .7; };
  show(); el.querySelector('[data-sec="monthly"]')?.addEventListener('toggle', () => { if (!el.querySelector('.mscroll')?.scrollLeft) show(); });
  if (o.onOpen) q('[data-open]').forEach(b => b.onclick = () => o.onOpen(b.dataset.open));
}
