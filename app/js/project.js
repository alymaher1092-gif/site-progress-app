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
