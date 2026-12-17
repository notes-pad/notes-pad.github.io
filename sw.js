// Keeps the app's own files on the device so it opens with no internet.
// Supabase and Google requests go to other addresses and are never touched here.
//
// One version = one complete set of files. A new version is downloaded whole, in the background,
// and replaces the old set only when every file arrived. Files of two versions are never mixed.
const VERSION = "1.6.0";   // same number as APP_VERSION in app.js; change both for every release
const CACHE = "notes-shell-" + VERSION;
const SHELL = ["./", "style.css", "app.js", "drive.js", "config.js", "vendor/supabase.js",
  "manifest.webmanifest", "notes-logo-192.png", "notes-logo-512.png",
  "fonts/plex-latin-400.woff2", "fonts/plex-latin-600.woff2", "fonts/plex-arabic-400.woff2", "fonts/plex-arabic-600.woff2"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((cache) => Promise.all(SHELL.map(async (path) => {
    const res = await fetch(new Request(path, { cache: "reload" }));   // straight from the server, not a stale browser copy
    if (!res.ok || res.redirected || res.type !== "basic") throw new Error("could not fetch " + path);   // e.g. a hotel wifi login page
    await cache.put(path, res);
  }))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    // only this app's own old sets are removed, never another app's cache at the same address
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith("notes-shell-") && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  // Opening the app (also from "share to Notes", which adds ?text=...) always gets the saved page;
  // nothing is written to the cache here, so shared text never ends up stored in it.
  const wanted = e.request.mode === "navigate" ? "./" : e.request;
  e.respondWith(caches.open(CACHE).then(async (cache) => (await cache.match(wanted, { ignoreSearch: true })) || fetch(e.request)));
});

// A reminder arrives from the cloud (supabase/functions/remind): show it, also when the app is closed.
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data.json(); } catch {}
  e.waitUntil(self.registration.showNotification(d.title || "Reminder", {
    body: d.body || "", tag: d.id || "reminder", renotify: true, data: { id: d.id || "" }, icon: "notes-logo-192.png", dir: "auto" }));
});
// A tap on it opens that note: in the app's open window if there is one, in a new one if not.
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const id = e.notification.data && e.notification.data.id;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((wins) => {
    if (!wins.length) return self.clients.openWindow("./" + (id ? "?note=" + encodeURIComponent(id) : ""));
    if (id) wins[0].postMessage({ openNote: id });
    return wins[0].focus();
  }));
});
