// Which project the app is showing. Each project has its own data folder, its own phone
// database (updates, photos, concerns kept apart) and its own rows on the server (column "project").
export const PROJECTS = {
  mrj: { name: 'Mourjan', full: 'Mourjan · Rabigh 2 IPP Expansion', dir: 'data/' },
  yanbu: { name: 'Yanbu Substation', full: 'Yanbu Substation · Synchronous Condenser', dir: 'data/yanbu/' },
};
function pick() {
  try {
    const q = new URLSearchParams(location.search).get('project');
    if (q && PROJECTS[q]) localStorage.setItem('project', q);
    const p = localStorage.getItem('project');
    const mine = myProjects(); // a user limited to some projects never opens another one
    if (mine && !mine.includes(PROJECTS[p] ? p : 'mrj')) return mine[0];
    return PROJECTS[p] ? p : 'mrj';
  } catch { return 'mrj'; }
}
// Projects this user may open (profiles.projects on the server, cached for offline); null = all.
export function myProjects() {
  try { const m = JSON.parse(localStorage.getItem('myProjects') || 'null'); return Array.isArray(m) && m.some(p => PROJECTS[p]) ? m.filter(p => PROJECTS[p]) : null; } catch { return null; }
}
export const PID = pick();
export const visibleProjects = () => { const m = myProjects(); return Object.entries(PROJECTS).filter(([k]) => !m || m.includes(k)); };
// After sign-in: read the user's projects, remember them, and leave a project they may not open.
export async function loadMyProjects(supa, uid) {
  if (!uid || !navigator.onLine) return;
  try {
    const { data, error } = await supa.from('profiles').select('projects').eq('id', uid).maybeSingle();
    if (error) return;
    const list = (data?.projects || []).filter(p => PROJECTS[p]);
    localStorage.setItem('myProjects', JSON.stringify(list.length ? list : null));
    if (list.length && !list.includes(PID)) switchProject(list[0]);
  } catch { /* keep the cached list */ }
}
export function forgetMyProjects() { try { localStorage.removeItem('myProjects'); } catch { /* private mode */ } }
export const PROJECT = PROJECTS[PID];
export const dataUrl = f => PROJECT.dir + f;
// localStorage keys: Mourjan keeps its old names so nothing is lost.
export const lsKey = k => PID === 'mrj' ? k : `${PID}:${k}`;
export function switchProject(id) {
  if (!PROJECTS[id] || id === PID) return;
  try { localStorage.setItem('project', id); } catch { /* private mode */ }
  const u = new URL(location.href); u.searchParams.delete('project');
  location.replace(u.pathname + u.search + u.hash);
}

// A newer P6 update / tracking sheet can hold more progress than an older site update. An update recorded before the
// data date yields to it only when the P6 / tracking-sheet % is higher; otherwise the site update always counts.
export function superseded(e, basePct, baseDate) {
  if (!baseDate || basePct == null || !e.recorded_at) return false;
  const d = new Date(e.recorded_at), day = new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  return day < baseDate && Number(e.pct_complete) < Number(basePct) - 0.05;
}
// The same for a list of updates: ctx = { acts (Map), net { byKey, dataDate }, dataDate }
export function supersededIn(e, ctx) {
  const base = e.element_id ? ctx.net?.byKey.get(e.element_id)?.a.find(x => x[0] === e.activity_id)?.[2] : ctx.acts.get(e.activity_id)?.p;
  return superseded(e, base, e.element_id ? ctx.net?.dataDate : ctx.dataDate);
}
