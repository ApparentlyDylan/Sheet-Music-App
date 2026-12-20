// Local-only persistence (IndexedDB). Nothing leaves the device.
const DB_NAME = 'stave';
const DB_VERSION = 1;
export const STORES = ['scores', 'files', 'annotations', 'bookmarks', 'setlists', 'audio', 'thumbs', 'kv'];

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of STORES) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: name === 'kv' || name === 'annotations' || name === 'thumbs' ? 'key' : 'id' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Database is blocked by another open tab.'));
  });
  return dbPromise;
}

function wrap(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(store, mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    let result;
    Promise.resolve(fn(t.objectStore(store))).then(r => { result = r; }, reject);
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Transaction aborted'));
  });
}

export const db = {
  get: (store, key) => tx(store, 'readonly', s => wrap(s.get(key))),
  getAll: (store) => tx(store, 'readonly', s => wrap(s.getAll())),
  getAllKeys: (store) => tx(store, 'readonly', s => wrap(s.getAllKeys())),
  put: (store, value) => tx(store, 'readwrite', s => wrap(s.put(value))),
  putMany: (store, values) => tx(store, 'readwrite', s => { for (const v of values) s.put(v); }),
  delete: (store, key) => tx(store, 'readwrite', s => wrap(s.delete(key))),
  deleteMany: (store, keys) => tx(store, 'readwrite', s => { for (const k of keys) s.delete(k); }),
  clear: (store) => tx(store, 'readwrite', s => wrap(s.clear())),
  // Delete all keys with a given string prefix (for per-score keyed stores).
  deletePrefix: (store, prefix) => tx(store, 'readwrite', s => {
    const range = IDBKeyRange.bound(prefix, prefix + '\uffff');
    s.delete(range);
  }),
  getPrefix: (store, prefix) => tx(store, 'readonly', s => wrap(s.getAll(IDBKeyRange.bound(prefix, prefix + '\uffff')))),
};

export function uid() {
  const a = new Uint8Array(9);
  crypto.getRandomValues(a);
  return Array.from(a, b => b.toString(36).padStart(2, '0')).join('').slice(0, 14);
}

export async function requestPersistence() {
  try {
    if (navigator.storage?.persist) {
      if (await navigator.storage.persisted()) return true;
      return await navigator.storage.persist();
    }
  } catch { /* ignore */ }
  return false;
}

export async function storageEstimate() {
  try { return await navigator.storage?.estimate?.(); } catch { return null; }
}
