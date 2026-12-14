/* Guarda o app no aparelho para abrir sem internet.
   Ao publicar uma nova versão, aumente o número abaixo. */
const VERSAO = 'romseg-v5';
const ARQUIVOS = ['./', 'index.html', 'estilo.css', 'app.js', 'config.js', 'manifest.webmanifest',
  'img/logo.png', 'img/icon-192.png', 'img/icon-512.png', 'img/corpo.png', 'lib/html2pdf.bundle.min.js'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSAO).then(c => c.addAll(ARQUIVOS)));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSAO).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('message', e => { if (e.data === 'atualizar') self.skipWaiting(); });
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;   // servidor (Google) não passa por aqui
  if (req.mode === 'navigate') {
    e.respondWith(caches.match('index.html').then(r => r || fetch(req)));
    return;
  }
  e.respondWith(caches.match(req).then(r => r || fetch(req).then(resp => {
    if (resp.ok) { const cp = resp.clone(); caches.open(VERSAO).then(c => c.put(req, cp)); }
    return resp;
  })));
});
