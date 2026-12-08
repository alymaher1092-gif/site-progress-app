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
    return PROJECTS[p] ? p : 'mrj';
  } catch { return 'mrj'; }
}
export const PID = pick();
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
