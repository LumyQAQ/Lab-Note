"use strict";

const cacheName = "cell-prep-shell-v12";
const assets = [
  "./index.html", "./style.css?v=6", "./app.js?v=10", "./engine.js", "./presets.js?v=4",
  "./xlsx-writer.js", "./qrcodegen.js", "./manifest.webmanifest",
  "./icon-192.png", "./icon-512.png",
];
const assetUrls = new Set(assets.map((path) => new URL(path, self.registration.scope).href));
const entryUrl = new URL("./index.html", self.registration.scope).href;
const required = assets.filter(file => /\.(css|js)(\?|$)/.test(file));
// Generated from the static files in this release. A missing script may have
// the same URL and MIME type as a different deployment.
const fingerprints = {
  "style.css": "W29Fzl6SAtY+HnRwaKJerMXpTX06c7+NJ+N32YEa3Dk=",
  "app.js": "K1PqU8S5rUBGg8YpDiOVDuTH2jTienB0deVL4n2HpKk=",
  "engine.js": "U3z+WMBmBB0DPGskZLJiSqMtQxjFDNtTRojatDiUsEg=",
  "presets.js": "OCrlJa1jCd6x9SvCHPy1l+/E925VHWl3yRNibmlMHKU=",
  "xlsx-writer.js": "ZgMOU2ndIgPf4feNOzgv1MIaVeB1cMwOhhe01vePJXo=",
  "qrcodegen.js": "JRG8F/QKPEHUoFeJlduVaziZczTT0gETpdTcXEnGlIA=",
  "manifest.webmanifest": "ep5mVUu49AA67DeLQ8JZPworXKuwvwzRcd/41CVY7dU=",
  "icon-192.png": "wubkD1yXevsaJQWHyrRkVrjwt+tE5ZKacRzHaAF+GXs=",
  "icon-512.png": "4Px0n4DwH9biu9DJQLEsB01wXHiiegfGNFURCZyweDU="
};

async function belongsToRelease(url, response) {
  if (!response || response.status !== 200 || response.redirected) return false;
  if (url.href === entryUrl) return matchesRelease(response);
  const name = url.pathname.split("/").pop();
  const type = mime(response);
  if (name.endsWith(".css") && type !== "text/css") return false;
  if (name.endsWith(".js") && !/^(text|application)\/(x-)?(java|ecma)script$/.test(type)) return false;
  if (name.endsWith(".png") && type !== "image/png") return false;
  const digest = await crypto.subtle.digest("SHA-256", await response.clone().arrayBuffer());
  return fingerprints[name] === btoa(String.fromCharCode(...new Uint8Array(digest)));
}

// The static host can distribute the HTML and worker at different times.
async function matchesRelease(response) {
  if (!response || response.status !== 200 || response.redirected) return false;
  if (mime(response) !== "text/html") return false;
  const html = await response.clone().text();
  return html.includes(`<meta name="cell-prep-shell" content="${cacheName}">`) &&
    required.every(file => html.includes(`"${file}"`));
}

function mime(response) {
  return (response.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
}

// Cache.addAll accepts empty scripts and even error pages served with HTTP 200.
// Read these small static resources once during installation, never on navigation.
async function completeRelease(cache) {
  for (const path of assets) {
    const url = new URL(path, self.registration.scope);
    const response = await cache.match(url.href);
    if (!await belongsToRelease(url, response)) return false;
  }
  return true;
}

self.addEventListener("install", (event) => {
  const requests = assets.map((path) => new Request(new URL(path, self.registration.scope), { cache: "reload" }));
  event.waitUntil((async () => {
    const installed = await caches.has(cacheName);
    const cache = await caches.open(cacheName);
    // Never overwrite a complete, already-active version during a worker-only
    // retry. A new set of assets needs a new cache name.
    if (installed && await completeRelease(cache)) {
      await self.skipWaiting();
      return;
    }
    try {
      await cache.addAll(requests);
      if (!await completeRelease(cache)) throw new Error("Incomplete Cell-Prep release");
    } catch (error) {
      if (!installed) await caches.delete(cacheName);
      throw error;
    }
    await self.skipWaiting();
  })());
});

// Only inspect installed request keys on demand. Don't fetch, repair, create a
// cache, or send draft content in response to a status query.
self.addEventListener("message", event => {
  const port = event.ports[0];
  if (event.data !== "cell-prep:offline-state" || !port) return;
  event.waitUntil((async () => {
    try {
      if (!await caches.has(cacheName)) return port.postMessage("incomplete");
      const keys = await (await caches.open(cacheName)).keys();
      const present = new Set(keys.map(r => r.url));
      port.postMessage([...assetUrls].every(url => present.has(url)) ? "ready" : "incomplete");
    } catch { port.postMessage("unknown"); }
    finally { port.close(); }
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    // A refreshing client may still be fetching scripts through the old
    // worker. Take control before retiring its cache, never the other way round.
    await self.clients.claim();
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((key) => key.startsWith("cell-prep-shell-") && key !== cacheName)
      .map((key) => caches.delete(key)));
  })());
});

async function entryResponse(request) {
  // The browser resolves 5xx responses normally, even on a failed gateway.
  // Never mask denials, redirects or a missing page. A future shell will be
  // used once its worker has installed all of the matching resources.
  let response;
  try {
    response = await fetch(request);
    if (response.status === 200 && !response.redirected) {
      if (await matchesRelease(response)) return response;
    } else if (![502, 503, 504].includes(response.status)) return response;
  } catch { /* Offline. Try the installed shell below. */ }
  const fallback = await caches.open(cacheName)
    .then(cache => cache.match(entryUrl))
    .catch(() => null);
  return fallback || response || Response.error();
}

async function installedAsset(request, url) {
  // A cache hit is unchanged. On a miss, only accept the original release
  // bytes. A quota failure must not interrupt this already verified response.
  const cache = await caches.open(cacheName).catch(() => null);
  const hit = cache && await cache.match(request).catch(() => null);
  if (hit) return hit;
  const response = await fetch(url.href, { cache: "reload", redirect: "error", credentials: "omit" });
  if (!await belongsToRelease(url, response)) return Response.error();
  if (cache) await cache.put(url.href, response.clone()).catch(() => {});
  return response;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  const scope = new URL(self.registration.scope);
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  if (request.mode === "navigate" && [scope.pathname, `${scope.pathname}index.html`].includes(url.pathname)) {
    event.respondWith(entryResponse(request));
    return;
  }
  if (!assetUrls.has(url.href)) return;
  event.respondWith(installedAsset(request, url));
});
