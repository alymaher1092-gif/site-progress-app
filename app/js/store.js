// Small IndexedDB wrapper. Everything the user records is kept here first,
// so the app works with no signal and nothing is lost before sync.
import { PID } from './project.js';
const DB_NAME = PID === 'mrj' ? 'site-progress' : `site-progress-${PID}`;
const DB_VERSION = 6;
let dbPromise;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = ev => {
        const db = req.result;
        // v4: voice notes on buildings, and the sound of voice notes (buildings and concerns), key = note / concern id
        if (ev.oldVersion < 4) { db.createObjectStore('voice', { keyPath: 'id' }); db.createObjectStore('audio'); }
        // v5: labelled photos waiting to sync (the pictures are in 'photos', key lp:<id>)
        if (ev.oldVersion < 5) db.createObjectStore('lphotos', { keyPath: 'id' });
        // v6: "No change" checks of the weekly round
        if (ev.oldVersion < 6) db.createObjectStore('visits', { keyPath: 'id' });
        if (ev.oldVersion >= 1) {
          if (ev.oldVersion < 2) {
            // v2: remote progress is keyed per activity and element
            db.deleteObjectStore('remote');
            db.createObjectStore('remote', { keyPath: 'key' });
          }
          // v3: areas of concern (mine waiting to sync + the team's, downloaded)
          if (ev.oldVersion < 3) db.createObjectStore('concerns', { keyPath: 'id' });
          return;
        }
        db.createObjectStore('concerns', { keyPath: 'id' });
        // entries: progress records made on this phone (synced or not)
        const entries = db.createObjectStore('entries', { keyPath: 'id' });
        entries.createIndex('activity_id', 'activity_id');
        entries.createIndex('synced', 'synced');
        // photos: compressed photo blobs waiting for upload, key = `${entryId}/${n}`
        db.createObjectStore('photos');
        // remote: latest progress per activity downloaded from the server
        db.createObjectStore('remote', { keyPath: 'key' });
        // meta: last sync time and similar small values
        db.createObjectStore('meta');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function tx(store, mode, fn) {
  return open().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let result;
    Promise.resolve(fn(s)).then(r => { result = r; });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

const req2p = req => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

export const store = {
  put: (name, value, key) => tx(name, 'readwrite', s => req2p(key === undefined ? s.put(value) : s.put(value, key))),
  get: (name, key) => tx(name, 'readonly', s => req2p(s.get(key))),
  del: (name, key) => tx(name, 'readwrite', s => req2p(s.delete(key))),
  all: name => tx(name, 'readonly', s => req2p(s.getAll())),
  // Reads and rewrites one record in the same transaction; fn returns the new record, or nothing to leave it.
  update: (name, key, fn) => tx(name, 'readwrite', async s => {
    const x = await req2p(s.get(key)), y = x && fn(x);
    if (y) await req2p(s.put(y));
    return y;
  }),
  clear: name => tx(name, 'readwrite', s => req2p(s.clear())),
  putMany: (name, values) => tx(name, 'readwrite', s => Promise.all(values.map(v => req2p(s.put(v))))),
};
