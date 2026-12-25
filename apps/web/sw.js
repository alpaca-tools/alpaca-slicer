/**
 * Two jobs. It adds the headers that isolate the page, which the engine's threads need and GitHub Pages
 * can't send. And it keeps the app and the engine, so a second visit starts at once and works offline.
 * The build fills in VERSION, FILES (the app, fetched as a whole) and ENGINE (kept until it changes).
 */
const VERSION = '__VERSION__';
const ENGINE = '__ENGINE__';
const FILES = ['__FILES__'];

const base = new URL('./', self.location.href);
const appCache = `app-${VERSION}`;
const engineCache = `engine-${ENGINE}`;
const isEngine = (url) => /^(engine|presets)\//.test(url.pathname.slice(base.pathname.length));

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(appCache)
      .then((cache) => cache.addAll(FILES.map((f) => new URL(f, base).href)))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      // A page that is still open runs the version before, and may yet ask for parts of it.
      const old = names.filter((n) => n.startsWith('app-') && n !== appCache).slice(0, -1);
      const engines = names.filter((n) => n.startsWith('engine-') && n !== engineCache);
      await Promise.all([...old, ...engines].map((n) => caches.delete(n)));
      await self.clients.claim();
    })(),
  );
});

function isolated(response) {
  if (!response.status) return response;
  const headers = new Headers(response.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  const { status, statusText } = response;
  return new Response(response.body, { status, statusText, headers });
}

async function answer(request, url) {
  if (request.mode === 'navigate' && url.pathname === base.pathname) {
    const page = await caches.open(appCache).then((c) => c.match(base.href));
    return page ?? fetch(request);
  }
  const kept = await caches.match(request, { ignoreVary: true });
  if (kept) return kept;
  const response = await fetch(request);
  if (response.status === 200 && isEngine(url)) {
    const copy = response.clone();
    caches
      .open(engineCache)
      .then((c) => c.put(request, copy))
      .catch(() => {});
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  // Models from other sites pass untouched, and never into the cache.
  if (request.method !== 'GET' || url.origin !== base.origin) return;
  if (!url.pathname.startsWith(base.pathname) || request.headers.has('range')) return;
  event.respondWith(answer(request, url).then(isolated));
});
