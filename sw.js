// Service Worker: lưu các file của web vào máy để dùng khi không có mạng.
// Có mạng thì luôn lấy bản mới nhất từ server, nên khi sửa web chỉ cần upload đè file (không cần đổi CACHE).
const CACHE = 'tuvung-v2';
const FILES = ['./', './index.html', './kk-worker.js', './vi-worker.js', './manifest.webmanifest', './icon-192.png', './icon-512.png', './apple-touch-icon.png'];
// Thư viện giọng AI Kokoro / Piper (tải từ cdn.jsdelivr.net): lưu lại để dùng offline.
// File mô hình (huggingface.co) do chính thư viện tự lưu trong cache 'transformers-cache' (Kokoro) / 'myel-piper-v1' (Piper).
// Dữ liệu phiên âm của Piper (piper-wasm, ~16 MB) cũng do vi-worker.js tự lưu → ở đây không lưu thêm bản thứ 2.
const LIB = 'tuvung-lib-v1';

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      // Chỉ xóa cache cũ của chính app này (tên bắt đầu bằng "tuvung-"), không xóa cache mô hình AI
      .then(keys => Promise.all(keys.filter(k => k.startsWith('tuvung-') && k !== CACHE && k !== LIB).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Có mạng: lấy bản mới nhất (và cập nhật bộ nhớ). Mất mạng / mạng chậm quá 3 giây: dùng bản đã lưu.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.hostname === 'cdn.jsdelivr.net' && url.pathname.includes('/piper-wasm@')) return;
  if (url.hostname === 'cdn.jsdelivr.net') { // thư viện Kokoro / Piper: có bản đã lưu thì dùng luôn (bản cố định theo số phiên bản)
    e.respondWith(caches.open(LIB).then(c => c.match(e.request).then(hit => hit || fetch(e.request).then(r => {
      if (r.ok) c.put(e.request, r.clone());
      return r;
    }))));
    return;
  }
  if (url.origin !== location.origin) return; // GitHub API / file Excel: luôn lấy từ mạng, không lưu
  const fromCache = () => caches.match(e.request, { ignoreSearch: true })
    .then(r => r || caches.match('./index.html'));
  const fromNet = fetch(e.request, { cache: 'no-cache' }).then(r => {
    if (r.ok) {
      const copy = r.clone();
      caches.open(CACHE).then(c => c.put(e.request, copy));
    }
    return r;
  });
  const timeout = new Promise((_, reject) => setTimeout(reject, 3000));
  e.respondWith(
    Promise.race([fromNet, timeout]).catch(() => fromCache().then(r => r || fromNet))
  );
});
