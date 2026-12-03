import { store } from './store.js';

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
  return (await store.all('entries')).filter(e => !e.synced).length;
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
        note: entry.note || null,
        photo_paths: paths,
        lat: entry.lat ?? null,
        lng: entry.lng ?? null,
        gps_accuracy_m: entry.gps_accuracy_m ?? null,
        recorded_at: entry.recorded_at,
      };
      const { error } = await supa.from('progress_entries').upsert(row, { onConflict: 'id', ignoreDuplicates: true });
      if (error) throw new Error(`Saving failed: ${error.message}`);
      entry.synced = true;
      entry.synced_at = new Date().toISOString();
      await store.put('entries', entry);
      for (let i = 0; i < (entry.photo_count || 0); i++) await store.del('photos', `${entry.id}/${i}`);
      done++;
    }

    onProgress('Downloading team progress');
    const latest = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supa.from('latest_progress').select('*').range(from, from + 999);
      if (error) throw new Error(`Download failed: ${error.message}`);
      latest.push(...data);
      if (data.length < 1000) break;
    }
    const { data: cal } = await supa.from('map_calibration').select('points, created_at').order('created_at', { ascending: false }).limit(1);
    if (cal && cal.length) {
      const { solveCalibration } = await import('./map.js');
      const local = await store.get('meta', 'calibration');
      if (!local || local.savedAt < cal[0].created_at) {
        const r = solveCalibration(cal[0].points[0], cal[0].points[1]);
        await store.put('meta', { ...r, points: cal[0].points, savedAt: cal[0].created_at }, 'calibration');
      }
    }
    await store.clear('remote');
    await store.putMany('remote', latest.map(r => ({ ...r, key: r.element_id ? `${r.activity_id}|${r.element_id}` : r.activity_id })));
    const at = new Date().toISOString();
    await store.put('meta', at, 'lastSyncAt');
    return { uploaded: done, at };
  })().finally(() => { running = null; });
  return running;
}
