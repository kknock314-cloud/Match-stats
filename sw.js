const CACHE_NAME = 'pitchstats-v143-match-report-hub';
const OCR_ASSET_CACHE = 'pitchstats-v143-ocr-runtime';
const PRECACHE_ASSETS = [
  './',
  './index.html',
  './ai-dashboard.js',
  './ai-engine.js',
  './match-report-ui.js',
  './pitch-intelligence.js',
  './pitch-report-ui.js',
  './player-registry.js',
  './ocr-vision.js',
  './ocr-layout.js',
  './ocr-session-engine.js',
  './ocr-fow-engine.js',
  './ocr-validator.js',
  './ocr-learner.js',
  './ocr-gemini.js',
  './ocr-engine.js',
  './ocr-regression-tests.js',
  './manifest.json',
  './icon-192.png',
  './icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_ASSETS).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME && key !== OCR_ASSET_CACHE) {
            return caches.delete(key);
          }
        })
      ))
      .then(() => self.clients.claim())
  );
});

function isOfflineOcrAsset(urlStr) {
  return (
    urlStr.includes('tesseract') ||
    urlStr.includes('traineddata') ||
    urlStr.includes('tessdata') ||
    urlStr.endsWith('.wasm')
  );
}

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const urlStr = event.request.url;

  if (isOfflineOcrAsset(urlStr)) {
    event.respondWith(
      caches.open(OCR_ASSET_CACHE).then((cache) =>
        cache.match(event.request).then((cached) => {
          if (cached) return cached;
          return fetch(event.request).then((response) => {
            if (response && (response.status === 200 || response.type === 'opaque')) {
              cache.put(event.request, response.clone()).catch(() => {});
            }
            return response;
          });
        })
      )
    );
    return;
  }

  if (!urlStr.startsWith(self.location.origin)) {
    return;
  }

  const url = new URL(urlStr);
  const isCode = url.pathname.endsWith('.html') || url.pathname.endsWith('.js') || url.pathname === '/';

  if (isCode) {
    event.respondWith(
      fetch(event.request, { cache: 'no-cache' })
        .then((response) => {
          if (response && response.status === 200) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return response;
        })
        .catch(() => caches.match(event.request, { ignoreSearch: true }))
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cached) => {
      const fetchPromise = fetch(event.request)
        .then((response) => {
          if (response && response.status === 200) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(event.request, clone);
            });
          }
          return response;
        })
        .catch(() => cached);
      return cached || fetchPromise;
    })
  );
});
