const CACHE_NAME = 'insiderview-web-shell-v70';
const ASSET_CACHE_NAME = 'insiderview-web-assets-v70';
const CORE_SHELL_URLS = ['./', './index.html', './manifest.webmanifest', './icon.svg'];
const MAX_ASSET_CACHE_ENTRIES = 120;

async function trimAssetCache(cache) {
  const keys = await cache.keys();
  if (keys.length <= MAX_ASSET_CACHE_ENTRIES) return;
  const excess = keys.length - MAX_ASSET_CACHE_ENTRIES;
  await Promise.all(keys.slice(0, excess).map((key) => cache.delete(key)));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const cache = await caches.open(CACHE_NAME);
        await cache.addAll(CORE_SHELL_URLS);
        await self.skipWaiting();
      } catch (err) {
        console.error('[SW] Core shell precache failed:', err);
        throw err;
      }
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => k !== CACHE_NAME && k !== ASSET_CACHE_NAME)
          .map((k) => caches.delete(k)),
      );
      const assetCache = await caches.open(ASSET_CACHE_NAME);
      await trimAssetCache(assetCache);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Always bypass cache for live/authenticated API, market proxy requests, or cross-origin fetches
  if (
    url.pathname.startsWith('/api/') ||
    url.hostname !== self.location.hostname ||
    req.headers.has('authorization') ||
    req.cache === 'no-store'
  ) {
    return;
  }

  // Immutable content-hashed Vite bundles & static icons: Cache-First with bounded eviction
  if (url.pathname.startsWith('/assets/') || url.pathname === '/icon.svg') {
    event.respondWith(
      caches.open(ASSET_CACHE_NAME).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        const isJsOrCss = url.pathname.endsWith('.js') || url.pathname.endsWith('.css');
        if (res.ok && (!isJsOrCss || !ct.includes('text/html'))) {
          const cloned = res.clone();
          event.waitUntil(
            cache
              .put(req, cloned)
              .then(() => trimAssetCache(cache))
              .catch(() => {}),
          );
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
