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

// "GT-13 Pump House 2026-12-23 08-30.m4a"
export function voiceFileName(label, at, mime) {
  const d = new Date(new Date(at).getTime() - new Date(at).getTimezoneOffset() * 60000).toISOString();
  const clean = String(label).replace(/[\\/:*?"<>|#%]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 100);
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
// iPhone: the share sheet ("Save to Files", WhatsApp...) keeps the file name. Elsewhere: a normal download.
async function saveFile(blob, name) {
  if (/iPhone|iPad/.test(navigator.userAgent) && navigator.canShare) {
    const file = new File([blob], name, { type: blob.type });
    if (navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file] }); return; }
      catch (e) { if (e.name === 'AbortError') return; }
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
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
