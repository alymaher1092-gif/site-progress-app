import { lsKey } from './project.js';
// Dashboard, shared by the phone app and the office page.
// 1) Whole project, value of work: planned to date from the baseline (value x elapsed share of
//    baseline dates) against earned (value x current %).
// 2) The agreed monthly lookahead target: increment from the start-of-month % to the target %,
//    planned to date spread over the lookahead dates, actual = increment earned so far.
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = d => d ? new Date(d + (d.length === 10 ? 'T00:00:00' : '')).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '–';
const pc = v => (Math.round(v * 10) / 10) + '%';
const dayMs = d => new Date(d + 'T00:00:00').getTime();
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
function addMonths(m, n) { const [y, mo] = m.split('-').map(Number); const t = new Date(Date.UTC(y, mo - 1 + n, 1)); return t.toISOString().slice(0, 7); }
// Spread value v evenly over the days start..finish into months (cumulative curve built by the caller).
function spread(acc, v, s, f) {
  if (!v || !s || !f) return;
  const s0 = dayMs(s), f0 = dayMs(f) + 86400000, n = Math.max(1, (f0 - s0) / 86400000);
  let m = monthKey(s);
  while (true) {
    const ms = dayMs(m + '-01'), me = dayMs(addMonths(m, 1) + '-01');
    const o = Math.max(0, Math.min(f0, me) - Math.max(s0, ms)) / 86400000;
    if (o > 0) acc.set(m, (acc.get(m) || 0) + v * o / n);
    if (me >= f0) break;
    m = addMonths(m, 1);
  }
}
function sCurve(D, byId, pctOf, today) {
  const base = new Map(), fc = new Map();
  let total = 0, earned = 0;
  for (const [id, [v, bs, bf]] of Object.entries(D.values)) {
    const a = byId.get(id); if (!a || !v) continue;
    total += v; spread(base, v, bs, bf);
    const p = Math.min(100, pctOf(a));
    earned += v * p / 100;
    spread(fc, v, a.as || a.ps, p >= 99.9 ? (a.af || a.pf) : (a.pf < today && p < 99.9 ? today : a.pf));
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
  const act = earned / total * 100;
  const plNow = (() => { const i = Math.max(0, ti); const prev = i ? B[i - 1] : 0; return prev + (B[i] - prev) * new Date(today + 'T00:00:00').getDate() / 30; })();
  const ticks = months.map((m, i) => (m.endsWith('-01') || i === 0) ? `<text x="${x(i)}" y="${H - 6}" text-anchor="middle">${m.slice(0, 4)}</text><line x1="${x(i)}" x2="${x(i)}" y1="${T}" y2="${H - Bm}" class="grid"/>` : '').join('');
  const grid = [0, 25, 50, 75, 100].map(v => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${L - 4}" y="${y(v) + 3}" text-anchor="end">${v}</text>`).join('');
  return `<svg class="scurve" viewBox="0 0 ${W} ${H}" role="img" aria-label="Planned and forecast progress by month">
      ${grid}${ticks}
      <path d="${path(B)}" class="base"/><path d="${path(F)}" class="fc"/>
      ${tx != null ? `<line x1="${tx}" x2="${tx}" y1="${T}" y2="${H - Bm}" class="today"/><circle cx="${tx}" cy="${y(act)}" r="4" class="act"/>` : ''}
    </svg>
    <div class="dkey"><span><i style="background:var(--head)"></i>Baseline planned</span><span><i style="background:#d98b2b"></i>Current schedule</span><span><i style="background:var(--accent);border-radius:50%"></i>Actual today ${pc(act)}</span></div>
    <div class="hint">Baseline planned to today ${pc(plNow)}, actual ${pc(act)}${act + 0.05 < plNow ? ', ' + Math.round(plNow - act) + ' pts behind' : ''}. The current-schedule line spreads each activity's value over its P6 dates (actual dates once started).</div>`;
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

// el: container. o = { D (dashboard.json), byId (Map id -> activity), pctOf(a), today, dataDate,
//   source (text for "actual from ..."), view {split}, onOpen(id) }
export const sar = v => (Math.abs(v) >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : Math.abs(v) >= 1e3 ? Math.round(v / 1e3) + 'k' : Math.round(v)) + ' SAR';
export function renderDash(el, o) {
  const { D, byId, pctOf, today, view } = o;
  const todayEnd = dayMs(today) + 86400000;
  const ov = [];
  for (const [id, [v, bs, bf]] of Object.entries(D.values)) {
    const a = byId.get(id); if (!a) continue;
    ov.push({ a, total: v, plan: v * shareElapsed(bs, bf, todayEnd), act: v * Math.min(100, pctOf(a)) / 100 });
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
    if (p < 99.9 && a.pf && bf) slips.push({ a, d: Math.round((dayMs(a.pf) - dayMs(bf)) / 86400000), v, bf });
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
  const sec = (id, title, body) => `<details class="section dsec" data-sec="${id}" ${open[id] ? 'open' : ''}><summary><h3>${title}</h3></summary>${body}</details>`;
  const kpi = (v, l, cls = '') => `<div class="kpi ${cls}"><b>${v}</b><span>${l}</span></div>`;
  el.innerHTML = `<div class="dash">
    <div class="dtools"><span>As of ${fmtDate(today)}</span></div>
    <div class="section"><h3>Overall progress (value of work)</h3>
      <div class="hero">
        <div class="hrow"><div><span>Actual</span><b>${pc(T.total ? T.act / T.total * 100 : 0)}</b></div>
          <div class="hright"><span class="spi ${spi >= 0.95 ? 'good' : 'bad'}">SPI ${spi.toFixed(2)}</span><span>Planned ${pc(T.total ? T.plan / T.total * 100 : 0)}</span></div></div>
        <div class="hbar"><i style="width:${Math.min(100, T.total ? T.act / T.total * 100 : 0)}%"></i><s style="left:${Math.min(99.5, T.total ? T.plan / T.total * 100 : 0)}%"></s></div>
        <div class="hfoot"><span>${sar(T.act)} earned of ${sar(T.total)}</span><span>${sar(T.plan)} planned</span></div>
      </div>
      ${la.length ? `<div class="drow"><div class="top"><b>${esc(monthName)} target</b><span><em>${pc(LT.total ? LT.act / LT.total * 100 : 0)}</em> achieved · ${pc(LT.total ? LT.plan / LT.total * 100 : 0)} planned by today</span></div>
        <div class="dbar"><i style="width:${Math.min(100, LT.total ? LT.act / LT.total * 100 : 0)}%"></i><s style="left:${Math.min(99.5, LT.total ? LT.plan / LT.total * 100 : 0)}%"></s></div></div>` : ''}
      <div class="qhead">Areas furthest behind</div>
      ${late.slice(0, 3).map(t => barRow(t, '%')).join('') || '<div class="hint">No area is behind its plan.</div>'}
      <div class="dkey"><span><i></i>On plan</span><span><i style="background:#d98b2b"></i>Behind plan</span><span><s></s>Planned to date</span></div>
    </div>
    <div class="dtools"><span>More details</span><button type="button" id="dExpand">Expand all</button><button type="button" id="dCollapse">Collapse all</button></div>
    ${sec('areas', 'All areas', `
      <div class="hint">Furthest behind first. Planned from the baseline to ${fmtDate(today)}; actual from P6 ${fmtDate(o.dataDate)} plus ${esc(o.source)}.</div>
      ${areaRows.map(t => barRow(t, '%')).join('')}`)}
    ${sec('scurve', 'Progress curve: baseline against current schedule', `
      <div class="hint">Baseline ${esc(bl.baseline_name || '')}${bl.fallback_count ? ` (${bl.fallback_count} re-coded activities still from ${esc(bl.fallback_name || 'the previous baseline')})` : ''}${bl.update_count ? `. ${bl.update_count} new activities are not in it: their planned dates are the dates of ${esc(bl.update_name || 'the update')}` : ''}.</div>
      ${sCurve(D, byId, pctOf, today)}`)}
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
  if (o.onOpen) q('[data-open]').forEach(b => b.onclick = () => o.onOpen(b.dataset.open));
}
