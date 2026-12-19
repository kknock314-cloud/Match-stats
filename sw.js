const CACHE_NAME = 'cricbuzz-ocr-engine-v1';
const APP_SHELL = [
  './',
  './batting-parser.js',
  './bowling-parser.js',
  './colour-detector.js',
  './column-detector.js',
  './confidence-engine.js',
  './cricket-rules.js',
  './cv-backend.js',
  './default-profiles.js',
  './geometry.js',
  './image-analyzer.js',
  './image-preprocessor.js',
  './image-utils.js',
  './index.html',
  './index.js',
  './indexeddb-manager.js',
  './layout-detector.js',
  './layout-profile-manager.js',
  './manifest.json',
  './ocr-config.json',
  './ocr-engine.js',
  './ocr-tests.js',
  './ocr-worker.js',
  './offline-assets.json',
  './row-detector.js',
  './run-tests.mjs',
  './scorecard-validator.js',
  './section-parsers.js',
  './spatial-mapper.js',
  './test-fixtures.js',
  './text-normalizer.js',
  './validation-tests.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = event.request.url;
  const isCacheable =
    url.startsWith(self.location.origin) ||
    url.includes('tesseract') ||
    url.includes('tessdata') ||
    url.includes('opencv');

  if (!isCacheable || event.request.method !== 'GET') return;

  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((networkRes) => {
        if (networkRes && (networkRes.ok || networkRes.type === 'opaque')) {
          const clone = networkRes.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return networkRes;
      });
    })
  );
});
