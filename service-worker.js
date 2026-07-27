// Stockline service worker — caches the app shell so the app can open
// (and show whatever was last cached) even without a network connection.
// Item/supplier/order data itself lives entirely in Supabase now — the app
// requires a live connection to load or save that data; this worker only
// caches the shell (HTML/CSS/JS/icons/fonts), not any app data.

const CACHE_NAME = 'stockline-shell-v26';

const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png'
];

// Third-party assets the page needs on first paint. Fetched with no-cors so
// a CDN hiccup during install can't fail the whole service worker install.
const THIRD_PARTY = [
  'https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600;700&family=IBM+Plex+Mono:wght@400;500;600&family=IBM+Plex+Sans:wght@400;500;600&display=swap',
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.js',
  'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js',
  'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js'
];

self.addEventListener('message', (event)=>{
  if(event.data && event.data.type === 'SKIP_WAITING'){
    self.skipWaiting();
  }
});

self.addEventListener('install', (event)=>{
  event.waitUntil((async ()=>{
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(APP_SHELL);
    await Promise.all(THIRD_PARTY.map(async (url)=>{
      try{
        const res = await fetch(url, { mode: 'no-cors' });
        await cache.put(url, res);
      }catch(e){
        // Offline during install, or the CDN is unreachable — the app
        // shell itself still installs fine without these.
      }
    }));
    // Deliberately no self.skipWaiting() here — a freshly installed worker
    // now waits until the page asks it to take over (see the 'message'
    // listener above), which the page does once the user taps the
    // "Refresh" banner. This avoids swapping the app shell out from under
    // someone mid-order.
  })());
});

self.addEventListener('activate', (event)=>{
  event.waitUntil((async ()=>{
    const names = await caches.keys();
    await Promise.all(names.filter(n=> n !== CACHE_NAME).map(n=> caches.delete(n)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event)=>{
  const req = event.request;
  if(req.method !== 'GET') return;

  // Page navigations: try the network first so updates show up right away,
  // fall back to the cached shell when offline.
  if(req.mode === 'navigate'){
    event.respondWith((async ()=>{
      try{
        // cache:'no-store' forces a genuine round-trip to the server —
        // without it, the browser (or GitHub Pages' CDN) can still hand
        // back a stale cached response even though we're asking for the
        // network "first". This is what let old deploys keep showing up.
        const fresh = await fetch(new Request(req, { cache: 'no-store' }));
        const cache = await caches.open(CACHE_NAME);
        cache.put('./index.html', fresh.clone());
        return fresh;
      }catch(e){
        const cache = await caches.open(CACHE_NAME);
        return (await cache.match('./index.html')) || (await cache.match('./'));
      }
    })());
    return;
  }

  // Only cache-first the app's own shell files plus the specific static
  // CDN hosts it's built from (fonts + the xlsx/jszip/supabase-js library
  // FILES themselves, which barely change). Everything else — most
  // importantly, Supabase's own API/data domain — must always go straight
  // to the network, unintercepted. Without this check, a GET request that
  // re-fetches stocks/orders after an add/edit/delete could get served a
  // stale cached snapshot from before that change, making the change
  // silently vanish from the UI (looked like items were "deleted" or
  // never added). This was the actual bug.
  const url = new URL(req.url);
  const isSameOrigin = url.origin === self.location.origin;
  const CACHEABLE_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com', 'cdn.jsdelivr.net'];
  const isCacheableThirdParty = CACHEABLE_HOSTS.includes(url.hostname);
  if(!isSameOrigin && !isCacheableThirdParty){
    return; // don't intercept at all — let the browser make a normal network request
  }

  // Shell files and whitelisted CDN libraries: cache-first, refreshing the
  // cache in the background when a network is available.
  event.respondWith((async ()=>{
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(req);
    const networkFetch = fetch(req).then(res=>{
      cache.put(req, res.clone());
      return res;
    }).catch(()=> null);
    return cached || (await networkFetch) || Response.error();
  })());
});
