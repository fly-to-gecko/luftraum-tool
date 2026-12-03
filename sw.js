// Service Worker des Luftraum-Tools (Gültigkeitsbereich: nur /luftraum-tool/).
// Strategie „Netz zuerst“: Jede eigene Datei wird beim Server nachgefragt
// (bei unveränderter Datei antwortet er kurz mit 304). So kommt nach einer
// Veröffentlichung sofort die neue Version – kein Browser-Cache hält alte
// Programmteile fest. Ohne Netz wird die zuletzt geladene Fassung genutzt.
// Fremde Adressen (openAIP, Kartenkacheln) werden nicht angefasst.

const CACHE = 'luftraum-tool-app';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.includes('/data/')) return; // Entwicklungs-Snapshots nicht zwischenspeichern

  event.respondWith((async () => {
    try {
      // Navigationsanfragen dürfen nicht mit Optionen kopiert werden → über die URL
      const res = req.mode === 'navigate'
        ? await fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' })
        : await fetch(req, { cache: 'no-cache' });
      if (res.ok && res.type === 'basic') {
        const copy = res.clone();
        event.waitUntil(caches.open(CACHE).then((c) => c.put(req, copy)));
      }
      return res;
    } catch (err) {
      const hit = await caches.match(req, { ignoreSearch: req.mode === 'navigate' });
      if (hit) return hit;
      throw err;
    }
  })());
});
