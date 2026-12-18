/*
 * Service worker لوحة الإدارة — عشان تتثبت كتطبيق وتفتح بسرعة.
 * الأمان أولًا: أي طلب لـ /api (بيانات، فلوس، جلسات) ما بيتخزنش أبدًا وبيروح للشبكة دايمًا.
 * اللي بيتخزن: ملفات الواجهة المبنية (/assets/ — اسمها فيه hash فمش بتتغير) والأيقونات،
 * والصفحة الرئيسية كاحتياطي لو النت فصل (بتعرض الواجهة، والبيانات بتظهر لما النت يرجع).
 */
const CACHE = 'payhub-admin-v1';
const SHELL = '/index.html';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll([SHELL, '/manifest.webmanifest', '/icons/icon-192.png'])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/api' || url.pathname.startsWith('/api/') || url.pathname.startsWith('/download') || url.pathname.startsWith('/app')) return;

  // صفحات اللوحة: الشبكة الأول (عشان أي تحديث يوصل على طول)، والنسخة المحفوظة لو مفيش نت
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) { const copy = res.clone(); void caches.open(CACHE).then((c) => c.put(SHELL, copy)); }
          return res;
        })
        .catch(() => caches.match(SHELL).then((r) => r || Response.error())),
    );
    return;
  }

  // ملفات الواجهة والأيقونات: من المحفوظ الأول
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/')) {
    event.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res.ok) { const copy = res.clone(); void caches.open(CACHE).then((c) => c.put(req, copy)); }
        return res;
      })),
    );
  }
});
