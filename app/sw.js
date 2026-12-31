/* Cue Trax offline support for the installed web app (iPad, iPhone, Android, or "Install" in Chrome).
   The app is kept on the device, so it opens and plays with no internet, and never waits on a slow church Wi-Fi:
   files come from the device first and are refreshed in the background, so an update shows on the next launch.
   Not used by the desktop app (Electron), which loads its files from disk. */
const CACHE = 'cue-tracks-v2';
const FONTS = 'cue-tracks-fonts';
const CORE = [
  './', 'team.js', 'practice.js', 'mp3-worker.js', 'voice.js', 'library.js', 'detect.js', 'lyrics.js', 'favicon.svg', 'manifest.webmanifest',
  'vendor/signalsmith-stretch.js', 'vendor/mp3-encoder.js', 'vendor/mp3-encoder.wasm', 'pads/warm-pad-c.mp3',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== FONTS).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Audio elements (the pad) ask for byte ranges; Safari needs a proper partial answer or it won't play.
async function ranged(req, res) {
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.get('range') || '');
  if (!m || !res || res.status !== 200) return res;
  const buf = await res.arrayBuffer(), size = buf.byteLength;
  const start = m[1] ? +m[1] : Math.max(0, size - +m[2]);
  const end = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
  return new Response(buf.slice(start, end + 1), {
    status: 206,
    headers: {
      'Content-Type': res.headers.get('Content-Type') || 'audio/mpeg',
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
    },
  });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Fonts: kept once fetched.
  if (/^fonts\.(googleapis|gstatic)\.com$/.test(url.hostname)) {
    e.respondWith(caches.open(FONTS).then(async (c) => {
      const hit = await c.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok || res.type === 'opaque') c.put(req, res.clone());
      return res;
    }));
    return;
  }
  if (url.origin !== location.origin) return; // team server, SharePoint and the like go straight to the network

  // The shared library link (library.json) can change at any time: network first, the kept copy when offline.
  if (/\.json$/i.test(url.pathname)) {
    e.respondWith(fetch(req).then((res) => {
      if (res.ok) caches.open(CACHE).then((c) => c.put(req, res.clone()));
      return res;
    }).catch(() => caches.match(req)));
    return;
  }

  // Everything else: from the device at once. The app's own pages and scripts are refreshed in the background, so an
  // update shows on the next launch; big files that don't change (pad, speech model) are fetched only once.
  const big = /\/(vendor|models|pads)\//.test(url.pathname);
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const key = req.mode === 'navigate' ? self.registration.scope : req.url; // stored without the Range header
    const hit = await c.match(key);
    const update = () => fetch(key).then((res) => {
      if (res.status === 200) c.put(key, res.clone());
      return res;
    }).catch(() => null);
    if (hit) {
      if (!big) e.waitUntil(update());
      return req.headers.has('range') ? ranged(req, hit) : hit;
    }
    const res = await update();
    if (!res) return new Response('Offline', { status: 503 });
    return req.headers.has('range') ? ranged(req, res.clone()) : res;
  })());
});
