// Anmeldung, Freigabe und Abgleich mit Firebase.
// Das Gerät bleibt führend: Alles wird zuerst lokal gespeichert und hochgeladen, sobald Internet da ist.
import * as db from './db.js';
import { FIREBASE } from './firebase-config.js';
import { zumTeilen } from './bild.js';
import { GRADE } from './routen.js';

export const verfuegbar = !!FIREBASE;
// status: 'aus' | 'pruefen' | 'wartet' | 'gesperrt' | 'frei'
export const konto = { bereit: false, uid: null, name: '', email: '', admin: false, status: 'aus', benutzer: [], laeuft: false, fehler: '', zuletzt: 0 };
export const dabei = () => konto.status === 'frei';
export const darfAendern = f => !f.fremd || (konto.admin && dabei());

const MERK = 'fraju-konto';
let fb, auth, fs, melden = () => {}, neueDaten = () => {}, ladend;

function merken() {
  if (konto.uid) localStorage.setItem(MERK, JSON.stringify({ uid: konto.uid, name: konto.name, email: konto.email, admin: konto.admin, status: konto.status, zuletzt: konto.zuletzt }));
  else localStorage.removeItem(MERK);
}
export function start(beiAenderung, beiNeuenDaten) {
  melden = beiAenderung; neueDaten = beiNeuenDaten;
  if (!verfuegbar) return;
  try { Object.assign(konto, JSON.parse(localStorage.getItem(MERK)) || {}); } catch { /* nichts gemerkt */ }
  if (konto.uid) lade();
  addEventListener('online', () => abgleich());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) abgleich(); });
}
// Firebase wird erst geladen, wenn jemand angemeldet ist oder die Kontoseite öffnet
export function lade() {
  return ladend ??= (async () => {
    fb = await import('./vendor/firebase.js');
    const { emulator, ...daten } = FIREBASE, app = fb.initializeApp(daten);
    auth = fb.getAuth(app); fs = fb.getFirestore(app); auth.languageCode = 'de';
    if (emulator) { fb.connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true }); fb.connectFirestoreEmulator(fs, '127.0.0.1', 8080); }
    fb.onAuthStateChanged(auth, async u => {
      const vorher = konto.uid;
      if (vorher && vorher !== u?.uid) await raeumeFremdes();
      if (!u) Object.assign(konto, { uid: null, name: '', email: '', admin: false, status: 'aus', benutzer: [], zuletzt: 0 });
      else if (vorher !== u.uid) Object.assign(konto, { uid: u.uid, name: u.displayName || u.email, email: u.email, admin: false, status: 'pruefen', benutzer: [], zuletzt: 0 });
      konto.bereit = true; merken(); melden();
      if (u) abgleich();
    });
  })().catch(e => { ladend = undefined; console.error(e); konto.fehler = 'Die Anmeldung konnte nicht geladen werden.'; melden(); });
}
export const anmelden = () => {
  const g = new fb.GoogleAuthProvider(); g.setCustomParameters({ prompt: 'select_account' });
  return fb.signInWithPopup(auth, g);
};
export const abmelden = () => fb.signOut(auth);

// Felsen anderer verschwinden vom Gerät, wenn der Zugang endet oder man sich abmeldet
async function raeumeFremdes() {
  for (const f of await db.alle()) if (f.fremd) await db.loeschen(f.id);
  await db.merke('abgleich', null); neueDaten();
}

/* ---------- Zugang ---------- */
const abgelehnt = e => e.code === 'permission-denied';
async function pruefeZugang() {
  let admin = false, status;
  try {
    const l = await fb.getDocs(fb.collection(fs, 'nutzer'));      // die Liste darf nur der Admin lesen
    konto.benutzer = l.docs.map(d => ({ uid: d.id, ...d.data() })); admin = true; status = 'frei';
  } catch (e) {
    if (!abgelehnt(e)) throw e;
    const ref = fb.doc(fs, 'nutzer', konto.uid), d = await fb.getDoc(ref);
    if (d.exists()) status = d.data().status;
    else {
      await fb.setDoc(ref, { name: konto.name.slice(0, 100), email: konto.email, status: 'wartet', seit: fb.serverTimestamp() });
      status = 'wartet';
    }
  }
  if (status !== 'frei' && konto.status === 'frei') await raeumeFremdes();
  konto.admin = admin; konto.status = status;
  // Wer neu freigegeben ist, entscheidet selbst, ob seine älteren Felsen geteilt werden
  const k = 'eingefuehrt-' + konto.uid;
  if (status === 'frei' && !admin && !await db.gemerkt(k)) {
    for (const f of await db.alle()) if (!f.von && !f.fremd) await db.speichern({ ...f, privat: true });
    await db.merke(k, true); neueDaten();
  }
  merken();
}
export async function setzeStatus(uid, status) { await fb.updateDoc(fb.doc(fs, 'nutzer', uid), { status }); await nurBenutzer(); }
export async function entferneBenutzer(uid) { await fb.deleteDoc(fb.doc(fs, 'nutzer', uid)); await nurBenutzer(); }
async function nurBenutzer() { await pruefeZugang(); melden(); }

/* ---------- Abgleich ---------- */
let nochmal = false;
export async function abgleich() {
  if (!konto.uid || !auth?.currentUser || !navigator.onLine) return;
  if (konto.laeuft) { nochmal = true; return; }
  konto.laeuft = true; konto.fehler = ''; melden();
  try {
    await pruefeZugang(); melden();
    if (dabei()) {
      await loescheOben(); await ladeHoch(); await holeNeues();
      konto.zuletzt = Date.now(); merken();
    }
  } catch (e) {
    console.error('Abgleich:', e);
    konto.fehler = e.code === 'resource-exhausted' ? 'Das kostenlose Tageslimit ist erreicht. Morgen geht es weiter.'
      : e.name === 'QuotaExceededError' ? 'Auf diesem Gerät ist nicht genug Speicher frei.'
      : 'Der Abgleich hat nicht geklappt. Die App versucht es später erneut.';
  }
  konto.laeuft = false; melden();
  if (nochmal) { nochmal = false; abgleich(); }
}
const meins = f => !f.fremd && (!f.von || f.von === konto.uid);
const offen = f => f.hoch !== f.stand || !f.hoch;
const wartetAufHochladen = f => !f.privat && offen(f) && (meins(f) || (f.fremd && konto.admin));
export const zaehle = felsen => ({ offen: felsen.filter(wartetAufHochladen).length, privat: felsen.filter(f => f.privat && meins(f)).length });

async function loescheOben() {
  for (const l of await db.gemerkt('loeschen') || []) {
    if (l.von !== konto.uid && !konto.admin) continue;
    try {
      await fb.deleteDoc(fb.doc(fs, 'fotos', l.id));
      await fb.updateDoc(fb.doc(fs, 'felsen', l.id), { geloescht: true, geloeschtVon: konto.uid, name: '', notiz: '', routen: '[]', lat: 0, lon: 0, geaendert: fb.serverTimestamp() });
    } catch (e) { if (!abgelehnt(e) && e.code !== 'not-found') throw e; }
    await db.merke('loeschen', (await db.gemerkt('loeschen') || []).filter(x => x.id !== l.id));
  }
}
const bytes = async b => fb.Bytes.fromUint8Array(new Uint8Array(await b.arrayBuffer()));
async function ladeHoch() {
  for (const { id } of (await db.alle()).filter(wartetAufHochladen)) {
    const f = await db.einer(id); if (!f || !wartetAufHochladen(f)) continue;
    if (!f.stand) f.stand = Date.now();
    const von = f.von || konto.uid, vonName = f.vonName || konto.name.slice(0, 100);
    if (!f.fremd && !f.fotoHoch)
      await fb.setDoc(fb.doc(fs, 'fotos', id), { von, bild: await bytes(await zumTeilen(f.foto)), vorschau: await bytes(f.vorschau) });
    const routen = JSON.stringify((f.routen || []).map(r => ({ ...r, zuege: r.zuege.map(z => z.map(p => p.map(v => +v.toFixed(4)))) })));
    await fb.setDoc(fb.doc(fs, 'felsen', id), {
      von, vonName, name: f.name, notiz: f.notiz, lat: f.lat, lon: f.lon, genau: f.genau ?? null, quelle: f.quelle, zeit: f.zeit,
      routen, geloescht: false, geaendert: fb.serverTimestamp(),
    });
    const jetzt = await db.einer(id);       // kann inzwischen geändert oder gelöscht worden sein
    const neu = { von, vonName, hoch: f.stand, fotoHoch: true };
    if (jetzt) await db.speichern({ ...jetzt, ...neu, stand: jetzt.stand || f.stand });
    else await db.merkeLoeschung({ id, ...neu });
  }
}
function pruefeRouten(text) {
  try {
    const zahl = v => typeof v === 'number' && v >= 0 && v <= 1;
    return JSON.parse(text).filter(r => Array.isArray(r.zuege) && r.zuege.length && r.zuege.every(z => Array.isArray(z) && z.length > 1 && z.every(p => Array.isArray(p) && zahl(p[0]) && zahl(p[1]))))
      .map(r => ({ id: String(r.id), name: String(r.name).slice(0, 80), grad: GRADE.includes(r.grad) ? r.grad : '', art: r.art === 'punkte' ? 'punkte' : 'linie', zuege: r.zuege }));
  } catch { return []; }
}
async function holeNeues() {
  const merk = await db.gemerkt('abgleich'), seit = merk?.uid === konto.uid ? merk.ms : 0;
  // Zwei Minuten Überlappung, damit gleichzeitig gespeicherte Änderungen nicht durchrutschen
  const q = fb.query(fb.collection(fs, 'felsen'), fb.where('geaendert', '>', fb.Timestamp.fromMillis(Math.max(0, seit - 120000))), fb.orderBy('geaendert'));
  let etwas = false;
  for (const s of (await fb.getDocs(q)).docs) {
    const d = s.data(), id = s.id, ms = d.geaendert.toMillis(), l = await db.einer(id);
    if (l?.fern !== ms) {
      if (d.geloescht) {
        if (l && (l.fremd || (d.geloeschtVon === konto.uid && !l.privat && !offen(l)))) { await db.loeschen(id); etwas = true; }
        // Vom Admin entfernt: Das eigene Original bleibt auf dem Gerät, aber nur noch dort
        else if (l && !l.privat && d.geloeschtVon !== konto.uid) { await db.speichern({ ...l, privat: true, hoch: 0, fotoHoch: false, fern: ms }); etwas = true; }
      } else if (!(l && (l.privat || wartetAufHochladen(l))) && !(await db.gemerkt('loeschen') || []).some(x => x.id === id)) {
        let bild = l && { foto: l.foto, vorschau: l.vorschau };
        if (!bild) {
          const p = await fb.getDoc(fb.doc(fs, 'fotos', id));
          if (p.exists()) { const b = v => new Blob([v.toUint8Array()], { type: 'image/jpeg' }); bild = { foto: b(p.data().bild), vorschau: b(p.data().vorschau) }; }
        }
        const nun = await db.einer(id);
        if (bild && nun?.stand === l?.stand) {
          const stand = ms;
          await db.speichern({ id, ...bild, name: String(d.name), notiz: String(d.notiz), lat: +d.lat, lon: +d.lon, genau: d.genau, quelle: d.quelle, zeit: +d.zeit,
            routen: pruefeRouten(d.routen), von: d.von, vonName: String(d.vonName), fremd: d.von !== konto.uid, stand, hoch: stand, fotoHoch: true, fern: ms });
          etwas = true;
        }
      }
    }
    await db.merke('abgleich', { uid: konto.uid, ms });
  }
  if (etwas) neueDaten();
}
