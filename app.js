import * as maplibregl from './vendor/maplibre-gl.js';
import exifr from './vendor/exifr.js';
import qrcode from './vendor/qrcode.js';
import * as db from './db.js';
import { stil } from './kartenstil.js';
import * as speicher from './kartenspeicher.js';
import { REGIONEN } from './karten.js';
import * as kt from './konto.js';
import { verkleinere } from './bild.js';
import { zeichne, zeichenflaeche, farbe, GRADE, ZOOM_MAX } from './routen.js';
import { BAYERN, START, PFLICHT, FOTO_MAX, APP_NAME } from './config.js';

const $ = id => document.getElementById(id);
const appUrl = new URL('./', location.href).href.split('#')[0];

/* ---------- Kleine Helfer ---------- */
let meldeZeit;
function melde(text) {
  $('meldung').textContent = text; $('meldung').hidden = false;
  clearTimeout(meldeZeit); meldeZeit = setTimeout(() => $('meldung').hidden = true, 5000);
}
const koord = p => `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`;
const datum = t => new Date(t).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
const titel = f => f.name || 'Ohne Namen';
const imGebiet = p => p.lon >= BAYERN[0][0] && p.lon <= BAYERN[1][0] && p.lat >= BAYERN[0][1] && p.lat <= BAYERN[1][1];
const mb = b => Math.round(b / 1e6) + ' MB';
const QUELLE = { exif: 'aus dem Foto gelesen', gps: 'Standort des Geräts', karte: 'auf der Karte gewählt' };

// Bild-Adressen wieder freigeben, sobald ein Bild ersetzt wird
const adressen = new Map();
function zeigeBild(img, blob) {
  if (adressen.has(img)) URL.revokeObjectURL(adressen.get(img));
  const u = URL.createObjectURL(blob); adressen.set(img, u); img.src = u; return u;
}

/* ---------- Filter nach Schwierigkeit (gilt für Karte, Liste und Felsenansicht) ---------- */
const FILTER = 'fraju-filter';
let filter = { von: '', bis: '' };
try { const g = JSON.parse(localStorage.getItem(FILTER)); for (const k of ['von', 'bis']) if (GRADE.includes(g?.[k])) filter[k] = g[k]; } catch { /* nichts gemerkt */ }
const filterAn = () => !!(filter.von || filter.bis);
const filterText = () => filter.von === filter.bis ? filter.von : filter.von && filter.bis ? `${filter.von} bis ${filter.bis}` : filter.von ? `ab ${filter.von}` : `bis ${filter.bis}`;
function routePasst(r) {
  if (!filterAn()) return true;
  const g = GRADE.indexOf(r.grad);
  return g >= 0 && (!filter.von || g >= GRADE.indexOf(filter.von)) && (!filter.bis || g <= GRADE.indexOf(filter.bis));
}
// Liefert eine Funktion, die für einen Felsen sagt, ob mindestens eine seiner Routen passt
async function felsenFilter() {
  if (!filterAn()) return () => true;
  const treffer = new Set((await db.alleRouten()).filter(r => !r.geloescht && routePasst(r)).map(r => r.fels));
  return f => treffer.has(f.id) || (f.routen || []).some(routePasst);
}
function zeigeFilterKnoepfe() {
  for (const id of ['filter-karte', 'filter-liste']) { $(id).textContent = filterAn() ? 'Filter: ' + filterText() : 'Filter'; $(id).classList.toggle('an', filterAn()); }
}
for (const id of ['fi-von', 'fi-bis']) $(id).append(...GRADE.map(g => new Option(g, g)));
$('filter-karte').onclick = $('filter-liste').onclick = () => {
  $('fi-von').value = filter.von; $('fi-bis').value = filter.bis; $('filter').returnValue = ''; $('filter').showModal();
};
$('filter').onclose = async () => {
  const w = $('filter').returnValue;
  if (w !== 'ok' && w !== 'aus') return;
  let [von, bis] = w === 'ok' ? [$('fi-von').value, $('fi-bis').value] : ['', ''];
  if (von && bis && GRADE.indexOf(von) > GRADE.indexOf(bis)) [von, bis] = [bis, von];
  filter = { von, bis };
  try { localStorage.setItem(FILTER, JSON.stringify(filter)); } catch { /* Speicher gesperrt */ }
  zeigeFilterKnoepfe(); await zeigePunkte(); if (!$('liste').hidden) await zeigeListe();
};
zeigeFilterKnoepfe();

function fuelleListe(ul, felsen, passt) {
  for (const i of ul.querySelectorAll('img')) { URL.revokeObjectURL(adressen.get(i)); adressen.delete(i); }
  ul.replaceChildren(...felsen.map(f => {
    const li = document.createElement('li'), a = document.createElement('a'), img = document.createElement('img'),
      d = document.createElement('div'), b = document.createElement('b'), s = document.createElement('span');
    a.href = '#/fels/' + f.id; img.alt = ''; zeigeBild(img, f.vorschau);
    b.textContent = titel(f); s.textContent = datum(f.zeit) + (f.fremd ? ' · von ' + f.vonName : '') + (f.privat && kt.dabei() ? ' · nur auf diesem Gerät' : '') + (imGebiet(f) ? '' : ' · außerhalb der Karte') + (passt(f) ? '' : ' · passt nicht zum Filter');
    li.classList.toggle('aus', !passt(f));
    d.append(b, s); a.append(img, d); li.append(a); return li;
  }));
}

/* ---------- Karte ---------- */
let karte, karteBereit = false, zielNachLaden;

/* Downloads laufen nacheinander. stand: id -> { wartet | da, von | fehler } */
const stand = new Map();
let schlange = Promise.resolve();
// Vom Benutzer gelöschte Pflichtkarten. Sie werden beim Start nicht wieder von selbst geladen.
const AUS = 'fraju-karten-geloescht';
const geloeschte = () => { try { return JSON.parse(localStorage.getItem(AUS)) || []; } catch { return []; } };
function merkeGeloescht(id, weg) {
  try { localStorage.setItem(AUS, JSON.stringify([...geloeschte().filter(i => i !== id), ...(weg ? [id] : [])])); } catch { /* Speicher gesperrt */ }
}
function ladeRegion(id) {
  const s = stand.get(id);
  if (speicher.installiert(id) || (s && !s.fehler)) return;
  merkeGeloescht(id, false);
  stand.set(id, { wartet: true }); zeigeDownloads();
  schlange = schlange.then(async () => {
    try {
      await speicher.lade(id, (da, von) => { stand.set(id, { da, von }); zeigeDownloads(); });
      stand.delete(id); navigator.storage?.persist?.();
      if (karte) neueKacheln(); else starteKarte();
    } catch (e) {
      console.error(e);
      stand.set(id, { fehler: e.name === 'QuotaExceededError' ? 'Nicht genug Speicher frei.' : navigator.onLine ? 'Download abgebrochen.' : 'Kein Netz.' });
    }
    zeigeDownloads();
  });
}
function zeigeDownloads() {
  const erste = !speicher.hatKarte(), s = [...stand.values()].find(s => s.von) || [...stand.values()][0];
  $('laden').hidden = !erste;
  if (erste) {
    $('nochmal').hidden = s && !s.fehler; $('nochmal').textContent = s ? 'Erneut versuchen' : 'Karten laden';
    $('ladebalken').hidden = !s;
    $('ladebalken').value = s?.von ? s.da / s.von * 100 : 0;
    $('ladetext').textContent = s?.fehler ? s.fehler + ' Die Karte wird einmal mit Internet geladen, danach läuft sie offline.'
      : s?.von ? `Karte wird geladen: ${Math.round(s.da / 1e6)} von ${mb(s.von)}` : s ? 'Karte wird geladen …'
      : 'Auf diesem Gerät ist kein Kartenmaterial gespeichert.';
  }
  zeigeAngebot();
  if (!$('karten').hidden) zeigeKarten();
}
// Knopf oben auf der Karte: laufender Download, Fehler oder Angebot für die Region in der Bildmitte
function zeigeAngebot() {
  const a = $('angebot'), laeuft = [...stand].find(([, s]) => s.von), fehler = [...stand].find(([, s]) => s.fehler);
  a.hidden = true; a.onclick = null;
  if (!speicher.hatKarte()) return;
  if (laeuft) {
    const [id, s] = laeuft;
    a.textContent = `${speicher.region(id).name}: ${Math.round(s.da / 1e6)} von ${mb(s.von)}`;
    a.onclick = () => location.hash = '#/karten'; a.hidden = false;
  } else if (fehler) {
    a.textContent = `${fehler[1].fehler} Weiterladen`;
    a.onclick = () => ladeRegion(fehler[0]); a.hidden = false;
  } else if (karteBereit && karte.getZoom() >= 10.8) {
    const m = karte.getCenter(), r = speicher.regionBei(m.lng, m.lat);
    if (r && !speicher.installiert(r.id) && !stand.has(r.id)) {
      a.textContent = `Genaue Karte laden: ${r.name} (${mb(r.bytes)})`;
      a.onclick = () => ladeRegion(r.id); a.hidden = false;
    }
  }
}
function zeigeKarten() {
  $('regionen').replaceChildren(...REGIONEN.map(r => {
    const li = document.createElement('li'), d = document.createElement('div'), b = document.createElement('b'), t = document.createElement('span');
    const s = stand.get(r.id), da = speicher.installiert(r.id);
    b.textContent = r.name;
    t.textContent = da ? `${mb(r.bytes)}, geladen` : s?.fehler ? `${s.fehler} Bereits geladene Teile bleiben erhalten.` : s?.wartet ? 'Wartet …' : s ? `${Math.round(s.da / 1e6)} von ${mb(s.von)}` : mb(r.bytes);
    d.append(b, t); li.append(d);
    if (da || !s || s.fehler) {
      const k = document.createElement('button');
      k.className = 'knopf ' + (da ? 'rand gefahr' : 'voll'); k.textContent = da ? 'Löschen' : s ? 'Weiterladen' : 'Laden';
      k.setAttribute('aria-label', `${k.textContent}: ${r.name}`);
      k.onclick = () => da ? frageKarteLoeschen(r) : ladeRegion(r.id);
      li.append(k);
    }
    return li;
  }));
  $('belegt').textContent = `Geladene Karten belegen ${mb(REGIONEN.filter(r => speicher.installiert(r.id)).reduce((s, r) => s + r.bytes, 0))}.`;
}
let zuLoeschen = null;
function frageKarteLoeschen(r) {
  zuLoeschen = r;
  $('kw-text').textContent = `„${r.name}“ (${mb(r.bytes)}) wird von diesem Gerät gelöscht. Deine Felsen, Fotos und Routen bleiben erhalten.`
    + (r.kacheln.length ? '' : ' Ohne die Übersicht bleibt die Karte außerhalb der geladenen Regionen leer.')
    + ' Zum erneuten Laden brauchst du Internet.';
  $('karte-weg').returnValue = ''; $('karte-weg').showModal();
}
$('karte-weg').onclose = async () => {
  const r = zuLoeschen; zuLoeschen = null;
  if ($('karte-weg').returnValue !== 'ja' || !r) return;
  try { merkeGeloescht(r.id, PFLICHT.includes(r.id)); await speicher.entferne(r.id); melde('Karte gelöscht.'); }
  catch (e) { console.error(e); melde('Die Karte konnte nicht gelöscht werden.'); }
  neueKacheln(); zeigeDownloads();
};
let kachelStand = 0;
function neueKacheln() {
  if (!karteBereit) return;
  kachelStand++;
  for (const q of ['uebersicht', 'genau']) karte.getSource(q).setTiles([`fraju://${q}/{z}/{x}/{y}?${kachelStand}`]);
  karte.getSource('abdeckung').setData(speicher.abdeckung());
}

let kartenBereitet = false;
async function bereiteKarten() {
  if (kartenBereitet) return;
  kartenBereitet = true;
  await speicher.start();
  if (speicher.hatKarte()) starteKarte();
  PFLICHT.filter(id => !geloeschte().includes(id)).forEach(ladeRegion); zeigeDownloads();
}
function starteKarte() {
  maplibregl.addProtocol('fraju', speicher.kachel);
  maplibregl.setWorkerUrl(new URL('vendor/maplibre-gl-worker.js', appUrl).href);
  try {
    karte = new maplibregl.Map({
      container: 'karte', style: stil, ...START, maxZoom: 19, minZoom: 6,
      maxBounds: [[BAYERN[0][0] - .6, BAYERN[0][1] - .4], [BAYERN[1][0] + .6, BAYERN[1][1] + .4]],
      attributionControl: false, dragRotate: false, pitchWithRotate: false, touchPitch: false,
    });
  } catch (e) {
    console.error(e); melde('Dieses Gerät kann die Karte nicht darstellen (WebGL 2 fehlt). Fotos und Liste funktionieren trotzdem.'); return;
  }
  karte.touchZoomRotate.disableRotation();
  karte.addControl(new maplibregl.AttributionControl({ compact: false }), 'bottom-right');
  karte.addControl(new maplibregl.ScaleControl(), 'bottom-left');
  karte.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  const orten = new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: true });
  orten.on('error', e => melde(gpsFehler(e)));
  orten.on('outofmaxbounds', () => melde('Du bist gerade außerhalb des Kartengebiets.'));
  karte.addControl(orten, 'top-right');
  karte.on('error', e => console.error('Karte:', e.error));
  karte.on('click', antippen);
  karte.on('moveend', zeigeAngebot);
  karte.on('load', () => {
    karteBereit = true; zeigePunkte(); neueKacheln(); zeigeAngebot();
    if (zielNachLaden) { karte.jumpTo(zielNachLaden); zielNachLaden = null; }
  });
}

function antippen(e) {
  if (location.hash.startsWith('#/position')) return;
  const { x, y } = e.point, r = 14;
  const ids = [...new Set(karte.queryRenderedFeatures([[x - r, y - r], [x + r, y + r]], { layers: ['meine-punkte'] }).map(f => f.properties.id))];
  if (ids.length === 1) location.hash = '#/fels/' + ids[0];
  else if (ids.length > 1) Promise.all(ids.map(db.einer)).then(async fs => {
    fuelleListe($('auswahl').querySelector('ul'), fs.filter(Boolean), await felsenFilter()); $('auswahl').showModal();
  });
}

async function zeigePunkte() {
  const felsen = await db.alle(), passt = await felsenFilter();
  $('anzahl').textContent = felsen.length ? `(${felsen.length})` : '';
  if (karteBereit) karte.getSource('meine').setData({
    type: 'FeatureCollection',
    features: felsen.map(f => ({ type: 'Feature', properties: { id: f.id, name: f.name, fremd: !!f.fremd, aus: !passt(f) }, geometry: { type: 'Point', coordinates: [f.lon, f.lat] } })),
  });
}
function springe(p, zoom = 16) {
  if (!imGebiet(p)) return melde('Der Punkt liegt außerhalb des Kartengebiets.');
  const ziel = { center: [p.lon, p.lat], zoom };
  if (karteBereit) karte.jumpTo(ziel); else zielNachLaden = ziel;
}

/* ---------- Standort ---------- */
const gpsFehler = e => e.code === 1 ? 'Kein Zugriff auf den Standort. Bitte in den Browser-Einstellungen erlauben.' : 'Der Standort wurde nicht gefunden.';
let gpsStopp = () => {};
// Misst bis zu 30 s und meldet jede genauere Position; endet früher bei 8 m oder besser.
function messe(treffer, fehler) {
  gpsStopp();
  if (!navigator.geolocation) return fehler({ code: 2 });
  let beste = null, watch, uhr;
  const stopp = () => { navigator.geolocation.clearWatch(watch); clearTimeout(uhr); };
  watch = navigator.geolocation.watchPosition(({ coords: c }) => {
    if (beste && c.accuracy >= beste.genau) return;
    beste = { lat: c.latitude, lon: c.longitude, genau: Math.round(c.accuracy), quelle: 'gps' };
    treffer(beste); if (c.accuracy <= 8) stopp();
  }, e => { if (!beste) { stopp(); fehler(e); } }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 });
  uhr = setTimeout(stopp, 30000);
  gpsStopp = stopp;
}

/* ---------- Foto übernehmen ---------- */
async function leseExif(datei) {
  const aus = {};
  try {
    const g = await exifr.gps(datei);
    // Entfernte GPS-Daten erscheinen je nach Gerät als leer, NaN oder 0/0
    if (g && Number.isFinite(g.latitude) && Number.isFinite(g.longitude) && (g.latitude || g.longitude))
      aus.pos = { lat: g.latitude, lon: g.longitude, genau: null, quelle: 'exif' };
    const t = await exifr.parse(datei, ['DateTimeOriginal']);
    if (t?.DateTimeOriginal instanceof Date && !isNaN(t.DateTimeOriginal)) aus.zeit = t.DateTimeOriginal.getTime();
  } catch { /* Bild ohne lesbare Metadaten */ }
  return aus;
}

let entwurf = null, sucht = false;
async function nimmFoto(datei, vonKamera) {
  if (!datei) return;
  let bild;
  try { bild = await createImageBitmap(datei); }
  catch { gpsStopp(); return melde('Diese Datei lässt sich nicht als Foto öffnen. Bitte JPG, PNG oder WebP verwenden.'); }
  const exif = await leseExif(datei);
  entwurf = {
    id: crypto.randomUUID(), name: '', notiz: '', zeit: exif.zeit || (vonKamera ? Date.now() : datei.lastModified || Date.now()),
    foto: await verkleinere(bild, FOTO_MAX, .86), vorschau: await verkleinere(bild, 240, .8), pos: exif.pos || null,
  };
  bild.close();
  // Neue Fotos bekommen den Gerätestandort. Hochgeladene können woanders entstanden sein, deshalb dort nie automatisch.
  if (vonKamera) sucheStandort(); else sucht = false;
  location.hash = '#/neu';
}
function sucheStandort() {
  const fuer = entwurf; sucht = true; zeigePosition();
  messe(p => { if (entwurf === fuer) { fuer.pos = p; sucht = false; zeigePosition(); } },
    e => { if (entwurf === fuer) { sucht = false; zeigePosition(); melde(gpsFehler(e)); } });
}
function zeigePosition() {
  if (!entwurf) return;
  const p = entwurf.pos;
  $('pos-text').textContent = sucht ? 'Standort wird gesucht …'
    : !p ? 'Im Foto sind keine GPS-Daten. Bitte Standort übernehmen oder auf der Karte wählen.'
    : `${koord(p)} (${QUELLE[p.quelle]}${p.genau ? `, auf ${p.genau} m genau` : ''})${imGebiet(p) ? '' : '. Liegt außerhalb der Karte.'}`;
  $('form-ok').disabled = !p;
}
function zeigeFormular() {
  $('form-titel').textContent = entwurf.bestehend ? 'Felsen bearbeiten' : 'Neuer Felsen';
  zeigeBild($('form-bild'), entwurf.foto);
  $('teilen-feld').hidden = !kt.dabei() || !!entwurf.fremd; $('f-teilen').checked = !entwurf.privat;
  $('f-name').value = entwurf.name; $('f-notiz').value = entwurf.notiz; zeigePosition();
}
$('f-name').oninput = e => { if (entwurf) entwurf.name = e.target.value; };
$('f-notiz').oninput = e => { if (entwurf) entwurf.notiz = e.target.value; };

$('aufnehmen').onclick = () => $('in-kamera').click();
$('hochladen').onclick = () => $('in-datei').click();
for (const [id, kamera] of [['in-kamera', true], ['in-datei', false]])
  $(id).onchange = async e => {
    const d = e.target.files[0]; e.target.value = '';
    try { await nimmFoto(d, kamera); } catch (f) { console.error(f); melde('Das Foto konnte nicht verarbeitet werden.'); }
  };
$('pos-gps').onclick = sucheStandort;
$('pos-karte').onclick = () => {
  if (!karteBereit) return melde('Die Karte ist noch nicht geladen.');
  gpsStopp(); sucht = false; location.hash = '#/position';
};
$('waehlen-ab').onclick = () => history.back();
$('waehlen-ok').onclick = () => {
  const m = karte.getCenter(); entwurf.pos = { lat: m.lat, lon: m.lng, genau: null, quelle: 'karte' }; history.back();
};
$('form').onsubmit = async e => {
  e.preventDefault();
  if (!entwurf?.pos) return;
  gpsStopp(); $('form-ok').disabled = true;
  const { pos, bestehend, ...rest } = entwurf;
  const fels = { ...rest, ...pos, name: rest.name.trim(), notiz: rest.notiz.trim() };
  if (!$('teilen-feld').hidden) {
    fels.privat = !$('f-teilen').checked;
    if (fels.privat && fels.hoch) { await db.merkeLoeschung(fels); fels.hoch = 0; fels.fotoHoch = false; }
  }
  try { await db.aendern(fels); }
  catch (f) { console.error(f); $('form-ok').disabled = false; return melde('Speichern fehlgeschlagen. Ist auf dem Gerät noch Platz frei?'); }
  entwurf = null;
  navigator.storage?.persist?.();   // bittet den Browser, die Daten nicht automatisch zu löschen
  await zeigePunkte(); kt.abgleich();
  if (bestehend) history.back();
  else { location.replace('#/'); if (imGebiet(fels)) springe(fels); melde(imGebiet(fels) ? 'Gespeichert.' : 'Gespeichert. Der Punkt liegt außerhalb der Karte, du findest ihn in der Liste.'); }
};

/* ---------- Detailseite ---------- */
let offen = null, gewaehlt = null;   // gewaehlt: null = keine Route im Bild, 'alle' oder die id einer Route
let geradeGespeichert = null;
let weitere = [];   // Routen, die andere als der Ersteller des Felsens angelegt haben
const holeWeitere = async id => (await db.alleRouten()).filter(r => r.fels === id && !r.geloescht).sort((a, b) => a.zeit - b.zeit);
// Lädt das Foto und gibt dem Rahmen das Seitenverhältnis, damit Routen genau auf dem Bild liegen
async function zeigeFoto(img, blob) {
  zeigeBild(img, blob); await img.decode().catch(() => {});
  img.parentElement.style.setProperty('--b', img.naturalWidth || 4); img.parentElement.style.setProperty('--h', img.naturalHeight || 3);
}
async function zeigeDetail(id) {
  const f = offen = await db.einer(id);
  if (!f) { melde('Dieser Felsen ist nicht mehr gespeichert.'); return location.replace('#/'); }
  weitere = await holeWeitere(id);
  gewaehlt = geradeGespeichert; geradeGespeichert = null;
  const darf = kt.darfAendern(f);
  for (const k of ['d-aendern', 'd-loeschen']) $(k).hidden = !darf;
  $('d-name').textContent = titel(f); $('d-notiz').textContent = f.notiz; $('d-datum').textContent = datum(f.zeit) + (f.fremd ? ' · von ' + f.vonName : '');
  $('d-bild').alt = 'Foto: ' + titel(f);
  $('d-navi').href = `geo:${f.lat},${f.lon}?q=${f.lat},${f.lon}(${encodeURIComponent(titel(f))})`;
  await zeigeFoto($('d-bild'), f.foto); zeigeRouten();
}

/* ---------- Routen ---------- */
const grad = r => r.grad || 'Grad offen';
// Alle Routen des offenen Felsens. einzeln: liegt nicht im Felsen, sondern gehört einem anderen Ersteller
const alleRouten = () => [...(offen.routen || []).map(route => ({ route, einzeln: false, darf: kt.darfAendern(offen), wer: offen.fremd ? offen.vonName : kt.konto.name })),
  ...weitere.map(route => ({ route, einzeln: true, darf: kt.darfRouteAendern(route), wer: route.von === kt.konto.uid ? kt.konto.name : route.vonName }))].map((e, nr) => ({ ...e, nr }));
function zeigeRouten() {
  const alle = alleRouten().map(e => ({ ...e, aus: !routePasst(e.route) })), n = alle.filter(e => !e.aus).length;
  zeichne($('d-routen'), $('d-bild'), gewaehlt === 'alle' ? alle : alle.filter(e => e.route.id === gewaehlt).map(e => ({ ...e, aus: false })));   // eine einzeln gewählte Route bleibt farbig
  $('r-leer').hidden = alle.length > 0; $('r-kopfzeile').hidden = $('r-alle').hidden = !alle.length;
  $('r-filter').hidden = !filterAn() || !alle.length; $('r-filter').textContent = `Filter ${filterText()}: ${n} von ${alle.length} Routen ${n === 1 ? 'passt' : 'passen'}`;
  $('r-alle').textContent = gewaehlt === 'alle' ? 'Alle ausblenden' : 'Alle anzeigen';
  $('r-liste').replaceChildren(...alle.map(({ route, nr, einzeln, darf, wer, aus }) => {
    const li = document.createElement('li'), k = document.createElement('button'), i = document.createElement('i'), b = document.createElement('b'), g = document.createElement('span');
    const an = route.id === gewaehlt; li.classList.toggle('aus', aus);
    i.textContent = nr + 1; i.style.background = farbe(nr); b.textContent = route.name; g.textContent = grad(route);
    if (wer) { const w = document.createElement('small'); w.textContent = 'von ' + wer; b.append(w); }
    k.append(i, b, g); k.setAttribute('aria-pressed', an);
    k.onclick = () => { gewaehlt = an ? null : route.id; zeigeRouten(); if (gewaehlt) $('d-bild').scrollIntoView({ block: 'nearest' }); };
    li.append(k);
    if (an && darf) {
      const d = document.createElement('div'), be = document.createElement('button'), lo = document.createElement('button');
      d.className = 'reihe'; be.className = 'knopf rand'; lo.className = 'knopf rand gefahr';
      be.textContent = 'Route bearbeiten'; lo.textContent = 'Route löschen';
      be.onclick = () => {
        rEntwurf = { fels: offen.id, id: route.id, einzeln, name: route.name, grad: route.grad, art: route.art,
          linie: route.art === 'linie' ? structuredClone(route.zuege) : [], punkte: route.art === 'punkte' ? structuredClone(route.zuege[0]) : [] };
        location.hash = '#/route';
      };
      lo.onclick = async () => {
        if (!await frage('Route löschen?', `„${route.name}“ wird entfernt. Das Foto bleibt erhalten.`)) return;
        if (einzeln) await speichereEinzeln({ ...await db.eineRoute(route.id) || route, geloescht: true });
        else await speichereRouten(offen.routen.filter(r => r.id !== route.id));
        gewaehlt = null; zeigeRouten();
      };
      d.append(be, lo); li.append(d);
    }
    return li;
  }));
}
async function speichereRouten(routen) {
  const neu = { ...await db.einer(offen.id), routen }; await db.aendern(neu); offen = neu; await zeigePunkte(); kt.abgleich();
}
async function speichereEinzeln(route) {
  await db.aendereRoute(route); weitere = await holeWeitere(offen.id); await zeigePunkte(); kt.abgleich();
}
$('r-alle').onclick = () => { gewaehlt = gewaehlt === 'alle' ? null : 'alle'; zeigeRouten(); };
$('r-grad').append(...GRADE.map(g => new Option(g, g)));

// Der Entwurf bleibt beim Verlassen der Seite erhalten, falls eine Wischgeste beim Zeichnen „Zurück“ auslöst
let rEntwurf = null;
const rZuege = () => rEntwurf.art === 'linie' ? rEntwurf.linie : rEntwurf.punkte.length ? [rEntwurf.punkte] : [];
$('r-neu').onclick = () => {
  if (!rEntwurf || rEntwurf.id || rEntwurf.fels !== offen.id) rEntwurf = { fels: offen.id, id: null, einzeln: !!offen.fremd, name: '', grad: '', art: 'linie', linie: [], punkte: [] };
  location.hash = '#/route';
};
function rNr() { const l = alleRouten(), i = l.findIndex(e => e.route.id === rEntwurf.id); return i < 0 ? l.length : i; }
function zeigeZeichnung() {
  const l = rEntwurf.art === 'linie', leer = !rZuege().length;
  $('r-linie').setAttribute('aria-pressed', l); $('r-punkte').setAttribute('aria-pressed', !l);
  $('r-hilfe').textContent = l ? 'Fahre die Route mit dem Finger im Bild nach, vom Start bis zum Ausstieg. Mit zwei Fingern zoomst und verschiebst du das Bild.'
    : 'Tippe die Griffe der Reihe nach an, vom Start bis zum Ausstieg. Die App verbindet sie. Punkte kannst du verschieben. Mit zwei Fingern zoomst und verschiebst du das Bild.';
  zeichne($('r-flaeche'), $('r-bild'), [{ route: { art: rEntwurf.art, zuege: rZuege() }, nr: rNr() }], flaeche.sicht.k);
  const k = flaeche.sicht.k;
  $('z-minus').disabled = $('z-ganz').disabled = k === 1; $('z-plus').disabled = k >= ZOOM_MAX;
  $('z-ganz').textContent = k === 1 ? 'Ganzes Bild' : `Ganzes Bild (${k.toFixed(1).replace('.', ',')}×)`;
  $('r-zurueck').disabled = $('r-leeren').disabled = leer;
  $('r-ok').disabled = !rZuege().some(z => z.length > 1);
}
async function zeigeRoutenSeite() {
  $('r-titel').textContent = rEntwurf.id ? 'Route bearbeiten' : 'Route hinzufügen';
  $('r-name').value = rEntwurf.name; $('r-name').placeholder = 'Route ' + (rNr() + 1); $('r-grad').value = rEntwurf.grad;
  await zeigeFoto($('r-bild'), offen.foto); flaeche.ganz();
}
const flaeche = zeichenflaeche($('r-flaeche'), $('r-bild'), () => rEntwurf, zeigeZeichnung);
$('z-plus').onclick = () => flaeche.zoome(flaeche.sicht.k * 1.5); $('z-minus').onclick = () => flaeche.zoome(flaeche.sicht.k / 1.5); $('z-ganz').onclick = () => flaeche.ganz();
$('r-linie').onclick = () => { rEntwurf.art = 'linie'; zeigeZeichnung(); };
$('r-punkte').onclick = () => { rEntwurf.art = 'punkte'; zeigeZeichnung(); };
$('r-zurueck').onclick = () => { rEntwurf[rEntwurf.art].pop(); zeigeZeichnung(); };
$('r-leeren').onclick = () => { rEntwurf[rEntwurf.art] = []; zeigeZeichnung(); };
$('r-name').oninput = e => { rEntwurf.name = e.target.value; };
$('r-grad').onchange = e => { rEntwurf.grad = e.target.value; };
$('r-form').onsubmit = async e => {
  e.preventDefault();
  if ($('r-ok').disabled) return;
  $('r-ok').disabled = true;
  const l = offen.routen || [], nr = rNr();
  const route = { id: rEntwurf.id || crypto.randomUUID(), name: rEntwurf.name.trim() || 'Route ' + (nr + 1), grad: rEntwurf.grad, art: rEntwurf.art, zuege: rZuege().filter(z => z.length > 1) };
  try {
    if (rEntwurf.einzeln) {
      // Wurde die Route inzwischen gelöscht, entsteht sie neu
      const alt = rEntwurf.id && await db.eineRoute(rEntwurf.id);
      if (!alt || alt.geloescht) route.id = crypto.randomUUID();
      await speichereEinzeln({ ...(alt && !alt.geloescht ? alt : { fels: offen.id, von: kt.konto.uid, vonName: kt.konto.name.slice(0, 100), zeit: Date.now() }), ...route });
    } else await speichereRouten(rEntwurf.id ? l.map(r => r.id === route.id ? route : r) : [...l, route]);
  }
  catch (f) { console.error(f); $('r-ok').disabled = false; return melde('Speichern fehlgeschlagen. Ist auf dem Gerät noch Platz frei?'); }
  rEntwurf = null; geradeGespeichert = route.id; history.back(); melde('Route gespeichert.');
};

$('d-karte').onclick = () => { const f = offen; location.hash = '#/'; springe(f); };
$('d-aendern').onclick = () => {
  const { lat, lon, genau, quelle, ...rest } = offen;
  entwurf = { ...rest, pos: { lat, lon, genau, quelle }, bestehend: true }; sucht = false; location.hash = '#/neu';
};
function frage(ueberschrift, text) {
  $('s-titel').textContent = ueberschrift; $('s-text').textContent = text;
  $('sicher').returnValue = ''; $('sicher').showModal();
  return new Promise(ok => $('sicher').addEventListener('close', () => ok($('sicher').returnValue === 'ja'), { once: true }));
}
$('d-loeschen').onclick = async () => {
  if (!await frage('Felsen löschen?', offen.hoch ? 'Foto, Position und Routen werden für alle Benutzer entfernt. Das lässt sich nicht rückgängig machen.' : 'Foto, Position und Routen werden von diesem Gerät entfernt. Das lässt sich nicht rückgängig machen.')) return;
  const f = await db.einer(offen.id) || offen;
  await db.merkeLoeschung(f); await db.loeschen(f.id); await zeigePunkte(); kt.abgleich(); history.back(); melde('Gelöscht.');
};

/* ---------- Teilen und Installieren ---------- */
function zeigeTeilen() {
  const q = qrcode(0, 'M'); q.addData(appUrl); q.make();
  $('qr').innerHTML = q.createSvgTag({ cellSize: 8, margin: 32, scalable: true });
  $('link').textContent = appUrl;
  $('lokal').hidden = !['localhost', '127.0.0.1'].includes(location.hostname);
  $('link-teilen').hidden = !navigator.share;
}
$('link-teilen').onclick = () => navigator.share({ title: APP_NAME, url: appUrl }).catch(() => {});
$('link-kopieren').onclick = () => navigator.clipboard.writeText(appUrl).then(() => melde('Link kopiert.'), () => melde('Kopieren nicht möglich.'));
let installFrage;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installFrage = e; $('installieren').hidden = false; $('install-hilfe').hidden = true; });
$('installieren').onclick = async () => { installFrage.prompt(); await installFrage.userChoice; $('installieren').hidden = true; $('install-hilfe').hidden = false; };
addEventListener('appinstalled', () => { $('installieren').hidden = true; $('install-hilfe').hidden = false; $('install-hilfe').textContent = 'Die App ist auf diesem Gerät installiert.'; });
if (matchMedia('(display-mode: standalone)').matches) $('install-hilfe').textContent = 'Die App ist auf diesem Gerät installiert.';

/* ---------- Konto ---------- */
const TEXT = { pruefen: 'Dein Zugang wird geprüft …', unbestaetigt: 'Bitte bestätige zuerst deine E-Mail-Adresse. Öffne dazu den Link in der Mail, die wir dir geschickt haben (schau auch im Spam-Ordner nach), und komm dann hierher zurück.', wartet: 'Wartet auf Freigabe. Sobald der Admin dich freigibt, kannst du die App benutzen.',
  gesperrt: 'Dein Zugang wurde beendet. Deine eigenen Felsen bleiben auf diesem Gerät gespeichert.' };
// Ohne Anmeldung und Freigabe gibt es nur Startseite und Konto. Der letzte Stand ist gemerkt und gilt auch offline.
const gesperrt = () => kt.verfuegbar && !kt.dabei();
let warGesperrt = null;
function pruefeSperre() {
  const zu = gesperrt(), k = kt.konto;
  $('start').hidden = zu; $('start-karte').hidden = $('start-liste').hidden = zu;
  $('start-anmelden').hidden = !zu || !!k.uid; $('start-konto').hidden = !k.uid;
  $('start-hinweis').hidden = !zu || !k.uid; $('start-hinweis').textContent = TEXT[k.status] || '';
  if (zu === warGesperrt) return;
  warGesperrt = zu;
  if (zu) $('sicher').close(); else bereiteKarten().catch(e => { console.error(e); melde('Der Kartenspeicher dieses Browsers ist nicht verfügbar.'); });
  zeigeSeite();
}
const aufgeklappt = new Map();   // Benutzer, die der Admin selbst auf- oder zugeklappt hat
async function zeigeKonto() {
  pruefeSperre();
  if (!kt.verfuegbar) return;
  const k = kt.konto, da = !!k.uid, wartend = k.admin ? k.benutzer.filter(b => b.status === 'wartet').length : 0;
  $('konto-knopf').textContent = 'Konto' + (wartend ? ` (${wartend})` : '');
  if ($('konto').hidden) return;
  const felsen = await db.alle(), z = kt.zaehle(felsen, await db.alleRouten()), warten = [z.offen && `${z.offen} Felsen`, z.routen && `${z.routen} ${z.routen === 1 ? 'Route' : 'Routen'}`].filter(Boolean).join(' und '), n = felsen.filter(f => !f.fremd).length;
  $('k-bestand').hidden = !n; $('k-bestand').textContent = `${n === 1 ? 'Ein Felsen ist' : n + ' Felsen sind'} auf diesem Gerät gespeichert und nach Anmeldung und Freigabe wieder da.`;
  $('k-karte').hidden = gesperrt(); $('k-jetzt').textContent = gesperrt() ? 'Erneut prüfen' : 'Jetzt abgleichen';
  $('k-aus').hidden = da; $('k-an').hidden = !da; $('k-anmelden').disabled = $('kf-ok').disabled = !k.bereit; $('k-mail').hidden = k.status !== 'unbestaetigt';
  $('k-wer').textContent = k.name + (k.admin ? ' (Admin)' : ''); $('k-email').textContent = k.email;
  $('k-status').textContent = TEXT[k.status] || (k.laeuft ? 'Abgleich läuft …' : (warten ? `Noch nicht hochgeladen: ${warten}. ` : 'Alles abgeglichen. ')
    + (k.zuletzt ? 'Zuletzt: ' + datum(k.zuletzt) : navigator.onLine ? '' : 'Gerade kein Netz.'));
  $('k-fehler').textContent = k.fehler; $('k-fehler').hidden = !k.fehler;
  $('k-privat').hidden = !(kt.dabei() && z.privat); $('k-privat-text').textContent = `${z.privat} Felsen sind nur auf diesem Gerät.`;
  $('k-jetzt').disabled = k.laeuft;
  $('k-admin').hidden = !k.admin; $('k-niemand').hidden = k.benutzer.length > 0;
  const rang = { wartet: 0, frei: 1, gesperrt: 2 }, wort = { wartet: 'wartet auf Freigabe', frei: 'freigegeben', gesperrt: 'Zugang beendet' };
  $('k-benutzer').replaceChildren(...[...k.benutzer].sort((a, b) => rang[a.status] - rang[b.status] || a.name.localeCompare(b.name)).map(b => {
    // Eine Zeile je Benutzer, E-Mail und Knöpfe klappen auf. Wer auf Freigabe wartet, ist gleich offen.
    const li = document.createElement('li'), d = document.createElement('details'), z = document.createElement('summary'), n = document.createElement('b'), s = document.createElement('small'), t = document.createElement('span'), r = document.createElement('div');
    n.textContent = b.name; s.textContent = wort[b.status] || ''; s.className = b.status; t.textContent = b.email; r.className = 'reihe';
    d.open = aufgeklappt.get(b.uid) ?? b.status === 'wartet'; z.onclick = () => aufgeklappt.set(b.uid, !d.open);
    const knopf = (text, art, tun) => { const e = document.createElement('button'); e.className = 'knopf ' + art; e.textContent = text; e.setAttribute('aria-label', `${text}: ${b.name}`);
      e.onclick = async () => { e.disabled = true; try { await tun(); } catch (f) { console.error(f); melde('Das hat nicht geklappt. Ist Internet da?'); } e.disabled = false; }; r.append(e); };
    if (b.status === 'frei') knopf('Zugang beenden', 'rand', () => kt.setzeStatus(b.uid, 'gesperrt'));
    else knopf('Freigeben', 'voll', () => kt.setzeStatus(b.uid, 'frei'));
    knopf('Entfernen', 'rand gefahr', async () => { if (await frage('Benutzer entfernen?', `${b.name} verliert den Zugang und muss sich neu anmelden. Bereits geteilte Felsen und Routen bleiben, bis du sie löschst.`)) await kt.entferneBenutzer(b.uid); });
    z.append(n, s); d.append(z, t, r); li.append(d); return li;
  }));
}
$('k-anmelden').onclick = () => kt.anmelden().catch(e => {
  if (!['auth/popup-closed-by-user', 'auth/cancelled-popup-request'].includes(e.code)) { console.error(e); melde(e.code === 'auth/popup-blocked' ? 'Der Browser hat das Anmeldefenster blockiert. Bitte Pop-ups erlauben.' : 'Die Anmeldung hat nicht geklappt. Ist Internet da?'); }
});
// Ein Formular für drei Aufgaben: anmelden, neu registrieren, Passwort vergessen
const FORM = {
  an: { titel: 'Mit E-Mail und Passwort', ok: 'Anmelden', wechsel: 'Neu registrieren' },
  neu: { titel: 'Neu registrieren', ok: 'Registrieren', wechsel: 'Zurück zur Anmeldung' },
  vergessen: { titel: 'Passwort vergessen', ok: 'Link zum Zurücksetzen senden', wechsel: 'Zurück zur Anmeldung' },
};
const FEHLER = {
  'auth/invalid-credential': 'E-Mail-Adresse oder Passwort stimmt nicht. Wenn du dich sonst mit Google anmeldest, nimm bitte den Google-Knopf.',
  'auth/email-already-in-use': 'Für diese E-Mail-Adresse gibt es schon ein Konto. Melde dich damit an, mit Google oder mit deinem Passwort.',
  'auth/weak-password': 'Das Passwort ist zu einfach. Bitte nimm ein längeres.',
  'auth/password-does-not-meet-requirements': 'Das Passwort ist zu einfach. Bitte nimm ein längeres.',
  'auth/invalid-email': 'Diese E-Mail-Adresse ist ungültig.',
  'auth/too-many-requests': 'Zu viele Versuche. Bitte warte ein paar Minuten.',
  'auth/network-request-failed': 'Gerade kein Internet. Zum Anmelden wird es gebraucht.',
  'auth/operation-not-allowed': 'Die Anmeldung mit Passwort ist noch nicht eingeschaltet.',
  'auth/user-disabled': 'Dieses Konto ist gesperrt.',
};
FEHLER['auth/wrong-password'] = FEHLER['auth/user-not-found'] = FEHLER['auth/invalid-login-credentials'] = FEHLER['auth/invalid-credential'];
const fehlerText = e => { console.warn('Anmeldung:', e.code || e); return FEHLER[e.code] || 'Das hat nicht geklappt. Bitte versuche es später noch einmal.'; };
let formArt;
function zeigeForm(art, meldung = '') {
  formArt = art; const f = FORM[art], neu = art === 'neu', pw = $('kf-passwort');
  $('kf-titel').textContent = f.titel; $('kf-ok').textContent = f.ok; $('kf-wechsel').textContent = f.wechsel;
  $('kf-name-feld').hidden = !neu; $('kf-name').disabled = !neu;
  $('kf-passwort-feld').hidden = pw.disabled = art === 'vergessen'; $('kf-vergessen').hidden = art !== 'an';
  pw.autocomplete = neu ? 'new-password' : 'current-password'; pw.minLength = neu ? 8 : 0; pw.placeholder = neu ? 'Mindestens 8 Zeichen' : '';
  formMeldung(meldung);
}
function formMeldung(text) { $('kf-meldung').textContent = text; $('kf-meldung').hidden = !text; }
$('kf-wechsel').onclick = () => zeigeForm(formArt === 'an' ? 'neu' : 'an');
$('kf-vergessen').onclick = () => zeigeForm('vergessen');
$('k-form').onsubmit = async ev => {
  ev.preventDefault();
  const art = formArt, email = $('kf-email').value.trim(), pw = $('kf-passwort').value, name = $('kf-name').value.trim();
  if (art === 'neu' && !name) return formMeldung('Bitte gib deinen Namen ein.');
  $('kf-ok').disabled = true; formMeldung('');
  try {
    if (art === 'vergessen') {
      await kt.passwortVergessen(email);
      zeigeForm('an', 'Wenn es zu dieser Adresse ein Konto gibt, kommt gleich eine Mail mit einem Link. Schau auch im Spam-Ordner nach.');
    } else {
      await (art === 'neu' ? kt.registriere(name, email, pw) : kt.anmeldenMitPasswort(email, pw));
      $('kf-passwort').value = ''; zeigeForm('an');
    }
  } catch (e) {
    // Nach dem Anlegen des Kontos ist das Formular schon weg, dann meldet sich die App unten
    if (kt.konto.uid) { melde(fehlerText(e)); $('kf-passwort').value = ''; zeigeForm('an'); } else formMeldung(fehlerText(e));
  }
  $('kf-ok').disabled = false;
};
$('k-mail').onclick = async () => {
  $('k-mail').disabled = true;
  try { await kt.bestaetigungSenden(); melde('Die Mail ist unterwegs.'); } catch (e) { melde(fehlerText(e)); }
  $('k-mail').disabled = false;
};
zeigeForm('an');
$('k-abmelden').onclick = async () => { if (await frage('Abmelden?', 'Ohne Anmeldung ist die App gesperrt, und zum Anmelden brauchst du Internet. Felsen anderer verschwinden von diesem Gerät, deine eigenen bleiben gespeichert.')) kt.abmelden(); };
$('k-jetzt').onclick = () => navigator.onLine ? kt.abgleich() : melde('Gerade kein Netz. Die App gleicht später ab.');
$('k-teilen').onclick = async () => {
  for (const f of await db.alle()) if (f.privat && !f.fremd) await db.aendern({ ...f, privat: false });
  zeigeKonto(); kt.abgleich();
};
/* ---------- Changelog (nur Admin) ---------- */
const VERLAUF = {
  'fels-neu': (e, f) => `hat ${f} angelegt`, 'fels-geaendert': (e, f) => `hat ${f} geändert`, 'fels-geloescht': (e, f) => `hat ${f} gelöscht`, 'fels-privat': (e, f) => `teilt ${f} nicht mehr`,
  'route-neu': (e, f) => `hat Route „${e.name}“ an ${f} angelegt`, 'route-geaendert': (e, f) => `hat Route „${e.name}“ an ${f} geändert`, 'route-geloescht': (e, f) => `hat Route „${e.name}“ an ${f} gelöscht`,
  'zugang-frei': e => `hat ${e.name} freigegeben`, 'zugang-gesperrt': e => `hat den Zugang von ${e.name} beendet`, 'zugang-entfernt': e => `hat ${e.name} entfernt`,
  'verlauf-geleert': () => 'hat den Changelog gelöscht',
  registriert: () => 'hat sich angemeldet und um Freigabe gebeten',
};
let vEintraege = [], vMehr = false;
async function zeigeVerlauf(weiter = false) {
  $('v-mehr').disabled = true; if (!weiter) { $('v-liste').replaceChildren(); $('v-mehr').hidden = $('v-leeren').hidden = true; $('v-meldung').textContent = 'Wird geladen …'; }
  try {
    const a = await kt.holeVerlauf(weiter); vEintraege = weiter ? [...vEintraege, ...a.eintraege] : a.eintraege; vMehr = a.mehr;
    $('v-meldung').textContent = '';
  } catch (e) {
    console.warn('Changelog:', e.code || e); $('v-mehr').disabled = false;
    $('v-meldung').textContent = e.code === 'permission-denied' ? 'Die Zugriffsregeln in Firebase kennen den Changelog noch nicht.' : 'Der Changelog konnte nicht geladen werden. Ist Internet da?';
    return;
  }
  const ms = e => e.geaendert.toMillis(), k = kt.konto, geleert = vEintraege.find(e => e.was === 'verlauf-geleert'), ende = vMehr ? ms(vEintraege.at(-1)) : geleert ? ms(geleert) : 0;
  // Anmeldungen stehen in der Benutzerliste, neue Benutzer dürfen selbst noch nichts eintragen
  const alle = [...vEintraege, ...k.benutzer.filter(b => b.seit?.toMillis?.() >= ende).map(b => ({ was: 'registriert', von: b.uid, vonName: b.name, geaendert: b.seit, zeit: b.seit.toMillis() }))].sort((a, b) => ms(b) - ms(a));
  $('v-liste').replaceChildren(...alle.filter(e => VERLAUF[e.was]).map(e => {
    const li = document.createElement('li'), b = document.createElement('b'), s = document.createElement('small');
    const name = e.von === k.uid ? k.name : k.benutzer.find(x => x.uid === e.von)?.name || e.vonName;
    b.textContent = name; s.textContent = [datum(e.zeit), e.detail].filter(Boolean).join(' · ');
    const f = (e.fels ? `Felsen „${e.fels}“` : 'einem Felsen ohne Namen').replace(/^einem Felsen/, e.was.startsWith('route') ? 'einem Felsen' : 'einen Felsen');
    li.append(b, ' ' + VERLAUF[e.was](e, f) + (e.wessen ? ` (von ${e.wessen})` : ''), s); return li;
  }));
  if (!alle.length) $('v-meldung').textContent = 'Noch keine Einträge. Ab jetzt wird jede Änderung hier festgehalten.';
  $('v-mehr').hidden = !vMehr; $('v-mehr').disabled = false;
  $('v-leeren').hidden = !alle.some(e => e.was !== 'verlauf-geleert');
}
$('v-leeren').onclick = async () => {
  if (!await frage('Changelog löschen?', 'Alle Einträge werden für immer gelöscht. Felsen, Routen und Benutzer bleiben. Im neuen Changelog steht dann, dass du ihn gelöscht hast.')) return;
  $('v-leeren').disabled = true; let text = 'Changelog gelöscht.';
  try { await kt.leereVerlauf(); } catch (e) { console.warn('Changelog:', e.code || e); text = e.code === 'permission-denied' ? 'Die Zugriffsregeln in Firebase erlauben das Löschen noch nicht.' : 'Das hat nicht geklappt. Ist Internet da?'; }
  $('v-leeren').disabled = false; melde(text); zeigeVerlauf();
};
$('v-mehr').onclick = () => zeigeVerlauf(true);
async function neueDaten() {
  await zeigePunkte();
  if (!$('liste').hidden) await zeigeListe();
  if (!$('detail').hidden && offen) {
    const f = await db.einer(offen.id);
    if (f) { offen = f; weitere = await holeWeitere(f.id); zeigeRouten(); } else { melde('Dieser Felsen wurde entfernt.'); location.replace('#/'); }
  }
  zeigeKonto();
}

/* ---------- Seiten (die Zurück-Taste von Android funktioniert dadurch) ---------- */
async function zeigeListe() {
  const alle = await db.alle(), passt = await felsenFilter(), n = alle.filter(passt).length;
  // Passende Felsen stehen oben, sonst gilt überall: neueste zuerst
  fuelleListe($('eintraege'), alle.sort((a, b) => passt(b) - passt(a) || b.zeit - a.zeit), passt);
  $('leer').hidden = alle.length > 0; $('l-filter').hidden = !alle.length;
  $('l-treffer').textContent = filterAn() ? `${n} von ${alle.length} Felsen ${n === 1 ? 'passt' : 'passen'}` : '';
}
async function zeigeSeite() {
  if (gesperrt() && !['', '#/konto'].includes(location.hash)) history.replaceState(null, '', location.pathname + location.search);
  // Ohne # startet die App auf der Startseite, #/ ist die Karte
  $('startseite').hidden = location.hash !== '';
  const [, seite = '', id] = location.hash.split('/');
  if ((seite === 'neu' || seite === 'position') && !entwurf) return location.replace('#/');
  if (seite === 'position' && !karteBereit) return location.replace('#/neu');
  if (seite === 'route' && !(rEntwurf && offen)) return location.replace('#/');
  $('auswahl').close(); $('karte-weg').close(); $('filter').close();
  if (seite === 'neu') zeigeFormular();
  if (seite === 'fels') await zeigeDetail(id);
  if (seite === 'route') await zeigeRoutenSeite();
  if (seite === 'liste') {
    await zeigeListe();
  }
  if (seite === 'verlauf') { if (!kt.konto.admin) return location.replace('#/konto'); zeigeVerlauf(); }
  if (seite === 'teilen') zeigeTeilen();
  if (seite === 'karten') zeigeKarten();
  if (gesperrt() && !['', '#/konto'].includes(location.hash)) return zeigeSeite();   // Zugang endete beim Laden
  if (seite !== 'neu' && seite !== 'position') { gpsStopp(); entwurf = null; }
  for (const [el, n] of [['formular', 'neu'], ['detail', 'fels'], ['route', 'route'], ['liste', 'liste'], ['karten', 'karten'], ['teilen', 'teilen'], ['konto', 'konto'], ['verlauf', 'verlauf']]) {
    $(el).hidden = seite !== n; if (seite === n) $(el).scrollTop = 0;
  }
  if (seite === 'konto') { if (!kt.verfuegbar) return location.replace('#/'); kt.lade(); zeigeKonto(); }
  const waehlt = seite === 'position';
  $('fadenkreuz').hidden = $('waehlen').hidden = !waehlt; $('aktionen').hidden = $('filter-karte').hidden = waehlt;
  if (waehlt && entwurf.pos && imGebiet(entwurf.pos)) springe(entwurf.pos);
}
for (const z of document.querySelectorAll('.zurueck')) z.onclick = () => history.length > 1 ? history.back() : location.replace('#/');
addEventListener('hashchange', zeigeSeite);
addEventListener('fraju-blockiert', () => melde('Bitte schließe andere offene Fenster der App.'));

$('nochmal').onclick = () => PFLICHT.forEach(ladeRegion);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(e => console.error('Offline-Speicher:', e));
zeigePunkte().catch(e => { console.error(e); melde('Der Speicher dieses Browsers ist nicht verfügbar (privater Modus?).'); });
$('konto-knopf').hidden = !kt.verfuegbar;
kt.start(zeigeKonto, neueDaten);
zeigeKonto();
