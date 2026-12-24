// Weekly round: which structures were checked this week, and which are left. Shared by the phone app and the office page.
// A structure is a building (or a part of it), one manhole / duct bank / pipe / chamber, or, for work that is not drawn on
// the map, its P6 building. It is in the round when it has work under way or due to start by the end of the week, and it is
// covered once progress was recorded on it in the week, or somebody tapped "No change" (table site_visits).
const START = Number((typeof window !== 'undefined' && window.APP_CONFIG?.WEEK_START) ?? 6); // 0 = Sunday ... 6 = Saturday
export const localISO = d => new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
export function weekOf(now = new Date(), back = 0) { // { from, to } as local midnights (to = the next week's start), last = its last day
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (now.getDay() - START + 7) % 7 - 7 * back);
  const day = n => new Date(from.getFullYear(), from.getMonth(), from.getDate() + n);
  return { from, to: day(7), first: localISO(from), last: localISO(day(6)) };
}
export const areaName = n => n === 'HV' ? 'High Voltage' : String(n || '').replace(/ Area$/, '').replace(/^Circulating$/, 'Circulating Water');
const itemKey = (id, el) => el ? `${id}|${el.k}` : id; // the same keys as the updates

export function structuresOf({ layout, net, activities, byId }) {
  const out = [], mapped = new Set();
  const own = ids => ids.map(id => byId.get(id)).filter(a => a && !net.byAct.has(a.id)); // network work is recorded per element
  const add = (st, acts, el = null) => { if (acts.length) out.push({ ...st, el, items: acts.map(a => ({ a, el, k: itemKey(a.id, el) })) }); };
  for (const b of layout?.buildings || []) {
    const parts = b.shapes.filter(s => s.ids), inParts = new Set(parts.flatMap(s => s.ids)), acts = own(b.ids);
    acts.forEach(a => mapped.add(a.id));
    for (const s of parts) add({ key: `p:${b.id}:${s.part}`, name: `${b.name} · ${s.part}`, area: areaName(b.area), b, s }, own(s.ids));
    add({ key: 'b:' + b.id, name: b.name, area: areaName(b.area), b }, acts.filter(a => !inParts.has(a.id)));
  }
  for (const el of net.elements) {
    const acts = el.a.map(x => byId.get(x[0])).filter(Boolean);
    add({ key: 'e:' + el.k, name: el.n, area: areaName(acts[0]?.a), sub: `${el.t} · ${el.g}` }, acts, el);
  }
  const rest = new Map();
  for (const a of activities) if (!mapped.has(a.id) && !net.byAct.has(a.id)) { const k = `${a.a}|${a.b}`; if (!rest.has(k)) rest.set(k, []); rest.get(k).push(a); }
  for (const [k, acts] of rest) add({ key: 'g:' + k, name: acts[0].b || acts[0].a, area: areaName(acts[0].a), sub: 'Not on the map' }, acts);
  return out;
}

// status(a, el) -> 'N' / 'A' / 'C'; touched: item key -> { at, by } of the updates in the week; visits: structure key -> { at, by }.
// Returns structure key -> { st, due (activities open in the week), covered, how: 'update' / 'nochange', at, by }
export function roundState(structures, { status, touched, visits, last }) {
  const m = new Map();
  for (const st of structures) {
    let hit = null;
    for (const i of st.items) { const t = touched.get(i.k); if (t && (!hit || t.at > hit.at)) hit = t; }
    const due = st.items.filter(({ a, el }) => { const s = status(a, el); return s === 'A' || (s === 'N' && !!a.ps && a.ps <= last); });
    const v = visits.get(st.key);
    if (!due.length && !hit && !v) continue;
    m.set(st.key, { st, due, covered: !!(hit || v), how: hit ? 'update' : v ? 'nochange' : '', at: (hit || v)?.at || null, by: (hit || v)?.by || '' });
  }
  return m;
}
export const latestVisits = (list, name) => {
  const m = new Map();
  for (const v of list) if (!m.has(v.structure) || v.visited_at > m.get(v.structure).at) m.set(v.structure, { at: v.visited_at, by: name(v.user_id), id: v.id });
  return m;
};
