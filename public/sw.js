const CACHE_NAME = 'insiderview-web-shell-v59';
const ASSET_CACHE_NAME = 'insiderview-web-assets-v59';

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      cache.addAll(['./', './index.html', './manifest.webmanifest', './icon.svg']).catch(() => undefined),
    ),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== CACHE_NAME && k !== ASSET_CACHE_NAME)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Always bypass cache for live API / market data requests or cross-origin fetches
  if (url.pathname.startsWith('/api/') || url.hostname !== self.location.hostname) {
    return;
  }

  // Immutable content-hashed Vite bundles & static icons: Cache-First (0ms repeat load!)
  if (url.pathname.startsWith('/assets/') || url.pathname === '/icon.svg') {
    event.respondWith(
      caches.open(ASSET_CACHE_NAME).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        const isJsOrCss = url.pathname.endsWith('.js') || url.pathname.endsWith('.css');
        if (res.ok && (!isJsOrCss || !ct.includes('text/html'))) {
          cache.put(req, res.clone()).catch(() => {});
        }
        return res;
      }),
    );
    return;
  }

  // HTML navigations, manifest & shell: Network-First so new deployments arrive immediately
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
        }
        return res;
      })
      .catch(async () => {
        const hit = await caches.match(req);
        if (hit) return hit;
        // Only fall back to index.html for document navigations (never serve HTML for missing JS/CSS chunks!)
        if (req.mode === 'navigate') {
          const shell = (await caches.match('./index.html')) || (await caches.match('./'));
          if (shell) return shell;
        }
        return new Response('Offline', { status: 503, statusText: 'Service Unavailable' });
      }),
  );
});
