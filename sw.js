/*
 * Offline support for davidmilov.com. After one visit the portfolio and the lesson page
 * served at /translator work without a network connection.
 *
 *  - install:   caches the page shell and the lesson page (/translator/learn/ and its srs.js)
 *  - everything else on this site: network first, so updates arrive as soon as you are
 *               online, with the cached copy as the offline fallback
 *  - /translator offline: served from the cached index.html (the router reads the URL)
 *
 * Only same-origin GET requests are handled. The lesson page requests only its own srs.js.
 * (The English ⇄ Buxori app in translator/app/ is not loaded for now, so it is not cached.)
 */
const CACHE = 'site-v3';      // bumped: adds the lesson page's scheduler (srs.js)
const SHELL = ['/', '/index.html', '/assets/site.css', '/assets/nav.js', '/assets/email-gate.js', '/translator/learn/', '/translator/learn/index.html', '/translator/learn/srs.js'];

async function precache() {
  const cache = await caches.open(CACHE);
  // One file failing (a flaky connection) must not stop the rest from being cached.
  await Promise.all(SHELL.map((url) => cache.add(new Request(url, { cache: 'reload' })).catch(() => undefined)));
}

self.addEventListener('install', (event) => { event.waitUntil(precache().then(() => self.skipWaiting())); });
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name !== CACHE) await caches.delete(name);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(req);
      if (res.ok && res.type === 'basic') cache.put(req, res.clone());
      return res;
    } catch (err) {
      const hit = await cache.match(req, { ignoreSearch: req.mode === 'navigate' });
      if (hit) return hit;
      // The translator is a route of the single page: its shell is index.html.
      if (req.mode === 'navigate') { const shell = await cache.match('/index.html'); if (shell) return shell; }
      throw err;
    }
  })());
});
