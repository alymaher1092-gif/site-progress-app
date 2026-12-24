// Keeps the app and the activity list available with no signal on site.
const VERSION = 'v59';
const SHELL = [
  './', 'index.html', 'styles.css', 'config.js', 'manifest.webmanifest',
  'js/app.js', 'js/store.js', 'js/sync.js', 'js/photos.js', 'js/photolabel.js', 'js/photolist.js', 'js/map.js', 'js/mylocation.js', 'js/satellite.js', 'js/steps.js', 'js/round.js', 'js/irs.js', 'js/confirm.js', 'js/backdate.js', 'js/p6export.js', 'js/trackexport.js', 'js/dashboard.js', 'js/datadate.js', 'js/voice.js', 'js/voicenote.js', 'js/project.js', 'js/cadexport.js', 'js/p6import.js', 'data/yanbu/activities.json', 'data/yanbu/network.json', 'data/yanbu/dashboard.json', 'data/yanbu/layout.json', 'data/yanbu/dxf-names.json', 'data/yanbu/plans/site.svg', 'data/links.json', 'data/irs.json', 'data/yanbu/links.json', 'data/layout.json', 'data/network.json', 'data/dashboard.json', 'data/dxf-names.json',
  'data/plans/site-infra.svg', 'data/plans/gt-13.svg', 'data/plans/gt-12.svg', 'data/plans/gt-11.svg', 'data/plans/hrsg-13.svg', 'data/plans/hrsg-12.svg',
  'data/plans/hrsg-11.svg', 'data/plans/steam.svg', 'data/plans/common.svg', 'data/plans/ct-10.svg', 'data/plans/ct-20.svg', 'data/plans/admin.svg', 'data/plans/hv.svg', 'data/plans/cw.svg',
  'vendor/supabase.js', 'data/activities.json', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/logo-white.png',
  'fonts/poppins-500.woff2', 'fonts/poppins-600.woff2', 'fonts/poppins-700.woff2',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Network first for app files (so updates arrive), cache when offline.
// Requests to the server (Supabase) are never cached here.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(
    fetch(e.request).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html')))
  );
});
