/* SAM — Scanner · scan library (stage 6)

   The index of the scans in IndexedDB (name, date, frames, triangles, the model's file names
   and a thumbnail), so the tab can be closed and the scans are still listed. The model files
   themselves stay on the Mac under scanner/data/scans/<id>/ and are served by server.py — a
   model is megabytes of OBJ and texture, not something to keep twice. */

const DB_NAME = 'sam-scanner';
const DB_VER  = 1;
const STORE   = 'scans';

function open(){
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('this browser has no IndexedDB'));
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE))
        db.createObjectStore(STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB would not open'));
  });
}

function run(mode, fn){
  return open().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const store = tx.objectStore(STORE);
    let out;
    try { out = fn(store); } catch (err){ reject(err); return; }
    tx.oncomplete = () => { db.close(); resolve(out && out.result !== undefined ? out.result : out); };
    tx.onerror = () => { db.close(); reject(tx.error || new Error('IndexedDB failed')); };
    tx.onabort = () => { db.close(); reject(tx.error || new Error('IndexedDB aborted')); };
  }));
}

/* every saved scan, newest first */
export async function allScans(){
  const rows = await run('readonly', s => s.getAll());
  return (rows || []).sort((a, b) => (b.at || 0) - (a.at || 0));
}

export async function putScan(record){
  const rec = { ...record, at: record.at || Date.now() };
  await run('readwrite', s => s.put(rec));
  return rec;
}

export async function deleteScan(id){
  await run('readwrite', s => s.delete(id));
}

export async function clearScans(){
  await run('readwrite', s => s.clear());
}
