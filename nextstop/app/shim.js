/* Next Stop with accounts. Everyone signs in (email, Google or Apple); every trip book belongs to the
   people in it. This gives the app the same storage, people, photo and Claude features it already uses,
   backed by Supabase, with each request carrying the signed-in person's own token. */
(() => {
  const CFG = window.NEXTSTOP_CONFIG || {};
  const BASE = (CFG.supabaseUrl || '').replace(/\/+$/, '');
  const API = BASE + '/rest/v1/rpc/', AUTH = BASE + '/auth/v1/', FN = BASE + '/functions/v1/ns-claude';
  const LS = {
    get(k, d){ try{ const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); }catch{ return d; } },
    set(k, v){ try{ localStorage.setItem(k, JSON.stringify(v)); }catch{} },
    del(k){ try{ localStorage.removeItem(k); }catch{} }
  };
  /* a small IndexedDB key-value store (photos, and the copy of your book kept for when you're offline) */
  function makeStore(name, st){ let dbp = null;
    const open = () => dbp || (dbp = new Promise(res => { try{ const r = indexedDB.open(name, 1); r.onupgradeneeded = () => r.result.createObjectStore(st); r.onsuccess = () => { r.result.onversionchange = () => r.result.close(); res(r.result); }; r.onerror = () => res(null); r.onblocked = () => res(null); }catch{ res(null); } }));
    return {
      async get(id){ const d = await open(); if(!d) return null; return new Promise(res => { try{ const q = d.transaction(st).objectStore(st).get(id); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); }catch{ res(null); } }); },
      async set(id, v){ const d = await open(); if(!d) return; try{ d.transaction(st, 'readwrite').objectStore(st).put(v, id); }catch{} },
      async wipe(){ try{ const d = await open(); if(d){ await new Promise(res => { try{ const tx = d.transaction(st, 'readwrite'); tx.objectStore(st).clear(); tx.oncomplete = tx.onerror = tx.onabort = () => res(); }catch{ res(); } }); } }catch{} }
    }; }
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const realFetch = window.fetch.bind(window);

  /* Refresh adds ?fresh=… to fetch a new copy; an invite link adds ?join=…; tidy them away once read */
  const url = new URL(location.href);
  if(url.searchParams.get('join')) LS.set('ns:join', String(url.searchParams.get('join')).replace(/[^A-Za-z0-9]/g, '').slice(0, 40));
  /* "Copy to my trips" on a shared trip opens …/app/?copy=<link code>: keep it until they're signed in */
  if(url.searchParams.get('copy')) LS.set('ns:copy', { c: String(url.searchParams.get('copy')).replace(/[^a-z0-9]/g, '').slice(0, 40), at: Date.now() });
  const wantSignup = url.searchParams.get('signup') === '1';   /* the marketing page's "Create a free account" button */
  if(url.searchParams.has('fresh') || url.searchParams.has('join') || url.searchParams.has('signup') || url.searchParams.has('copy')){ url.searchParams.delete('copy'); url.searchParams.delete('fresh'); url.searchParams.delete('join'); url.searchParams.delete('signup'); history.replaceState(null, '', url.pathname + url.search + url.hash); }
  /* The Share button: Android's share sheet (the manifest's share_target) and the iPhone Shortcut open …/app/?url=…&text=…&title=….
     Keep what was shared for the Ideas page, even if they have to sign in first, and tidy it out of the address bar. */
  { const SK = ['title', 'text', 'url'], sh = SK.map(k => String(url.searchParams.get(k) || '').trim()).filter(Boolean);
    if(sh.length){ LS.set('ns:shared', { text: [...new Set(sh)].join('\n').slice(0, 6000), at: Date.now() }); SK.forEach(k => url.searchParams.delete(k)); history.replaceState(null, '', url.pathname + url.search + url.hash); } }

  /* the app's own files are kept on the device, so it opens with no connection (sw.js) */
  if('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) addEventListener('load', () => { navigator.serviceWorker.register('sw.js').catch(() => {}); });

  /* ---------- the session ---------- */
  let session = LS.get('ns:session', null);
  let oauthError = '';
  (function takeOAuthReturn(){
    const h = location.hash.replace(/^#/, ''); if(!/access_token=|error_description=/.test(h)) return;
    const q = new URLSearchParams(h);
    if(q.get('access_token')){
      session = { access_token: q.get('access_token'), refresh_token: q.get('refresh_token') || '', expires_at: Date.now() + (Number(q.get('expires_in')) || 3600) * 1000, user: null };
      LS.set('ns:session', session);
    } else oauthError = (q.get('error_description') || 'Sign-in didn’t finish.').replace(/\+/g, ' ');
    history.replaceState(null, '', location.pathname + location.search);   /* never leave tokens in the address bar */
  })();
  const tokenUser = () => { let id = ''; try{ id = JSON.parse(atob(session.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).sub || ''; }catch{} return id || (session && session.user && session.user.id) || ''; };
  const saveSession = s => { session = s; if(s) LS.set('ns:session', s); else LS.del('ns:session'); };
  const gotrue = async (path, body, method = 'POST', token) => {
    const headers = { 'Content-Type': 'application/json', apikey: CFG.supabaseKey };
    if(token) headers.Authorization = 'Bearer ' + token;
    let res; try{ res = await realFetch(AUTH + path, { method, headers, body: method === 'GET' ? undefined : JSON.stringify(body || {}) }); }
    catch{ throw { code: 'unavailable', message: 'No connection. Check your internet and try again.' }; }
    let out = {}; try{ out = await res.json(); }catch{}
    if(!res.ok) throw { code: 'auth', status: res.status, message: out.error_description || out.msg || out.message || ('Error ' + res.status) };
    return out;
  };
  const toSession = o => ({ access_token: o.access_token, refresh_token: o.refresh_token || '', expires_at: Date.now() + (Number(o.expires_in) || 3600) * 1000, user: o.user || null });
  let refreshing = null;
  async function freshToken(force){
    if(!session) return '';
    if(!force && session.expires_at - Date.now() > 60000) return session.access_token;
    if(!session.refresh_token) return force ? '' : session.access_token;
    refreshing = refreshing || gotrue('token?grant_type=refresh_token', { refresh_token: session.refresh_token })
      .then(o => { saveSession({ ...toSession(o), user: o.user || session.user }); return session.access_token; })
      .catch(e => { if(e.status === 400 || e.status === 401 || e.status === 403){ saveSession(null); return ''; } return null; })   /* null: no connection, so try again later */
      .finally(() => { refreshing = null; });
    return refreshing;
  }

  /* ---------- talking to the database (every call carries your own token) ---------- */
  let signedOutHandler = () => {};
  async function rpc(fn, args, retried){
    const token = await freshToken(false);
    if(token === null) throw { code: 'unavailable', message: 'No connection' };
    if(!token){ signedOutHandler(); throw { code: 'not_granted', message: 'Please sign in again.' }; }
    let res;
    try{ res = await realFetch(API + fn, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: CFG.supabaseKey, Authorization: 'Bearer ' + token }, body: JSON.stringify(args || {}) }); }
    catch{ throw { code: 'unavailable', message: 'No connection' }; }
    if(!res.ok){
      let body = {}; try{ body = await res.json(); }catch{}
      if((res.status === 401 || /not_signed_in|JWT/i.test(body.message || '')) && !retried){ const t = await freshToken(true); if(t) return rpc(fn, args, true); if(t === null) throw { code: 'unavailable', message: 'No connection' }; saveSession(null); signedOutHandler(); throw { code: 'not_granted', message: 'Please sign in again.' }; }
      throw { code: res.status >= 500 ? 'unavailable' : 'invalid_argument', message: body.message || ('HTTP ' + res.status) };
    }
    const t = await res.text(); return t ? JSON.parse(t) : null;
  }

  /* ---------- who I am, and which book is open ---------- */
  let me = { id: '', name: '', email: '' }, books = [], activeBook = '', importsLeft = null, weeklyLimit = 10, unlimited = false;
  const roleOf = id => ((books.find(b => b.id === id) || {}).role) || '';
  const phys = p => p === 'app/home' ? 'users/' + me.id + '/home' : p.startsWith('data/users/' + me.id + '/') ? 'users/' + me.id + '/' + p.slice(('data/users/' + me.id + '/').length) : p;
  const logical = p => p === 'users/' + me.id + '/home' ? 'app/home' : p;
  function applyMe(j){ if(!j) return; me.id = j.id; me.name = j.name || ''; books = j.books || []; activeBook = j.home || activeBook; importsLeft = j.imports_left; weeklyLimit = j.weekly_limit || 10; unlimited = !!j.unlimited; }

  /* ---------- local mirror of the database, kept fresh by polling for changes ---------- */
  const mirror = new Map(), loadedParents = new Set(), subs = new Set();
  let since = null, polling = null, lastPoll = 0;
  const parentOf = p => p.replace(/\/[^/]+$/, '');
  const snapDoc = (path, fromCache) => { const v = mirror.get(path);
    return { id: path.split('/').pop(), exists: v !== undefined, data: () => v, metadata: { fromCache: !!fromCache, hasPendingWrites: false } }; };
  function snapCol(col, order, lim, filters, fromCache){
    let docs = [];
    for(const [p, v] of mirror) if(parentOf(p) === col) docs.push(snapDoc(p, fromCache));
    for(const [f, op, val] of (filters || [])) docs = docs.filter(d => { const x = (d.data() || {})[f];
      return op === '==' ? x === val : op === '!=' ? x !== val : op === '<' ? x < val : op === '<=' ? x <= val : op === '>' ? x > val : op === '>=' ? x >= val
        : op === 'in' ? (val || []).includes(x) : op === 'array-contains' ? Array.isArray(x) && x.includes(val) : true; });
    if(order){ const [f, dir] = order; docs.sort((a, b) => { const x = (a.data() || {})[f], y = (b.data() || {})[f];
      const c = x == null ? 1 : y == null ? -1 : x < y ? -1 : x > y ? 1 : 0; return dir === 'desc' ? -c : c; }); }
    else docs.sort((a, b) => a.id < b.id ? -1 : 1);
    if(lim) docs = docs.slice(0, lim);
    return { docs, size: docs.length, metadata: { fromCache: !!fromCache }, docChanges: () => [] };
  }
  function notify(paths){
    saveSoon();
    const parents = new Set([...paths].map(parentOf));
    for(const s of subs){
      if(s.kind === 'doc' && paths.has(s.path)) s.fn(snapDoc(s.path));
      if(s.kind === 'col' && parents.has(s.path)) s.fn(snapCol(s.path, s.order, s.lim, s.filters));
    }
  }
  /* ---------- offline ----------
     A copy of the open book is kept on this device (IndexedDB), so with no connection the app opens and shows your
     ideas and trips as they were last seen. Changes made offline wait in an outbox, in order, and are sent as soon as
     the connection is back; until then they show straight away on this device. */
  const dataStore = makeStore('nextstop-data', 'd');
  let cachedP = null, saveTimer = null, offline = false, outbox = [], dropped = 0;
  const cached = () => cachedP || (cachedP = (me.id ? dataStore.get(me.id) : Promise.resolve(null)).then(v => v && v.book === activeBook ? { ...v, map: new Map(v.docs || []) } : null).catch(() => null));
  const saveNow = () => { clearTimeout(saveTimer); saveTimer = null; if(me.id && activeBook && loadedParents.size) dataStore.set(me.id, { book: activeBook, at: Date.now(), since, docs: [...mirror], parents: [...loadedParents] }); };
  function saveSoon(){ if(!me.id || !activeBook) return; clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 1500); }
  addEventListener('pagehide', () => { if(saveTimer) saveNow(); });
  document.addEventListener('visibilitychange', () => { if(document.hidden && saveTimer) saveNow(); });
  /* changes still waiting to be sent, laid over the saved copy (doing one twice changes nothing) */
  function replayOutbox(inCol){ for(const { fn, args } of outbox){ const p = logical(args.p); if(!inCol(p)) continue;
    if(fn === 'ns_set') mirror.set(p, clone(args.d)); else if(fn === 'ns_update' && mirror.has(p)) mirror.set(p, merge(mirror.get(p), clone(args.d))); else if(fn === 'ns_delete') mirror.delete(p); } }
  const obKey = () => 'ns:outbox:' + me.id;
  async function fromCache(col){ const c = await cached(); if(!c || !(c.parents || []).includes(col)) return false;
    for(const [p, d] of c.map) if(parentOf(p) === col && !mirror.has(p)) mirror.set(p, d);
    replayOutbox(p => parentOf(p) === col);
    if(!since && c.since) since = c.since; return true; }
  async function getDoc(path){
    try{ return await rpc('ns_get', { p: phys(path) }); }
    catch(e){ if(!e || e.code !== 'unavailable') throw e; const c = await cached(); if(!c || !c.map.has(path)) throw e; goOffline(); mirror.set(path, c.map.get(path)); replayOutbox(p => p === path); return mirror.get(path); } }
  /* a write: straight to the server, or into the outbox when there's no connection (or earlier changes are still waiting) */
  async function send(fn, args){
    if(!outbox.length){ try{ return await rpc(fn, args); }catch(e){ if(!e || e.code !== 'unavailable') throw e; } }
    outbox.push({ fn, args }); LS.set(obKey(), outbox); goOffline(); drawNet();
  }
  let flushing = null;
  const flush = () => flushing || (flushing = (async () => {
    while(outbox.length){ const x = outbox[0];
      try{ await rpc(x.fn, x.args); }catch(e){ if(!e || e.code === 'unavailable' || e.code === 'not_granted') return false; dropped++; }   /* refused for good (no longer allowed, or gone): skip it */
      outbox.shift(); LS.set(obKey(), outbox); drawNet(); }
    return true; })().finally(() => { flushing = null; }));
  function goOffline(){ if(offline) return; offline = true; drawNet(); window.dispatchEvent(new Event('ns-offline')); }
  async function backOnline(){
    if(!(await flush())) return false;
    if(offline){ try{ await rpc('ns_now', {}); }catch{ return false; }
      offline = false; drawNet(); toast(dropped ? 'Back online. ' + dropped + ' change' + (dropped === 1 ? '' : 's') + ' made offline couldn’t be saved.' : 'Back online. Everything’s saved.'); dropped = 0;
      window.dispatchEvent(new Event('ns-online')); }
    return true; }
  let netEl = null;
  function drawNet(){
    const n = outbox.length, show = offline || n;
    if(!show){ if(netEl){ netEl.remove(); netEl = null; } return; }
    if(!netEl){ netEl = document.createElement('div'); netEl.className = 'svnet'; netEl.setAttribute('role', 'status'); document.body.append(netEl); }
    netEl.innerHTML = '<b>' + (offline ? 'Offline' : 'Saving…') + '</b> · ' + (n ? n + ' change' + (n === 1 ? '' : 's') + ' to sync when you’re back online' : 'showing what’s saved on this device');
  }
  window.addEventListener('online', () => { backOnline(); });
  window.addEventListener('offline', () => { goOffline(); });
  async function loadCollection(col){
    if(loadedParents.has(col)) return;
    let rows;
    try{ rows = await rpc('ns_list', { par: phys(col) }) || []; }
    catch(e){ if(e && e.code === 'unavailable' && await fromCache(col)){ loadedParents.add(col); goOffline(); return; } throw e; }
    for(const r of rows) mirror.set(logical(r.path), r.data);
    loadedParents.add(col); saveSoon();
  }
  async function poll(){
    if(!session || (document.hidden && Date.now() - lastPoll < 60000)) return;
    lastPoll = Date.now();
    if((offline || outbox.length) && !(await backOnline())) return;   /* send what's waiting before taking anyone else's changes */
    try{
      const rows = await rpc('ns_changes', { since: since || '1970-01-01T00:00:00Z' }) || [];
      if(!rows.length) return;
      const changed = new Set();
      for(const r of rows){
        if(r.updated_at > (since || '')) since = r.updated_at;
        const path = logical(r.path), par = parentOf(path);
        const known = loadedParents.has(par) || [...subs].some(s => s.path === path);
        if(!known) continue;
        if(r.deleted) mirror.delete(path); else mirror.set(path, r.data);
        changed.add(path);
      }
      if(changed.size) notify(changed);
    }catch(e){ if(e && e.code === 'unavailable') goOffline(); }
  }
  function startPolling(){ if(polling) return; polling = setInterval(poll, 4000);
    if(!since) rpc('ns_now', {}).then(t => { if(!since && t) since = t; }).catch(() => {});
    document.addEventListener('visibilitychange', () => { if(!document.hidden) poll(); }); }

  const merge = (a, b) => { const out = { ...(a || {}) };
    for(const [k, v] of Object.entries(b || {})){
      if(v && typeof v === 'object' && v.__delete__ === true){ delete out[k]; continue; }
      out[k] = v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k]) ? merge(out[k], v) : v; }
    return out; };
  const clone = v => JSON.parse(JSON.stringify(v));

  function docRef(path){
    return {
      path, id: path.split('/').pop(),
      async get(){ if(!mirror.has(path) && !loadedParents.has(parentOf(path))){ const d = await getDoc(path); if(d != null) mirror.set(path, d); } return snapDoc(path); },
      async set(data){ const d = clone(data); mirror.set(path, d); notify(new Set([path])); await send('ns_set', { p: phys(path), d }); },
      async update(data){ if(!mirror.has(path)){ const d = await getDoc(path); if(d == null) throw { code: 'invalid_argument', message: 'Document does not exist' }; mirror.set(path, d); }
        mirror.set(path, merge(mirror.get(path), clone(data))); notify(new Set([path])); await send('ns_update', { p: phys(path), d: clone(data) }); },
      async delete(){ mirror.delete(path); notify(new Set([path])); await send('ns_delete', { p: phys(path) }); },
      async acquire(){ return { acquired: true, expiresAt: Date.now() + 10000 }; },
      onSnapshot(fn, err){ const s = { kind: 'doc', path, fn, err }; subs.add(s); startPolling();
        (async () => { try{ if(!mirror.has(path)){ const d = await getDoc(path); if(d != null) mirror.set(path, d); } fn(snapDoc(path)); }
          catch(e){ if(err) err(e); } })();
        return () => subs.delete(s); },
      collection(sub){ return colRef(path + '/' + sub); }
    };
  }
  function colRef(col, order, lim, filters){
    const q = {
      path: col,
      doc(id){ return docRef(col + '/' + (id || ('x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)))); },
      async add(data){ const r = q.doc(); await r.set(data); return r; },
      orderBy(f, dir){ return colRef(col, [f, dir || 'asc'], lim, filters); },
      limit(n){ return colRef(col, order, n, filters); },
      where(f, op, v){ return colRef(col, order, lim, [...(filters || []), [f, op, v]]); },
      async get(){ await loadCollection(col); return snapCol(col, order, lim, filters); },
      onSnapshot(fn, err){ const s = { kind: 'col', path: col, order, lim, filters, fn, err }; subs.add(s); startPolling();
        (async () => { try{ await loadCollection(col); fn(snapCol(col, order, lim, filters)); } catch(e){ if(err) err(e); } })();
        return () => subs.delete(s); }
    };
    return q;
  }
  const db = Object.freeze({ doc: docRef, collection: p => colRef(p) });

  /* ---------- people ---------- */
  const names = {};
  const user = Object.freeze({
    id: async () => me.id,
    me: async () => ({ id: me.id, name: me.name, email: me.email }),
    isOwner: async () => roleOf(activeBook) === 'owner',
    canEdit: async () => roleOf(activeBook) !== 'viewer',
    can: async () => true,
    async profiles(ids){ const out = {}; const need = ids.filter(id => id !== me.id && names[id] === undefined);
      if(need.length && activeBook){ try{ const r = await rpc('ns_names', { book: activeBook, ids: need }) || {}; for(const id of need) names[id] = r[id] || ''; }catch{ for(const id of need) names[id] = ''; } }
      for(const id of ids) out[id] = { id, name: id === me.id ? (me.name || 'You') : (names[id] || '') };
      return out; },
    search: async () => []
  });
  window.NextStopPeople = { me: () => me, async setName(n){ const nm = String(n || '').trim().slice(0, 40); await rpc('ns_set_name', { display_name: nm }); me.name = nm; } };

  /* ---------- photos: resized on the device, stored in the database ---------- */
  const photoCache = new Map();
  const asDataUrl = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(blob); });
  async function shrink(blob){
    try{
      const bmp = await createImageBitmap(blob);
      const scale = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas'); c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', 0.82);
    }catch{ return await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(blob); }); }
  }
  /* the small copy for cards and lists: about 640 px, WebP where the browser can make it, otherwise JPEG */
  async function makeThumb(src){
    const blob = typeof src === 'string' ? await (await realFetch(src)).blob() : src;
    const bmp = await createImageBitmap(blob);
    const scale = Math.min(1, 560 / Math.min(bmp.width, bmp.height), 900 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(bmp.width * scale)); c.height = Math.max(1, Math.round(bmp.height * scale));
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const w = c.toDataURL('image/webp', 0.74);
    return w.startsWith('data:image/webp') ? w : c.toDataURL('image/jpeg', 0.74);
  }
  const canEditBook = () => !!activeBook && roleOf(activeBook) !== '' && roleOf(activeBook) !== 'viewer';
  async function saveThumb(id, full){
    try{ const t = await makeThumb(full); await rpc('ns_photo_thumb_put', { pid: id, pthumb: t }); thumbCache.set(id, t); idb.set('t:' + id, t); return t; }catch{ return ''; }
  }
  const assets = Object.freeze({
    async upload(blob){ const id = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      const data = await shrink(blob);
      await rpc('ns_photo_put', { book: activeBook, pid: id, pdata: data }); photoCache.set(id, data); idb.set(id, data);
      saveThumb(id, data);
      return { id, url: '/_blob/' + id, sizeBytes: data.length, contentType: 'image/jpeg' }; },
    async list(){ return { assets: [], usage: {} }; },
    async delete(){}
  });
  /* Photos arrive one request each. They are loaded a few at a time (the ones on screen first), failures are
     retried, and every photo is remembered on this device so the next visit shows them at once. */
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const idb = makeStore('nextstop-photos', 'p');
  let cacheGen = 0;   /* bumped when the saved photos are wiped, so a download still in flight is not saved afterwards */
  const fileCache = new Map(), fileIdb = makeStore('nextstop-files', 'f');   /* travel documents, see files below */
  function clearPhotoCache(){ cacheGen++; photoCache.clear(); thumbCache.clear(); for(const u of urlCache.values()) if(typeof u === 'string' && u.startsWith('blob:')) URL.revokeObjectURL(u); urlCache.clear(); fileCache.clear(); fileIdb.wipe(); return idb.wipe(); }
  let activeLoads = 0; const waiting = [];
  const pump = () => { while(activeLoads < 4 && waiting.length){ const job = waiting.shift(); activeLoads++; job().finally(() => { activeLoads--; pump(); }); } };
  const queued = fn => new Promise((ok, no) => { waiting.push(() => fn().then(ok, no)); pump(); });
  async function photo(id){
    if(photoCache.has(id)) return photoCache.get(id);
    const gen = cacheGen;
    const p = (async () => {
      const saved = await idb.get(id); if(saved) return saved;
      for(let i = 0; i < 4; i++){
        try{ const d = await queued(() => rpc('ns_photo_get', { pid: id })); if(d){ if(gen === cacheGen) idb.set(id, d); return d; } return ''; }   /* nothing stored under that id */
        catch(e){ if(e && e.code === 'not_granted') return ''; await sleep(500 * (i + 1)); }
      }
      return '';
    })().then(d => { if(d && gen === cacheGen) photoCache.set(id, d); else photoCache.delete(id); return d; });
    photoCache.set(id, p); return p;
  }
  /* Cards and lists use the small copy. A photo that doesn't have one yet shows full size this once, and if you can
     edit the book, its small copy is made and saved so nobody downloads the big one for a card again. */
  const thumbCache = new Map();
  function thumb(id){
    if(thumbCache.has(id)) return thumbCache.get(id);
    const gen = cacheGen;
    const p = (async () => {
      const saved = await idb.get('t:' + id); if(saved) return saved;
      let t = ''; try{ t = await queued(() => rpc('ns_photo_thumb', { pid: id })) || ''; }catch{}
      if(t){ if(gen === cacheGen) idb.set('t:' + id, t); return t; }
      const full = await photo(id); if(!full) return '';
      if(canEditBook()) saveThumb(id, full);
      return full;
    })().then(d => { if(d && gen === cacheGen) thumbCache.set(id, d); else thumbCache.delete(id); return d; });
    thumbCache.set(id, p); return p;
  }
  /* Older photos get their small copies in the background, one at a time, a few seconds after the book opens:
     only on a device that can edit the book, and not when the browser asks to save data. */
  async function backfillThumbs(){
    const cn = navigator.connection || {};
    if(!canEditBook() || cn.saveData || /(^|-)2g$/.test(cn.effectiveType || '')) return;
    let ids = []; try{ ids = await rpc('ns_photo_nothumb', { book: activeBook }) || []; }catch{ return; }
    for(const id of [].concat(ids)){ if(typeof id !== 'string') continue;
      if(document.hidden) await new Promise(r => document.addEventListener('visibilitychange', function f(){ if(!document.hidden){ document.removeEventListener('visibilitychange', f); r(); } }));
      const full = await photo(id); if(full) await saveThumb(id, full); await sleep(250); }
  }
  const BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';   /* a valid 1x1 image (the old one was broken, which made cards hide their own photo) */
  /* Pictures go into the page as small in-memory files (blob: addresses), not as long inline data: text, one per photo and size */
  const urlCache = new Map();
  function asUrl(key, d){
    if(!d || !d.startsWith('data:')) return Promise.resolve(d);
    if(urlCache.has(key)) return urlCache.get(key);
    const p = realFetch(d).then(r => r.blob()).then(b => URL.createObjectURL(b)).catch(() => d);
    urlCache.set(key, p); p.then(u => urlCache.set(key, u)); return p;
  }
  function showPhoto(img, id){
    const full = !!img.dataset.full;
    Promise.resolve(full ? photo(id) : thumb(id)).then(d => d ? asUrl((full ? 'f:' : 't:') + id, d) : '').then(u => { if(img.dataset.pid !== id) return; if(u){ img.style.visibility = ''; img.style.display = ''; img.setAttribute('src', u); } else img.style.visibility = 'hidden'; });
  }
  const seenIO = 'IntersectionObserver' in window ? new IntersectionObserver(es => es.forEach(e => { if(e.isIntersecting){ seenIO.unobserve(e.target); const id = e.target.dataset.pid; if(id) showPhoto(e.target, id); } }), { rootMargin: '400px 0px' }) : null;
  function fixImg(img){
    const src = img.getAttribute('src') || '';
    if(!src.startsWith('/_blob/')) return;
    const [id, q] = src.slice(7).split('?'), full = q === 'full';   /* /_blob/<id> is the small copy, /_blob/<id>?full the photo itself */
    img.setAttribute('src', BLANK); img.dataset.pid = id; img.decoding = 'async';
    if(full) img.dataset.full = '1'; else delete img.dataset.full;
    const have = urlCache.get((full ? 'f:' : 't:') + id);
    if(typeof have === 'string' && have){ img.setAttribute('src', have); return; }      /* already loaded: show it straight away */
    if(seenIO) seenIO.observe(img); else showPhoto(img, id);                             /* otherwise load it when it is near the screen */
  }
  new MutationObserver(ms => { for(const m of ms){
      if(m.type === 'attributes' && m.target.tagName === 'IMG') fixImg(m.target);
      for(const n of m.addedNodes || []){ if(n.nodeType !== 1) continue; if(n.tagName === 'IMG') fixImg(n); n.querySelectorAll && n.querySelectorAll('img[src^="/_blob/"]').forEach(fixImg); } } })
    .observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] });
  window.fetch = async (input, init) => {
    const u = typeof input === 'string' ? input : (input && input.url) || '';
    const m = u.match(/\/_blob\/([A-Za-z0-9_-]+)(?:\?full)?$/);
    if(m){ const d = await photo(m[1]); if(!d) return new Response('', { status: 404 }); return realFetch(d); }
    return realFetch(input, init);
  };

  /* ---------- Claude: reading posts, filling in places, photos (your daily allowance applies) ---------- */
  async function callClaude(body){
    const token = await freshToken(false);
    if(token === null) throw { code: 'unavailable', message: 'No connection' };
    let res;
    try{ res = await realFetch(FN, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: CFG.supabaseKey, Authorization: 'Bearer ' + token }, body: JSON.stringify(body) }); }
    catch{ throw { code: 'unavailable', message: 'No connection' }; }
    let out = {}; try{ out = await res.json(); }catch{}
    if(!res.ok) throw { code: out.code || (res.status === 429 ? 'rate_limited' : 'unavailable'), message: out.message || ('HTTP ' + res.status) };
    if(typeof out.imports_left === 'number'){ importsLeft = out.imports_left; refreshAcctBadge(); }
    if(out.unlimited){ unlimited = true; refreshAcctBadge(); }
    return out;
  }
  const toPrompt = input => typeof input === 'string' ? input
    : (Array.isArray(input) ? input.map(m => (m.role === 'assistant' ? 'Earlier answer: ' : '') + m.content).join('\n\n') : String(input || ''));
  async function toImages(list){
    const out = [];
    for(const b of [].concat(list || []).slice(0, 10)){ try{ const du = /^frames-\d+\.jpg$/.test(b.name || '') ? await asDataUrl(b) : await shrink(b);   /* sheets of video frames are already sized for Claude */ const m = du.match(/^data:([^;]+);base64,(.*)$/); if(m) out.push({ media_type: m[1], data: m[2] }); }catch{} }
    return out;
  }
  const sample = async (input, opts = {}) => {
    const r = await callClaude({ prompt: toPrompt(input), images: await toImages(opts.images), web: !!opts.web, ...(opts.importId ? { import_id: opts.importId } : {}), ...(opts.link ? { link: String(opts.link).slice(0, 600) } : {}), ...(opts.fast ? { fast: true } : {}), ...(opts.web ? { effort: opts.effort || 'low', maxSearch: opts.maxSearch || 3, maxFetch: opts.maxFetch || 2 } : {}), ...(opts.nudge === false ? { nudge: false } : {}) });
    const text = r.text || '';
    if(typeof opts.onText === 'function'){ try{ opts.onText({ text, delta: text }); }catch{} }
    return { text, truncated: !!r.truncated };
  };
  sample.json = async (input, opts = {}) => {
    const { text } = await sample(input, opts);
    const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
    try{ return JSON.parse(t); }catch{}
    const a = t.indexOf('{'), b = t.lastIndexOf('}');
    if(a >= 0 && b > a){ try{ return JSON.parse(t.slice(a, b + 1)); }catch{} }
    throw { code: 'invalid_json', message: 'Claude’s answer couldn’t be read', text };
  };
  sample.limits = async () => ({ images: { maxCount: 4, maxBytes: 20000000, mediaTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif'] } });
  let claudeReady = null;
  const claudeOn = () => claudeReady || (claudeReady = callClaude({ ping: true })
    .then(() => { window.NextStopWeb.claudeStatus = 'on'; return sample; },
          e => { window.NextStopWeb.claudeStatus = (e && e.code) || 'unavailable'; return null; }));

  /* ---------- screens: sign in, account, sharing ---------- */
  const css = document.createElement('style');
  css.textContent = `
  .svscreen{position:fixed;inset:0;z-index:60;background:var(--bg);display:grid;place-items:center;padding:20px max(16px,env(safe-area-inset-left,0px));overflow:auto}
  .svbox{width:100%;max-width:420px;display:grid;gap:12px}
  .svbox h2{font-size:1.9rem;margin:0}.svbox p{margin:0;color:var(--muted)}
  .svlogo{font-family:var(--display);font-size:2rem;font-weight:800;color:var(--ink)}
  .svlogo b{color:var(--accent)}
  .svtabs{display:flex;gap:6px;background:var(--sunk);padding:4px;border-radius:999px}
  .svtabs button{flex:1;border:0;background:transparent;color:var(--muted);font:inherit;font-weight:600;padding:9px 12px;border-radius:999px;cursor:pointer}
  .svtabs button[aria-selected="true"]{background:var(--surface);color:var(--ink);box-shadow:0 1px 4px rgba(0,0,0,.15)}
  .svform{display:grid;gap:10px}
  .svform label{display:grid;gap:4px;font-size:.85rem;color:var(--muted)}
  .svform input,.svinp{border:1px solid var(--line);background:var(--surface);color:var(--ink);border-radius:12px;padding:12px 14px;font:inherit;font-size:1rem;min-width:0;width:100%;box-sizing:border-box}
  .svbtn{border:1px solid var(--line);background:var(--surface);color:var(--ink);border-radius:999px;padding:12px 16px;font:inherit;font-weight:600;cursor:pointer;display:flex;gap:10px;align-items:center;justify-content:center;width:100%;box-sizing:border-box}
  .svbtn.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-ink,#fff)}
  .svbtn.small{width:auto;padding:7px 12px;font-size:.85rem}
  .svbtn.danger{color:#c0392b}
  .svbtn:disabled{opacity:.6;cursor:default}
  .svor{display:flex;align-items:center;gap:10px;color:var(--muted);font-size:.8rem}.svor:before,.svor:after{content:'';flex:1;height:1px;background:var(--line)}
  .svmsg{font-size:.9rem;padding:10px 12px;border-radius:10px;background:var(--sunk)}.svmsg.err{color:#c0392b;background:color-mix(in srgb,#c0392b 10%,var(--surface))}
  .svlink{background:none;border:0;color:var(--accent);font:inherit;cursor:pointer;padding:0;text-align:left}
  .svfine{font-size:.78rem;color:var(--muted)}
  .svfine a{color:inherit}
  .svdel{display:grid;gap:8px;border:1px solid #c0392b55;border-radius:12px;padding:12px}.svdel[hidden]{display:none}.svdel ul{margin:0;padding-left:1.1em}
  .svmodal{position:fixed;inset:0;z-index:55;background:rgba(10,14,22,.55);display:grid;place-items:center;padding:16px;overflow:auto}
  .svpanel{background:var(--bg);color:var(--ink);border:1px solid var(--line);border-radius:18px;width:100%;max-width:520px;max-height:92vh;overflow:auto;padding:18px;display:grid;gap:14px;box-sizing:border-box}
  .svpanel h3{margin:0;font-size:1.25rem}.svpanel h4{margin:4px 0 0;font-size:.8rem;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
  .svhead{display:flex;align-items:center;gap:8px}.svhead h3{margin-right:auto}
  .svx{border:0;background:transparent;color:var(--muted);font-size:1.6rem;line-height:1;cursor:pointer}
  .svrow{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:8px 0;border-top:1px solid var(--line)}
  .svrow:first-of-type{border-top:0}.svrow .grow{flex:1 1 140px;min-width:0}.svrow small{color:var(--muted);display:block}
  .svrow select{border:1px solid var(--line);background:var(--surface);color:var(--ink);border-radius:10px;padding:7px 8px;font:inherit}
  .svchip{display:inline-block;font-size:.72rem;border:1px solid var(--line);border-radius:999px;padding:2px 8px;color:var(--muted)}
  .svlink2{word-break:break-all;font-size:.85rem;background:var(--sunk);border-radius:10px;padding:10px}
  .svnet{position:fixed;left:12px;right:12px;margin:0 auto;width:fit-content;bottom:calc(16px + env(safe-area-inset-bottom,0px));z-index:57;background:var(--ink);color:var(--bg);border-radius:999px;padding:8px 16px;font-size:.85rem;box-shadow:var(--shadow);text-align:center}
  @media (max-width:760px){.svnet{bottom:calc(78px + env(safe-area-inset-bottom,0px));border-radius:14px}}
  .svbadge{font-size:.72rem;color:var(--muted);margin:6px 4px 0}
  `;
  document.head.append(css);

  const el = (html, cls, id) => { const d = document.createElement('div'); if(cls) d.className = cls; if(id) d.id = id; d.innerHTML = html; return d; };
  const GOOGLE = '<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.2 5.6c4.3-3.9 7.1-9.7 7.1-17z"/><path fill="#FBBC05" d="M10.5 28.7a14.5 14.5 0 0 1 0-9.4l-7.9-6.1a24 24 0 0 0 0 21.6l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.2-5.6c-2 1.4-4.6 2.2-8.7 2.2-6.3 0-11.6-4.1-13.5-9.8l-7.9 6.1C6.5 42.6 14.6 48 24 48z"/></svg>';
  const APPLE = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16.4 12.7c0-2.4 2-3.6 2.1-3.6-1.1-1.7-2.9-1.9-3.5-1.9-1.5-.2-2.9.9-3.7.9-.8 0-1.9-.9-3.1-.8-1.6 0-3.1.9-3.9 2.4-1.7 2.9-.4 7.2 1.2 9.5.8 1.2 1.7 2.5 3 2.4 1.2-.1 1.7-.8 3.100-.8 1.5 0 1.900.8 3.100.7 1.300 0 2.100-1.200 2.900-2.300.9-1.300 1.300-2.600 1.300-2.700-.1 0-2.500-1-2.500-3.800zM14 5.500c.7-.8 1.100-1.900 1-3-1 0-2.100.7-2.800 1.500-.6.700-1.200 1.800-1 2.900 1.100.1 2.100-.5 2.800-1.400z"/></svg>';

  let readyResolve; const ready = new Promise(r => { readyResolve = r; });
  let screenEl = null;
  const removeScreen = () => { if(screenEl){ screenEl.remove(); screenEl = null; } };

  async function afterSignIn(){
    const meta = (session && session.user && session.user.user_metadata) || {}, mail = (session && session.user && session.user.email) || '';
    const nice = (mail.split('@')[0] || '').replace(/[._-]+/g, ' ').replace(/\d+$/, '').trim().replace(/^./, c => c.toUpperCase()).split(' ')[0];
    let wasOffline = false;
    try{ const j = await rpc('ns_bootstrap', { display_name: pendingName || meta.name || meta.full_name || nice || '' });
      applyMe(j); me.email = (session && session.user && session.user.email) || me.email; LS.set('ns:boot', { uid: j && j.id, j, email: me.email }); }
    catch(e){ const b = LS.get('ns:boot', null);   /* no connection: open the copy of the book kept on this device */
      if(e && e.code === 'unavailable' && b && b.uid && b.uid === tokenUser()){ applyMe(b.j); me.email = b.email || ''; wasOffline = true; }
      else { showSignIn(e && e.code === 'unavailable' ? 'You’re offline, and this device has no saved copy of your trips yet. Connect to the internet and try again.' : 'Signed in, but your trip book couldn’t be opened (' + (e.message || e.code) + '). Try again.'); return false; } }
    pendingName = '';
    outbox = LS.get(obKey(), []); if(!Array.isArray(outbox)) outbox = [];
    if(wasOffline){ goOffline(); removeScreen(); mountAccountUI(); readyResolve(); return true; }
    if(outbox.length) await backOnline();   /* changes made offline last time go first */
    if(LS.get('ns:cacheUser', '') !== me.id){ await clearPhotoCache(); await dataStore.wipe(); LS.set('ns:cacheUser', me.id); }   /* never show one person's cached photos to another */
    const code = LS.get('ns:join', '');
    removeScreen();   /* the sign-in screen must be gone before the join question appears */
    if(code){ const ok = await offerJoin(code); LS.del('ns:join'); if(ok) { try{ applyMe(await rpc('ns_me', {})); }catch{} } }
    const cp = LS.get('ns:copy', null); LS.del('ns:copy');
    if(cp && cp.c && Date.now() - (cp.at || 0) < 864e5) await offerCopy(cp.c);
    removeScreen(); mountAccountUI(); readyResolve(); setTimeout(backfillThumbs, 8000); return true;
  }
  /* Copy a shared trip, and its places, into one of my books, then open it */
  async function offerCopy(code){
    let info = null; try{ info = await rpc('ns_shared_trip', { c: code }); }catch{}
    if(!info || !info.trip){ toast('That shared trip isn’t available any more'); return; }
    const mine = books.filter(b => b.role !== 'viewer');
    if(!mine.length){ toast('You can only look at your books, so the trip couldn’t be copied'); return; }
    const n = new Set(Object.values(info.trip.items || {}).map(it => it && it.placeId).filter(Boolean)).size;
    await new Promise(res => {
      const pick = mine.length > 1 ? '<label class="svfine" style="display:block;margin:6px 0 10px">Copy it into <select class="svinp" id="cpBook">' + mine.map(b => '<option value="' + esc(b.id) + '"' + (b.id === activeBook ? ' selected' : '') + '>' + esc(b.name) + '</option>').join('') + '</select></label>' : '';
      const m = el('<div class="svpanel" role="dialog" aria-label="Copy this trip"><h3>Copy “' + esc(info.trip.name || 'this trip') + '” to your trips?</h3><p>You’ll get its days, ' + (n ? n + ' place' + (n === 1 ? '' : 's') + ', ' : '') + 'hotels and notes as your own trip to change however you like. Places you already have aren’t saved twice.</p>' + pick
        + '<button class="svbtn primary" id="cpy" type="button">Copy to my trips</button><button class="svbtn" id="cpn" type="button">Not now</button></div>', 'svmodal');
      document.body.append(m);
      m.querySelector('#cpn').onclick = () => { m.remove(); res(); };
      m.querySelector('#cpy').onclick = async () => { const b = m.querySelector('#cpy'); b.disabled = true; b.textContent = 'Copying…';
        const sel = m.querySelector('#cpBook'), book = sel ? sel.value : activeBook;
        try{ const tid = await rpc('ns_copy_trip', { c: code, book });
          if(book !== activeBook){ try{ await rpc('ns_set_home', { book }); applyMe(await rpc('ns_me', {})); }catch{} }
          location.hash = '#/t/' + encodeURIComponent(tid); m.remove(); toast('Copied to your trips'); res(); }
        catch(e){ b.disabled = false; b.textContent = 'That didn’t work (' + (e.message || 'try again') + '). Try again'; } };
    });
  }
  let pendingName = '';
  async function offerJoin(code){
    let info = null; try{ info = await rpc('ns_invite_info', { c: code }); }catch{}
    if(!info) return false;
    if(info.already) return true;
    const roleWord = { admin: 'an admin', contributor: 'a contributor (can add, change and delete places and trips)', viewer: 'a viewer (can look, not change)' }[info.role] || info.role;
    return await new Promise(res => {
      const m = el('<div class="svpanel" role="dialog" aria-label="Join a trip book"><h3>Join “' + esc(info.book) + '”?</h3><p>' + (info.owner ? esc(info.owner) + ' invited you' : 'You were invited') + ' as ' + roleWord + '. You’ll still keep your own book too.</p>'
        + '<button class="svbtn primary" id="jy" type="button">Join this book</button><button class="svbtn" id="jn" type="button">Not now</button></div>', 'svmodal');
      document.body.append(m);
      m.querySelector('#jn').onclick = () => { m.remove(); res(false); };
      m.querySelector('#jy').onclick = async () => { const b = m.querySelector('#jy'); b.disabled = true;
        try{ await rpc('ns_join', { c: code }); m.remove(); res(true); }catch(e){ b.disabled = false; b.textContent = 'That invite didn’t work (' + (e.message || 'expired') + ')'; } };
    });
  }

  function showSignIn(msg, startTab, info){
    removeScreen();
    const joinCode = LS.get('ns:join', '');
    let tab = startTab || 'in';   /* people land on Sign in; Create account is one tap away */
    const root = el('', 'svscreen', 'svScreen'); screenEl = root; document.body.append(root);
    const keep = { name: '', email: '' };
    root.addEventListener('input', e => { if(e.target.id === 'svName') keep.name = e.target.value; if(e.target.id === 'svEmail') keep.email = e.target.value; });
    const draw = (note, isErr) => {
      root.innerHTML = '<div class="svbox"><div class="svlogo">next stop<b>➚</b></div>'
        + '<p>' + (joinCode ? 'You’ve been invited to plan trips together. Sign in or create a free account to join.' : LS.get('ns:copy', null) ? 'Sign in or create a free account, and the trip you were looking at is copied into your own trips.' : 'Save places from anywhere. Turn them into trips.') + '</p>'
        + '<div class="svtabs" role="tablist"><button type="button" role="tab" data-t="in" aria-selected="' + (tab === 'in') + '">Sign in</button><button type="button" role="tab" data-t="up" aria-selected="' + (tab === 'up') + '">Create account</button></div>'
        + (note ? '<div class="svmsg' + (isErr ? ' err' : '') + '" role="status">' + note + '</div>' : '')
        + '<button class="svbtn" type="button" data-oauth="google">' + GOOGLE + 'Continue with Google</button>'
        + '<button class="svbtn" type="button" data-oauth="apple">' + APPLE + 'Continue with Apple</button>'
        + '<div class="svor">or use your email</div>'
        + '<form class="svform" id="svForm" novalidate>'
        + (tab === 'up' ? '<label>Your first name<input id="svName" autocomplete="given-name" maxlength="40" placeholder="e.g. Sarah"></label>' : '')
        + '<label>Email<input id="svEmail" type="email" autocomplete="email" inputmode="email" placeholder="you@example.com"></label>'
        + '<label>Password' + (tab === 'up' ? ' (at least 8 characters)' : '') + '<input id="svPass" type="password" autocomplete="' + (tab === 'up' ? 'new-password' : 'current-password') + '"></label>'
        + '<button class="svbtn primary" type="submit" id="svGo">' + (tab === 'up' ? 'Create my account' : 'Sign in') + '</button>'
        + (tab === 'in' ? '<button class="svlink" type="button" id="svForgot">Forgot your password?</button>' : '')
        + '</form><p class="svfine">Your places and trips are private to you and the people you invite.' + (tab === 'up' ? ' By creating an account you agree to the ' : ' ') + (tab === 'up' ? '<a href="../terms.html" target="_blank" rel="noopener">Terms</a> and how your data is handled in <a href="../privacy.html" target="_blank" rel="noopener">Privacy</a>.' : '<a href="../privacy.html" target="_blank" rel="noopener">Privacy</a> · <a href="../terms.html" target="_blank" rel="noopener">Terms</a>') + '</p></div>';
      const kn = root.querySelector('#svName'), ke = root.querySelector('#svEmail'); if(kn) kn.value = keep.name; if(ke) ke.value = keep.email;
      root.querySelectorAll('[data-t]').forEach(b => b.onclick = () => { tab = b.dataset.t; draw(''); });
      root.querySelectorAll('[data-oauth]').forEach(b => b.onclick = () => oauth(b.dataset.oauth, draw));
      const form = root.querySelector('#svForm');
      form.onsubmit = async e => { e.preventDefault();
        const email = root.querySelector('#svEmail').value.trim(), pass = root.querySelector('#svPass').value, name = tab === 'up' ? root.querySelector('#svName').value.trim() : '';
        if(!/^\S+@\S+\.\S+$/.test(email)){ draw('Enter a valid email address.', true); root.querySelector('#svEmail').value = email; return; }
        if(tab === 'up' && !name){ draw('Add your first name so your travel crew knows who saved what.', true); return; }
        if(pass.length < (tab === 'up' ? 8 : 1)){ draw(tab === 'up' ? 'Use a password with at least 8 characters.' : 'Enter your password.', true); return; }
        const go = root.querySelector('#svGo'); go.disabled = true; go.textContent = 'One moment…';
        try{
          if(tab === 'up'){
            pendingName = name;
            const o = await gotrue('signup', { email, password: pass, data: { name } });
            if(o.access_token){ saveSession(toSession(o)); LS.set('ns:seen', true); await afterSignIn(); }
            else { draw('Almost there. We sent a confirmation link to <b>' + esc(email) + '</b>. Tap it, then come back here and sign in.'); tab = 'in'; }
          } else {
            const o = await gotrue('token?grant_type=password', { email, password: pass });
            saveSession(toSession(o)); LS.set('ns:seen', true); await afterSignIn();
          }
        }catch(err){ const m = String(err.message || '');
          draw(/already registered|already been registered/i.test(m) ? 'That email already has an account. Tap Sign in instead.' : /invalid login/i.test(m) ? 'That email and password don’t match. Try again, or tap “Forgot your password?”.' : /not confirmed/i.test(m) ? 'Confirm your email first: we sent you a link when you signed up.' : esc(m), true); }
      };
      const fg = root.querySelector('#svForgot');
      if(fg) fg.onclick = async () => { const email = root.querySelector('#svEmail').value.trim();
        if(!/^\S+@\S+\.\S+$/.test(email)){ draw('Type your email above first, then tap “Forgot your password?”.', true); return; }
        try{ await gotrue('recover', { email }); draw('If that email has an account, a reset link is on its way.'); }catch(err){ draw(esc(err.message), true); } };
    };
    draw(msg || (oauthError ? esc(oauthError) : ''), !info && !!(msg || oauthError)); oauthError = '';
  }
  function oauth(provider, draw){
    const redirect = location.origin + location.pathname;
    if(!BASE){ draw('Sign-in isn’t set up yet.', true); return; }
    LS.set('ns:seen', true);
    location.href = AUTH + 'authorize?provider=' + provider + '&redirect_to=' + encodeURIComponent(redirect);
  }
  signedOutHandler = () => { if(!document.getElementById('svScreen')) showSignIn('Your session ended. Please sign in again.', 'in'); };

  /* ---------- account menu, books, sharing ---------- */
  const ROLE_NAME = { owner: 'Owner', admin: 'Admin', contributor: 'Contributor', viewer: 'Viewer' };
  function modal(inner, label){
    const old = document.getElementById('svModal'); if(old) old.remove();
    const m = el('<div class="svpanel" role="dialog" aria-label="' + esc(label) + '">' + inner + '</div>', 'svmodal', 'svModal');
    m.addEventListener('click', e => { if(e.target === m) m.remove(); });
    document.body.append(m); m.querySelectorAll('.svx').forEach(b => b.onclick = () => m.remove());
    document.addEventListener('keydown', function k(e){ if(e.key === 'Escape'){ m.remove(); document.removeEventListener('keydown', k); } });
    return m;
  }
  const toast = t => { try{ const x = document.getElementById('toast') || document.querySelector('.toast'); if(x){ x.textContent = t; x.classList.add('show'); setTimeout(() => x.classList.remove('show'), 2600); return; } }catch{} };
  function importsText(){ return unlimited ? 'Place imports: unlimited' : importsLeft != null ? 'Place imports left this week: ' + importsLeft + ' of ' + weeklyLimit + ' · resets Monday' : ''; }
  function refreshAcctBadge(){ const b = document.getElementById('svBadge'); if(b) b.textContent = importsText(); }
  function mountAccountUI(){
    if(document.getElementById('acctBtn')) return;   /* Next Stop draws its own Account button */
    const act = document.querySelector('.header-actions');
    if(act && !document.getElementById('svAcctTop')){ const ab = document.createElement('button'); ab.id = 'svAcctTop'; ab.type = 'button'; ab.className = 'btn small outline'; ab.textContent = 'Account'; ab.setAttribute('aria-label', 'Account, books and sign out'); ab.onclick = openAccount;
      const sh = document.getElementById('shareBtn'); if(sh && sh.nextSibling) act.insertBefore(ab, sh.nextSibling); else act.append(ab); }
    const prof = document.querySelector('.profile'); if(!prof || document.getElementById('svAcct')) return;
    const b = document.createElement('button'); b.id = 'svAcct'; b.type = 'button'; b.className = 'svbtn small'; b.textContent = 'Account & books'; b.style.margin = '8px 4px 0';
    b.onclick = openAccount; prof.after(b);
    const t = document.createElement('div'); t.id = 'svBadge'; t.className = 'svbadge'; b.after(t); refreshAcctBadge();
  }
  /* forget everything on this device: the session, the offline copy, cached photos and documents */
  function wipeDevice(){ saveSession(null); clearPhotoCache(); dataStore.wipe(); try{ Object.keys(localStorage).filter(k => k.startsWith('nextstop:') || k.startsWith('ns:since') || k.startsWith('ns:outbox') || k === 'ns:boot' || k === 'ns:cacheUser').forEach(k => localStorage.removeItem(k)); }catch{} }
  async function openAccount(){
    try{ applyMe(await rpc('ns_me', {})); }catch{}
    const cur = books.find(x => x.id === activeBook) || {};
    const m = modal('<div class="svhead"><h3>Your account</h3><button class="svx" type="button" aria-label="Close">×</button></div>'
      + '<div class="svrow"><div class="grow"><b>' + esc(me.name || 'You') + '</b><small>' + esc(me.email) + '</small></div></div>'
      + '<label class="svform" style="display:grid;gap:4px;font-size:.85rem;color:var(--muted)">Your first name<span style="display:flex;gap:8px"><input class="svinp" id="acName" maxlength="40" value="' + esc(me.name) + '"><button class="svbtn small" type="button" id="acSave">Save</button></span></label>'
      + '<h4>Your trip books</h4><div id="acBooks">' + books.map(b => '<div class="svrow"><div class="grow"><b>' + esc(b.name) + '</b>' + (b.id === activeBook ? ' <span class="svchip">open now</span>' : '') + '<small>' + ROLE_NAME[b.role] + '</small></div>'
        + (b.id === activeBook ? '' : '<button class="svbtn small" type="button" data-open="' + esc(b.id) + '">Open</button>') + '</div>').join('') + '</div>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="svbtn small" type="button" id="acNew">+ New trip book</button>'
      + (cur.role === 'owner' || cur.role === 'admin' ? '<button class="svbtn small" type="button" id="acRename">Rename this book</button>' : '') + '<button class="svbtn small" type="button" id="acShare">Share & members</button></div>'
      + '<h4>Save from your phone</h4><p class="svfine">Send links from TikTok, Instagram and other apps straight to Next Stop with the Share button.</p><button class="svbtn small" type="button" id="acPhone">Set up the Share button</button>'
      + '<h4>Trip alerts on this phone</h4><div id="acPush"><p class="svfine">Checking…</p></div>'
      + '<h4>Place imports</h4><p class="svfine">' + (unlimited ? 'Your account has no import limit.' : (importsLeft != null ? 'You have ' + importsLeft + ' of your ' + weeklyLimit + ' free place imports left this week. An import is one place added with Claude from a link or screenshots, drafts, photos and retries included. Adding places by hand is always free and unlimited. It resets every Monday.' : '')) + '</p>'
      + '<button class="svbtn danger" type="button" id="acOut">Sign out</button>'
      + '<p class="svfine">' + '<a href="../privacy.html" target="_blank" rel="noopener">Privacy</a> · <a href="../terms.html" target="_blank" rel="noopener">Terms</a>' + ' · <button class="svlink" type="button" id="acDel" aria-expanded="false">Delete my account…</button></p>'
      + '<div id="acDelBox" class="svdel" hidden><h4>Delete my account</h4>'
      + '<p class="svfine">This can’t be undone.</p><ul class="svfine">'
      + '<li>Trip books only you are in are deleted, with every trip, place, photo and document in them.</li>'
      + '<li>In trip books you share, you leave. What you added stays for the others' + (books.some(b => b.role === 'owner') ? ', and where you’re the owner, the next person in the book becomes the owner' : '') + '.</li>'
      + '<li>Your name, email, alerts and sign-in are deleted.</li></ul>'
      + '<label class="svform" style="display:grid;gap:4px;font-size:.85rem;color:var(--muted)">Type DELETE to confirm<input class="svinp" id="acDelTxt" autocomplete="off" autocapitalize="characters" spellcheck="false"></label>'
      + '<button class="svbtn danger" type="button" id="acDelGo" disabled>Delete my account and data</button></div>', 'Your account');
    m.querySelector('#acSave').onclick = async () => { const v = m.querySelector('#acName').value.trim(); if(!v) return; try{ await window.NextStopPeople.setName(v); toast('Name saved'); m.remove(); location.reload(); }catch{ toast('Couldn’t save'); } };
    m.querySelectorAll('[data-open]').forEach(x => x.onclick = async () => { try{ await rpc('ns_set_home', { book: x.dataset.open }); }catch{} location.hash = ''; location.reload(); });
    m.querySelector('#acNew').onclick = async () => { const n = prompt('Name for the new trip book (for example, Family trips or Japan 2027)'); if(n == null) return; try{ await rpc('ns_new_book', { book_name: n }); location.hash = ''; location.reload(); }catch(e){ toast(e.message === 'too_many_books' ? 'You have the most books allowed' : 'Couldn’t create it'); } };
    const rn = m.querySelector('#acRename'); if(rn) rn.onclick = async () => { const n = prompt('New name for this trip book', cur.name || ''); if(!n) return; try{ await rpc('ns_rename_book', { book: activeBook, new_name: n }); location.reload(); }catch{ toast('Couldn’t rename'); } };
    m.querySelector('#acShare').onclick = () => { m.remove(); openShare(); };
    m.querySelector('#acPhone').onclick = () => { m.remove(); location.hash = '#/share'; };
    /* trip alerts: here too, so they can be turned on and tested before there's a trip with dates */
    const pbox = m.querySelector('#acPush'), P = window.NextStopWeb.push, changed = () => window.dispatchEvent(new Event('ns:push'));
    const drawPush = async () => { let st = 'unsupported'; try{ st = await P.state(); }catch{}
      const say = t => '<p class="svfine">' + t + '</p>';
      pbox.innerHTML = st === 'on' ? say('🔔 On. You get a notification when it’s time to leave for a booking, and a morning brief on trip days. Choose how early on any trip’s <b>On the day</b> tab.')
          + '<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="svbtn small" type="button" id="apTest">Send a test</button><button class="svbtn small danger" type="button" id="apOff">Turn off on this phone</button></div>'
        : st === 'off' ? say('Get a notification when it’s time to leave for a booking, and a morning brief with the weather on each trip day, even with the app closed.') + '<button class="svbtn small primary" type="button" id="apOn">Turn on</button>'
        : st === 'install' ? say('On iPhone and iPad, add Next Stop to your Home Screen first: tap <b>Share</b>, then <b>Add to Home Screen</b>. Open it from the new icon and turn alerts on here.')
        : st === 'denied' ? say('Notifications are blocked for Next Stop. Allow them in your browser or phone settings, then come back here.')
        : say('This browser can’t show notifications. Try Chrome on Android, or Next Stop from the Home Screen on iPhone.');
      const on = pbox.querySelector('#apOn'); if(on) on.onclick = async () => { on.disabled = true; on.textContent = 'Turning on…';
        try{ await P.enable(); toast('Alerts are on for this phone'); }catch(e){ toast(e && e.code === 'denied' ? 'Notifications weren’t allowed. You can allow them in your settings.' : 'Couldn’t turn them on: ' + ((e && e.message) || 'try again')); }
        changed(); drawPush(); };
      const te = pbox.querySelector('#apTest'); if(te) te.onclick = async () => { te.disabled = true; te.textContent = 'Sending…';
        try{ await P.test(location.hash); toast('Sent. It should show on this phone in a few seconds.'); }catch(e){ toast('The test didn’t go through: ' + ((e && e.message) || 'try again')); }
        te.disabled = false; te.textContent = 'Send a test'; };
      const of = pbox.querySelector('#apOff'); if(of) of.onclick = async () => { of.disabled = true; await P.disable().catch(() => {}); toast('Alerts are off on this phone'); changed(); drawPush(); }; };
    drawPush();
    m.querySelector('#acOut').onclick = async () => { await Promise.race([window.NextStopWeb.push.disable().catch(() => {}), new Promise(r => setTimeout(r, 3000))]);   /* this phone stops getting your alerts */
      try{ await realFetch(AUTH + 'logout', { method: 'POST', headers: { apikey: CFG.supabaseKey, Authorization: 'Bearer ' + (session ? session.access_token : '') } }); }catch{}
      wipeDevice(); setTimeout(() => { location.hash = ''; location.reload(); }, 150); };
    const delBtn = m.querySelector('#acDel'), delBox = m.querySelector('#acDelBox'), delTxt = m.querySelector('#acDelTxt'), delGo = m.querySelector('#acDelGo');
    delBtn.onclick = () => { delBox.hidden = !delBox.hidden; delBtn.setAttribute('aria-expanded', String(!delBox.hidden)); if(!delBox.hidden){ delBox.scrollIntoView({ block: 'nearest' }); delTxt.focus(); } };
    delTxt.oninput = () => { delGo.disabled = delTxt.value.trim().toUpperCase() !== 'DELETE'; };
    delGo.onclick = async () => { delGo.disabled = true; delGo.textContent = 'Deleting…';
      await Promise.race([window.NextStopWeb.push.disable().catch(() => {}), new Promise(r => setTimeout(r, 3000))]);
      try{ await rpc('ns_delete_me', { confirm: 'delete my account' }); }
      catch(e){ delGo.disabled = false; delGo.textContent = 'Delete my account and data'; toast(e && e.code === 'unavailable' ? 'Deleting your account needs a connection' : 'Couldn’t delete your account: ' + ((e && e.message) || 'try again')); return; }
      wipeDevice(); LS.set('ns:deleted', 1); location.hash = ''; location.reload(); };
  }
  const ROLE_HINT = { contributor: 'Contributors can add, change and delete places and trips.', viewer: 'Viewers can look at everything but can’t change anything.', admin: 'Admins can do everything a contributor can, and also invite and remove people.' };
  async function openShare(){
    const role = roleOf(activeBook), canManage = role === 'owner' || role === 'admin', bk = books.find(b => b.id === activeBook) || {};
    const m = modal('<div class="svhead"><h3>Share “' + esc(bk.name || 'this book') + '”</h3><button class="svx" type="button" aria-label="Close">×</button></div><div id="shBody"><p class="svfine">Loading…</p></div>', 'Share');
    const body = m.querySelector('#shBody');
    let members = [], invites = [];
    try{ const snap = await db.collection('books/' + activeBook + '/members').get(); members = snap.docs.map(d => ({ id: d.id, ...d.data() })); }catch{}
    if(canManage){ try{ invites = await rpc('ns_list_invites', { book: activeBook }) || []; }catch{} }
    const link = c => location.origin + location.pathname + '?join=' + c;
    const draw = () => {
      body.innerHTML = (canManage ? '<h4>Invite someone</h4><p class="svfine">They tap the link, create a free account (or sign in) and join this book. Each person keeps their own account.</p>'
        + '<div style="display:flex;gap:8px;flex-wrap:wrap"><select id="shRole" class="svinp" style="flex:1 1 150px"><option value="contributor">Contributor</option><option value="viewer">Viewer</option>' + (role === 'owner' ? '<option value="admin">Admin</option>' : '') + '</select>'
        + '<button class="svbtn primary small" type="button" id="shMake">Create invite link</button></div><p class="svfine" id="shRoleHint">' + ROLE_HINT.contributor + '</p><div id="shNew"></div>'
        + (invites.length ? '<h4>Open invite links</h4>' + invites.map(i => '<div class="svrow"><div class="grow"><span class="svchip">' + ROLE_NAME[i.role] + '</span> <small>used ' + i.uses + ' of ' + i.max_uses + ' · expires ' + new Date(i.expires_at).toLocaleDateString() + '</small></div><button class="svbtn small" type="button" data-copy="' + esc(i.code) + '">Copy link</button><button class="svbtn small danger" type="button" data-revoke="' + esc(i.code) + '">Turn off</button></div>').join('') : '') : '<p class="svfine">Only the book’s owner and admins can invite people.</p>')
        + '<h4>People in this book</h4><p class="svfine">Everyone here sees every trip and place in this book. Contributors and admins can also change or delete them; viewers can only look.</p>' + members.sort((a, b) => (a.role === 'owner' ? -1 : 1)).map(p => '<div class="svrow"><div class="grow"><b>' + esc(p.name || 'Someone') + (p.id === me.id ? ' (you)' : '') + '</b></div>'
          + (canManage && p.role !== 'owner' && p.id !== me.id && !(role === 'admin' && p.role === 'admin')
            ? '<select data-role="' + esc(p.id) + '"><option value="contributor"' + (p.role === 'contributor' ? ' selected' : '') + '>Contributor</option><option value="viewer"' + (p.role === 'viewer' ? ' selected' : '') + '>Viewer</option>' + (role === 'owner' ? '<option value="admin"' + (p.role === 'admin' ? ' selected' : '') + '>Admin</option>' : '') + '</select><button class="svbtn small danger" type="button" data-remove="' + esc(p.id) + '">Remove</button>'
            : '<span class="svchip">' + (ROLE_NAME[p.role] || p.role) + '</span>' + (p.id === me.id && p.role !== 'owner' ? '<button class="svbtn small danger" type="button" data-remove="' + esc(p.id) + '">Leave</button>' : '')) + '</div>').join('');
      const rs = body.querySelector('#shRole'); if(rs) rs.onchange = () => { body.querySelector('#shRoleHint').textContent = ROLE_HINT[rs.value]; };
      const mk = body.querySelector('#shMake');
      if(mk) mk.onclick = async () => { mk.disabled = true; try{ const c = await rpc('ns_create_invite', { book: activeBook, as_role: body.querySelector('#shRole').value, days: 14, uses: 25 });
          const msg = 'Plan trips with me in “' + (bk.name || '') + '” on Next Stop: ' + link(c);
          body.querySelector('#shNew').innerHTML = '<div class="svlink2" style="margin-top:10px">' + esc(link(c)) + '</div><div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap"><button class="svbtn small primary" type="button" id="shCopy">Copy message</button>' + (navigator.share ? '<button class="svbtn small" type="button" id="shSend">Send…</button>' : '') + '</div><p class="svfine">Works for 14 days and up to 25 people. You can turn it off any time.</p>';
          const cp = body.querySelector('#shCopy'); cp.onclick = async () => { try{ await navigator.clipboard.writeText(msg); cp.textContent = 'Copied ✓'; }catch{ cp.textContent = 'Press and hold the link to copy'; } };
          const sd = body.querySelector('#shSend'); if(sd) sd.onclick = () => navigator.share({ title: 'Next Stop', text: 'Plan trips with me on Next Stop', url: link(c) }).catch(() => {});
          invites = await rpc('ns_list_invites', { book: activeBook }) || invites;
        }catch(e){ body.querySelector('#shNew').innerHTML = '<div class="svmsg err">Couldn’t make a link (' + esc(e.message) + ').</div>'; } mk.disabled = false; };
      body.querySelectorAll('[data-copy]').forEach(x => x.onclick = async () => { try{ await navigator.clipboard.writeText('Plan trips with me on Next Stop: ' + link(x.dataset.copy)); x.textContent = 'Copied ✓'; }catch{} });
      body.querySelectorAll('[data-revoke]').forEach(x => x.onclick = async () => { try{ await rpc('ns_revoke_invite', { c: x.dataset.revoke }); invites = invites.filter(i => i.code !== x.dataset.revoke); draw(); }catch{} });
      body.querySelectorAll('[data-role]').forEach(x => x.onchange = async () => { try{ await rpc('ns_set_role', { book: activeBook, member: x.dataset.role, new_role: x.value }); toast('Role changed'); }catch(e){ toast('Couldn’t change that'); } });
      body.querySelectorAll('[data-remove]').forEach(x => x.onclick = async () => { const self = x.dataset.remove === me.id;
        if(!confirm(self ? 'Leave this trip book? You can rejoin only if someone invites you again.' : 'Remove this person from the book?')) return;
        try{ await rpc('ns_remove_member', { book: activeBook, member: x.dataset.remove }); if(self){ location.hash = ''; location.reload(); return; } members = members.filter(p => p.id !== x.dataset.remove); draw(); }catch{ toast('Couldn’t do that'); } });
    };
    draw();
  }

  /* ---------- the doorway the app uses ---------- */
  const caps = { db, user, assets };
  window.claude = Object.freeze({ use: async name => { await ready; if(name === 'sample') return claudeOn(); return caps[name] || null; } });
  window.NextStopWeb = { openShare, openAccount, imports: () => ({ left: importsLeft, limit: weeklyLimit, unlimited }),
    books: () => ({ list: books.map(b => ({ id: b.id, name: b.name, role: b.role })), active: activeBook }),
    openBook: async id => { try{ await rpc('ns_set_home', { book: id }); }catch{} location.hash = ''; location.reload(); }, recheckClaude: () => { claudeReady = null; return claudeOn(); }, signedInAs: () => me, isOffline: () => offline };
  /* tours and tickets (Viator), through the server; { on: false } until the Viator key is added */
  window.NextStopWeb.tours = { search: q => callClaude({ tours: { q: String(q || '').slice(0, 120) } }), fromLink: u => callClaude({ tours: { url: String(u || '').slice(0, 500) } }) };
  /* flight prices (Travelpayouts), through the server; on() is false until the server has the key.
     look() costs no imports; watch is yours alone: the server checks it daily and alerts you when it drops */
  let faresOnP = null;
  window.NextStopWeb.fares = {
    on: () => faresOnP || (faresOnP = callClaude({ fares: {} }).then(r => !!(r && r.on)).catch(() => { faresOnP = null; return false; })),
    look: f => callClaude({ fares: f }),
    watch: { get: trip => rpc('ns_fare_watch_get', { book: activeBook, trip }), set: (trip, w) => rpc('ns_fare_watch_set', { book: activeBook, trip, w }), off: trip => rpc('ns_fare_watch_off', { book: activeBook, trip }) } };
  /* one trip's read-only link: see it, make it, turn it off */
  window.NextStopWeb.tripLink = {
    get: trip => rpc('ns_trip_share_get', { book: activeBook, trip }),
    make: trip => rpc('ns_share_trip', { book: activeBook, trip }),
    off: trip => rpc('ns_unshare_trip', { book: activeBook, trip }),
    url: c => new URL('trip.html?c=' + encodeURIComponent(c), location.href.split('#')[0].split('?')[0]).href,
    /* the public version on the Trip ideas page: its own link, no dates, notes or journal */
    pubGet: trip => rpc('ns_trip_public_get', { book: activeBook, trip }),
    publish: (trip, title) => rpc('ns_publish_trip', { book: activeBook, trip, title }),
    unpublish: trip => rpc('ns_unpublish_trip', { book: activeBook, trip }),
    pubUrl: c => new URL('idea.html?c=' + encodeURIComponent(c), location.href.split('#')[0].split('?')[0]).href };
  /* ---------- leave-time alerts (Web Push) ----------
     Each phone that turns alerts on gets its own subscription; the app hands the server the alerts it works out,
     and the ns-push function sends each one when it's due, even with the app closed. */
  const PUSH_FN = BASE + '/functions/v1/ns-push';
  const pushFlag = () => 'ns:pushOn:' + me.id;
  /* ---------- travel documents: a PDF or a photo of a document, kept with a trip ----------
     Only people in the book can open one; it is never part of a trip's link. Each one opened (or fetched ahead
     of a trip) is kept on this device, so it opens with no signal. */
  const readURL = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(blob); });
  async function docImage(blob){
    try{
      const bmp = await createImageBitmap(blob);
      const scale = Math.min(1, 2200 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas'); c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', 0.85);
    }catch{ return readURL(blob); }
  }
  /* the places database: instant search as you type */
  window.NextStopWeb.geo = { search: (q, lat, lng) => rpc('ns_geo_search', { q: String(q || '').slice(0, 80), near_lat: lat == null ? null : +lat, near_lng: lng == null ? null : +lng, lim: 8 }) };
  window.NextStopWeb.files = {
    MAX: 5 * 1024 * 1024,
    /* stores the file and returns { id, type, size } for the trip's list */
    async put(trip, file){
      const pdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
      if(!pdf && !/^image\//.test(file.type || '')) throw { code: 'bad_type', message: 'Add a PDF or a photo.' };
      let data = pdf ? await readURL(file) : await docImage(file);
      if(pdf) data = data.replace(/^data:[^;,]*/, 'data:application/pdf');
      if(data.length > 7200000) throw { code: 'too_big', message: 'That file is too big. The limit is 5 MB.' };
      const id = 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      try{ await rpc('ns_file_put', { book: activeBook, trip, fid: id, fdata: data }); }
      catch(e){ const m = String(e && e.message || '');
        if(/too_many/.test(m)) throw { code: 'too_many', message: 'A trip can keep up to 40 documents.' };
        if(/too_big/.test(m)) throw { code: 'too_big', message: 'That file is too big. The limit is 5 MB.' };
        throw e; }
      fileCache.set(id, data); fileIdb.set(id, data);
      return { id, type: pdf ? 'pdf' : 'image', size: Math.round(data.length * 3 / 4) };
    },
    /* the file as a data URL; '' if it is gone or can't be reached */
    async get(id){
      if(fileCache.has(id)) return fileCache.get(id);
      const gen = cacheGen;
      const saved = await fileIdb.get(id); if(saved){ fileCache.set(id, saved); return saved; }
      try{ const d = await rpc('ns_file_get', { fid: id }); if(d && gen === cacheGen){ fileCache.set(id, d); fileIdb.set(id, d); } return d || ''; }
      catch{ return ''; }
    },
    async has(id){ return fileCache.has(id) || !!(await fileIdb.get(id)); },
    async del(id){ fileCache.delete(id); await rpc('ns_file_delete', { fid: id }); },
    async delTrip(trip){ try{ await rpc('ns_file_delete_trip', { book: activeBook, trip }); }catch{} }
  };

  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = () => navigator.standalone === true || (window.matchMedia && matchMedia('(display-mode: standalone)').matches);
  const pushReady = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const keyBytes = k => { const t = k.replace(/-/g, '+').replace(/_/g, '/'); const b = atob(t + '==='.slice((t.length + 3) % 4)); return Uint8Array.from(b, c => c.charCodeAt(0)); };
  async function pushSub(){ if(!pushReady()) return null; const reg = await navigator.serviceWorker.getRegistration(); return reg ? reg.pushManager.getSubscription() : null; }
  window.NextStopWeb.push = {
    /* 'install' (iPhone, not opened from the Home Screen yet), 'unsupported', 'denied', 'off' or 'on' */
    async state(){
      if(!pushReady()) return ios && !standalone() ? 'install' : 'unsupported';
      if(Notification.permission === 'denied') return 'denied';
      if(Notification.permission !== 'granted' || LS.get(pushFlag(), '') !== '1') return 'off';
      try{ return (await pushSub()) ? 'on' : 'off'; }catch{ return 'off'; }
    },
    async enable(){
      if(!pushReady()) throw { code: 'unsupported', message: 'This browser can’t show notifications' };
      const perm = await Notification.requestPermission();
      if(perm !== 'granted') throw { code: 'denied', message: perm === 'denied' ? 'Notifications are blocked' : 'Notifications weren’t allowed' };
      const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((_, no) => setTimeout(() => no({ code: 'unavailable', message: 'The app isn’t ready yet, try again in a moment' }), 8000))]);
      let r; try{ r = await realFetch(PUSH_FN, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: CFG.supabaseKey }, body: '{"op":"key"}' }); }catch{ throw { code: 'unavailable', message: 'No connection' }; }
      const { key } = await r.json(); if(!key) throw { code: 'unavailable', message: 'Alerts aren’t available right now' };
      let sub = await reg.pushManager.getSubscription();
      if(sub){ const have = sub.options && sub.options.applicationServerKey; if(have && btoa(String.fromCharCode(...new Uint8Array(have))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') !== key){ await sub.unsubscribe(); sub = null; } }
      if(!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
      const j = sub.toJSON();
      await rpc('ns_push_subscribe', { endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth });
      LS.set(pushFlag(), '1');
    },
    async disable(){
      LS.del(pushFlag());
      const sub = await pushSub().catch(() => null);
      if(sub){ await rpc('ns_push_unsubscribe', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe().catch(() => {}); }
    },
    schedule: alerts => rpc('ns_push_schedule', { book: activeBook, alerts }),
    async test(url){
      const sub = await pushSub(); if(!sub) throw { code: 'off', message: 'Alerts are off on this phone' };
      const token = await freshToken(false); if(!token) throw { code: 'unavailable', message: 'No connection' };
      let r; try{ r = await realFetch(PUSH_FN, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: CFG.supabaseKey, Authorization: 'Bearer ' + token }, body: JSON.stringify({ op: 'test', endpoint: sub.endpoint, url: url || '' }) }); }catch{ throw { code: 'unavailable', message: 'No connection' }; }
      const o = await r.json().catch(() => ({})); if(!r.ok || !o.sent) throw { code: 'failed', message: o.error || (o.results && o.results[0]) || 'It didn’t go through' }; return o;
    },
    book: () => activeBook
  };
  if('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', e => { const go = e.data && e.data.go; if(typeof go === 'string' && go.startsWith(location.origin)) location.href = go; });

  window.NextStopWeb.geocode = async asks => { const r = await callClaude({ geocode: (asks || []).slice(0, 25) }); const out = Array.isArray(r.places) ? r.places : []; out.tried = Array.isArray(r.tried) ? r.tried : null; return out; };   /* tried: the places actually looked up, so the rest aren't marked as not found */
  window.NextStopWeb.findPhotos = async (urls, dish, importId, place) => {
    const r = await callClaude({ photos: (urls || []).filter(Boolean).slice(0, 5), dish: dish || '', ...(place ? { place: String(place).slice(0, 200) } : {}), ...(importId ? { import_id: importId } : {}) });
    return (r.photos || []).map(p => { const bin = atob(p.data); const a = new Uint8Array(bin.length); for(let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
      const blob = new Blob([a], { type: p.media_type }); return { blob, url: URL.createObjectURL(blob), site: p.credit || p.site, page: p.page, fit: p.fit === 'whole' ? 'whole' : 'fill', w: p.w, h: p.h }; });
  };

  /* ---------- start: signed in already, or ask ---------- */
  async function start(){
    if(!BASE){ document.body.append(el('<div class="svbox"><h2>Next Stop</h2><p>This copy isn’t connected to a database yet.</p></div>', 'svscreen')); return; }
    if(session){
      const t = await freshToken(false);
      if(t){ try{ const u = await gotrue('user', null, 'GET', t); if(u && u.id){ me.email = u.email || ''; session.user = u; saveSession(session); } }catch(e){ if(e.status === 401 || e.status === 403){ saveSession(null); } }
      }
    }
    if(session){ if(await afterSignIn()) return; }
    const gone = LS.get('ns:deleted', 0); if(gone) LS.del('ns:deleted');
    showSignIn(gone ? 'Your account and its data have been deleted.' : '', (LS.get('ns:join', '') || LS.get('ns:copy', null) || wantSignup) ? 'up' : undefined, !!gone);   /* invited people and the marketing page's create-account button start on Create account */
  }
  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
