const CACHE = "wx-v1";
const ASSETS = ["./index.html", "./app.js", "./manifest.json"];

self.addEventListener("install", (e)=>{
  e.waitUntil(
    caches.open(CACHE).then(cache => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (e)=>{
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))
    )
  );
});

self.addEventListener("fetch", (e)=>{
  const url = new URL(e.request.url);
  // Only cache same-origin app shell; let API calls go to network
  if (url.origin === location.origin){
    e.respondWith(
      caches.match(e.request).then(cached => cached || fetch(e.request))
    );
  }
});
