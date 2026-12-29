// Keeps a copy of the page, so that it opens even when the computer it came
// from is off. The page then finds the computers that are on by itself.
const cacheName = "app";
// Scripts are requested with an Origin header, unlike when they were saved.
const anyOrigin = { ignoreVary: true };

self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(saveApp());
});
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

async function saveApp() {
  const page = await fetch("/", { cache: "no-store" });
  if (!page.ok) return;
  const html = await page.clone().text();
  // addAll refuses a list with duplicates.
  const files = [...new Set([...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((m) => m[1]))];
  const cache = await caches.open(cacheName);
  // The name of a file in assets changes with its content.
  const known = await Promise.all(files.map((f) => f.startsWith("/assets/") && cache.match(f, anyOrigin)));
  await cache.addAll(files.filter((_, i) => !known[i]));
  await cache.put("/", page);
  // Drop files of earlier versions.
  for (const req of await cache.keys()) {
    const path = new URL(req.url).pathname;
    if (path !== "/" && !files.includes(path)) await cache.delete(req);
  }
}

// A computer that is off doesn't refuse a connection, it just never answers.
async function openPage(e) {
  try {
    const page = await fetch(e.request, { signal: AbortSignal.timeout(2500) });
    if (page.ok) e.waitUntil(saveApp().catch(() => {}));
    return page;
  } catch {
    return (await caches.match("/", anyOrigin)) ?? Response.error();
  }
}

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || /^\/(api|files)\//.test(url.pathname)) return;
  if (e.request.mode === "navigate") e.respondWith(openPage(e));
  else e.respondWith(caches.match(e.request, anyOrigin).then((hit) => hit ?? fetch(e.request)));
});
