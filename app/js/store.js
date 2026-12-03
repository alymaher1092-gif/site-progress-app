// Small IndexedDB wrapper. Everything the user records is kept here first,
// so the app works with no signal and nothing is lost before sync.
const DB_NAME = 'site-progress';
const DB_VERSION = 2;
let dbPromise;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = ev => {
        const db = req.result;
        if (ev.oldVersion >= 1) {
          // v2: remote progress is keyed per activity and element
          db.deleteObjectStore('remote');
          db.createObjectStore('remote', { keyPath: 'key' });
          return;
        }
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
  clear: name => tx(name, 'readwrite', s => req2p(s.clear())),
  putMany: (name, values) => tx(name, 'readwrite', s => Promise.all(values.map(v => req2p(s.put(v))))),
};
