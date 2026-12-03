// Guarda la app en el celu para que abra aunque no haya señal.
// Siempre busca primero la versión nueva; si no hay señal, usa la guardada.
const VERSION = 'zap-v19';
const BASE = [
  './', './index.html', './app.js', './firebase-config.js', './datos.json', './manifest.webmanifest',
  './icons/logo-horizontal.svg', './icons/icon-192.png', './icons/icon-512.png',
  './icons/apple-touch-icon.png', './icons/favicon-32.png',
  './fonts/Saira-Black-SemiExpanded.ttf', './fonts/Saira-Bold.ttf'
];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(BASE.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k !== VERSION && k !== 'zap-adjuntos').map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/__')) return;
  e.respondWith(caches.open(VERSION).then(c =>
    // no-cache: siempre pregunta al servidor si hay versión nueva (sin esperar los 10 min de caché del navegador).
    fetch(e.request.url, { cache: 'no-cache', credentials: 'same-origin' }).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; })
      .catch(() => c.match(e.request, { ignoreSearch: true }))
  ));
});
