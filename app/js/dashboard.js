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
function dashOpen() { try { return JSON.parse(localStorage.getItem('dashOpen') || '{}'); } catch { return {}; } }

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

  const open = dashOpen();
  const sec = (id, title, body) => `<details class="section dsec" data-sec="${id}" ${open[id] === false ? '' : 'open'}><summary><h3>${title}</h3></summary>${body}</details>`;
  const kpi = (v, l, cls = '') => `<div class="kpi ${cls}"><b>${v}</b><span>${l}</span></div>`;
  el.innerHTML = `<div class="dash">
    <div class="dtools"><span>As of ${fmtDate(today)}</span><button type="button" id="dExpand">Expand all</button><button type="button" id="dCollapse">Collapse all</button></div>
    ${sec('overall', 'Overall progress (value of work)', `
      <div class="hint">Planned from the baseline to ${fmtDate(today)}; actual from P6 ${fmtDate(o.dataDate)} plus ${esc(o.source)}.</div>
      <div class="hero">
        <div class="hrow"><div><span>Actual</span><b>${pc(T.total ? T.act / T.total * 100 : 0)}</b></div>
          <div class="hright"><span class="spi ${spi >= 0.95 ? 'good' : 'bad'}">SPI ${spi.toFixed(2)}</span><span>Planned ${pc(T.total ? T.plan / T.total * 100 : 0)}</span></div></div>
        <div class="hbar"><i style="width:${Math.min(100, T.total ? T.act / T.total * 100 : 0)}%"></i><s style="left:${Math.min(99.5, T.total ? T.plan / T.total * 100 : 0)}%"></s></div>
        <div class="hfoot"><span>${sar(T.act)} earned of ${sar(T.total)}</span><span>${sar(T.plan)} planned</span></div>
      </div>
      <div class="dkey" style="margin-top:8px"><span><i></i>On plan</span><span><i style="background:#d98b2b"></i>Behind plan</span><span><s></s>Planned to date</span></div>
      ${dashRows(ov, r => r.a.a).map(t => barRow(t, '%')).join('')}`)}
    ${sec('lookahead', esc(monthName) + ' lookahead target', `
      <div class="hint">Agreed target from the ${esc(L.name)} sheet: ${la.length.toLocaleString()} activities. Planned to date is spread over each activity's lookahead dates.</div>
      <div class="kpis" style="margin-top:8px">
        ${kpi(sar(LT.total), 'Month target')}
        ${kpi(sar(LT.plan), 'Planned to ' + fmtDate(today))}
        ${kpi(sar(LT.act), 'Actual so far', LT.act + 1 >= LT.plan ? 'good' : 'bad')}
        ${kpi(pc(LT.total ? LT.act / LT.total * 100 : 0), 'Of target achieved')}
      </div>
      <div class="chips" style="margin:10px 0 2px">${[['area', 'By area'], ['eng', 'By engineer'], ['trade', 'By trade']].map(([k, l]) => `<button type="button" data-split="${k}" class="${view.split === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div class="dkey"><span><i></i>Actual</span><span><s></s>Planned to date</span><span>bar = month target</span></div>
      ${dashRows(la, splitKey).map(t => barRow(t, 'sar')).join('')}`)}
    ${sec('behind', 'Furthest behind the lookahead plan', `
      <div class="list">${behind.map(r => r.a ? `<button class="card" type="button" data-open="${esc(r.id)}"><div class="id">${esc(r.id)} · ${esc(r.eng)}</div><div class="name">${esc(r.a.n)}</div>
        <div class="meta"><span class="tag A">${sar(r.plan - r.act)} behind</span><span>target ${sar(r.total)}</span><span>finish ${fmtDate(r.fi)}</span></div></button>` : '').join('') || '<div class="empty">Nothing is behind the plan yet.</div>'}</div>`)}
  </div>`;
  const q = s => el.querySelectorAll(s);
  const saveOpen = () => { const s = {}; q('[data-sec]').forEach(d => { s[d.dataset.sec] = d.open; }); try { localStorage.setItem('dashOpen', JSON.stringify(s)); } catch { /* private mode */ } };
  q('[data-sec]').forEach(d => d.addEventListener('toggle', saveOpen));
  el.querySelector('#dExpand').onclick = () => { q('[data-sec]').forEach(d => { d.open = true; }); saveOpen(); };
  el.querySelector('#dCollapse').onclick = () => { q('[data-sec]').forEach(d => { d.open = false; }); saveOpen(); };
  q('[data-split]').forEach(b => b.onclick = () => { view.split = b.dataset.split; renderDash(el, o); });
  if (o.onOpen) q('[data-open]').forEach(b => b.onclick = () => o.onOpen(b.dataset.open));
}
