// Offline cache. Big assets live in their own cache so app updates
// don't make you re-download the models.
const SHELL = 'shell-v3';
const ASSETS = 'assets-v1';
const SHELL_FILES = ['./', 'index.html', 'app.css', 'app.js', 'worker.js', 'js/ocr.js', 'js/lang.js', 'js/layout.js',
  'js/menu-terms.js', 'js/dishes.js', 'js/phrases.js', 'mt-worker.js', 'vendor/bergamot-translator.js', 'vendor/pinyin-pro.mjs', 'vendor/ort.wasm.min.mjs', 'vendor/ort-wasm-simd-threaded.mjs',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-180.png'];
const BIG = /\/(models\/|data\/|vendor\/[^/]+\.wasm)/;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(SHELL_FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== ASSETS).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  const big = BIG.test(new URL(req.url).pathname);
  e.respondWith((async () => {
    const hit = await caches.match(req, { ignoreSearch: true });
    if (hit) return hit;
    const res = await fetch(req);
    if (res.ok && res.type === 'basic') {
      const copy = res.clone();
      caches.open(big ? ASSETS : SHELL).then((c) => c.put(req, copy));
    }
    return res;
  })());
});
