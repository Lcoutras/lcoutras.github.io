// Fake Supabase (auth, ns_* RPCs, ns-claude) for driving the Next Stop app in Playwright.
const UID = '11111111-2222-3333-4444-555555555555';
function makeBackend(opts = {}) {
  const be_toursOff = () => !!opts.toursOff;
  const docs = new Map(); // path -> {data, deleted, updated_at}
  const photos = new Map(); const thumbs = new Map(); const invites = []; const files = new Map(); const be_deleted = { v: false }; const push = { subs: [], alerts: [], tests: 0, schedules: 0 };
  let clock = Date.now();
  const ts = () => new Date(++clock).toISOString();
  const BOOK = 'bk1234567890';
  docs.set(`books/${BOOK}/meta/info`, { data: { name: "Luke’s trips" }, deleted: false, updated_at: ts() });
  const role = opts.role || 'owner';
  const me = () => ({ id: UID, name: 'Luke', home: BOOK, books: [{ id: BOOK, name: "Luke’s trips", role }], plan: 'free', unlimited: false, weekly_limit: 10, imports_left: 7 });
  const parent = p => p.replace(/\/[^/]+$/, '');
  const phys = p => p;
  const merge = (a, b) => { const out = { ...(a || {}) };
    for (const [k, v] of Object.entries(b || {})) {
      if (v && typeof v === 'object' && v.__delete__ === true) { delete out[k]; continue; }
      out[k] = v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k]) ? merge(out[k], v) : v; }
    return out; };
  const calls = [];
  const shares = new Map(); let shareN = 0;
  const pubs = new Map(); const fareWatch = new Map();   /* published trip ideas: 'book/trip' -> { code, title } */
  const ALLOWED = ['title', 'kind', 'city', 'area', 'country', 'address', 'lat', 'lng', 'geo', 'summary', 'why', 'tips', 'hours', 'cost', 'costNote', 'duration', 'bestTime', 'bookAhead', 'bookingNote', 'website', 'sourceUrl', 'platform', 'photoId', 'photoFit', 'photoCredit'];
  const snap = c => { const pe = [...pubs].find(([, v]) => v.code === c); if (pe) return pubSnap(pe); const e = [...shares].find(([, v]) => v === c); if (!e) return null; return snapOf(e); };
  const snapOf = e => { const [book, trip] = e[0].split('/');
    const d = docs.get(`books/${book}/trips/${trip}`); if (!d || d.deleted) return null; const t = d.data, places = {};
    const ids = [...Object.values(t.items || {}).map(i => i && i.placeId), ...Object.values(t.stays || {})].filter(Boolean);
    for (const id of ids) { const pd = docs.get(`books/${book}/places/${id}`); if (pd && !pd.deleted) places[id] = Object.fromEntries(Object.entries(pd.data).filter(([k]) => ALLOWED.includes(k))); }
    const items = {}; for (const [k, v] of Object.entries(t.items || {})) { if (!v || (v.placeId && !places[v.placeId]) || (!v.placeId && !v.text)) continue; items[k] = Object.fromEntries(Object.entries({ day: v.day, order: v.order, placeId: v.placeId, time: v.time, text: v.text, end: /^\d\d:\d\d$/.test(v.end || '') ? v.end : undefined, icon: v.icon }).filter(([, x]) => x != null)); }
    const stays = Object.fromEntries(Object.entries(t.stays || {}).filter(([, v]) => places[v]));
    const journal = {}; if (t.journalShared === true) for (const [k, v] of Object.entries(t.journal || {})) { if (!v || typeof v !== 'object') continue; journal[k] = Object.fromEntries(Object.entries({ day: v.day, at: v.at, text: v.text, photos: Array.isArray(v.photos) ? v.photos.slice(0, 8) : undefined, placeId: places[v.placeId] ? v.placeId : undefined }).filter(([, x]) => x != null)); }
    return { book, places, trip: { name: t.name, destination: t.destination, start: t.start, end: t.end, nDays: t.nDays, notes: t.notes, items, stays, ...(Object.keys(journal).length ? { journal } : {}), ...(t.maybe === true ? { maybe: true } : {}) } }; };
  /* like ns_share_snapshot for a published trip: dates become Day 1, Day 2…; no notes, journal or maybe; its own title */
  const pubSnap = ([key, v]) => { const s = snapOf([key]); if (!s) return null;
    const t = s.trip, dm = {};
    if (/^\d{4}-\d\d-\d\d$/.test(t.start || '') && /^\d{4}-\d\d-\d\d$/.test(t.end || '') && t.end >= t.start) { const d = new Date(t.start + 'T12:00:00Z'); let n = 0;
      while (d.toISOString().slice(0, 10) <= t.end && n < 45) { dm[d.toISOString().slice(0, 10)] = 'd' + (++n); d.setUTCDate(d.getUTCDate() + 1); }
      t.items = Object.fromEntries(Object.entries(t.items).map(([k, it]) => [k, dm[it.day] ? { ...it, day: dm[it.day] } : it]));
      t.stays = Object.fromEntries(Object.entries(t.stays).filter(([k]) => dm[k]).map(([k, x]) => [dm[k], x])); t.nDays = n; }
    const { start, end, journal, notes, maybe, ...rest } = t; return { book: s.book, places: s.places, trip: { ...rest, name: v.title || t.name }, pub: true }; };
  const rpc = (fn, a) => {
    calls.push(fn);
    const w = ['ns_set', 'ns_update', 'ns_delete', 'ns_photo_put', 'ns_photo_thumb_put', 'ns_file_put', 'ns_file_delete', 'ns_file_delete_trip'].includes(fn);
    if (w && role === 'viewer') return [403, { message: 'read_only' }];
    switch (fn) {
      case 'ns_bootstrap': case 'ns_me': return [200, me()];
      case 'ns_now': return [200, ts()];
      case 'ns_get': { const d = docs.get(a.p); return [200, d && !d.deleted ? d.data : null]; }
      case 'ns_list': return [200, [...docs].filter(([p, d]) => parent(p) === a.par && !d.deleted).map(([path, d]) => ({ path, data: d.data, updated_at: d.updated_at }))];
      case 'ns_set': docs.set(a.p, { data: a.d, deleted: false, updated_at: ts() }); return [200, null];
      case 'ns_update': { const d = docs.get(a.p); if (!d || d.deleted) return [400, { message: 'not_found' }]; d.data = merge(d.data, a.d); d.updated_at = ts(); return [200, null]; }
      case 'ns_delete': { docs.set(a.p, { data: {}, deleted: true, updated_at: ts() }); return [200, null]; }
      case 'ns_changes': return [200, [...docs].filter(([, d]) => d.updated_at > a.since).sort((x, y) => x[1].updated_at < y[1].updated_at ? -1 : 1).map(([path, d]) => ({ path, parent: parent(path), data: d.data, deleted: d.deleted, updated_at: d.updated_at }))];
      case 'ns_photo_put': photos.set(a.pid, a.pdata); return [200, null];
      case 'ns_file_put': if (!/^data:(application\/pdf|image\/)/.test(a.fdata)) return [400, { message: 'bad_type' }]; files.set(a.fid, { trip: a.trip, data: a.fdata }); calls.push('file_put'); return [200, null];
      case 'ns_file_get': calls.push('file_get:' + a.fid); return [200, (files.get(a.fid) || {}).data || null];
      case 'ns_file_delete': files.delete(a.fid); return [200, null];
      case 'ns_file_delete_trip': for (const [k, v] of [...files]) if (v.trip === a.trip) files.delete(k); return [200, null];
      case 'ns_delete_me': if (a.confirm !== 'delete my account') return [400, { message: 'confirm' }]; calls.push('delete_me'); be_deleted.v = true; return [200, null];
      case 'ns_geo_search': { calls.push('geo:' + a.q); const G = [
          { id: 'wQ48435', kind: 'see', name: 'Sagrada Família', city: 'Barcelona', region: 'Catalonia', country: 'Spain', cc: 'ES', lat: 41.40361, lng: 2.17444, approx: false, about: "Barcelona's most famous attraction, Gaudí's unfinished basilica.", url: 'https://sagradafamilia.org/', hours: 'Daily 9:00-20:00', price: '€26', address: 'Carrer de Mallorca, 401', wd: 'Q48435', img: 'SF maig 2026.jpg', src: 'Barcelona/Eixample' },
          { id: 'g3128760', kind: 'city', name: 'Barcelona', city: 'Barcelona', region: 'Catalonia', country: 'Spain', cc: 'ES', lat: 41.38879, lng: 2.15899, approx: false, about: '', url: '', hours: '', price: '', address: '', wd: '', img: '', src: '' },
          { id: 'v1', kind: 'eat', name: 'Sagardi', city: 'Barcelona', region: 'Catalonia', country: 'Spain', cc: 'ES', lat: 41.38, lng: 2.18, approx: true, about: 'Basque pintxos bar.', url: '', hours: '', price: '€€', address: '', wd: '', img: '', src: 'Barcelona/Ciutat Vella' }];
        const q = String(a.q || '').toLowerCase();
        if (/^things to do in barcelona/.test(q)) return [200, { area: { name: 'Barcelona', kind: 'city', country: 'Spain', cc: 'ES' }, results: [G[0]] }];
        return [200, { results: /^sag/.test(q) ? G : G.filter(g => g.name.toLowerCase().includes(q)) }]; }
      case 'ns_create_invite': { const c = 'inv' + (invites.length + 1) + 'x7Kq2'; invites.push({ code: c, role: a.as_role, uses: 0, max_uses: a.uses || 25, expires_at: new Date(Date.now() + (a.days || 14) * 864e5).toISOString() }); calls.push('invite:' + a.as_role); return [200, c]; }
      case 'ns_list_invites': return [200, invites];
      case 'ns_revoke_invite': { const i = invites.findIndex(x => x.code === a.c); if (i >= 0) invites.splice(i, 1); return [200, null]; }
      case 'ns_invite_info': return [200, opts.inviteInfo || null];
      case 'ns_join': calls.push('join:' + a.c); return [200, null];
      case 'ns_set_role': calls.push('role:' + a.member + ':' + a.new_role); return [200, null];
      case 'ns_remove_member': calls.push('remove:' + a.member); return [200, null];
      case 'ns_photo_get': calls.push('photo_full:' + a.pid); return [200, photos.get(a.pid) || null];
      case 'ns_photo_thumb': calls.push('photo_thumb:' + a.pid); return [200, thumbs.get(a.pid) || null];
      case 'ns_photo_thumb_put': if (!/^data:image\/(jpeg|webp);base64,/.test(a.pthumb || '')) return [400, { message: 'bad_thumb' }]; if (!thumbs.has(a.pid)) thumbs.set(a.pid, a.pthumb); calls.push('thumb_put:' + a.pid); return [200, null];
      case 'ns_photo_nothumb': return [200, [...photos.keys()].filter(k => !thumbs.has(k))];
      case 'ns_names': return [200, Object.fromEntries((a.ids || []).map(i => [i, i === UID ? 'Luke' : 'Mary']))];
      case 'ns_set_name': return [200, null];
      case 'ns_trip_share_get': return [200, shares.get(a.book + '/' + a.trip) || null];
      case 'ns_share_trip': { const k = a.book + '/' + a.trip; if (!shares.has(k)) shares.set(k, 'sharecode' + (++shareN) + 'abcdefghijklmn'); return [200, shares.get(k)]; }
      case 'ns_unshare_trip': shares.delete(a.book + '/' + a.trip); return [200, null];
      case 'ns_fare_watch_get': return [200, fareWatch.get(a.book + '/' + a.trip) || null];
      case 'ns_fare_watch_set': { const w = a.w || {}; const v = { o: w.o, d: w.d, o_name: w.o_name, d_name: w.d_name, depart: w.depart, ret: w.ret, month: w.month, nights: w.nights, cur: w.cur, first: w.price, low: w.price, last: w.price, url: w.url, checked: new Date().toISOString() };
        Object.keys(v).forEach(k => v[k] == null && delete v[k]); fareWatch.set(a.book + '/' + a.trip, v); calls.push('watch:' + (w.month || w.depart)); return [200, v]; }
      case 'ns_fare_watch_off': fareWatch.delete(a.book + '/' + a.trip); calls.push('unwatch'); return [200, null];
      case 'ns_trip_public_get': { const v = pubs.get(a.book + '/' + a.trip); return [200, v ? { code: v.code, title: v.title, hidden: false } : null]; }
      case 'ns_publish_trip': { const k = a.book + '/' + a.trip, t = (docs.get(`books/${a.book}/trips/${a.trip}`) || {}).data || {};
        if (new Set(Object.values(t.items || {}).map(i => i && i.placeId).filter(Boolean)).size < 3) return [400, { message: 'too_small' }];
        if (String(a.title || '').trim().length < 3) return [400, { message: 'needs_title' }];
        const v = pubs.get(k) || { code: 'pubcode' + (++shareN) + 'abcdefghijklmn' }; v.title = String(a.title).trim().slice(0, 80); pubs.set(k, v); calls.push('publish:' + v.title); return [200, v.code]; }
      case 'ns_unpublish_trip': pubs.delete(a.book + '/' + a.trip); calls.push('unpublish'); return [200, null];
      case 'ns_public_trips': { const w = String(a.q || '').toLowerCase().trim(); const out = [];
        for (const e of pubs) { const s = pubSnap(e); if (!s) continue; const P = Object.values(s.places), np = new Set(Object.values(s.trip.items).map(i => i.placeId).filter(Boolean)).size; if (np < 3) continue;
          const ctry = [...new Set(P.map(p => p.country).filter(Boolean))];
          if (w && ![s.trip.name, s.trip.destination, ...ctry, ...P.map(p => p.city)].join(' ').toLowerCase().includes(w)) continue;
          out.push({ code: e[1].code, name: s.trip.name, destination: s.trip.destination, days: s.trip.nDays, places: np, countries: ctry, cover: (P.find(p => p.photoId) || {}).photoId }); }
        return [200, out]; }
      case 'ns_push_subscribe': { push.subs = push.subs.filter(x => x.endpoint !== a.endpoint).concat([a]); return [200, null]; }
      case 'ns_push_unsubscribe': { push.subs = push.subs.filter(x => x.endpoint !== a.endpoint); if (!push.subs.length) push.alerts = []; return [200, null]; }
      case 'ns_push_schedule': { push.alerts = a.alerts; push.schedules++; return [200, a.alerts.length]; }
      case 'ns_shared_trip': { const s = snap(a.c); if (!s) return [200, null]; const { book, ...rest } = s; return [200, rest]; }
      case 'ns_shared_photo': { const s = snap(a.c); return [200, s && (Object.values(s.places).some(p => p.photoId === a.pid) || Object.values(s.trip.journal || {}).some(e => (e.photos || []).includes(a.pid))) ? photos.get(a.pid) || null : null]; }
      case 'ns_copy_trip': { const s = snap(a.c); if (!s) return [400, { message: 'not_found' }]; const tid = 'tcopy' + (++shareN);
        const { journal: _j, ...plan } = s.trip; docs.set(`books/${a.book}/trips/${tid}`, { data: { ...plan, packing: {}, addedBy: UID, createdAt: Date.now(), name: s.trip.name + (s.book === a.book ? ' (copy)' : '') }, deleted: false, updated_at: ts() }); calls.copied = tid; return [200, tid]; }
      default: return [200, null];
    }
  };
  const claude = body => {
    calls.push('claude:' + (body.ping ? 'ping' : body.photos ? 'photos' : body.fast ? 'draft' : body.web ? 'full' : 'plain'));
    if (body.ping) return [200, { ok: true }];
    if ((body.web || body.fast) && !body.import_id && !body.photos && !body.geocode) return [400, { code: 'refresh_needed', message: 'Please refresh Next Stop to update it, then try again.' }];   /* like the real function */
    if (body.geocode) { calls.push('geocode'); const T = { lagos: [37.1, -8.67], lagoa: [37.09, -8.45], sintra: [38.79, -9.39], lisbon: [38.72, -9.14], 'pinhão': [41.19, -7.55], positano: [40.63, 14.48], agerola: [40.63, 14.54], florence: [43.77, 11.25], 'hvolsvöllur': [63.75, -20.22], 'kópavogur': [64.11, -21.9], 'big sur': [36.27, -121.8], 'los angeles': [34.05, -118.24], 'yosemite valley': [37.74, -119.59], springdale: [37.19, -112.99], naples: [40.85, 14.27] };
      return [200, { places: body.geocode.map(a => { const q = a.q.join(' ').toLowerCase(); const k = Object.keys(T).find(c => q.includes(c)); let h = 0; for (const ch of a.id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
        return k ? { id: a.id, lat: T[k][0] + ((h % 100) - 50) / 3000, lng: T[k][1] + ((h >> 7) % 100 - 50) / 3000, exact: true, src: 'osm' } : null; }).filter(Boolean), tried: body.geocode.map(a => a.id) }]; }
    if (body.photos) { if (!body.place || /Feira/.test(body.place)) return [200, { photos: [], imports_left: 6 }];
      const P = require('./fixtures/photos.json'); let h = 0; for (const c of body.place) h = (h * 31 + c.charCodeAt(0)) >>> 0;
      (calls.photoReqs = calls.photoReqs || []).push(body.photos || []); return [200, { photos: [{ page: 'https://commons.wikimedia.org/wiki/File:' + h + '.jpg', site: 'Wikimedia Commons', credit: 'Jane Doe · CC BY-SA 4.0 · Wikimedia Commons', media_type: 'image/jpeg', data: P[h % P.length], w: 800, h: 600, fit: 'fill' }], imports_left: 6 }]; }
    if (body.fares) { calls.push('fares:' + (body.fares.from || 'ping'));
      if (opts.faresOff) return [200, { on: false }];
      if (!body.fares.from) return [200, { on: true }];
      if (/nowhere/i.test(body.fares.from)) return [200, { on: true, error: 'from' }];
      if (/tampa/i.test(body.fares.from)) return [200, { on: true, from: { code: 'TPA', name: 'Tampa', country: 'United States' }, to: { code: 'LIS', name: 'Lisbon', country: 'Portugal' }, cur: 'USD', nights: 5, months: [], dates: null, search: 'https://www.aviasales.com/search/TPA1502LIS20021?marker=123456' }];
      calls.fares = body.fares;
      const now = new Date(), months = [...Array(12)].map((_, i) => { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 1)), m = d.toISOString().slice(0, 7);
        return { m, price: [620, 540, 498, 455, 470, 560, 690, 720, 610, 520, 480, 590][d.getUTCMonth()], depart: m + '-08', ret: m + '-15', url: 'https://www.aviasales.com/search/BOS0801LIS1501?marker=123456', transfers: 1 }; });
      return [200, { on: true, from: { code: 'BOS', name: 'Boston', country: 'United States' }, to: { code: 'LIS', name: 'Lisbon', country: 'Portugal' }, cur: body.fares.cur || 'USD', nights: body.fares.nights || 7,
        months, dates: body.fares.depart ? { price: 512, depart: body.fares.depart, ret: body.fares.ret, url: 'https://www.aviasales.com/search/dates?marker=123456', airline: 'TP', transfers: 0 } : null }]; }
    if (body.tours) { calls.push('tours:' + (body.tours.url ? 'link' : body.tours.q));
      if (be_toursOff()) return [200, { on: false, tours: [] }];
      const T = (code, title, price, rating, reviews, minutes, img) => ({ code, title, summary: title + ': a guided day with hotel pickup.', image: 'https://media.tours.test/' + img + '.jpg', rating, reviews, minutes, maxMinutes: null, price, currency: 'EUR', url: 'https://www.viator.com/tours/Lisbon/' + code + '/d538-' + code + '?pid=P00TEST&mcid=42383&medium=api', freeCancel: true });
      if (body.tours.url) return [200, { on: true, tours: [T('7777P1', 'Lisbon Food and Wine Walking Tour', 79, 4.9, 2210, 210, 'd')] }];
      return [200, { on: true, tours: [T('5050P12', 'Sintra and Pena Palace Small-Group Tour from Lisbon', 89, 4.8, 3412, 480, 'a'), T('2231P4', 'Pena Palace Skip-the-Line Ticket with Audio Guide', 24, 4.5, 905, 120, 'b'), T('9910P1', 'Sintra, Cascais and Cabo da Roca Full-Day Tour', 65, 4.9, 12034, 540, 'c')] }]; }
    if (/viator\.com\/tours/.test(body.link || '')) return [200, { text: JSON.stringify({ source: 'A Viator tour', places: [{ title: 'Lisbon Food and Wine Walking Tour', kind: 'Activity', city: 'Lisbon', area: 'Lisbon area', country: 'Portugal', summary: 'A guided day trip.', why: ['Easy'], tips: ['Bring water'], cost: '$$', duration: '8 hours', bestTime: 'Spring', bookAhead: true }] }), imports_left: 5 }];
    const p = body.prompt || '';
    if (/Estimate what this trip will cost/.test(p)) { calls.estimate = p; return [200, { text: JSON.stringify({ flights: 1400, night: 150, food: 120, around: 30, fun: 50, other: 120, months: [1.3, 1.3, 1.25, 0.8, 0.8, 1.1, 1.35, 1.35, 1.0, 0.95, 0.8, 1.0], note: 'Round-trip economy from Boston and a 3-star hotel in Alfama.' }), imports_left: 6 }]; }
    const base = { kind: 'Beach', city: 'Lagos', area: 'Algarve', country: 'Portugal' };
    if (/typed this into the search box/.test(p)) {
      const Q = (title, kind, city, area, country) => ({ title, kind, city, area, country, summary: title + ' is worth the trip.', why: ['Iconic'], tips: ['Go early'], cost: '$$', duration: 'Full day', bestTime: 'Spring', bookAhead: false });
      if (/search box of a travel app: "Mount Everest/i.test(p)) return [200, { text: JSON.stringify({ source: 'Mount Everest', places: [Q('Mount Everest Base Camp trek', 'Outdoors', 'Lukla', 'Khumbu', 'Nepal')] }), imports_left: 3 }];
      if (/search box of a travel app: "Naples/.test(p)) { calls.steer = /filtered the app to Food & drink/.test(p); return [200, { text: JSON.stringify({ source: 'Food in Naples', places: [Q('L’Antica Pizzeria da Michele', 'Food & drink', 'Naples', 'Campania', 'Italy'), Q('Gino e Toto Sorbillo', 'Food & drink', 'Naples', 'Campania', 'Italy'), Q('Naples Cathedral', 'Sight', 'Naples', 'Campania', 'Italy')] }), imports_left: 3 }]; }
      if (/They already have these/.test(p)) return [200, { text: JSON.stringify({ source: 'Best beaches in Bali', places: [Q('Padang Padang Beach', 'Beach', 'Pecatu', 'Bali', 'Indonesia'), Q('Balangan Beach', 'Beach', 'Jimbaran', 'Bali', 'Indonesia'), Q('Kelingking Beach', 'Beach', 'Nusa Penida', 'Bali', 'Indonesia')] }), imports_left: 3 }];
      if (/asdfgh/.test(p)) return [200, { text: JSON.stringify({ error: 'That doesn’t look like a place or a travel idea.' }), imports_left: 3 }];
      return [200, { text: JSON.stringify({ source: 'Best beaches in Bali', places: [Q('Padang Padang Beach', 'Beach', 'Pecatu', 'Bali', 'Indonesia'), Q('Nusa Dua Beach', 'Beach', 'Nusa Dua', 'Bali', 'Indonesia'), Q('Diamond Beach', 'Beach', 'Nusa Penida', 'Bali', 'Indonesia')] }), imports_left: 3 }];
    }
    if (/pasted a message into a travel app/.test(p)) { calls.message = p;
      const M = (title, kind, city) => ({ title, kind, city, area: 'Campania', country: 'Italy', summary: title + ' came recommended.', why: ['A friend says so'], tips: ['Go early'], cost: '$', duration: '1 hour', bestTime: 'Evening', bookAhead: false });
      return [200, { text: JSON.stringify({ source: 'Naples tips from the group chat', places: [M('L’Antica Pizzeria da Michele', 'Food & drink', 'Naples'), M('Spaccanapoli', 'Sight', 'Naples'), M('Gino e Toto Sorbillo', 'Food & drink', 'Naples')].filter(x => !/only want Food/.test(p) || x.kind === 'Food & drink') }), imports_left: 3 }]; }
    if (/Find EVERY distinct place/.test(p)) {
      if (/frames from the video itself/.test(p)) { calls.video = { prompt: p, images: (body.images || []).map(i => ({ type: i.media_type, size: i.data.length, data: i.data })) };
        const V = (title, city) => ({ title, kind: 'Food & drink', city, area: 'Lazio', country: 'Italy', summary: title + ' was in the video.', why: ['Shown in the reel'], tips: ['Go early'], cost: '$', duration: '1 hour', bestTime: 'Evening', bookAhead: false });
        return [200, { text: JSON.stringify({ source: 'Rome food reel (from the video)', places: [V('Giolitti', 'Rome'), V('Pizzarium', 'Rome'), V('Roscioli', 'Rome')] }), imports_left: 4 }]; }
      if (/unreadable/.test(p) && !/Caption/.test(p)) return [200, { text: JSON.stringify({ error: 'Facebook showed a login page instead of the reel, and searching for it found nothing.' }), imports_left: 5 }];
      const P = (title, kind, city, area, country, extra) => ({ title, kind, city, area, country, basedOn: ['https://guide.example/12-places'], summary: title + ' is worth the trip.', why: ['Beautiful'], tips: ['Go early'], cost: '$', duration: '2 hours', bestTime: 'Spring', bookAhead: false, ...(extra || {}) });
      if (/maps\.app\.goo\.gl/.test(p)) { calls.gmaps = p; return [200, { text: JSON.stringify({ source: 'Rome food (Google Maps list)', places: [
        P('Da Enzo al 29', 'Food & drink', 'Rome', 'Lazio', 'Italy', { lat: 41.8886, lng: 12.4775 }), P('Roscioli', 'Food & drink', 'Rome', 'Lazio', 'Italy', { lat: 41.8939, lng: 12.4729 }), P('Trapizzino', 'Food & drink', 'Rome', 'Lazio', 'Italy', { lat: 41.8786, lng: 12.4741 }) ] }), imports_left: 4 }]; }
      if (/usa-roadtrip/.test(p)) return [200, { text: JSON.stringify({ source: 'California & Utah road trip (TikTok)', places: [
        P('McWay Falls', 'Outdoors', 'Big Sur', 'California', 'United States'), P('Bixby Creek Bridge', 'Sight', 'Big Sur', 'California', 'United States'),
        P('Griffith Observatory', 'Sight', 'Los Angeles', 'California', 'United States'), P('Grand Central Market', 'Food & drink', 'Los Angeles', 'California', 'United States'),
        P('Tunnel View', 'Sight', 'Yosemite Valley', 'California', 'United States'), P('Angels Landing', 'Outdoors', 'Springdale', 'Utah', 'United States') ] }), imports_left: 4 }];
      return [200, { text: JSON.stringify({ source: /facebook/.test(p) ? 'Europe summer bucket list (Facebook reel)' : '10 places for a Europe summer (TikTok)', places: [
        P('Praia do Camilo', 'Beach', 'Lagos', 'Algarve', 'Portugal'), P('Benagil Cave', 'Outdoors', 'Lagoa', 'Algarve', 'Portugal', { bookAhead: true }),
        P('Pena Palace', 'Sight', 'Sintra', 'Lisbon area', 'Portugal'), P('Time Out Market', 'Food & drink', 'Lisbon', 'Lisbon area', 'Portugal'),
        P('Douro Valley wine tour', 'Activity', 'Pinhão', 'Douro Valley', 'Portugal'),
        P('Positano', 'Sight', 'Positano', 'Amalfi Coast', 'Italy'), P('Path of the Gods', 'Outdoors', 'Agerola', 'Amalfi Coast', 'Italy'),
        P('Duomo di Firenze', 'Sight', 'Florence', 'Tuscany', 'Italy'), P('Seljalandsfoss', 'Outdoors', 'Hvolsvöllur', 'South Coast', 'Iceland'),
        P('Sky Lagoon', 'Activity', 'Kópavogur', 'Reykjavík area', 'Iceland') ] }), imports_left: 5 }];
    }
    if (/Read these travel booking confirmations/.test(p)) { calls.bookPrompt = p;
      if (/nothing booked here/.test(p)) return [200, { text: JSON.stringify({ bookings: [] }) }];
      return [200, { text: JSON.stringify({ bookings: [
        { type: 'flight', title: 'Flight TP 1350 London → Lisbon', place: '', date: '2027-09-09', time: '18:00', endDate: '2027-09-09', endTime: '20:45', conf: 'ABC123', link: 'https://www.flytap.com/manage', provider: 'TAP' },
        { type: 'hotel', title: 'Lisboa Plaza Hotel', place: 'Lisboa Plaza Hotel', kind: 'Stay', city: 'Lisbon', country: 'Portugal', lat: 38.7205, lng: -9.1452, date: '2027-09-10', time: '15:00', endDate: '2027-09-12', endTime: '11:00', conf: 'HP-99812', link: '', provider: 'Booking.com' },
        { type: 'restaurant', title: 'Dinner at Time Out Market', place: 'Time Out Market', kind: 'Food & drink', city: 'Lisbon', country: 'Portugal', date: '2027-09-11', time: '20:00', endDate: '', endTime: '', conf: 'TOM-7', link: 'javascript:alert(1)', provider: '' },
        { type: 'activity', title: 'Fado night at Clube de Fado', place: 'Clube de Fado', kind: 'Nightlife', city: 'Lisbon', country: 'Portugal', date: '2027-09-11', time: '21:30', endDate: '2027-09-11', endTime: '23:30', conf: 'CF-12', link: 'https://clube-de-fado.example/b/12', provider: 'GetYourGuide' },
        { type: 'train', title: 'Train Lisbon → Porto', place: '', date: '2027-09-12', time: '10:00', endDate: '2027-09-12', endTime: '13:00', conf: 'CP 4471', link: '', provider: 'CP' } ] }) }]; }
    if (/Quick first draft/.test(p)) return [200, { text: JSON.stringify({ ...base, title: 'Praia do Camilo', summary: 'A small cove beach under golden cliffs.', why: ['Turquoise water'], tips: ['Go early'], cost: 'Free', duration: '2–3 hours', bestTime: 'Morning', bookAhead: false }), imports_left: 6 }];
    if (/filling in a saved idea/.test(p)) {
      if (/Pastéis/.test(p)) return [200, { text: JSON.stringify({ title: 'Pastéis de Belém', kind: 'Food & drink', city: 'Lisbon', area: 'Belém', country: 'Portugal', summary: 'The original custard tart bakery, since 1837.', why: ['The original pastel de nata'], tips: ['Sit inside, the takeaway line is longer'], cost: '$', duration: '45 minutes', bestTime: 'Weekday mornings', bookAhead: false, hours: '8:00–21:00', address: 'R. de Belém 84-92, Lisboa', website: 'https://pasteisdebelem.pt', basedOn: ['https://pasteisdebelem.pt'] }) }];
      if (/Pena/.test(p)) return [200, { text: JSON.stringify({ title: 'Pena Palace', kind: 'Sight', city: 'Sintra', area: 'Sintra hills', country: 'Portugal', summary: 'A candy-colored romantic palace on a hilltop.', why: ['Unreal colors', 'Views to the coast'], tips: ['Book the first timed slot'], cost: '$$', costNote: '€20 palace and park', duration: 'Half day', bestTime: 'Opening time', bookAhead: true, bookingNote: 'Timed tickets sell out in summer', basedOn: ['https://www.parquesdesintra.pt'] }) }];
      return [200, { text: JSON.stringify({ ...base, title: 'Praia do Camilo', summary: 'A small sandy cove reached by a long wooden staircase down the cliffs, a few minutes from Ponta da Piedade.', why: ['Turquoise water', 'Sea caves and arches', 'Short walk from town'], tips: ['Arrive before 10am in summer', 'Bring water shoes', 'Walk on to Ponta da Piedade for sunset'], cost: 'Free', costNote: '', duration: '2–3 hours', bestTime: 'Mornings, May to October', bookAhead: false, address: 'Estrada da Ponta da Piedade, Lagos', website: '', inferred: true, basedOn: ['https://www.visitalgarve.pt/en/'] }) }];
    }
    if (/Compare these trip options/.test(p)) {
      calls.cmpPrompt = p; const ids = [...p.matchAll(/Trip "([^"]+)"/g)].map(m => m[1]);
      return [200, { text: JSON.stringify({ trips: Object.fromEntries(ids.map((id, i) => [id, { goodFor: i ? 'Beaches and slow days by the sea' : 'Food, history and easy walking', watchOut: i ? 'Long drives between towns' : 'Pena Palace sells out: book early', timing: i ? 'Warm in June, busy in August' : 'Mild in May, before the crowds' }])), verdict: 'Pick the city trip for food and history on foot; pick the coast for beaches and a slower pace.' }) }];
    }
    if (/Plan one day of a trip/.test(p)) {
      calls.dayPrompt = p;
      const sec = p.split('Places to schedule')[1].split('Rules:')[0];
      const keys = [...sec.matchAll(/\n(i[a-z0-9]+): /g)].map(m => m[1]);
      const fixedFrom = /Fixed plans/.test(p) ? [...p.split('Fixed plans')[1].split('Places to schedule')[0].matchAll(/(\d\d:\d\d)(?:–(\d\d:\d\d))?/g)].map(m => m[2] || m[1]) : [];
      let at = 9 * 60; const late = fixedFrom.filter(x => x < '12:00').sort().pop(); if (late) at = Math.max(at, +late.slice(0, 2) * 60 + +late.slice(3) + 60);
      const hh = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
      const stops = [], leftOut = [];
      keys.forEach((k, i) => { if (i >= 4) { leftOut.push(k); return; } if (at >= 12 * 60 && at < 13 * 60 + 30) at = 13 * 60 + 30; stops.push({ key: k, time: hh(at), end: hh(at + 75) }); at += 105; });
      return [200, { text: JSON.stringify({ stops, leftOut, breaks: [{ time: '12:15', end: '13:15', text: 'Lunch near Belém' }], note: 'A gentle start after you land, Belém in the morning, lunch nearby, then the afternoon stops.' }) }];
    }
    if (/Add practical details for these saved places/.test(p)) { calls.detailPrompt = p; const n = [...p.matchAll(/\n(\d+): /g)].map(m => +m[1]);
      return [200, { text: JSON.stringify({ places: n.map(i => ({ i, why: ['Worth it (details)'], tips: ['Go early (details)'], hours: '9:00–18:00', bestTime: 'Spring' })) }) }]; }
    if (/Plan the days of a trip/.test(p)) {
      const keys = [...p.matchAll(/"(\d{4}-\d{2}-\d{2}|d\d+)" = Day/g)].map(m => m[1]);
      const places = [...p.matchAll(/\n(i[a-z0-9]+): [^|]*\| ([^|]*?) \|/g)].map(m => ({ k: m[1], r: m[2] }));
      const regs = [...new Set(places.map(x => x.r))]; calls.planPrompt = p;
      const days = {}; let d = 0; for(const r of regs){ const here = places.filter(x => x.r === r); here.forEach((x, n) => { const day = keys[Math.min(keys.length - 1, d + Math.floor(n / 2))]; (days[day] = days[day] || []).push({ key: x.k, time: n % 2 ? '14:00' : '09:30' }); }); d += Math.ceil(here.length / 2); }
      return [200, { text: JSON.stringify({ days, unscheduled: [], note: regs.length > 1 ? regs.join(', then ') + ', so you never double back. Each day stays in one region.' : 'Sintra gets its own day; Lisbon and Belém go together.' }) }];
    }
    if (/packing list/.test(p)) return [200, { text: JSON.stringify({ items: [{ text: 'Passport', cat: 'Documents & money' }, { text: 'Type F plug adapter', cat: 'Tech' }, { text: 'Water shoes', cat: 'Gear' }, { text: 'Sunscreen SPF 50', cat: 'Toiletries' }, { text: 'Light rain jacket', cat: 'Clothes' }] }) }];
    return [200, { text: '{}' }];
  };
  return { docs, photos, thumbs, files, deleted: be_deleted, rpc, claude, calls, BOOK, shares, push, fareWatch };
}
async function install(context, be, opts = {}) {
  await context.route('**/*.supabase.co/**', async route => {
    const req = route.request(); const url = new URL(req.url());
    if (be.offline) { be.offlineHits = (be.offlineHits || 0) + 1; return route.abort('internetdisconnected'); }
    let body = {}; try { body = JSON.parse(req.postData() || '{}'); } catch {}
    const json = (s, o) => route.fulfill({ status: s, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(o) });
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
    if (url.pathname.startsWith('/rest/v1/rpc/')) { const [s, o] = be.rpc(url.pathname.split('/').pop(), body); return json(s, o); }
    if (url.pathname === '/auth/v1/user') return json(200, { id: UID, email: 'test@example.com', user_metadata: { name: 'Luke' } });
    if (url.pathname.startsWith('/auth/v1/')) return json(200, {});
    if (url.pathname === '/functions/v1/ns-push') {
      if (body.op === 'key') return json(200, { key: 'BE3lUl97wEMImbKoJM_hL0TIQ4nAiUvAlSXOfUN32T3ltSjYwv572adn2DJJwF3wBvpoTowT82c3jjEye81uH3s' });
      if (body.op === 'test') { be.push.tests++; return json(200, { phones: be.push.subs.length, sent: be.push.subs.length, results: [] }); }
      return json(400, { error: 'unknown op' }); }
    if (url.pathname === '/functions/v1/ns-claude') { const [s, o] = be.claude(body); await new Promise(r => setTimeout(r, be.delay || 300)); return json(s, o); }
    return json(404, {});
  });
  { const P = require('./fixtures/photos.json'); await context.route(/media\.tours\.test/, r => r.fulfill({ status: 200, contentType: 'image/jpeg', body: Buffer.from(P[r.request().url().charCodeAt(r.request().url().length - 5) % P.length], 'base64') })); }
  await context.route(/api\.open-meteo\.com/, r => { const u = new URL(r.request().url()), wx = be.wx || {}; be.wxCalls = (be.wxCalls || 0) + 1;
    const days = []; for (let d = new Date(u.searchParams.get('start_date') + 'T12:00:00Z'); d.toISOString().slice(0, 10) <= u.searchParams.get('end_date'); d.setUTCDate(d.getUTCDate() + 1)) days.push(d.toISOString().slice(0, 10));
    const W = k => wx[k] || { pop: 10, code: 1 };
    r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({
      daily: { time: days, weather_code: days.map(k => W(k).code), temperature_2m_max: days.map(k => W(k).max ?? 24), temperature_2m_min: days.map(k => W(k).min ?? 16), precipitation_probability_max: days.map(k => W(k).pop), precipitation_sum: days.map(k => W(k).pop >= 60 ? 6 : 0) },
      hourly: { time: days.flatMap(k => [...Array(24)].map((_, h) => k + 'T' + String(h).padStart(2, '0') + ':00')), precipitation_probability: days.flatMap(k => [...Array(24)].map((_, h) => W(k).pop >= 60 && h >= 14 ? W(k).pop : 5)) } }) }); });
  await context.route(/fonts\.(googleapis|gstatic)\.com/, r => r.fulfill({ status: 200, body: '' }));
  const TILE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mN89+5dPQAJGgPQ5xRb0gAAAABJRU5ErkJggg==', 'base64');
  await context.route(/tile\.openstreetmap\.org/, r => r.fulfill({ status: 200, contentType: 'image/png', body: TILE }));
  if (!opts.signedOut) await context.addInitScript(() => {
    if (localStorage.getItem('ns:deleted')) return;   /* the account was just deleted: stay signed out */
    localStorage.setItem('ns:session', JSON.stringify({ access_token: 'tok', refresh_token: 'r', expires_at: Date.now() + 3 * 864e5, user: { id: '11111111-2222-3333-4444-555555555555', email: 'test@example.com' } }));
  });
}
module.exports = { makeBackend, install, UID };
