/* 草津十日（kz2701）的 service worker：讓存到主畫面的行程沒有網路也打得開。
 *
 * 頁面：每次先上網拿新版（最多等 3 秒），拿到就順手存一份；沒網路、太慢或伺服器出錯，就給存著的那份。
 *   每個網址各存一份（行程、大井町餐廳頁），裝好的時候兩頁先各抓一份，沒點過的那頁離線也打得開。
 *   存在 IndexedDB、不放 Cache Storage：同一個 github.io 網域下的其他網頁（帳本、迷宮……）啟用時，
 *   會刪掉所有不是自己的 Cache Storage；IndexedDB 它們不碰。
 * 字型：Google Fonts 的 CSS 先用存著的、背景更新；字型檔網址固定，存了就一直用。
 *   沒存過又連不上時，3 秒後給空的 CSS，頁面改用手機內建字型，不會卡在白畫面。
 * 內容改版不用動這個檔：頁面每次都先上網拿。新增一頁的話，把檔名加進 PAGES。
 */
const DB = 'kz2701', STORE = 'kv', FONTS = 'kz2701-fonts', WAIT = 3000;
const PAGES = ['', 'oimachi.html'];   // 相對於 scope；'' 是行程本身

// 行程沿用舊版的 key 'page'（已經存到主畫面的手機裡有一份），其他頁是 'page:檔名'
const keyOf = url => {
  const rel = new URL(url).pathname.slice(new URL(self.registration.scope).pathname.length);
  return rel === '' || rel === 'index.html' ? 'page' : 'page:' + rel;
};
const idb = () => new Promise((ok, no) => {
  const r = indexedDB.open(DB, 1);
  r.onupgradeneeded = () => r.result.createObjectStore(STORE);
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
const tx = (mode, fn) => idb().then(db => new Promise((ok, no) => {
  const t = db.transaction(STORE, mode), req = fn(t.objectStore(STORE));
  t.oncomplete = () => { db.close(); ok(req.result); };
  t.onerror = t.onabort = () => { db.close(); no(t.error); };
}));
const save = (key, html) => tx('readwrite', s => s.put({html, at: Date.now()}, key));
const load = key => tx('readonly', s => s.get(key)).then(v => v && v.html);
const sleep = ms => new Promise(ok => setTimeout(ok, ms));
const isPage = r => !!r && r.ok && /text\/html/.test(r.headers.get('content-type') || '');

self.addEventListener('install', e => {
  e.waitUntil(Promise.all(PAGES.map(p => {
    const url = new URL(p, self.registration.scope).href;
    return fetch(url, {cache: 'reload'})
      .then(r => isPage(r) ? r.text().then(html => save(keyOf(url), html)) : null)
      .catch(() => {});
  })).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;

  if (req.mode === 'navigate') {
    const key = keyOf(req.url);
    const net = fetch(req);
    // 交給瀏覽器之前先複製一份存起來（這個回呼比下面的比賽先登記，所以一定先跑）
    e.waitUntil(net.then(r => isPage(r) ? r.clone().text().then(html => save(key, html)) : null).catch(() => {}));
    e.respondWith(page(net, key));
    return;
  }

  const host = new URL(req.url).hostname;
  if (host === 'fonts.gstatic.com') {
    e.respondWith(caches.match(req, {cacheName: FONTS, ignoreVary: true}).then(hit => hit || fetch(req).then(r => {
      if (!r.ok) return r;
      const c = r.clone();
      return caches.open(FONTS).then(k => k.put(req, c)).catch(() => {}).then(() => r);
    })));
    return;
  }
  if (host === 'fonts.googleapis.com') {
    const net = fetch(req).then(r => {
      if (!(r.ok || r.type === 'opaque')) return r;
      const c = r.clone();
      return caches.open(FONTS).then(k => k.put(req, c)).catch(() => {}).then(() => r);
    });
    e.waitUntil(net.catch(() => {}));
    e.respondWith(caches.match(req, {cacheName: FONTS, ignoreVary: true}).then(hit => hit ||
      Promise.race([net, sleep(WAIT).then(() => null)]).catch(() => null)
        .then(r => r || new Response('', {headers: {'Content-Type': 'text/css'}}))));
  }
});

async function page(net, key) {
  const first = await Promise.race([net.catch(() => null), sleep(WAIT).then(() => undefined)]);
  if (first && (first.ok || first.type === 'opaqueredirect')) return first;
  const html = await load(key).catch(() => null);
  if (html) return new Response(html, {headers: {'Content-Type': 'text/html; charset=utf-8'}});
  return first || net;   // 還沒存過：有回應就照給，逾時就繼續等網路
}
