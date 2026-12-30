// Hält die App-Dateien offline bereit. Bei jeder Änderung an der App VERSION erhöhen.
const VERSION = '10';
const CACHE = 'fraju-app-' + VERSION;
const DATEIEN = ['./', 'style.css', 'app.js', 'config.js', 'db.js', 'kartenstil.js', 'kartenspeicher.js', 'karten.js', 'routen.js', 'konto.js', 'bild.js', 'firebase-config.js', 'vendor/firebase.js', 'manifest.webmanifest',
  'vendor/maplibre-gl.js', 'vendor/maplibre-gl-worker.js', 'vendor/maplibre-gl.css', 'vendor/pmtiles.js',
  'vendor/exifr.js', 'vendor/qrcode.js', 'bilder/startbild.svg', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', e => e.waitUntil(
  caches.open(CACHE)
    .then(c => c.addAll(DATEIEN.map(d => new Request(d, { cache: 'reload' }))))
    .then(() => self.skipWaiting())));

self.addEventListener('activate', e => e.waitUntil(
  caches.keys()
    .then(ks => Promise.all(ks.filter(k => k.startsWith('fraju-app-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim())));

self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET' || !r.url.startsWith(self.registration.scope) || /\.(bin|pmtiles)$/.test(r.url)) return;
  e.respondWith(caches.open(CACHE)
    .then(c => c.match(r.mode === 'navigate' ? './' : r, { ignoreSearch: true }))
    .then(hit => hit || fetch(r)));
});
