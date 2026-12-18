const CACHE_NAME = 'pitchstats-v100-offline-cricket-ocr';
const CORE_PRECACHE_ASSETS = [
  './',
  './index.html',
  './ai-dashboard.js',
  './ai-engine.js',
  './pitch-intelligence.js',
  './pitch-report-ui.js',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './ocr/image-preprocessor.js',
  './ocr/cricket-validator.js',
  './ocr/table-layout-engine.js',
  './ocr/cricket-ocr-engine.js',
  './tests/ocr-test-suite.html'
];

// Heavy local offline OCR assets cached individually so install never fails before bundling
const OFFLINE_OCR_ASSETS = [
  './vendor/tesseract/tesseract.min.js',
  './vendor/tesseract/worker.min.js',
  './vendor/tesseract/tesseract-core.wasm.js',
  './vendor/tesseract/tesseract-core-simd.wasm.js',
  './vendor/tesseract/tesseract-core-lstm.wasm.js',
  './vendor/tesseract/tesseract-core-simd-lstm.wasm.js',
  './vendor/tesseract/eng.traineddata.gz'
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

  // Cache-first for immutable offline OCR WASM, worker, and language model binaries
  if (path.includes('/vendor/tesseract/')) {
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

  // Network-first with offline cache fallback for HTML & ES modules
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

  // Stale-while-revalidate for icons, manifests, and static assets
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
