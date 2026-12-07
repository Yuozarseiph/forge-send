import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const killStaleSwScript = `
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.map((k) => caches.delete(k)));
    await self.registration.unregister();
    const clients = await self.clients.matchAll({ type: "window" });
    for (const c of clients) c.navigate(c.url);
  })());
});
`;

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "evict-stale-service-worker",
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const pathname = req.url?.split("?")[0] || "";
          if (
            pathname === "/sw.js" ||
            pathname === "/dev-sw.js" ||
            pathname === "/service-worker.js"
          ) {
            res.setHeader("Content-Type", "application/javascript; charset=utf-8");
            res.setHeader("Cache-Control", "no-store");
            res.setHeader("Service-Worker-Allowed", "/");
            res.end(killStaleSwScript);
            return;
          }
          next();
        });
      },
    },
  ],
  server: {
    host: "0.0.0.0",
    port: 3000,
  },
  preview: {
    host: "0.0.0.0",
    port: 3000,
  },
});
