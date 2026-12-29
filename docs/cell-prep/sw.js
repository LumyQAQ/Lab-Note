"use strict";

const cacheName = "cell-prep-shell-v7";
const assets = [
  "./index.html", "./style.css?v=6", "./app.js?v=6", "./engine.js", "./presets.js?v=4",
  "./xlsx-writer.js", "./qrcodegen.js", "./bridge.js", "./manifest.webmanifest",
  "./icon-192.png", "./icon-512.png",
];
const assetUrls = new Set(assets.map((path) => new URL(path, self.registration.scope).href));

self.addEventListener("install", (event) => {
  const requests = assets.map((path) => new Request(new URL(path, self.registration.scope), { cache: "reload" }));
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll(requests)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys
      .filter((key) => key.startsWith("cell-prep-shell-") && key !== cacheName)
      .map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

async function entryResponse(request, scope) {
  // The browser resolves 5xx responses normally, even on a failed gateway.
  // Keep explicit denials, missing pages and all successful updates authoritative.
  let response;
  try {
    response = await fetch(request);
    if (![502, 503, 504].includes(response.status)) return response;
  } catch { /* Offline. Try the installed shell below. */ }
  const fallback = await caches.open(cacheName)
    .then(cache => cache.match(new URL("./index.html", scope).href))
    .catch(() => null);
  return fallback || response || Response.error();
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  const scope = new URL(self.registration.scope);
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  if (request.mode === "navigate" && [scope.pathname, `${scope.pathname}index.html`].includes(url.pathname)) {
    event.respondWith(entryResponse(request, scope));
    return;
  }
  if (!assetUrls.has(url.href)) return;
  event.respondWith(caches.open(cacheName).then(async (cache) => (await cache.match(request)) || fetch(request)));
});
