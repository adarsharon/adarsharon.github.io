// Keeps the groceries page opening when the phone has no signal (in a shop, say).
// The network always comes first, so a new version of the page shows as soon as there is a connection;
// the saved copy is used only when the network fails or takes more than a few seconds.
const CACHE = 'groceries-v1';
const SHELL = ['/groceries/', '/groceries/manifest.webmanifest', '/groceries/icon-192.png', '/tools/site-lock.js?v=5', '/fonts/fonts.css?v=1', '/fonts/dm-sans.woff2', '/fonts/eb-garamond-normal.woff2'];
self.addEventListener('install', e => {      // keep a copy of the page from the first visit on
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(cache => Promise.all(SHELL.map(url => cache.add(url).catch(() => {})))));
});
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/shared/')) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE), live = fetch(e.request);
    try {
      const r = await Promise.race([live, new Promise((_, no) => setTimeout(no, 4000, Error('slow')))]);
      if (r.ok) cache.put(e.request, r.clone());
      return r;
    } catch {
      live.catch(() => {});
      return (await cache.match(e.request, { ignoreSearch: true })) || live;
    }
  })());
});
