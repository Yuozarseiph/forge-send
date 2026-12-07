// Self-unregistering Service Worker to evict any stale PWA worker previously registered on this origin/port.
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      try {
        const cacheNames = await caches.keys();
        await Promise.all(cacheNames.map((name) => caches.delete(name)));
        await self.registration.unregister();
        const windowClients = await self.clients.matchAll({ type: "window" });
        for (const client of windowClients) {
          client.navigate(client.url);
        }
      } catch {
        // Ignore cleanup errors
      }
    })(),
  );
});
