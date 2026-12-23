// Labelled photos of the whole team: kept on the phone until sync, then listed in the app (Updates tab) and on the
// office page (Photos tab), with download of one photo or all of them.
import { store } from './store.js';
import { PID } from './project.js';
import { compressPhoto } from './photos.js';
import { saveFile, voiceFileName, buildZip, isIOS } from './voicenote.js';

export const LP_BUCKET = 'labelled-photos';
const PAGE = 40;
const fileKey = (id, small) => `lp:${id}${small ? '/s' : ''}`;
const smallPath = p => p.replace(/\.jpg$/, '-s.jpg');
export const photoFileName = p => voiceFileName([p.activity, p.name, p.area].filter(Boolean).join(' - '), p.taken_at, '', 150).replace(/\.\w+$/, '.jpg');

async function smallCopy(blob) {
  const img = await createImageBitmap(blob), k = 320 / Math.max(img.width, img.height), c = document.createElement('canvas');
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  img.close();
  return new Promise(r => c.toBlob(r, 'image/jpeg', 0.7));
}
// Saved on this phone; the team gets a smaller copy (about 200 KB) at the next sync.
export async function keepPhoto(p, blob) {
  const copy = await compressPhoto(blob);
  await store.put('photos', copy, fileKey(p.id));
  await store.put('photos', await smallCopy(copy), fileKey(p.id, true));
  await store.put('lphotos', p);
}
async function dropLocal(id) {
  await store.del('lphotos', id); await store.del('photos', fileKey(id)); await store.del('photos', fileKey(id, true));
}
export async function uploadPhotos(supa, uid) {
  for (const p of await store.all('lphotos')) {
    const path = `${PID}/${uid}/${p.id}.jpg`;
    for (const small of [true, false]) {
      const blob = await store.get('photos', fileKey(p.id, small));
      if (!blob) continue;
      const { error } = await supa.storage.from(LP_BUCKET).upload(small ? smallPath(path) : path, blob, { contentType: 'image/jpeg', upsert: false });
      if (error && !/exists|duplicate/i.test(error.message)) throw new Error(`Photo upload failed: ${error.message}`);
    }
    const { error } = await supa.from('labelled_photos').upsert({ id: p.id, project: PID, name: p.name, area: p.area || null, activity: p.activity || null,
      path, user_id: uid, taken_at: p.taken_at }, { onConflict: 'id', ignoreDuplicates: true });
    if (error) throw new Error(`Saving the photo failed: ${error.message}`);
    await dropLocal(p.id);
  }
}

// Every photo of the project: the ones waiting on this phone, then the team's (needs internet).
export async function loadPhotos(supa, { local = true } = {}) {
  const mine = local ? (await store.all('lphotos')).map(p => ({ ...p, waiting: true })) : [];
  const team = [];
  if (supa && navigator.onLine) for (let from = 0; ; from += 1000) {
    const { data, error } = await supa.from('labelled_photos').select('*').eq('project', PID).order('taken_at', { ascending: false }).order('id').range(from, from + 999);
    if (error) throw new Error(`Could not load the photos: ${error.message}`);
    team.push(...data);
    if (data.length < 1000) break;
  }
  const waiting = new Set(mine.map(p => p.id));
  return [...mine, ...team.filter(p => !waiting.has(p.id))].sort((a, b) => b.taken_at.localeCompare(a.taken_at));
}

const h = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const when = d => new Date(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const PERIODS = [['', 'All dates'], ['1', 'Today'], ['7', 'Last 7 days'], ['30', 'Last 30 days']];
const since = days => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - (Number(days) - 1)); return d.toISOString(); };

// view: { area, days } is kept by the caller so the filters survive a redraw. zipMax: photos per ZIP file, to spare the phone's memory.
export function renderPhotoList(host, { photos, view, supa, uid, nameOf, projectName, hint, toast, zipMax, onDeleted }) {
  const src = async p => {
    if (p.waiting) { const b = await store.get('photos', fileKey(p.id)); if (b) return b; }
    const { data, error } = await supa.storage.from(LP_BUCKET).download(p.path);
    if (error) throw new Error(navigator.onLine ? 'Could not load the photo. Please try again.' : 'No internet connection. Photos load when you are online.');
    return data;
  };
  const areas = [...new Set(photos.map(p => p.area).filter(Boolean))].sort();
  if (view.area && !areas.includes(view.area)) view.area = '';
  const draw = () => {
    const from = view.days ? since(view.days) : '';
    const shown = photos.filter(p => (!view.area || p.area === view.area) && p.taken_at >= from);
    const parts = Math.max(1, Math.ceil(shown.length / zipMax));
    let part = 0, count = 0;
    const label = () => `⬇ Download all (${shown.length})${parts > 1 ? ` · file ${part + 1} of ${parts}` : ''}`;
    host.innerHTML = `<div class="plfilter"><select data-f="area" aria-label="Area"><option value="">All areas</option>${areas.map(a => `<option ${a === view.area ? 'selected' : ''}>${h(a)}</option>`).join('')}</select>
        <select data-f="days" aria-label="Date">${PERIODS.map(([v, l]) => `<option value="${v}" ${v === (view.days || '') ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <button type="button" class="btn primary" data-all ${shown.length ? '' : 'disabled'}>${label()}</button></div>
      <div class="count">${shown.length} photo${shown.length === 1 ? '' : 's'}</div><div class="hint" style="margin:0 2px 8px">${h(hint)}</div>
      <div class="plgrid"></div>${shown.length ? '<button type="button" class="btn more" data-more>Show more</button>' : '<div class="empty">No photos here yet. Tap a structure on the map, then Take a photo with its name.</div>'}`;
    host.querySelectorAll('[data-f]').forEach(s => s.onchange = () => { view[s.dataset.f] = s.value; draw(); });
    const grid = host.querySelector('.plgrid'), more = host.querySelector('[data-more]');
    const next = async () => {
      const list = shown.slice(count, count + PAGE); count += list.length;
      if (more) more.hidden = count >= shown.length;
      const cards = list.map(p => {
        const c = document.createElement('div'), mine = p.waiting || (uid && p.user_id === uid);
        c.className = 'card plcard';
        c.innerHTML = `<a class="plimg" target="_blank" rel="noopener"></a><div class="name" dir="auto">${h(p.activity || p.name)}</div><div class="hint">${p.activity ? h(p.name) + ' · ' : ''}${h(p.area)}</div>
          <div class="hint">${when(p.taken_at)} · ${h(p.waiting ? 'me' : nameOf(p.user_id))}</div>${p.waiting ? '<div><span class="tag local">Not synced</span></div>' : ''}
          <div class="plact"><button type="button" class="linkbtn" data-dl>⬇ Download</button>${mine ? '<button type="button" class="linkbtn" data-rm>Delete</button>' : ''}</div>`;
        c.querySelector('[data-dl]').onclick = async e => { const b = e.currentTarget; b.disabled = true; try { await saveFile(await src(p), photoFileName(p)); } catch (err) { toast(err.message); } b.disabled = false; };
        c.querySelector('[data-rm]')?.addEventListener('click', async () => {
          if (!confirm(p.waiting ? 'Delete this photo from the app?' : 'Delete this photo for the whole team?')) return;
          try {
            if (p.waiting) await dropLocal(p.id);
            else {
              const f = await supa.storage.from(LP_BUCKET).remove([p.path, smallPath(p.path)]);
              const r = f.error ? f : await supa.from('labelled_photos').delete().eq('id', p.id);
              if (r.error) throw new Error('The photo could not be deleted. Please try again online.');
            }
            onDeleted(p);
          } catch (err) { toast(err.message); }
        });
        grid.append(c);
        return c;
      });
      const show = (i, small, full) => { const a = cards[i].querySelector('.plimg'); a.innerHTML = `<img loading="lazy" alt="Photo of ${h(list[i].name)}">`; a.firstChild.src = small; if (full) a.href = full; };
      for (const [i, p] of list.entries()) if (p.waiting) {
        const [s, f] = [await store.get('photos', fileKey(p.id, true)), await store.get('photos', fileKey(p.id))];
        if (s && f) show(i, URL.createObjectURL(s), URL.createObjectURL(f));
      }
      const far = list.map((p, i) => [p, i]).filter(([p]) => !p.waiting);
      if (!far.length) return;
      const { data } = await supa.storage.from(LP_BUCKET).createSignedUrls(far.flatMap(([p]) => [smallPath(p.path), p.path]), 3600);
      far.forEach(([, i], n) => { const s = data?.[2 * n]?.signedUrl, f = data?.[2 * n + 1]?.signedUrl; if (s || f) show(i, s || f, f); });
    };
    if (more) more.onclick = next;
    next().catch(e => toast(e.message));
    host.querySelector('[data-all]').onclick = async e => {
      const b = e.currentTarget; b.disabled = true;
      try {
        const items = shown.slice(part * zipMax, (part + 1) * zipMax).map(p => ({ ...p, at: p.taken_at, file: photoFileName(p) }));
        const { zip, failed } = await buildZip(items, src, n => { b.textContent = `Collecting ${n} of ${items.length}…`; }, { what: 'photos', list: 'Photos list.csv',
          head: ['Taken', 'Project', 'Activity', 'Structure', 'Area', 'Taken by'], row: p => [when(p.taken_at), projectName, p.activity, p.name, p.area, p.waiting ? 'me' : nameOf(p.user_id)] });
        const name = voiceFileName(`${projectName} photos${parts > 1 ? ` ${part + 1} of ${parts}` : ''}`, new Date().toISOString(), '').replace(/\.\w+$/, '.zip');
        if (failed) toast(`${failed} photo${failed > 1 ? 's' : ''} could not be loaded and ${failed > 1 ? 'are' : 'is'} not in the ZIP.`);
        const done = () => { part = (part + 1) % parts; b.textContent = label(); };
        if (isIOS()) { // the share sheet only opens straight after a tap, so ask for one more
          const again = b.onclick;
          b.textContent = '⬇ ZIP ready, tap to save'; b.disabled = false;
          b.onclick = async () => { if (await saveFile(zip, name)) { b.onclick = again; done(); } };
          return;
        }
        await saveFile(zip, name); done();
      } catch (err) { toast(err.message); b.textContent = label(); }
      b.disabled = false;
    };
  };
  draw();
}
