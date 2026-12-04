// 단어 상자 서비스 워커: 앱 화면은 인터넷이 잠깐 끊겨도 열리고, 한 번 들은 발음은 저장해 둬요.
const VERSION = 'wordbox-6.1.1';
const SHELL = ['/', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png'];
const TTS_CACHE = 'wordbox-tts';

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== TTS_CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // 발음 음성: 저장된 게 있으면 바로, 없으면 받아서 저장
  if (url.origin === location.origin && url.pathname === '/api/tts') {
    e.respondWith(caches.open(TTS_CACHE).then(async c => {
      const hit = await c.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) c.put(req, res.clone());
      return res;
    }));
    return;
  }
  // 나머지 API와 연결 코드는 항상 서버에서
  if (url.origin === location.origin && (url.pathname.startsWith('/api/') || url.pathname === '/bridge.gs')) return;

  // 화면(HTML): 서버 먼저, 안 되면 저장본
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).then(res => {
      const copy = res.clone();
      caches.open(VERSION).then(c => c.put('/', copy));
      return res;
    }).catch(() => caches.match('/')));
    return;
  }
  // 아이콘·글꼴 등: 저장본 먼저, 뒤에서 새로 받기
  if (url.origin === location.origin || /fonts\.(googleapis|gstatic)\.com$/.test(url.hostname)) {
    e.respondWith(caches.open(VERSION).then(async c => {
      const hit = await c.match(req);
      const net = fetch(req).then(res => { if (res.ok) c.put(req, res.clone()); return res; }).catch(() => hit);
      return hit || net;
    }));
  }
});
