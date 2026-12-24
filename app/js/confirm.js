// Quick confirm: the app asks about the work that the schedule expects to have started or finished by today, and the user
// answers Done / Started / Not yet. All answers are saved at once by app.js (onSave).
import { localISO } from './round.js';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const natural = (x, y) => x.localeCompare(y, undefined, { numeric: true });
const PAGE = 40;

// structures: from round.js; prog(a, el) -> { status, start, pct }; notYet: question key -> { at } (asked again the next week)
export function confirmQuestions(structures, { prog, notYet, today, weekFrom }) {
  const out = [], seen = new Set();
  for (const st of structures) for (const { a, el, k } of st.items) {
    if (seen.has(k)) continue; // the same activity can belong to two outlines
    seen.add(k);
    const c = prog(a, el);
    if (c.status === 'C') continue;
    const type = a.pf && a.pf <= today ? 'finish' : c.status === 'N' && a.ps && a.ps <= today ? 'start' : '';
    if (!type) continue;
    const key = `${type}:${k}`;
    if (notYet[key]?.at >= weekFrom) continue;
    out.push({ key, type, a, el, st, c });
  }
  return out;
}
// What an answer records: null = nothing (only that it was checked). Dates come from the schedule until they are changed.
export function answerValues(q, r, today) {
  const { c, a } = q, has = r.pct != null && r.pct !== '', pct = r.ans === 'done' ? 100 : has ? Number(r.pct) : Number(c.pct) || 0;
  const min = (x, y) => x < y ? x : y, max = (x, y) => x > y ? x : y;
  let start = c.start || null, finish = null;
  if (r.ans === 'done') {
    finish = r.finish !== undefined ? r.finish : max(a.pf, c.start || '');
    start = r.start !== undefined ? r.start : c.start || min(a.ps || finish || today, finish || today);
  } else if (r.ans === 'started') start = r.start !== undefined ? r.start : a.ps;
  else if (has && pct > 0 && !start) start = r.start !== undefined ? r.start : min(a.ps || today, today);
  const none = r.ans === 'no' && (!has || pct === Number(c.pct));
  const problem = none ? '' : has && r.ans !== 'done' && (Number.isNaN(pct) || pct < 0 || pct >= 100) ? 'Enter a % below 100, or answer Done.'
    : r.ans !== 'no' && !start ? 'Enter the start date.' : r.ans === 'done' && !finish ? 'Enter the finish date.'
    : start > today || finish > today ? 'Dates cannot be in the future.' : finish && finish < start ? 'The finish is before the start.' : '';
  return { pct, start, finish, none, problem };
}

// o = { sheet, show(), view (kept while the app is open), all(), areas, mine (structure key -> true, or null), near() -> [structure keys], fmtDate, onSave(list) }
export function openConfirm(o) {
  const { sheet, fmtDate } = o, V = o.view, today = localISO(new Date());
  V.ans ??= new Map(); V.scope ??= o.mine ? '__mine' : '';
  if (V.scope === '__mine' && !o.mine) V.scope = '';
  if (V.scope === '__near') V.scope = o.mine ? '__mine' : ''; // the user has moved since
  let limit = PAGE, near = null, saving = false;
  const qs = o.all(), byKey = new Map(qs.map(q => [q.key, q]));
  for (const k of [...V.ans.keys()]) if (!byKey.has(k)) V.ans.delete(k);
  const inScope = q => V.scope === '__mine' ? o.mine(q.st) : V.scope === '__near' ? near.has(q.st.key) : !V.scope || q.st.area === V.scope;
  sheet.innerHTML = `<div class="head"><div style="flex:1"><h2>Quick confirm</h2><div class="hint">Work the schedule expects to have started or finished by today. Answer what you can, then save once.</div></div>
      <button class="close" type="button" aria-label="Close">×</button></div>
    <div class="body qc"><div class="qcf"><select id="qArea" aria-label="Area"></select><button type="button" class="btn" id="qNear">📍 Near me</button></div>
      <div class="hint" id="qInfo" role="status"></div><div id="qList"></div>
      <div class="savebar"><div class="err" id="qErr"></div><button type="button" class="btn primary block" id="qSave"></button></div></div>`;
  const $ = s => sheet.querySelector(s);
  const shown = () => {
    const l = qs.filter(inScope), rank = V.scope === '__near' ? st => near.get(st.key) : null, name = st => st.area + '|' + st.name + '|' + st.key;
    return l.sort((x, y) => (rank ? rank(x.st) - rank(y.st) : natural(name(x.st), name(y.st))) || (x.a.pf || '').localeCompare(y.a.pf || '') || (x.a.ps || '').localeCompare(y.a.ps || ''));
  };
  const card = q => `<div class="card" data-q="${esc(q.key)}"><div class="name">${esc(q.el ? q.a.n.split('#')[0] : q.a.n)}</div>
      <div class="ask">${q.type === 'finish' ? `Expected to finish <b>${fmtDate(q.a.pf)}</b>. Finished?` : `Expected to start <b>${fmtDate(q.a.ps)}</b>. Started?`}<span class="hint">${esc(q.a.id)} · ${Math.round(q.c.pct)}% now${q.c.start ? `, started ${fmtDate(q.c.start)}` : ''}</span></div>
      <div class="qb"><button type="button" data-a="${q.type === 'finish' ? 'done' : 'started'}">${q.type === 'finish' ? 'Done' : 'Started'}</button><button type="button" data-a="no">Not yet</button></div>
      <div class="qx" hidden><label data-w="start">Start<input type="date" data-f="start" max="${today}"></label><label data-w="finish">Finish<input type="date" data-f="finish" max="${today}"></label>
        <label data-w="pct">% now, if you know it<input type="number" data-f="pct" min="0" max="99" step="0.5" inputmode="decimal" placeholder="${Math.round(q.c.pct)}"></label></div>
      <div class="err" hidden></div></div>`;
  const drawRow = q => {
    const row = sheet.querySelector(`[data-q="${CSS.escape(q.key)}"]`); if (!row) return;
    const r = V.ans.get(q.key), v = r && answerValues(q, r, today), f = s => row.querySelector(s);
    row.classList.toggle('ans', !!r);
    row.querySelectorAll('[data-a]').forEach(b => { const on = r?.ans === b.dataset.a; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    f('.qx').hidden = !r;
    if (r) {
      f('[data-w="finish"]').hidden = r.ans !== 'done'; f('[data-w="pct"]').hidden = r.ans === 'done';
      f('[data-w="start"]').hidden = !!q.c.start || (r.ans === 'no' && !(v.pct > 0));
      const fill = (k, x) => { const i = f(`[data-f="${k}"]`); if (i.value !== String(x ?? '')) i.value = x ?? ''; };
      fill('start', v.start); fill('finish', v.finish); fill('pct', r.pct);
    }
    f('.err').textContent = v?.problem || ''; f('.err').hidden = !v?.problem;
  };
  const drawSave = () => {
    const n = V.ans.size, out = [...V.ans.keys()].filter(k => !inScope(byKey.get(k))).length;
    $('#qSave').textContent = n ? `Save ${n} answer${n === 1 ? '' : 's'}${out ? ` (${out} in other areas)` : ''}` : 'Nothing answered yet'; $('#qSave').disabled = !n || saving; $('#qErr').textContent = '';
  };
  const draw = () => {
    const list = shown(), part = list.slice(0, limit), count = f => qs.filter(f).length;
    $('#qArea').innerHTML = [o.mine && ['__mine', `My buildings (${count(q => o.mine(q.st))})`], near && ['__near', `Near me (${count(q => near.has(q.st.key))})`], ['', `All areas (${qs.length})`],
      ...o.areas.map(a => [a, `${a} (${count(q => q.st.area === a)})`]).filter(([a]) => qs.some(q => q.st.area === a))].filter(Boolean)
      .map(([k, l]) => `<option value="${esc(k)}" ${k === V.scope ? 'selected' : ''}>${esc(l)}</option>`).join('');
    let last = '';
    $('#qList').innerHTML = part.map(q => {
      const h = q.st.key === last ? '' : `<h3>${esc(q.st.name)}<span class="hint">${esc([q.st.area, q.st.sub].filter(Boolean).join(' · '))}</span></h3>`;
      last = q.st.key; return h + card(q);
    }).join('') || '<div class="empty">Nothing to confirm here. Everything expected by today is recorded.</div>';
    if (list.length > limit) $('#qList').insertAdjacentHTML('beforeend', `<button type="button" class="btn block" id="qMore">Show more (${list.length - limit} left)</button>`);
    part.forEach(drawRow); drawSave();
  };
  const target = e => byKey.get(e.target.closest('[data-q]')?.dataset.q);
  const set = (q, f) => { V.ans.set(q.key, { ...V.ans.get(q.key), ...f }); drawRow(q); drawSave(); };
  $('#qList').onclick = e => {
    if (saving) return;
    if (e.target.closest('#qMore')) { limit += PAGE; return draw(); }
    const q = target(e), b = e.target.closest('[data-a]'); if (!q || !b) return;
    if (V.ans.get(q.key)?.ans === b.dataset.a) { V.ans.delete(q.key); drawRow(q); drawSave(); } // a second tap takes the answer back
    else { V.ans.delete(q.key); set(q, { ans: b.dataset.a }); }
  };
  $('#qList').onchange = e => { const q = target(e), f = e.target.dataset.f; if (q && !saving && (f === 'start' || f === 'finish')) set(q, { [f]: e.target.value || null }); };
  $('#qList').oninput = e => { const q = target(e); if (q && !saving && e.target.dataset.f === 'pct') set(q, { pct: e.target.value === '' ? null : Number(e.target.value) }); };
  $('#qArea').onchange = e => { V.scope = e.target.value; limit = PAGE; $('#qInfo').textContent = ''; draw(); };
  $('#qNear').onclick = async e => {
    const b = e.currentTarget; b.disabled = true; $('#qInfo').textContent = 'Finding you…';
    try {
      const keys = await o.near(); near = new Map(keys.map((k, i) => [k, i])); V.scope = '__near'; limit = PAGE; draw();
      $('#qInfo').textContent = 'Structures within 50 m of you, closest first.';
    } catch (err) { $('#qInfo').textContent = err.message; }
    b.disabled = false;
  };
  $('.close').onclick = () => sheet.close(); // answers stay until the app is closed
  $('#qSave').onclick = async () => {
    const list = [...V.ans].map(([k, r]) => ({ q: byKey.get(k), r, v: answerValues(byKey.get(k), r, today) })), bad = list.filter(x => x.v.problem);
    if (bad.length) {
      const row = sheet.querySelector(`[data-q="${CSS.escape(bad[0].q.key)}"]`); row?.scrollIntoView({ block: 'center' });
      $('#qErr').textContent = row ? 'Check the answer marked in red.' : `Check the answer for ${bad[0].q.st.name} (${bad[0].q.st.area}).`; return;
    }
    if (!list.length || saving) return;
    saving = true; $('#qSave').disabled = true; $('#qSave').textContent = 'Saving…';
    try { await o.onSave(list, done => V.ans.delete(done.key)); }
    catch (err) { saving = false; drawSave(); $('#qErr').textContent = 'Could not save everything: ' + (err?.message || 'storage error') + '. Tap Save to try again.'; }
  };
  draw(); o.show();
}
