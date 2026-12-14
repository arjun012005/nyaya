// Nyaya's service worker. It lets the browser install Nyaya as an app and
// shows a short page when the office server cannot be reached.
//
// It never stores case data. Only the offline page (icon drawn inline) is cached;
// every other request (all of /api, files, downloads) goes to the server as
// if there were no worker, so nothing from a case is left on the computer.
const CACHE = "nyaya-shell-v2";
const SHELL = ["/offline.html"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.mode !== "navigate") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  event.respondWith(fetch(req).catch(() => caches.match("/offline.html")));
});
