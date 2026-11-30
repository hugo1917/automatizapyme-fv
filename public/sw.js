/* Service worker (Entrega E): guarda la "carcasa" de la app (HTML, JS, CSS, íconos) para que abra sin internet.
   NO guarda respuestas de la API: los datos que necesita Vender se guardan en IndexedDB y se borran al salir de la sesión.
   Funciona solo en localhost o HTTPS. */
const CACHE = 'ap-shell-3.7.0';
const SHELL = ['/', '/styles.css', '/tema.css', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png', ...['core','vender','inventario','compras','fiado','reportes','equipo-ajustes','sucursales','pedidos','clientes','main','nav','campanas','cuenta','operacion','charts','analitica','integraciones','apikeys','offline','ruta','motion'].map((n) => '/js/' + n + '.js')];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => Promise.all(SHELL.map((u) => c.add(u).catch(() => {})))).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
const STATIC = /\.(js|css|png|webmanifest|svg|ico)$/;
self.addEventListener('fetch', (e) => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin) return;
  const isNav = r.mode === 'navigate' && u.pathname === '/';
  if (!isNav && !STATIC.test(u.pathname)) return;           // la API y las páginas públicas pasan directo a la red
  if (u.pathname === '/sw.js') return;
  e.respondWith(fetch(r).then((res) => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(isNav ? '/' : r, copy)); } return res; })
    .catch(() => caches.match(isNav ? '/' : r).then((m) => m || Response.error())));
});
