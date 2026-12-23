// Voice notes: a plain recording that can be played back and downloaded.
// - On a building: kept NOTE_DAYS days, then deleted for everyone (phone copy, server row and file).
// - On a concern: kept with the concern.
// This is separate from js/voice.js, which turns speech into progress updates.
import { store } from './store.js';
import { PID } from './project.js';

export const VOICE_BUCKET = 'voice-notes';
export const NOTE_DAYS = 6; // the server rules in supabase/schema.sql section 10 use the same number
export const MAX_SECONDS = 300;
const DAY = 86400000;
export const cutoffISO = () => new Date(Date.now() - NOTE_DAYS * DAY).toISOString();
export const daysLeft = n => Math.max(1, Math.ceil((new Date(n.recorded_at).getTime() + NOTE_DAYS * DAY - Date.now()) / DAY));
export const canRecord = Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
export const fmtLen = s => `${Math.floor((s || 0) / 60)}:${String(Math.round(s || 0) % 60).padStart(2, '0')}`;

// AAC in an .m4a file plays on every phone and PC; older Android phones record WebM instead.
const TYPES = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg'];
const extOf = mime => /mp4|m4a|aac/.test(mime || '') ? 'm4a' : /ogg/.test(mime || '') ? 'ogg' : 'webm';

// label + date and time of the recording
export function voiceFileName(label, at, mime, max = 100) {
  const d = new Date(new Date(at).getTime() - new Date(at).getTimezoneOffset() * 60000).toISOString();
  const clean = String(label).replace(/[\\/:*?"<>|#%]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, max);
  return `${clean} ${d.slice(0, 10)} ${d.slice(11, 16).replace(':', '-')}.${extOf(mime)}`;
}
export const buildingPath = (uid, n) => `${PID}/${uid}/buildings/${n.id}.${extOf(n.mime)}`;
export const concernPath = (uid, c) => `${PID}/${uid}/concerns/${c.id}.${extOf(c.voice_mime)}`;

// Opens the recording box. Resolves with { blob, mime, seconds }, or null when cancelled.
export async function recordVoice(title) {
  if (!canRecord) throw new Error('This phone or browser cannot record sound in the app.');
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch { throw new Error('The microphone is not allowed for this app. Allow it in the phone settings and try again.'); }
  const d = document.createElement('dialog');
  try {
    const type = TYPES.find(t => MediaRecorder.isTypeSupported?.(t));
    const rec = new MediaRecorder(stream, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: 32000 });
    const chunks = [];
    rec.ondataavailable = e => e.data.size && chunks.push(e.data);
    d.className = 'sheet vrec';
    d.innerHTML = `<form method="dialog" class="body"><h2>Recording voice note</h2><div class="hint" id="vnTitle"></div>
      <div class="vtime"><i></i><b id="vnSec">0:00</b> <span class="hint">of ${fmtLen(MAX_SECONDS)}</span></div>
      <div class="two"><button class="btn" value="cancel" type="submit">Cancel</button><button class="btn primary" value="ok" type="submit">Stop and save</button></div></form>`;
    d.querySelector('#vnTitle').textContent = title;
    d.addEventListener('cancel', e => e.preventDefault()); // the back button must not lose a recording
    document.body.appendChild(d);
    const stopped = new Promise((res, rej) => { rec.onstop = res; rec.onerror = () => rej(new Error('Recording failed. Please try again.')); });
    const closed = new Promise(r => d.addEventListener('close', () => r(d.returnValue === 'ok'), { once: true }));
    rec.start(1000);
    const t0 = Date.now(), secs = () => Math.min(MAX_SECONDS, (Date.now() - t0) / 1000);
    const tick = setInterval(() => { d.querySelector('#vnSec').textContent = fmtLen(Math.floor(secs())); if (secs() >= MAX_SECONDS) d.close('ok'); }, 250);
    d.showModal();
    // a phone call can stop the recording: keep what was said until then
    let ok, seconds;
    try { ok = await Promise.race([closed, stopped.then(() => true)]); seconds = Math.max(1, Math.round(secs())); }
    finally { clearInterval(tick); }
    if (rec.state !== 'inactive') rec.stop();
    await stopped;
    if (!ok) return null;
    const mime = (rec.mimeType || type || chunks[0]?.type || 'audio/mp4').split(';')[0];
    const blob = new Blob(chunks, { type: mime });
    if (!blob.size) throw new Error('Nothing was recorded. Please try again.');
    return { blob, mime, seconds };
  } finally {
    stream.getTracks().forEach(t => t.stop());
    if (d.open) d.close();
    d.remove();
  }
}

// The sound itself: from this phone when it is here, otherwise downloaded once and kept for offline use.
export async function getAudio(supa, id, path) {
  const local = await store.get('audio', id);
  if (local) return local;
  if (!supa || !path) throw new Error('This voice note is not on this phone.');
  if (!navigator.onLine) throw new Error('No internet connection. This voice note plays when you are online.');
  const { data, error } = await supa.storage.from(VOICE_BUCKET).download(path);
  if (error) throw new Error('Could not load the voice note. Please try again.');
  await store.put('audio', data, id).catch(() => {});
  return data;
}

// Player and Download button. `src()` returns the sound; `name` is the file name when saved.
export function mountPlayer(host, { has, src, name, seconds, onError }) {
  host.classList.add('vplayer');
  host.innerHTML = `<div class="vslot"></div><button type="button" class="btn" data-dl aria-label="Download voice note">⬇ Download</button>`;
  const slot = host.querySelector('.vslot');
  const fill = async play => {
    const blob = await src();
    const a = document.createElement('audio');
    a.controls = true; a.preload = 'metadata'; a.src = URL.createObjectURL(blob);
    a.onerror = () => onError('This phone cannot play this recording. Download it to play it elsewhere.');
    slot.replaceChildren(a);
    if (play) a.play().catch(() => { /* the phone wants a tap on the player itself */ });
  };
  if (has) fill(false).catch(e => onError(e.message));
  else {
    slot.innerHTML = `<button type="button" class="btn block" data-play>▶ Play ${seconds ? fmtLen(seconds) : ''}</button>`;
    slot.querySelector('[data-play]').onclick = async e => { e.currentTarget.disabled = true; try { await fill(true); } catch (err) { onError(err.message); const b = slot.querySelector('[data-play]'); if (b) b.disabled = false; } };
  }
  host.querySelector('[data-dl]').onclick = async e => {
    const b = e.currentTarget; b.disabled = true;
    try { await saveFile(await src(), name); } catch (err) { onError(err.message); }
    b.disabled = false;
  };
}
export const isIOS = () => Boolean(/iPhone|iPad/.test(navigator.userAgent) && navigator.canShare);
// iPhone: the share sheet ("Save to Files", WhatsApp...) keeps the file name. Elsewhere: a normal download.
// Returns false when the user closed the share sheet without choosing anything.
export async function saveFile(blob, name) {
  if (isIOS()) {
    const file = new File([blob], name, { type: blob.type });
    if (navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file] }); return true; }
      catch (e) { if (e.name === 'AbortError') return false; }
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  return true;
}

// ---------- Building notes on this phone ----------
export async function buildingNotes(buildingId) {
  const cut = cutoffISO();
  return (await store.all('voice')).filter(n => n.building_id === buildingId && !n.deleted && n.recorded_at > cut)
    .sort((x, y) => y.recorded_at.localeCompare(x.recorded_at));
}
export async function dropNote(id) { await store.del('audio', id); await store.del('voice', id); }
export async function dropExpiredNotes() {
  const cut = cutoffISO();
  for (const n of await store.all('voice')) if (n.recorded_at <= cut) await dropNote(n.id);
}

// Upload new notes, delete removed and expired ones, download the team's list.
export async function syncVoiceNotes(supa, uid) {
  const fail = (what, error) => { if (error) throw new Error(`${what}: ${error.message}`); };
  await dropExpiredNotes();
  for (const n of (await store.all('voice')).filter(x => x.dirty)) {
    if (n.deleted) {
      fail('Deleting a voice note failed', (await supa.storage.from(VOICE_BUCKET).remove([n.path])).error);
      fail('Deleting a voice note failed', (await supa.from('voice_notes').delete().eq('id', n.id)).error);
      await dropNote(n.id);
      continue;
    }
    const blob = await store.get('audio', n.id);
    if (!blob) { await dropNote(n.id); continue; }
    const path = buildingPath(uid, n);
    const { error } = await supa.storage.from(VOICE_BUCKET).upload(path, blob, { contentType: n.mime, upsert: false });
    if (error && !/exists|duplicate/i.test(error.message)) fail('Voice note upload failed', error);
    fail('Saving the voice note failed', (await supa.from('voice_notes').upsert({
      id: n.id, project: PID, building_id: n.building_id, building_name: n.building_name, area: n.area || null,
      path, mime: n.mime, seconds: n.seconds, user_id: uid, recorded_at: n.recorded_at,
    }, { onConflict: 'id', ignoreDuplicates: true })).error);
    // deleted on the phone while it was uploading: remove it from the server at the next sync
    const now = await store.get('voice', n.id);
    if (now) await store.put('voice', { ...now, path, user_id: uid, uploaded: true, dirty: Boolean(now.deleted) });
  }
  // Server clean-up: whichever phone syncs first after the 6 days removes the file, then its row.
  const { data: old, error: oErr } = await supa.from('voice_notes').select('id, path').eq('project', PID).lte('recorded_at', cutoffISO()).limit(100);
  fail('Voice notes', oErr);
  if (old.length) {
    const { error } = await supa.storage.from(VOICE_BUCKET).remove(old.map(o => o.path));
    if (!error) await supa.from('voice_notes').delete().in('id', old.map(o => o.id));
  }
  const { data: team, error: tErr } = await supa.from('voice_notes').select('*').eq('project', PID).gt('recorded_at', cutoffISO()).order('recorded_at', { ascending: false }).limit(1000);
  fail('Voice notes', tErr);
  const ids = new Set(team.map(n => n.id)), mine = await store.all('voice');
  const dirty = new Set(mine.filter(n => n.dirty).map(n => n.id));
  for (const n of mine) if (!n.dirty && !ids.has(n.id)) await dropNote(n.id); // deleted by its recorder
  await store.putMany('voice', team.filter(n => !dirty.has(n.id)).map(n => ({ ...n, uploaded: true, dirty: false })));
}

// ---------- List of every voice note (phone Updates tab, office Voice notes tab) ----------
// One shape for both kinds; area, building and the concern fields are shown in the list, the Excel list and the file name.
const areaName = a => a === 'HV' ? 'High Voltage' : a || '';
const day = d => d ? new Date(d.length === 10 ? d + 'T00:00:00' : d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '';
const concernBuildings = c => c.general ? '' : (c.buildings || []).map(b => b.split('|')[1] || b).join(', ');
const concernAreas = c => c.general ? 'General (all buildings)' : (c.areas || []).map(areaName).join(', ');
// "Pump House - Steam 2026-12-23 08-30.m4a", "Concern - Pump House - GT-13 Area 2026-12-23 08-30.m4a"
const join = (...x) => x.filter(Boolean).join(' - ');
export const noteFileName = n => voiceFileName(join(n.building_name, areaName(n.area)), n.recorded_at, n.mime);
export const concernFileName = c => voiceFileName(join('Concern', concernBuildings(c).slice(0, 60), concernAreas(c)), c.created_at, c.voice_mime);
export function voiceItems(notes, concerns, nameOf) {
  return [
    ...notes.filter(n => !n.deleted && n.recorded_at > cutoffISO()).map(n => ({ id: n.id, kind: 'Building', title: n.building_name, area: areaName(n.area), building: n.building_name,
      by: nameOf(n.user_id), at: n.recorded_at, seconds: n.seconds, mime: n.mime, path: n.path,
      until: new Date(new Date(n.recorded_at).getTime() + NOTE_DAYS * DAY).toISOString(), file: noteFileName(n) })),
    ...concerns.filter(c => c.voice_seconds).map(c => ({ id: c.id, kind: 'Concern', title: c.title, area: concernAreas(c), building: concernBuildings(c),
      details: c.details || '', status: c.status === 'closed' ? 'Closed' : 'Open', owner: c.owner_name || (c.owner_id && nameOf(c.owner_id)) || '', due: c.due_date || '',
      by: nameOf(c.user_id), at: c.created_at, seconds: c.voice_seconds, mime: c.voice_mime, path: c.voice_path, until: null, file: concernFileName(c) })),
  ].sort((x, y) => y.at.localeCompare(x.at));
}

const h = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const when = d => new Date(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
// view: { kind } is kept by the caller so the chosen filter survives a redraw. src(item) returns the sound.
export function renderVoiceList(host, { items, view, src, hasLocal = () => false, projectName, hint, toast }) {
  const draw = () => {
    const kinds = [['', 'All'], ['Building', 'Buildings'], ['Concern', 'Concerns']];
    const shown = items.filter(i => !view.kind || i.kind === view.kind);
    const total = shown.reduce((t, i) => t + (i.seconds || 0), 0);
    host.innerHTML = `<div class="vtools"><div class="chips">${kinds.map(([k, l]) => `<button type="button" data-vk="${k}" class="${(view.kind || '') === k ? 'on' : ''}">${l} (${items.filter(i => !k || i.kind === k).length})</button>`).join('')}</div>
        <button type="button" class="btn primary block" data-all ${shown.length ? '' : 'disabled'}>⬇ Download all (${shown.length})</button></div>
      <div class="count">${shown.length} voice note${shown.length === 1 ? '' : 's'} · ${fmtLen(total)} in total</div>
      <div class="hint" style="margin:0 2px 8px">${h(hint)}</div>
      <div class="list vlist">${shown.map((i, n) => `<div class="card vnote"><div><div class="ctop"><span class="id">${when(i.at)}</span><span class="tag">${i.kind}</span></div>
          <div class="name">${h(i.title)}</div><dl class="facts">${[['Area', i.area], ['Building', i.kind === 'Concern' && i.building], ['Details', i.details], ['Status', i.status], ['Owner', i.owner], ['Due', day(i.due)],
            ['Recorded by', i.by], ['Length', fmtLen(i.seconds)], ['Deleted on', day(i.until)]].filter(([, v]) => v).map(([k, v]) => `<dt>${k}</dt><dd dir="auto">${h(v)}</dd>`).join('')}</dl></div>
          <div data-vi="${n}"></div></div>`).join('') || '<div class="empty">No voice notes here yet.</div>'}</div>`;
    host.querySelectorAll('[data-vk]').forEach(b => b.onclick = () => { view.kind = b.dataset.vk; draw(); });
    host.querySelectorAll('[data-vi]').forEach(d => { const i = shown[Number(d.dataset.vi)];
      mountPlayer(d, { has: hasLocal(i), src: () => src(i), name: i.file, seconds: i.seconds, onError: toast }); });
    host.querySelector('[data-all]').onclick = async e => {
      const b = e.currentTarget, label = b.textContent; b.disabled = true;
      try {
        const { zip, failed } = await zipVoiceNotes(shown, src, projectName, n => { b.textContent = `Collecting ${n} of ${shown.length}…`; });
        const name = voiceFileName(`${projectName} voice notes`, new Date().toISOString(), '').replace(/\.\w+$/, '.zip');
        if (failed) toast(`${failed} voice note${failed > 1 ? 's' : ''} could not be loaded and ${failed > 1 ? 'are' : 'is'} not in the ZIP.`);
        if (isIOS()) { // the share sheet only opens straight after a tap, so ask for one more
          b.textContent = '⬇ ZIP ready, tap to save'; b.disabled = false;
          b.onclick = async () => { await saveFile(zip, name); draw(); };
          return;
        }
        await saveFile(zip, name);
      } catch (err) { toast(err.message); }
      b.textContent = label; b.disabled = false;
    };
  };
  draw();
}

const zipVoiceNotes = (items, src, projectName, onProgress) => buildZip(items, src, onProgress, { what: 'voice notes', list: 'Voice notes list.csv',
  head: ['Recorded', 'Project', 'Type', 'Area', 'Building', 'Concern', 'Details', 'Status', 'Owner', 'Due date', 'Recorded by', 'Length', 'Deleted on'],
  row: it => [when(it.at), projectName, it.kind, it.area, it.building, it.kind === 'Concern' ? it.title : '', it.details, it.status, it.owner, day(it.due), it.by, fmtLen(it.seconds), day(it.until)] });
// One ZIP of files plus an Excel-readable list of them. items: { file, at }; src(item) returns the file's content.
export async function buildZip(items, src, onProgress, { what, list, head, row }) {
  const blobs = new Array(items.length).fill(null), queue = items.map((_, i) => i);
  let n = 0;
  const worker = async () => { while (queue.length) { const i = queue.shift(); try { blobs[i] = await src(items[i]); } catch { /* counted below */ } onProgress(++n); } };
  onProgress(0);
  await Promise.all([worker(), worker(), worker(), worker()]);
  const failed = blobs.filter(b => !b).length;
  if (failed === items.length) throw new Error(navigator.onLine ? `The ${what} could not be loaded. Please try again.` : `No internet connection. The ${what} download when you are online.`);
  const used = new Set(), files = [];
  const cell = v => { let s = String(v ?? ''); if (/^[=+\-@]/.test(s)) s = `'${s}`; return `"${s.replace(/"/g, '""')}"`; };
  const rows = [[...head, 'File']];
  for (const [i, it] of items.entries()) {
    let name = it.file;
    for (let k = 2; used.has(name.toLowerCase()); k++) name = it.file.replace(/(\.\w+)$/, ` (${k})$1`);
    if (blobs[i]) { used.add(name.toLowerCase()); files.push({ name, data: new Uint8Array(await blobs[i].arrayBuffer()), at: it.at }); }
    rows.push([...row(it), blobs[i] ? name : 'could not be loaded']);
  }
  files.unshift({ name: list, data: new TextEncoder().encode('\ufeff' + rows.map(r => r.map(cell).join(',')).join('\r\n')), at: new Date().toISOString() });
  return { zip: makeZip(files), failed };
}
// Plain ZIP without compression (recordings and photos are compressed already).
const CRC = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
function makeZip(files) {
  const parts = [], dir = [];
  let pos = 0, dirSize = 0;
  for (const f of files) {
    const name = new TextEncoder().encode(f.name), d = new Date(f.at);
    let crc = 0xFFFFFFFF;
    for (const x of f.data) crc = CRC[(crc ^ x) & 255] ^ (crc >>> 8);
    crc = (crc ^ 0xFFFFFFFF) >>> 0;
    const common = new DataView(new ArrayBuffer(26)); // the fields shared by both headers
    [[0, 20], [2, 0x0800], [4, 0], [6, d.getHours() << 11 | d.getMinutes() << 5 | d.getSeconds() >> 1], [8, (d.getFullYear() - 1980) << 9 | (d.getMonth() + 1) << 5 | d.getDate()], [22, name.length], [24, 0]].forEach(([o, v]) => common.setUint16(o, v, true));
    [[10, crc], [14, f.data.length], [18, f.data.length]].forEach(([o, v]) => common.setUint32(o, v, true));
    parts.push(new Uint8Array([0x50, 0x4B, 3, 4]), common.buffer, name, f.data);
    const tail = new DataView(new ArrayBuffer(14)); tail.setUint32(10, pos, true);
    dir.push(new Uint8Array([0x50, 0x4B, 1, 2, 20, 0]), common.buffer, tail.buffer, name);
    pos += 30 + name.length + f.data.length; dirSize += 46 + name.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054B50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, dirSize, true); end.setUint32(16, pos, true);
  return new Blob([...parts, ...dir, end.buffer], { type: 'application/zip' });
}
