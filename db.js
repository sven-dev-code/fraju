// Speicherung auf dem Gerät (IndexedDB)
let dbp;
function open() {
  return dbp ??= new Promise((ok, err) => {
    const r = indexedDB.open('fraju', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('felsen', { keyPath: 'id' });
    r.onsuccess = () => ok(r.result);
    r.onerror = () => { dbp = undefined; err(r.error); };
  });
}
async function run(mode, fn) {
  const tx = (await open()).transaction('felsen', mode);
  const req = fn(tx.objectStore('felsen'));
  return new Promise((ok, err) => {
    tx.oncomplete = () => ok(req.result);
    tx.onerror = tx.onabort = () => err(tx.error || req.error);
  });
}
export const alle = () => run('readonly', s => s.getAll());
export const einer = id => run('readonly', s => s.get(id));
export const speichern = f => run('readwrite', s => s.put(f));
export const loeschen = id => run('readwrite', s => s.delete(id));
