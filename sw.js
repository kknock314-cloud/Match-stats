const CACHE_NAME = 'pitchstats-v21';

// Install hote hi naya Service Worker turant active hoga
self.addEventListener('install', (event) => {
  self.skipWaiting();
});

// Purane saare caches delete karke turant control le lega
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

// Network-First: Hamesha fresh code load karega, Firebase ko bilkul touch nahi karega
self.addEventListener('fetch', (event) => {
  // Sirf apni site ki GET files handle karein; Firebase/Google requests skip karein
  if (
    event.request.method !== 'GET' ||
    !event.request.url.startsWith(self.location.origin)
  ) {
    return;
  }

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response && response.status === 200) {
          const responseClone = response.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, responseClone);
          });
        }
        return response;
      })
      .catch(() => caches.match(event.request))
  );
});
