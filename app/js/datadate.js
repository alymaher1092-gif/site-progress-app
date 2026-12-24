import { PID, PROJECT, lsKey } from './project.js';
// The data date: the day planned and actual are read up to. One per project, the same for the whole team,
// chosen by a reviewer or admin (server table project_settings) and kept on the phone for use offline.
// No date chosen = today, moving on by itself every day.
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const KEY = () => lsKey('projectDataDate');
export const localDay = (d = new Date()) => { const t = new Date(d); return new Date(t - t.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
export function chosenDate() {
  try { const d = localStorage.getItem(KEY()); return /^\d{4}-\d\d-\d\d$/.test(d || '') ? d : null; } catch { return null; }
}
export const asOf = () => chosenDate() || localDay();
function remember(d) { try { if (d) localStorage.setItem(KEY(), d); else localStorage.removeItem(KEY()); } catch { /* private mode */ } }

// Reads the project's date from the server; true when it differs from the one held here. Keeps the held one on any error.
export async function loadDataDate(supa) {
  if (!supa || !navigator.onLine) return false;
  try {
    const { data, error } = await supa.from('project_settings').select('data_date').eq('project', PID).maybeSingle();
    if (error) return false;
    const before = chosenDate();
    remember(data?.data_date || null);
    return chosenDate() !== before;
  } catch { return false; }
}
async function saveDataDate(supa, uid, d) {
  if (!navigator.onLine) throw new Error('No internet. The data date is shared with the team, so it needs a connection.');
  const { error } = await supa.from('project_settings').upsert({ project: PID, data_date: d, updated_by: uid, updated_at: new Date().toISOString() }, { onConflict: 'project' });
  if (error) throw new Error('Could not save the data date: ' + error.message);
  remember(d);
}

const fmt = d => new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
// o = { sheet (dialog), supa, uid, p6Date, onSaved() }
export function openDataDate(o) {
  const { sheet } = o, today = localDay();
  const lastMonthEnd = localDay(new Date(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1, 0));
  const quick = [['', 'Today', 'moves on every day'], [o.p6Date, fmt(o.p6Date), 'last P6 update'], [lastMonthEnd, fmt(lastMonthEnd), 'end of last month']];
  let pick = chosenDate() || '';
  if (sheet.open) sheet.close();
  sheet.classList.remove('peek');
  sheet.innerHTML = `<div class="head"><h2>Data date · ${esc(PROJECT.name)}</h2><button class="close" type="button" aria-label="Close">×</button></div>
    <div class="body ddate">
      <div class="hint">Planned and actual are read up to the end of this day. It applies to ${esc(PROJECT.name)} only, for everyone in the team.</div>
      <div class="ddopts">${quick.map(([v, t, h]) => `<button type="button" data-dd="${v}"><b>${t}</b><span>${h}</span></button>`).join('')}</div>
      <label class="field">Another date<input type="date" id="ddDate"></label>
      <div class="hint" id="ddNote"></div><div class="err" id="ddErr"></div>
      <button type="button" class="btn primary" id="ddSave">Save data date</button>
    </div>`;
  const $ = s => sheet.querySelector(s), inp = $('#ddDate');
  const draw = () => {
    sheet.querySelectorAll('[data-dd]').forEach(b => { const on = b.dataset.dd === pick; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    inp.value = pick;
    $('#ddNote').textContent = pick > today ? 'This date is in the future: planned is read up to it, actual stays at today.'
      : pick && pick < o.p6Date ? `This date is before the last P6 update, so actual is worked out from the actual start and finish dates.` : '';
  };
  sheet.querySelectorAll('[data-dd]').forEach(b => b.onclick = () => { pick = b.dataset.dd; draw(); });
  inp.onchange = () => { pick = inp.value; draw(); };
  $('.close').onclick = () => sheet.close();
  $('#ddSave').onclick = async () => {
    const btn = $('#ddSave'); btn.disabled = true; $('#ddErr').textContent = '';
    try { await saveDataDate(o.supa, o.uid, pick || null); sheet.close(); o.onSaved(); }
    catch (e) { $('#ddErr').textContent = e.message; btn.disabled = false; }
  };
  draw(); sheet.showModal();
}
