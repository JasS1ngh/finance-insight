// Keeps a copy of the app's own files so it opens without a connection.
// It never sees a statement: those are read inside the page and are not requests.
const CACHE = 'finance-insight-c4fed981f5', FILES = ["./","app.js","categories.js","charts.js","csv.js","dom.js","format.js","icons/apple-touch.png","icons/icon-192.png","icons/icon-512.png","icons/maskable-512.png","importer.js","index.html","install.js","ledger.js","manifest.webmanifest","merchants-own.js","merchants.js","parser.js","recurring.js","rules-view.js","rules.js","sheet.js","storage.js","styles.css","tax.js","theme.js","vendor/fonts/inter.woff2","vendor/papaparse.min.js","vendor/pdf.mjs","vendor/pdf.worker.mjs"];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('finance-insight-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then((c) => c.match(e.request, { ignoreSearch: true })).then((hit) => hit || fetch(e.request)));
});
