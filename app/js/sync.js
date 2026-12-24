import { store } from './store.js';
import { PID } from './project.js';
import { loadDataDate } from './datadate.js';
import { uploadPhotos } from './photolist.js';
import { VOICE_BUCKET, concernPath, syncVoiceNotes } from './voicenote.js';

const cfg = window.APP_CONFIG || {};
export const isConfigured = Boolean(cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY);
export const supa = isConfigured ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true },
}) : null;

const PHOTO_BUCKET = 'progress-photos';
let running = null;

export async function lastSyncAt() {
  return (await store.get('meta', 'lastSyncAt')) || null;
}

export async function pendingCount() {
  return (await store.all('entries')).filter(e => !e.synced).length
    + (await store.all('concerns')).filter(c => c.dirty).length
    + (await store.all('voice')).filter(n => n.dirty).length
    + (await store.all('lphotos')).length;
}

export async function isAutoSyncDue() {
  const last = await lastSyncAt();
  const hours = Number(cfg.AUTO_SYNC_HOURS || 24);
  return !last || (Date.now() - new Date(last).getTime()) >= hours * 3600 * 1000;
}

// Uploads every unsynced entry with its photos, then downloads the team's
// latest progress. Safe to run again after a failure: entry ids are made on
// the phone, so a retry never creates duplicates.
export function syncNow(onProgress = () => {}) {
  if (running) return running;
  running = (async () => {
    if (!isConfigured) throw new Error('Demo mode: no server is set up yet.');
    if (!navigator.onLine) throw new Error('No internet connection. Your updates are saved on the phone.');
    const { data: { session } } = await supa.auth.getSession();
    if (!session) throw new Error('Please sign in to sync.');
    const uid = session.user.id;

    const pending = (await store.all('entries')).filter(e => !e.synced);
    let done = 0;
    for (const entry of pending) {
      onProgress(`Uploading ${done + 1} of ${pending.length}`);
      const paths = [];
      for (let i = 0; i < (entry.photo_count || 0); i++) {
        const key = `${entry.id}/${i}`;
        const path = `${uid}/${entry.id}/${i}.jpg`;
        const blob = await store.get('photos', key);
        if (blob) {
          const { error } = await supa.storage.from(PHOTO_BUCKET).upload(path, blob, { contentType: 'image/jpeg', upsert: false });
          if (error && !/exists|duplicate/i.test(error.message)) throw new Error(`Photo upload failed: ${error.message}`);
        }
        paths.push(path);
      }
      const row = {
        id: entry.id,
        activity_id: entry.activity_id,
        element_id: entry.element_id || null,
        user_id: uid,
        actual_start: entry.actual_start || null,
        actual_finish: entry.actual_finish || null,
        pct_complete: entry.pct_complete,
        remaining_days: entry.remaining_days ?? null,
        note: entry.note || null,
        photo_paths: paths,
        lat: entry.lat ?? null,
        lng: entry.lng ?? null,
        gps_accuracy_m: entry.gps_accuracy_m ?? null,
        recorded_at: entry.recorded_at,
        project: PID,
      };
      const { error } = await supa.from('progress_entries').upsert(row, { onConflict: 'id', ignoreDuplicates: true });
      if (error) throw new Error(`Saving failed: ${error.message}`);
      entry.synced = true;
      entry.synced_at = new Date().toISOString();
      await store.put('entries', entry);
      for (let i = 0; i < (entry.photo_count || 0); i++) await store.del('photos', `${entry.id}/${i}`);
      done++;
    }

    // Areas of concern: upload new ones and status changes, then download the team's list.
    const myConcerns = (await store.all('concerns')).filter(c => c.dirty);
    for (const c of myConcerns) {
      onProgress('Uploading concerns');
      if (c.isNew) {
        const paths = [];
        for (let i = 0; i < (c.photo_count || 0); i++) {
          const path = `${uid}/concerns/${c.id}/${i}.jpg`;
          const blob = await store.get('photos', `c:${c.id}/${i}`);
          if (blob) {
            const { error } = await supa.storage.from(PHOTO_BUCKET).upload(path, blob, { contentType: 'image/jpeg', upsert: false });
            if (error && !/exists|duplicate/i.test(error.message)) throw new Error(`Photo upload failed: ${error.message}`);
          }
          paths.push(path);
        }
        const voice = c.voice_seconds ? await store.get('audio', c.id) : null;
        if (voice) {
          c.voice_path = concernPath(uid, c);
          const { error } = await supa.storage.from(VOICE_BUCKET).upload(c.voice_path, voice, { contentType: c.voice_mime, upsert: false });
          if (error && !/exists|duplicate/i.test(error.message)) throw new Error(`Voice note upload failed: ${error.message}`);
        }
        const { error } = await supa.from('concerns').upsert({
          id: c.id, title: c.title, details: c.details || null, general: !!c.general, areas: c.areas || [], buildings: c.buildings || [],
          photo_paths: paths, project: PID, lat: c.lat ?? null, lng: c.lng ?? null, user_id: uid, created_at: c.created_at,
          owner_name: c.owner_name || null, owner_id: c.owner_id || null, due_date: c.due_date || null, start_date: c.start_date || null,
          ...(voice ? { voice_path: c.voice_path, voice_mime: c.voice_mime, voice_seconds: c.voice_seconds } : {}),
        }, { onConflict: 'id', ignoreDuplicates: true });
        if (error) throw new Error(`Saving concern failed: ${error.message}`);
        for (let i = 0; i < (c.photo_count || 0); i++) await store.del('photos', `c:${c.id}/${i}`);
      }
      if (c.statusChanged) {
        const { error } = await supa.from('concerns').update({ status: c.status, closed_by: c.status === 'closed' ? uid : null,
          closed_at: c.status === 'closed' ? c.closed_at : null, close_note: c.close_note || null }).eq('id', c.id);
        if (error) throw new Error(`Updating concern failed: ${error.message}`);
      }
      if (c.assignChanged && !c.isNew) {
        const { error } = await supa.from('concerns').update({ owner_name: c.owner_name || null, owner_id: c.owner_id || null, due_date: c.due_date || null, start_date: c.start_date || null }).eq('id', c.id);
        if (error) throw new Error(`Updating concern owner failed: ${error.message}`);
      }
      await store.put('concerns', { ...c, dirty: false, isNew: false, statusChanged: false, assignChanged: false });
    }
    const { data: team, error: cErr } = await supa.from('concerns').select('*').eq('project', PID).order('created_at', { ascending: false }).limit(2000);
    if (cErr) throw new Error(`Download failed: ${cErr.message}`);
    const stillDirty = new Set((await store.all('concerns')).filter(c => c.dirty).map(c => c.id));
    await store.putMany('concerns', team.filter(c => !stillDirty.has(c.id)).map(c => ({ ...c, dirty: false })));

    const { data: people } = await supa.from('profiles').select('id, full_name, role');
    if (people) await store.put('meta', Object.fromEntries(people.map(p => [p.id, { name: p.full_name, role: p.role }])), 'people');

    onProgress('Downloading team progress');
    const latest = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supa.from('latest_progress').select('*').eq('project', PID).range(from, from + 999);
      if (error) throw new Error(`Download failed: ${error.message}`);
      latest.push(...data);
      if (data.length < 1000) break;
    }
    const { data: cal } = await supa.from('map_calibration').select('points, created_at').eq('project', PID).order('created_at', { ascending: false }).limit(1);
    if (cal && cal.length) {
      const { solveCalibration } = await import('./map.js');
      const local = await store.get('meta', 'calibration');
      if (!local || local.savedAt < cal[0].created_at) {
        const r = solveCalibration(cal[0].points);
        await store.put('meta', { ...r, points: cal[0].points, savedAt: cal[0].created_at }, 'calibration');
      }
    }
    await loadDataDate(supa);
    await store.clear('remote');
    await store.putMany('remote', latest.map(r => ({ ...r, key: r.element_id ? `${r.activity_id}|${r.element_id}` : r.activity_id })));
    const at = new Date().toISOString();
    await store.put('meta', at, 'lastSyncAt');
    // Last, so a problem with a photo or voice note never holds back progress updates.
    let warning = '';
    try { onProgress('Uploading photos'); await uploadPhotos(supa, uid); } catch (e) { warning = e.message; }
    try { onProgress('Syncing voice notes'); await syncVoiceNotes(supa, uid); } catch (e) { warning = warning || e.message; }
    return { uploaded: done, at, warning };
  })().finally(() => { running = null; });
  return running;
}
