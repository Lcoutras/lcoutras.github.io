/* Next Stop's own files, kept on the device so the app opens with no connection.
   Always the network first, so an update shows straight away; the saved copy only when the network can't be reached
   (or takes too long and a saved copy exists). Only this app's files are kept: never the database, Claude or photos. */
const CACHE = 'nextstop-app-1';
const SCOPE = self.registration.scope;
const mine = u => u.origin === self.location.origin && (u.href.startsWith(SCOPE) || /\/travel-icon[^/]*$/.test(u.pathname));
const keyOf = req => { const u = new URL(req.url); if(req.mode === 'navigate'){ u.search = ''; u.hash = ''; if(u.pathname.endsWith('/index.html')) u.pathname = u.pathname.slice(0, -10); } return u.href; };

async function keep(key, res){
  const c = await caches.open(CACHE), path = new URL(key).pathname;
  for(const k of await c.keys()) if(new URL(k.url).pathname === path && k.url !== key) await c.delete(k);   /* only the newest version of each file */
  await c.put(key, res);
}
self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil((async () => {
    try{
      const res = await fetch(SCOPE, { cache: 'no-cache' }); if(!res.ok) return;
      const html = await res.clone().text(); await keep(SCOPE, res);
      const urls = [...html.matchAll(/(?:src|href)="([^"#]+)"/g)].map(m => new URL(m[1], SCOPE)).filter(mine).map(u => u.href);
      urls.push(new URL('vendor/leaflet/leaflet.js', SCOPE).href, new URL('vendor/leaflet/leaflet.css', SCOPE).href);
      await Promise.all([...new Set(urls)].map(u => fetch(u).then(r => r.ok ? keep(u, r) : null).catch(() => {})));
    }catch{}
  })());
});
self.addEventListener('activate', e => e.waitUntil((async () => {
  for(const k of await caches.keys()) if(k.startsWith('nextstop-app') && k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', e => {
  const req = e.request; if(req.method !== 'GET') return;
  const u = new URL(req.url); if(!mine(u)) return;
  e.respondWith((async () => {
    const key = keyOf(req), c = await caches.open(CACHE);
    const saved = () => c.match(key).then(r => r || c.match(key, { ignoreSearch: true }));
    const net = fetch(req).then(res => { if(res.ok && res.type === 'basic') keep(key, res.clone()).catch(() => {}); return res; });
    const have = await saved();
    if(!have) return net;
    /* a weak connection: after 4 seconds use the saved copy (the fresh one is still saved for next time) */
    return Promise.race([net.catch(() => have), new Promise(r => setTimeout(() => r(have), 4000))]);
  })());
});

/* Leave-time alerts: shown even when the app is closed. Tapping one opens the app on that day's On the day. */
self.addEventListener('push', e => {
  let m = {}; try{ m = e.data ? e.data.json() : {}; }catch{ m = { title: 'Next Stop', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(m.title || 'Next Stop', { body: m.body || '', tag: m.tag || 'nextstop', renotify: true,
    icon: new URL('../travel-icon-192.png', SCOPE).href, badge: new URL('../travel-icon-192.png', SCOPE).href, data: { url: m.url || '' } }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = SCOPE + (String((e.notification.data || {}).url || '').startsWith('#/') ? e.notification.data.url : '');
  e.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const app = open.find(c => c.url.startsWith(SCOPE));
    if(app){ await app.focus(); try{ await app.navigate(url); }catch{ app.postMessage({ go: url }); } return; }
    await self.clients.openWindow(url);
  })());
});
