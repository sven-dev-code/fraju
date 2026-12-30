// Anmeldung, Freigabe und Abgleich mit Firebase.
// Das Gerät bleibt führend: Alles wird zuerst lokal gespeichert und hochgeladen, sobald Internet da ist.
import * as db from './db.js';
import { FIREBASE } from './firebase-config.js';
import { zumTeilen } from './bild.js';
import { GRADE } from './routen.js';

export const verfuegbar = !!FIREBASE;
// status: 'aus' | 'pruefen' | 'unbestaetigt' | 'wartet' | 'gesperrt' | 'frei'
export const konto = { bereit: false, uid: null, name: '', email: '', admin: false, status: 'aus', benutzer: [], laeuft: false, fehler: '', zuletzt: 0 };
export const dabei = () => konto.status === 'frei';
export const darfAendern = f => !f.fremd || (konto.admin && dabei());
// Für Routen auf fremden Felsen zählt, wer die Route angelegt hat, nicht wem der Felsen gehört
export const darfRouteAendern = r => dabei() && (konto.admin || r.von === konto.uid);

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
// Die Links in den Mails führen über eine Firebase-Seite zurück zur App
const zurueck = () => ({ url: location.origin + location.pathname });
export const anmeldenMitPasswort = (email, passwort) => fb.signInWithEmailAndPassword(auth, email, passwort);
export async function registriere(name, email, passwort) {
  const { user } = await fb.createUserWithEmailAndPassword(auth, email, passwort);
  await fb.updateProfile(user, { displayName: name });
  if (konto.uid === user.uid) { konto.name = name; merken(); melden(); }
  await bestaetigungSenden();
}
export const bestaetigungSenden = () => fb.sendEmailVerification(auth.currentUser, zurueck());
export const passwortVergessen = email => fb.sendPasswordResetEmail(auth, email, zurueck());
export const abmelden = () => fb.signOut(auth);

// Felsen anderer verschwinden vom Gerät, wenn der Zugang endet oder man sich abmeldet
async function raeumeFremdes() {
  for (const f of await db.alle()) if (f.fremd) await db.loeschen(f.id);
  // Eigene Routen, die noch nicht hochgeladen sind, bleiben erhalten
  for (const r of await db.alleRouten()) if (!(r.von === konto.uid && offen(r))) await db.loescheRoute(r.id);
  await db.merke('abgleich', null); await db.merke('abgleich-routen', null); neueDaten();
}

/* ---------- Zugang ---------- */
const abgelehnt = e => e.code === 'permission-denied';
// Wer sich mit Passwort registriert, muss erst zeigen, dass die Adresse ihm gehört. Google hat das schon geprüft.
async function emailBestaetigt() {
  const u = auth.currentUser;
  if ((await u.getIdTokenResult()).claims.email_verified) return true;
  await u.reload();
  if (!u.emailVerified) return false;
  await u.getIdToken(true);      // erst das neue Token zeigt der Datenbank die Bestätigung
  return true;
}
async function pruefeZugang() {
  if (!await emailBestaetigt()) { konto.admin = false; konto.status = 'unbestaetigt'; merken(); return; }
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
const benutzerName = uid => konto.benutzer.find(b => b.uid === uid)?.name;
export async function setzeStatus(uid, status) {
  await mitVerlauf((b, ref) => b.update(ref, { status }), fb.doc(fs, 'nutzer', uid), [{ was: 'zugang-' + status, name: benutzerName(uid) }]); await nurBenutzer();
}
export async function entferneBenutzer(uid) {
  await mitVerlauf((b, ref) => b.delete(ref), fb.doc(fs, 'nutzer', uid), [{ was: 'zugang-entfernt', name: benutzerName(uid) }]); await nurBenutzer();
}
async function nurBenutzer() { await pruefeZugang(); melden(); }

/* ---------- Changelog ---------- */
// Jede Änderung und ihr Eintrag gehen zusammen zum Server, damit keins ohne das andere ankommt. Lesen darf nur der Admin.
// was: fels-neu, fels-geaendert, fels-geloescht, fels-privat, route-neu, route-geaendert, route-geloescht, zugang-frei, zugang-gesperrt, zugang-entfernt, verlauf-geleert
async function mitVerlauf(tun, ref, eintraege, zeit = Date.now()) {
  const kurz = v => String(v || '').slice(0, 100), einzeln = b => { tun(b, ref); return b; };
  const alles = einzeln(fb.writeBatch(fs));
  for (const e of eintraege.slice(0, 50)) alles.set(fb.doc(fb.collection(fs, 'verlauf')), {
    von: konto.uid, vonName: kurz(konto.name), was: e.was, name: kurz(e.name), fels: kurz(e.fels), wessen: kurz(e.wessen), detail: String(e.detail || '').slice(0, 300),
    zeit: Math.min(zeit || Date.now(), Date.now()), geaendert: fb.serverTimestamp(),
  });
  try { await alles.commit(); } catch (e) {
    if (!abgelehnt(e) || !eintraege.length) throw e;
    // Kennen die Zugriffsregeln den Changelog noch nicht, geht die Änderung selbst trotzdem durch
    await einzeln(fb.writeBatch(fs)).commit();
  }
}
function vergleicheFelsen(alt, neu) {
  const wessen = neu.von === konto.uid ? '' : neu.vonName, fels = neu.name, l = [], da = alt && !alt.geloescht;
  if (!da) l.push({ was: 'fels-neu', fels, wessen });
  else {
    const d = [alt.name !== neu.name && `Name vorher: ${alt.name || 'ohne Namen'}`, alt.notiz !== neu.notiz && 'Notiz geändert', (alt.lat !== neu.lat || alt.lon !== neu.lon) && 'Position geändert'].filter(Boolean);
    if (d.length) l.push({ was: 'fels-geaendert', fels, wessen, detail: d.join(', ') });
  }
  const vorher = new Map((da && lies(alt.routen) || []).map(r => [r.id, r]));
  for (const r of lies(neu.routen) || []) {
    const v = vorher.get(r.id); vorher.delete(r.id);
    if (!v) l.push({ was: 'route-neu', name: r.name, fels, wessen });
    else { const detail = vergleicheRoute(v, r); if (detail) l.push({ was: 'route-geaendert', name: r.name, fels, wessen, detail }); }
  }
  for (const r of vorher.values()) l.push({ was: 'route-geloescht', name: r.name, fels, wessen });
  return l;
}
const vergleicheRoute = (a, n) => [a.name !== n.name && `Name vorher: ${a.name}`, a.grad !== n.grad && `Grad: ${a.grad || 'offen'} → ${n.grad || 'offen'}`,
  (a.art !== n.art || JSON.stringify(a.zuege) !== JSON.stringify(n.zuege)) && 'Verlauf der Route geändert'].filter(Boolean).join(', ');
let letzter;
// Liefert die neuesten Einträge, mit weiter = true die nächsten älteren
export async function holeVerlauf(weiter) {
  const SEITE = 50;
  await lade();
  const l = (await fb.getDocs(fb.query(fb.collection(fs, 'verlauf'), fb.orderBy('geaendert', 'desc'), ...(weiter && letzter ? [fb.startAfter(letzter)] : []), fb.limit(SEITE)))).docs;
  letzter = l.at(-1) || letzter;
  return { eintraege: l.map(d => d.data()), mehr: l.length === SEITE };
}
// Löscht alles, was beim Start da ist, und hält danach fest, wer den Changelog geleert hat
export async function leereVerlauf() {
  await lade();
  const alle = fb.collection(fs, 'verlauf'), neuester = (await fb.getDocs(fb.query(alle, fb.orderBy('geaendert', 'desc'), fb.limit(1)))).docs[0];
  for (let l; neuester; ) {
    l = (await fb.getDocs(fb.query(alle, fb.where('geaendert', '<=', neuester.data().geaendert), fb.orderBy('geaendert'), fb.limit(200)))).docs;
    if (!l.length) break;
    const b = fb.writeBatch(fs); for (const d of l) b.delete(d.ref); await b.commit();
  }
  await mitVerlauf(() => {}, null, [{ was: 'verlauf-geleert' }]);
}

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
      const routenFehler = await ladeRoutenHoch(); await holeRouten();
      if (routenFehler) konto.fehler = 'Einzelne Routen konnten nicht hochgeladen werden. Sie bleiben auf diesem Gerät gespeichert.';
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
const routeWartet = r => offen(r) && (r.von === konto.uid || (konto.admin && !!r.hoch));
export const zaehle = (felsen, routen) => ({ offen: felsen.filter(wartetAufHochladen).length, routen: routen.filter(routeWartet).length, privat: felsen.filter(f => f.privat && meins(f)).length });

async function loescheOben() {
  for (const l of await db.gemerkt('loeschen') || []) {
    if (l.von !== konto.uid && !konto.admin) continue;
    try {
      await fb.deleteDoc(fb.doc(fs, 'fotos', l.id));
      const ref = fb.doc(fs, 'felsen', l.id), alt = (await fb.getDoc(ref)).data(), was = (await db.einer(l.id))?.privat ? 'fels-privat' : 'fels-geloescht';
      await mitVerlauf((b, r) => b.update(r, { geloescht: true, geloeschtVon: konto.uid, name: '', notiz: '', routen: '[]', lat: 0, lon: 0, geaendert: fb.serverTimestamp() }), ref,
        alt && !alt.geloescht ? [{ was, fels: alt.name, wessen: alt.von === konto.uid ? '' : alt.vonName }] : [], l.zeit);
    } catch (e) { if (!abgelehnt(e) && e.code !== 'not-found') throw e; }
    await db.merke('loeschen', (await db.gemerkt('loeschen') || []).filter(x => x.id !== l.id));
  }
}
const runde = zuege => zuege.map(z => z.map(p => p.map(v => +v.toFixed(4))));
const bytes = async b => fb.Bytes.fromUint8Array(new Uint8Array(await b.arrayBuffer()));
async function ladeHoch() {
  for (const { id } of (await db.alle()).filter(wartetAufHochladen)) {
    const f = await db.einer(id); if (!f || !wartetAufHochladen(f)) continue;
    if (!f.stand) f.stand = Date.now();
    const von = f.von || konto.uid, vonName = f.vonName || konto.name.slice(0, 100);
    if (!f.fremd && !f.fotoHoch)
      await fb.setDoc(fb.doc(fs, 'fotos', id), { von, bild: await bytes(await zumTeilen(f.foto)), vorschau: await bytes(f.vorschau) });
    const routen = JSON.stringify((f.routen || []).map(r => ({ ...r, zuege: runde(r.zuege) })));
    const ref = fb.doc(fs, 'felsen', id), alt = (await fb.getDoc(ref)).data(), daten = {
      von, vonName, name: f.name, notiz: f.notiz, lat: f.lat, lon: f.lon, genau: f.genau ?? null, quelle: f.quelle, zeit: f.zeit,
      routen, geloescht: false, geaendert: fb.serverTimestamp(),
    };
    await mitVerlauf((b, r) => b.set(r, daten), ref, vergleicheFelsen(alt, daten), f.stand);
    const jetzt = await db.einer(id);       // kann inzwischen geändert oder gelöscht worden sein
    const neu = { von, vonName, hoch: f.stand, fotoHoch: true };
    if (jetzt) await db.speichern({ ...jetzt, ...neu, stand: jetzt.stand || f.stand });
    else await db.merkeLoeschung({ id, ...neu });
  }
}
// Routen auf fremden Felsen liegen einzeln beim Server, damit jede ihren eigenen Ersteller hat
async function ladeRoutenHoch() {
  let fehler = false;
  for (const { id } of (await db.alleRouten()).filter(routeWartet)) {
    const r = await db.eineRoute(id); if (!r || !routeWartet(r)) continue;
    if (r.geloescht && !r.hoch) { await db.loescheRoute(id); continue; }
    const ref = fb.doc(fs, 'routen', id);
    try {
      const daten = { fels: r.fels, von: r.von, vonName: r.vonName, zeit: r.zeit, geloescht: !!r.geloescht, geaendert: fb.serverTimestamp(),
        ...(r.geloescht ? { name: '', grad: '', art: r.art, zuege: '[]' } : { name: r.name, grad: r.grad, art: r.art, zuege: JSON.stringify(runde(r.zuege)) }) };
      const alt = (await fb.getDoc(ref)).data(), da = alt && !alt.geloescht, wo = { fels: (await db.einer(r.fels))?.name, wessen: r.von === konto.uid ? '' : r.vonName };
      const detail = da && !r.geloescht ? vergleicheRoute({ ...alt, zuege: lies(alt.zuege) }, { ...daten, zuege: lies(daten.zuege) }) : '';
      const eintraege = r.geloescht ? (da ? [{ was: 'route-geloescht', name: alt.name, ...wo }] : []) : !da ? [{ was: 'route-neu', name: r.name, ...wo }] : detail ? [{ was: 'route-geaendert', name: r.name, detail, ...wo }] : [];
      await mitVerlauf((b, x) => b.set(x, daten), ref, eintraege, r.stand);
    } catch (e) {
      if (!abgelehnt(e)) throw e;
      // Abgelehnt wird auch, was der Admin inzwischen gelöscht hat. Dann verschwindet die Route hier ebenfalls.
      const da = await fb.getDoc(ref).catch(x => { if (!abgelehnt(x)) throw x; });
      if (da?.exists() && da.data().geloescht) { await db.loescheRoute(id); neueDaten(); } else fehler = true;
      continue;
    }
    const jetzt = await db.eineRoute(id);      // kann inzwischen geändert worden sein
    if (jetzt?.geloescht && jetzt.stand === r.stand) await db.loescheRoute(id);
    else if (jetzt) await db.speichereRoute({ ...jetzt, hoch: r.stand });
  }
  return fehler;
}
async function holeRouten() {
  const merk = await db.gemerkt('abgleich-routen'), seit = merk?.uid === konto.uid ? merk.ms : 0;
  const q = fb.query(fb.collection(fs, 'routen'), fb.where('geaendert', '>', fb.Timestamp.fromMillis(Math.max(0, seit - 120000))), fb.orderBy('geaendert'));
  let etwas = false, docs;
  try { docs = (await fb.getDocs(q)).docs; }
  catch (e) { if (abgelehnt(e)) return console.warn('Routen: Die Zugriffsregeln kennen die Sammlung „routen“ noch nicht.'); throw e; }
  for (const s of docs) {
    const d = s.data(), id = s.id, ms = d.geaendert.toMillis(), l = await db.eineRoute(id);
    if (d.geloescht) { if (l) { await db.loescheRoute(id); etwas = true; } }
    else if (l?.fern !== ms && !(l && routeWartet(l))) {
      const [r] = pruefeRouten([{ id, name: d.name, grad: d.grad, art: d.art, zuege: lies(d.zuege) }]);
      if (r) { await db.speichereRoute({ ...r, fels: String(d.fels), von: d.von, vonName: String(d.vonName), zeit: +d.zeit, stand: ms, hoch: ms, fern: ms }); etwas = true; }
    }
    await db.merke('abgleich-routen', { uid: konto.uid, ms });
  }
  if (etwas) neueDaten();
}
const lies = text => { try { return JSON.parse(text); } catch { return null; } };
function pruefeRouten(liste) {
  const zahl = v => typeof v === 'number' && v >= 0 && v <= 1;
  if (!Array.isArray(liste)) return [];
  return liste.filter(r => Array.isArray(r?.zuege) && r.zuege.length && r.zuege.every(z => Array.isArray(z) && z.length > 1 && z.every(p => Array.isArray(p) && zahl(p[0]) && zahl(p[1]))))
    .map(r => ({ id: String(r.id), name: String(r.name).slice(0, 80), grad: GRADE.includes(r.grad) ? r.grad : '', art: r.art === 'punkte' ? 'punkte' : 'linie', zuege: r.zuege }));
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
            routen: pruefeRouten(lies(d.routen)), von: d.von, vonName: String(d.vonName), fremd: d.von !== konto.uid, stand, hoch: stand, fotoHoch: true, fern: ms });
          etwas = true;
        }
      }
    }
    await db.merke('abgleich', { uid: konto.uid, ms });
  }
  if (etwas) neueDaten();
}
