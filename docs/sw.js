/* Guarda o app no aparelho para abrir sem internet.
   Com internet, sempre busca a versão mais nova (e atualiza a cópia guardada);
   sem internet, usa a cópia guardada. */
const VERSAO = 'romseg-v174';
const ARQUIVOS = ['./', 'index.html', 'estilo.css', 'app.js', 'config.js', 'psidados.js', 'manifest.webmanifest',
  'img/logo-doc.png', 'img/simbolo.png', 'img/nome.png', 'img/entrada.svg', 'fontes/kanit-500.woff2', 'fontes/public-400.woff2', 'fontes/public-600.woff2', 'img/icon-192.png', 'img/icon-512.png', 'img/corpo.png', 'fontes/kanit-500.ttf', 'fontes/public-400.ttf', 'fontes/public-600.ttf', 'lib/qrcode.js', 'lib/html2pdf.bundle.min.js', 'lib/xlsx.full.min.js'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSAO).then(c => c.addAll(ARQUIVOS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSAO).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('message', e => { if (e.data === 'atualizar') self.skipWaiting(); });
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;   // servidor (Google) não passa por aqui
  if (/\/(formulario|psico)\.html$/.test(new URL(req.url).pathname)) return;   // páginas do cliente e do funcionário: não entram na cópia offline do app
  const chave = req.mode === 'navigate' ? 'index.html' : req;
  e.respondWith(
    fetch(req, { cache: 'no-cache' }).then(resp => {
      if (resp.ok) { const cp = resp.clone(); caches.open(VERSAO).then(c => c.put(chave, cp)); }
      return resp;
    }).catch(() => caches.match(chave).then(r => r || caches.match(req)))
  );
});
/* toque no aviso de mensagem: volta para o portal já aberto, ou abre */
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(l => { const c = l.find(x => !/\/(formulario|psico)\.html/.test(x.url)); return c ? c.focus() : self.clients.openWindow('./'); }));
});
