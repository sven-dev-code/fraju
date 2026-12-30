// Lädt Kartenregionen in Stücken auf das Gerät und liest Kacheln daraus.
// Jedes fertige Stück bleibt gespeichert, ein abgebrochener Download geht dort weiter.
import { REGIONEN, VERSION, TEIL } from './karten.js';

const CACHE = 'fraju-karte';
const ALT = 'karte/fraenkische-schweiz-v1.pmtiles';   // Karte der ersten App-Version
const stuecke = r => Array.from({ length: Math.ceil(r.bytes / TEIL) }, (_, i) =>
  ({ url: `karte/${r.id}-${VERSION}/${String(i).padStart(2, '0')}.bin`, bytes: Math.min(TEIL, r.bytes - i * TEIL) }));
const besitzer = new Map(REGIONEN.flatMap(r => r.kacheln.map(([x, y]) => [x + '/' + y, r])));
const archive = new Map();

export const region = id => REGIONEN.find(r => r.id === id);
export const installiert = id => archive.has(id);
export const hatKarte = () => archive.size > 0;
export function regionBei(lon, lat) {
  const n = 2048, x = Math.floor((lon + 180) / 360 * n), y = Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * n);
  return besitzer.get(x + '/' + y);
}

function oeffne(id, blob) {
  archive.set(id, new pmtiles.PMTiles({
    getKey: () => id,
    getBytes: async (von, laenge) => ({ data: await blob.slice(von, von + laenge).arrayBuffer() }),
  }));
}
async function ausCache(r) {
  const c = await caches.open(CACHE), teile = [];
  for (const s of stuecke(r)) {
    const a = await c.match(s.url); if (!a) return false;
    teile.push(await a.blob());
  }
  oeffne(r.id, new Blob(teile)); return true;
}

export async function start() {
  for (const r of REGIONEN) await ausCache(r);
  const alt = await (await caches.open(CACHE)).match(ALT);
  if (alt) oeffne('alt', await alt.blob());
  await raeumeAuf();
}
// Die alte Karte bleibt, bis die neue vollständig da ist. So steht niemand unterwegs ohne Karte da.
async function raeumeAuf() {
  const c = await caches.open(CACHE), gueltig = new Set(REGIONEN.flatMap(stuecke).map(s => new URL(s.url, location.href).href));
  const altUrl = new URL(ALT, location.href).href, neuDa = installiert('uebersicht') && installiert('fraenkische-schweiz');
  for (const k of await c.keys()) if (k.url === altUrl ? neuDa : !gueltig.has(k.url)) await c.delete(k);
  if (neuDa) archive.delete('alt');
}

export async function lade(id, fortschritt) {
  const r = region(id), c = await caches.open(CACHE); let fertig = 0;
  for (const s of stuecke(r)) {
    if (!await c.match(s.url)) {
      const netz = await fetch(s.url);
      if (!netz.ok) throw new Error('HTTP ' + netz.status);
      const teile = []; let da = 0;
      for (const leser = netz.body.getReader(); ;) {
        const { done, value } = await leser.read(); if (done) break;
        teile.push(value); da += value.length; fortschritt(fertig + da, r.bytes);
      }
      if (da !== s.bytes) throw new Error('unvollständig');
      await c.put(s.url, new Response(new Blob(teile)));
    }
    fertig += s.bytes; fortschritt(fertig, r.bytes);
  }
  if (!await ausCache(r)) throw new Error('nicht gespeichert');
  await raeumeAuf();
}
export async function entferne(id) {
  archive.delete(id);
  const c = await caches.open(CACHE);
  for (const s of stuecke(region(id))) await c.delete(s.url);
}

// Kachelquelle für MapLibre: fraju://uebersicht/z/x/y oder fraju://genau/z/x/y
export async function kachel({ url }) {
  const [art, z, x, y] = url.slice(8).split('?')[0].split('/').map((v, i) => i ? +v : v);
  const r = art === 'genau' ? besitzer.get((x >> (z - 11)) + '/' + (y >> (z - 11))) : null;
  const a = archive.get(art === 'genau' ? r?.id : 'uebersicht') || archive.get('alt');
  const t = a && await a.getZxy(z, x, y);
  return { data: t ? new Uint8Array(t.data) : new Uint8Array() };
}

// Fläche der geladenen genauen Regionen. Sie deckt dort die grobe Übersicht ab.
export function abdeckung() {
  const lon = x => x / 2048 * 360 - 180, lat = y => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 2048))) * 180 / Math.PI;
  return { type: 'FeatureCollection', features: REGIONEN.filter(r => r.kacheln.length && installiert(r.id)).map(r => ({
    type: 'Feature', properties: {}, geometry: { type: 'MultiPolygon', coordinates: r.kacheln.map(([x, y]) =>
      [[[lon(x), lat(y)], [lon(x), lat(y + 1)], [lon(x + 1), lat(y + 1)], [lon(x + 1), lat(y)], [lon(x), lat(y)]]]) } })) };
}
