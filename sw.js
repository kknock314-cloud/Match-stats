const CACHE_NAME = 'pitchstats-v111-flat-offline-ocr';
const CORE_PRECACHE_ASSETS = [
  './',
  './index.html',
  './ai-dashboard.js',
  './ai-engine.js',
  './pitch-intelligence.js',
  './pitch-report-ui.js',
  './session-diff-calculator.js',
  './cricket-ocr-bundle.js',
  './ocr-test-suite.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png'
];

// Flat root offline Tesseract WASM & English model files (cached individually if present)
const OFFLINE_OCR_ASSETS = [
  './tesseract.min.js',
  './worker.min.js',
  './tesseract-core.wasm.js',
  './tesseract-core-simd.wasm.js',
  './tesseract-core-lstm.wasm.js',
  './tesseract-core-simd-lstm.wasm.js',
  './eng.traineddata.gz'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(async (cache) => {
        await Promise.all(
          CORE_PRECACHE_ASSETS.map((asset) =>
            cache.add(asset).catch(() => {})
          )
        );
        await Promise.all(
          OFFLINE_OCR_ASSETS.map(async (asset) => {
            try {
              const resp = await fetch(asset, { cache: 'no-store' });
              const cType = (resp.headers.get('content-type') || '').toLowerCase();
              if (resp.ok && !cType.includes('text/html')) {
                await cache.put(asset, resp);
              }
            } catch (e) {}
          })
        );
      })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (
    event.request.method !== 'GET' ||
    !event.request.url.startsWith(self.location.origin)
  ) {
    return;
  }

  const url = new URL(event.request.url);
  const path = url.pathname;

  // Cache-first for flat offline OCR binaries (tesseract/worker/wasm/traineddata)
  const isOcrBinary =
    path.endsWith('tesseract.min.js') ||
    path.endsWith('worker.min.js') ||
    path.includes('tesseract-core') ||
    path.endsWith('.traineddata.gz') ||
    path.endsWith('.wasm');

  if (isOcrBinary) {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        if (cached) return cached;
        return fetch(event.request).then((response) => {
          const cType = (response.headers.get('content-type') || '').toLowerCase();
          if (response && response.status === 200 && !cType.includes('text/html')) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return response;
        });
      })
    );
    return;
  }

  // Network-first with offline cache fallback for HTML & JS modules
  const isCode = path.endsWith('.html') || path.endsWith('.js') || path === '/';
  if (isCode) {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          if (response && response.status === 200) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return response;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }

  // Stale-while-revalidate for icons and manifest
  event.respondWith(
    caches.match(event.request).then((cached) => {
      const fetchPromise = fetch(event.request)
        .then((response) => {
          if (response && response.status === 200) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return response;
        })
        .catch(() => cached);
      return cached || fetchPromise;
    })
  );
});
