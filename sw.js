// Offline cache for Diff Checker. Scoped to its own folder; it only ever touches
// caches that start with its own prefix, since other tools share the origin.
const PREFIX = 'diff-checker-';
const CACHE = PREFIX + 'v1';
const ASSETS = [
  './', './index.html', './styles.css', './app.js', './diff.js', './html.js', './worker.js',
  './manifest.webmanifest', './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png',
  './icons/maskable-512.png', './icons/apple-touch-icon.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith(PREFIX) && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Stale-while-revalidate for files inside our scope; everything else goes to the network.
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || !req.url.startsWith(self.registration.scope)) return;
  const isNav = req.mode === 'navigate';
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(isNav ? './index.html' : req, { ignoreSearch: true });
    const network = fetch(req).then(res => {
      if (res.ok && res.type === 'basic') cache.put(isNav ? './index.html' : req, res.clone());
      return res;
    }).catch(() => null);
    if (cached) { e.waitUntil(network); return cached; }
    return (await network) || (isNav ? cache.match('./index.html') : Response.error());
  })());
});
