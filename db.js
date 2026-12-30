// Speicherung auf dem Gerät (IndexedDB)
// felsen: Datensätze samt Foto. Zusätzliche Felder für das Teilen:
//   stand  Zeitpunkt der letzten Änderung hier   hoch     Stand, der zuletzt hochgeladen wurde
//   von, vonName  Besitzer                       fremd    gehört einem anderen Benutzer
//   privat bleibt nur auf diesem Gerät           fotoHoch Foto ist hochgeladen
// routen: Routen, die jemand auf einem fremden Felsen angelegt hat. Eigene Routen stehen direkt im Felsen.
//   fels   id des Felsens   geloescht  wartet darauf, auch beim Server gelöscht zu werden
// meta: kleine Werte wie der letzte Abgleich
let dbp;
function open() {
  return dbp ??= new Promise((ok, err) => {
    const r = indexedDB.open('fraju', 3);
    r.onupgradeneeded = e => {
      if (e.oldVersion < 1) r.result.createObjectStore('felsen', { keyPath: 'id' });
      if (e.oldVersion < 2) r.result.createObjectStore('meta');
      if (e.oldVersion < 3) r.result.createObjectStore('routen', { keyPath: 'id' });
    };
    r.onblocked = () => dispatchEvent(new Event('fraju-blockiert'));   // ältere App-Version ist noch in einem anderen Fenster offen
    r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); dbp = undefined; }; ok(r.result); };
    r.onerror = () => { dbp = undefined; err(r.error); };
  });
}
async function run(store, mode, fn) {
  const tx = (await open()).transaction(store, mode);
  const req = fn(tx.objectStore(store));
  return new Promise((ok, err) => {
    tx.oncomplete = () => ok(req.result);
    tx.onerror = tx.onabort = () => err(tx.error || req.error);
  });
}
export const alle = () => run('felsen', 'readonly', s => s.getAll());
export const einer = id => run('felsen', 'readonly', s => s.get(id));
export const speichern = f => run('felsen', 'readwrite', s => s.put(f));
export const loeschen = id => run('felsen', 'readwrite', s => s.delete(id));
export const alleRouten = () => run('routen', 'readonly', s => s.getAll());
export const eineRoute = id => run('routen', 'readonly', s => s.get(id));
export const speichereRoute = r => run('routen', 'readwrite', s => s.put(r));
export const loescheRoute = id => run('routen', 'readwrite', s => s.delete(id));
export const merke = (k, v) => run('meta', 'readwrite', s => s.put(v, k));
export const gemerkt = k => run('meta', 'readonly', s => s.get(k));
// Änderung durch den Benutzer: der neue Stand löst beim nächsten Abgleich das Hochladen aus
export const aendern = f => { f.stand = Math.max(Date.now(), (f.stand || 0) + 1); return speichern(f); };
export const aendereRoute = r => speichereRoute({ ...r, stand: Math.max(Date.now(), (r.stand || 0) + 1) });
export async function merkeLoeschung(f) {
  if (!f.hoch) return;
  await merke('loeschen', [...(await gemerkt('loeschen') || []).filter(l => l.id !== f.id), { id: f.id, von: f.von, zeit: Date.now() }]);
}
