// Service worker: guarda la app para que funcione sin conexión.
// Estrategia "red primero": con conexión usa la versión nueva y la guarda;
// sin conexión sirve la última versión guardada.

const CACHE_VERSION = 'inversiones-v1';
const APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './market.js',
  './app.js',
  './xlsx.js',
  './data/catalog.json',
  './data/values.json',
  './manifest.webmanifest',
  './apple-touch-icon.png',
  './icon-192.png',
  './icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then((cache) => cache.addAll(APP_SHELL))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== CACHE_VERSION).map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;

  event.respondWith(
    // no-cache: siempre pregunta al servidor si hay versión nueva (GitHub Pages cachea 10 min)
    fetch(request, { cache: 'no-cache' })
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request).then((cached) => {
        if (cached || request.mode !== 'navigate') return cached;
        return caches.match('./index.html');
      }))
  );
});
