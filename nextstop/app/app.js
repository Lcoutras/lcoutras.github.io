/* Next Stop: save places and adventures from anywhere, then turn them into trips.
   Data lives in the open trip book (books/<id>/...) through the shim's db, and stays in sync on every device:
     places/<id>  one saved place or adventure
     trips/<id>   a trip: its days (items keyed by id, each with a day and an order) and its packing list */
(() => {
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const view = $('#view');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const newId = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const newImportId = () => 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

const state = { db: null, user: null, assets: null, sample: null, claude: 'checking',
  book: '', bookName: '', role: '', me: '', places: [], trips: [], loadedP: false, loadedT: false,
  findKinds: [], f: { q: '', kinds: [], country: '', status: '', sort: 'place' }, target: {}, stop: {}, shots: [], names: {}, imports: [], pick: {} };
const canWrite = () => state.role && state.role !== 'viewer';
const bdoc = p => state.db.doc('books/' + state.book + '/' + p);
const byId = id => state.places.find(p => p.id === id);
const tripById = id => state.trips.find(t => t.id === id);

/* ---------- small helpers ---------- */
const KINDS = ['Sight', 'Arts & museums', 'Outdoors', 'Beach', 'Food & drink', 'Nightlife', 'Stay', 'Activity', 'Shopping', 'Day trip', 'Other'];
const KIND_ICON = { 'Sight': '🏛️', 'Arts & museums': '🎨', 'Outdoors': '🥾', 'Beach': '🏖️', 'Food & drink': '🍽️', 'Nightlife': '🍸', 'Stay': '🛏️', 'Activity': '🎟️', 'Shopping': '🛍️', 'Day trip': '🚗', 'Other': '📍' };
const COSTS = ['Free', '$', '$$', '$$$', '$$$$'];
const PACK_CATS = ['Clothes', 'Toiletries', 'Documents & money', 'Tech', 'Gear', 'Health', 'Other'];
const kindOf = p => KINDS.includes(p && p.kind) ? p.kind : 'Other';
const hue = s => { let h = 0; for(const c of String(s || 'x')) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
/* a message at the bottom; with an action (Undo) it stays a little longer and can be tapped */
const toast = (t, act) => { const x = $('#toast'); x.textContent = t; x.classList.toggle('act', !!act);
  if(act){ const b = document.createElement('button'); b.type = 'button'; b.textContent = act.label; b.onclick = () => { x.classList.remove('show', 'act'); act.fn(); }; x.append(' ', b); }
  x.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => x.classList.remove('show', 'act'), act ? 6000 : 2600); };
const lines = t => String(t || '').split('\n').map(s => s.replace(/^\s*[-•*]\s*/, '').trim()).filter(Boolean);
const normUrl = u => { u = String(u || '').trim(); if(!u) return ''; if(!/^https?:\/\//i.test(u) && /^[\w-]+(\.[\w-]+)+/.test(u)) u = 'https://' + u; try{ const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.toString() : ''; }catch{ return ''; } };
const safeUrl = u => normUrl(u);
const hostOf = u => { try{ return new URL(u).hostname.replace(/^www\./, ''); }catch{ return ''; } };
const platform = u => { const h = hostOf(u); return /^maps\.app\.goo\.gl$|^goo\.gl$|(^|\.)maps\.google\.|^(www\.)?google\.[a-z.]+$/.test(h) && /goo\.gl|maps/.test(String(u)) ? 'Google Maps' : /tiktok/.test(h) ? 'TikTok' : /instagram/.test(h) ? 'Instagram' : /youtu/.test(h) ? 'YouTube' : /(^|\.)viator\.com$/.test(h) ? 'Viator' : /facebook|fb\.watch/.test(h) ? 'Facebook' : h; };
const walled = u => /^(Facebook|Instagram)$/.test(platform(u || ''));   /* these sometimes hide posts from apps; Claude tries anyway, and the caption is the fallback */
const whereOf = p => { const out = []; for(const x of [p.city, p.area, p.country]) { const v = String(x || '').trim(); if(v && !out.some(o => o.toLowerCase() === v.toLowerCase())) out.push(v); } return out.join(', '); };
const titleKey = t => String(t || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/^(the|a|an)\s+/, "").replace(/[^a-z0-9]+/g, " ").trim();
/* Group places by country, then by region inside each country. Countries and regions with more places come first. */
const regionOf = p => String(p.area || p.city || '').trim();
const abc = (a, b) => titleKey(a).localeCompare(titleKey(b)) || String(a || '').localeCompare(String(b || ''));
function byCountryRegion(list){
  const cs = new Map(), known = new Map();   /* a place with no region joins the region of another place in the same town */
  for(const p of [...list, ...state.places]) if(p.area && p.city) known.set(titleKey(p.country) + '|' + titleKey(p.city), String(p.area).trim());
  for(const [i, p] of list.entries()){ const c = String(p.country || '').trim() || 'Somewhere else', r = String(p.area || '').trim() || known.get(titleKey(p.country) + '|' + titleKey(p.city)) || regionOf(p) || 'Other places';
    const ck = titleKey(c), rk = titleKey(r);
    if(!cs.has(ck)) cs.set(ck, { name: c, regions: new Map(), n: 0 }); const C = cs.get(ck); C.n++;
    if(!C.regions.has(rk)) C.regions.set(rk, { name: r, items: [] }); C.regions.get(rk).items.push({ p, i }); }
  const last = n => /^(Somewhere else|Other places)$/.test(n) ? 1 : 0;
  /* everything in alphabetical order: countries, then states or regions, then the places in each ("Somewhere else" and "Other places" go last) */
  return [...cs.values()].sort((a, b) => last(a.name) - last(b.name) || abc(a.name, b.name))
    .map(C => ({ name: C.name, n: C.n, regions: [...C.regions.values()].sort((a, b) => last(a.name) - last(b.name) || abc(a.name, b.name))
      .map(R => ({ ...R, items: R.items.slice().sort((x, y) => abc(x.p.title, y.p.title)) })) }));
}
const FLAGS = { 'united states': 'US', usa: 'US', 'united kingdom': 'GB', uk: 'GB', england: 'GB', scotland: 'GB', wales: 'GB', portugal: 'PT', spain: 'ES', france: 'FR', italy: 'IT', greece: 'GR', germany: 'DE', japan: 'JP', mexico: 'MX', canada: 'CA', iceland: 'IS', indonesia: 'ID', thailand: 'TH', vietnam: 'VN', croatia: 'HR', switzerland: 'CH', austria: 'AT', netherlands: 'NL', ireland: 'IE', norway: 'NO', australia: 'AU', 'new zealand': 'NZ', peru: 'PE', morocco: 'MA', turkey: 'TR', turkiye: 'TR', 'costa rica': 'CR', brazil: 'BR', argentina: 'AR', chile: 'CL', colombia: 'CO', 'south korea': 'KR', china: 'CN', india: 'IN', egypt: 'EG', 'south africa': 'ZA', philippines: 'PH', malta: 'MT', belgium: 'BE', denmark: 'DK', sweden: 'SE', finland: 'FI', 'czech republic': 'CZ', czechia: 'CZ', hungary: 'HU', poland: 'PL', slovenia: 'SI', montenegro: 'ME', albania: 'AL', cyprus: 'CY', 'united arab emirates': 'AE', jordan: 'JO', 'sri lanka': 'LK', maldives: 'MV', cambodia: 'KH', singapore: 'SG', malaysia: 'MY', taiwan: 'TW', kenya: 'KE', tanzania: 'TZ', jamaica: 'JM', 'puerto rico': 'PR', 'dominican republic': 'DO', bahamas: 'BS', ecuador: 'EC', bolivia: 'BO', guatemala: 'GT', belize: 'BZ', panama: 'PA', cuba: 'CU', estonia: 'EE', latvia: 'LV', lithuania: 'LT', romania: 'RO', bulgaria: 'BG', georgia: 'GE', 'saudi arabia': 'SA', oman: 'OM', qatar: 'QA', israel: 'IL', nepal: 'NP', fiji: 'FJ', 'french polynesia': 'PF', 'vatican city': 'VA', vatican: 'VA', 'holy see': 'VA', 'sint maarten': 'SX', 'saint martin': 'MF', 'st. martin': 'MF', aruba: 'AW', curacao: 'CW', 'curaçao': 'CW', monaco: 'MC', 'san marino': 'SM', andorra: 'AD', liechtenstein: 'LI', luxembourg: 'LU' };
const flagOf = c => { const m = FLAGS[titleKey(c)]; return m ? String.fromCodePoint(...[...m].map(ch => 0x1F1A5 + ch.charCodeAt(0))) + ' ' : ''; };
const mapsQuery = p => p.address ? (p.title ? p.title + ', ' : '') + p.address : [p.title, p.city || p.area, p.country].filter(Boolean).join(', ');
const mapsUrl = p => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(mapsQuery(p));
const dirUrl = p => 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(mapsQuery(p));
const routeUrl = ps => { const q = ps.map(mapsQuery); if(!q.length) return ''; if(q.length === 1) return 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(q[0]);
  const mid = q.slice(1, -1).slice(0, 8); return 'https://www.google.com/maps/dir/?api=1&origin=' + encodeURIComponent(q[0]) + '&destination=' + encodeURIComponent(q[q.length - 1]) + (mid.length ? '&waypoints=' + encodeURIComponent(mid.join('|')) : ''); };

/* dates are kept as YYYY-MM-DD in the traveller's own calendar */
const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const fromIso = s => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
const todayIso = () => iso(new Date());
const fmt = (s, o) => { const d = fromIso(s); return d ? d.toLocaleDateString(undefined, o || { weekday: 'short', month: 'short', day: 'numeric' }) : ''; };
const daysBetween = (a, b) => Math.round((fromIso(b) - fromIso(a)) / 86400000);
function dayKeys(t){
  if(t.start && t.end && fromIso(t.start) && fromIso(t.end) && t.end >= t.start){
    const out = [], d = fromIso(t.start); while(iso(d) <= t.end && out.length < 45){ out.push(iso(d)); d.setDate(d.getDate() + 1); } return out; }
  if(t.nDays === 0 || t.nDays === '0') return [];   /* no days yet: the trip is one list of what you'd like to do */
  const n = Math.max(1, Math.min(30, Number(t.nDays) || 3)); return Array.from({ length: n }, (_, i) => 'd' + (i + 1));
}
/* Planning doesn't need days. A trip can start as a list of things you'd like to do, with no dates or days, and be
   split into days once you know how long you'll go. */
const noDays = t => !dayKeys(t).length;
const listName = t => noDays(t) ? 'Things to do' : 'Not scheduled yet';
/* how much there is to do: each place's time needed (an hour and a half if it doesn't say), and the days that makes
   at a relaxed pace of about five hours of plans a day */
function tripNeeds(t){
  const pids = [...new Set(Object.values(t.items || {}).map(it => it && it.placeId).filter(pid => pid && byId(pid)))];
  const mins = pids.reduce((a, pid) => a + (durMins(byId(pid).duration) ?? 90), 0);
  return { places: pids.length, mins, days: pids.length ? Math.max(1, Math.min(30, Math.ceil(mins / 300))) : 0 };
}
const dayLabel = (t, k) => { const i = dayKeys(t).indexOf(k); if(i < 0) return noDays(t) ? 'Things to do' : 'Not scheduled'; return 'Day ' + (i + 1) + (fromIso(k) ? ' · ' + fmt(k) : ''); };
function tripDates(t){
  if(t.start && t.end) return fmt(t.start, { month: 'short', day: 'numeric' }) + ' – ' + fmt(t.end, { month: 'short', day: 'numeric', year: 'numeric' }) + ' · ' + (t.end === t.start ? '1 day' : (daysBetween(t.start, t.end) + 1) + ' days');
  if(t.start) return 'From ' + fmt(t.start, { month: 'short', day: 'numeric', year: 'numeric' });
  return noDays(t) ? 'No dates or days yet' : dayKeys(t).length + (dayKeys(t).length === 1 ? ' day' : ' days') + ' · dates not set';
}
/* A maybe trip is one you're still deciding on. You plan it like any trip (days, Sort into days, Plan day, notes),
   but it stays out of Booked, has no countdown and no calendar file until you move it there. */
const isMaybe = t => !!(t && t.maybe);
/* a booked trip can be cancelled: it keeps everything and goes into the travel history, marked cancelled */
const isCancelled = t => !!(t && t.cancelled);
/* a plan becomes a booked trip once something on it is booked: a stop with booking details, or a booking cost */
const BOOKING_CATS = ['Flights', 'Stay', 'Transport', 'Activities'];
const hasBooking = t => Object.values(t.items || {}).some(it => it && it.booked) || Object.values(t.costs || {}).some(c => c && !c.settle && c.amount > 0 && BOOKING_CATS.includes(c.cat));
function countdown(t){
  const today = todayIso();
  if(!t.start || isMaybe(t) || isCancelled(t)) return '';
  if(t.end && today > t.end) return 'Back home';
  if(today >= t.start){ const keys = dayKeys(t); const i = keys.indexOf(today); return i >= 0 ? 'Happening now · Day ' + (i + 1) + ' of ' + keys.length : 'Happening now'; }
  const n = daysBetween(today, t.start); return n === 1 ? 'Tomorrow!' : 'In ' + n + ' days';
}

/* ---------- pictures ---------- */
const coverHTML = (p, big) => `<div class="cover${big ? ' big' : ''}" style="--h:${hue(p.title || p.id)}" role="img" aria-label="${esc(p.title || 'Place')}"><div><i aria-hidden="true">${KIND_ICON[kindOf(p)]}</i><span>${esc(p.title || '')}</span></div></div>`;
const thumbHTML = (p, big) => p && p.photoId
  ? `<div class="thumb${p.photoFit === 'whole' ? ' whole' : ''}"><img src="/_blob/${esc(p.photoId)}${big ? '?full' : ''}" alt="${esc(p.title || '')}"></div>`
  : `<div class="thumb">${coverHTML(p || {}, big)}</div>`;
const miniHTML = p => p && p.photoId ? `<img src="/_blob/${esc(p.photoId)}" alt="">` : coverHTML(p || {});

/* ---------- Claude ---------- */
function claudeErr(e){
  const c = e && e.code, m = (e && e.message) || '';
  if(c === 'weekly_limit' || c === 'daily_limit' || c === 'import_calls') return m;
  if(c === 'rate_limited') return 'Claude is busy right now. Try again in a minute.';
  if(c === 'not_configured' || c === 'no_credit') return 'Claude isn’t available right now. You can still type the details in yourself.';
  if(c === 'invalid_json') return 'Claude’s answer couldn’t be read. Try again.';
  if(c === 'unavailable') return 'Couldn’t reach Claude. Check your connection and try again.';
  return m || 'Something went wrong with Claude. Try again.';
}
const SCHEMA = `{"title": the place's real name (or a short name for the adventure, e.g. "Sunrise hike up Mount Batur"),
"kind": one of ${KINDS.map(k => JSON.stringify(k)).join(', ')},
"city": the town or nearest town, "area": for the United States ALWAYS the state's full name (e.g. "California", "Florida"), never a city, county or metro area; elsewhere the country's official first-level region, state or province, never a city or metro area (e.g. "Lazio" for Rome, "Catalonia" for Barcelona, "Community of Madrid" for Madrid, "Attica" for Athens, "Tuscany", "Bali"), spelled the same way for every place in that region, "country": the country, in English, "lat": the place's latitude as a number and "lng": its longitude as a number (the place itself, to 4 decimals; your best estimate if you aren't sure),
"summary": one or two plain sentences on what it is and what you do there,
"why": [up to 3 short reasons it's worth going],
"tips": [up to 4 short practical tips: when to go or arrive, what to bring or wear, what to order, how to beat the crowds, how to get there],
"cost": one of "Free", "$", "$$", "$$$", "$$$$" (per person: $ under 20 US dollars, $$ 20–60, $$$ 60–150, $$$$ more),
"costNote": a short price detail if known, e.g. "€25 entry, under-18s free", or "",
"duration": how long a visit takes, e.g. "1–2 hours", "Half day", "Full day", "2 nights",
"bestTime": the best season, days or time of day, short,
"bookAhead": true if tickets or a reservation are needed or strongly advised, otherwise false,
"bookingNote": short booking advice, or "",
"address": the street address, or "", "hours": short opening hours, or "", "website": the official website URL, or "",
"inferred": true if the post didn't name the place and you worked out what it most likely is,
"basedOn": [up to 3 URLs of the pages you used]}`;
/* A list is found fast with the short form; why, tips, hours and the rest are filled in after saving (detailsFor) */
const LITE_SCHEMA = `{"title": the place's real name, "kind": one of ${KINDS.map(k => JSON.stringify(k)).join(', ')},
"city": the town or nearest town, "area": for the United States ALWAYS the state's full name, never a city or county; elsewhere the country's official first-level region, state or province, never a city (e.g. "Lazio" for Rome, "Catalonia" for Barcelona, "Tuscany"), spelled the same way for every place in that region, "country": in English,
"lat": latitude and "lng": longitude, numbers to 4 decimals (best estimate if unsure),
"summary": ONE short plain sentence on what it is,
"cost": "Free", "$", "$$", "$$$" or "$$$$" per person ($ under 20 US dollars, $$ 20–60, $$$ 60–150, $$$$ more),
"duration": e.g. "1–2 hours", "Half day", "bookAhead": true or false,
"website": the official website URL or "", "inferred": true if the post didn't name it and you worked it out,
"basedOn": [up to 2 URLs you used]}`;
const DRAFT_SCHEMA = `{"title":string,"kind":one of ${KINDS.map(k => JSON.stringify(k)).join(',')},"city":string,"area":string,"country":string,"summary":"one sentence","why":[2 or 3 short reasons],"tips":[2 or 3 short tips],"cost":"Free"|"$"|"$$"|"$$$"|"$$$$","duration":string,"bestTime":string,"bookAhead":boolean}`;
function material(name, url, caption, imgs){
  return `What the person typed: ${name ? '"' + name + '"' : '(nothing)'}
Link: ${url || '(none)'}
${caption ? 'Caption or notes they pasted:\n"""\n' + caption.slice(0, 8000) + '\n"""' : ''}
${attachLine(imgs || [])}`;
}
function askFull(name, url, caption, images, imp){
  const prompt = `You are filling in a saved idea in a travel app: a place, restaurant, stay, experience or adventure someone wants to go to. Work out exactly what it is, then describe it for planning a trip.
${material(name, url, caption, images)}
TikTok, Instagram and Facebook pages usually can't be read directly. Use what the person typed, the caption, the screenshots and any words in the link to identify the place, then look it up.
Return ONLY a JSON object with these keys:
${SCHEMA}
Only if nothing at all identifies a place, return {"error": "short reason"} (for example a social media link with no name, caption or screenshot).`;
  const opts = { web: true, importId: imp }; if(images.length) opts.images = images.slice(0, 10);
  return state.sample.json(prompt, opts).catch(async e => { if(e && e.code === 'rate_limited'){ await sleep(20000); return state.sample.json(prompt, opts); } throw e; });
}
function askDraft(name, url, caption, imp){
  return state.sample.json(`Quick first draft for a travel app of this place or adventure.
${material(name, url, caption, 0)}
Return ONLY compact JSON, no extra text: ${DRAFT_SCHEMA}
If you can't tell what place it is, return {"error":"unknown"}.`, { fast: true, importId: imp });
}
/* US places are grouped by state, so "area" must be a state: fix "FL", or a city put where the state goes, using the address */
const US_STATES = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', PR: 'Puerto Rico' };
const STATE_NAMES = new Map(Object.values(US_STATES).map(n => [titleKey(n), n]));
function usState(f){
  /* full state names anywhere; two-letter codes only in capitals and only from the area or the address ("LA" as a city means Los Angeles) */
  const asState = (v, codes) => { const t = String(v || '').trim(); return (codes && /^[A-Z]{2}$/.test(t) && US_STATES[t]) || STATE_NAMES.get(titleKey(t)) || ''; };
  const direct = asState(f.area, true); if(direct) return direct;
  for(const [src, codes] of [[f.address, true], [f.city, false], [f.area, false]]){ const parts = String(src || '').split(/[,(]/).map(x => x.replace(/\d{5}(-\d{4})?|\)/g, '').trim());
    for(const x of parts.reverse()){ const st = asState(x, codes) || asState(x.split(/\s+/)[0], codes); if(st) return st; } }
  return '';
}
/* Saint Martin is one island with a Dutch and a French side: keep it as one country, with each side as its region */
const ISLAND_SIDE = { 'sint maarten': 'Sint Maarten (Dutch side)', 'st. maarten': 'Sint Maarten (Dutch side)', 'st maarten': 'Sint Maarten (Dutch side)', 'saint maarten': 'Sint Maarten (Dutch side)',
  'saint martin': 'Saint-Martin (French side)', 'saint-martin': 'Saint-Martin (French side)', 'st. martin': 'Saint-Martin (French side)', 'st martin': 'Saint-Martin (French side)', 'collectivity of saint martin': 'Saint-Martin (French side)' };
function oneIsland(f){
  const side = ISLAND_SIDE[String(f.country || '').trim().toLowerCase()]; if(!side) return f;
  const a = String(f.area || '').trim().toLowerCase();
  if(!a || ISLAND_SIDE[a] || a === side.toLowerCase()){ f.area = side; f.areaByHand = true; }
  else if(/dutch/.test(a)){ f.area = 'Sint Maarten (Dutch side)'; f.areaByHand = true; }
  else if(/french/.test(a)){ f.area = 'Saint-Martin (French side)'; f.areaByHand = true; }
  f.country = 'Saint Martin'; return f;
}
/* Typing a town ("Rome") asks for ideas there: the town itself, returned as one of the places, is a placeholder, not an idea.
   Villages and sites named like their town (Delphi, Pals) still come through from links and other searches. */
const justTown = (f, m, n) => !!(m && m.query && !m.url) && n > 1 && f.kind !== 'Stay' && titleKey(f.title) === titleKey(String(m.query).split(',')[0])
  && [f.city, f.area, f.country].some(x => x && titleKey(x) === titleKey(f.title));
function fieldsFrom(out){
  const s = (v, n) => String(v == null ? '' : v).trim().slice(0, n || 300);
  const arr = (v, n) => (Array.isArray(v) ? v : []).map(x => s(x, 240)).filter(Boolean).slice(0, n);
  const f = {};
  if(s(out.title)) f.title = s(out.title, 120);
  if(out.kind) f.kind = KINDS.includes(out.kind) ? out.kind : 'Other';
  for(const k of ['city', 'area', 'country', 'duration', 'bestTime', 'costNote', 'bookingNote', 'address', 'hours']) if(s(out[k])) f[k] = s(out[k]);
  if(isUS(f.country)){ const st = usState(f); if(st) f.area = st; }
  oneIsland(f);
  const lat = Number(out.lat), lng = Number(out.lng);
  if(isFinite(lat) && isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat || lng)){ f.lat = Math.round(lat * 1e5) / 1e5; f.lng = Math.round(lng * 1e5) / 1e5; f.geo = 'claude'; }
  if(s(out.summary)) f.summary = s(out.summary, 700);
  if(arr(out.why, 3).length) f.why = arr(out.why, 3);
  if(arr(out.tips, 4).length) f.tips = arr(out.tips, 4);
  if(COSTS.includes(out.cost)) f.cost = out.cost;
  if(typeof out.bookAhead === 'boolean') f.bookAhead = out.bookAhead;
  if(safeUrl(out.website)) f.website = safeUrl(out.website);
  if(out.inferred != null) f.inferred = !!out.inferred;
  const bo = (Array.isArray(out.basedOn) ? out.basedOn : []).map(u => safeUrl(u)).filter(Boolean).slice(0, 3); if(bo.length) f.basedOn = bo;
  return f;
}
const SOCIAL = /(^|\.)(facebook\.com|fb\.watch|instagram\.com|tiktok\.com)$/;
/* Pages to take a photo from. A social post's picture only suits a place when the post was about that one place. */
/* A page that several saved places came from (a "best of Andalusia" guide, a tourism board) has one main picture
   for all of them, so it's never used for a place's photo: that gave Setenil and Ronda a photo of Seville. */
function sharedPages(){ const n = new Map();
  for(const p of state.places) for(const u of new Set([p.website, ...(p.basedOn || [])].filter(Boolean))) n.set(u, (n.get(u) || 0) + 1);
  return new Set([...n].filter(([, c]) => c > 1).map(([u]) => u)); }
const photoPages = (p, withPost) => { const shared = sharedPages();
  return [withPost ? p.sourceUrl : '', p.website, ...(p.basedOn || [])].filter(u => u && !shared.has(u) && (withPost || !SOCIAL.test(hostOf(u)))); };
/* The same photo is never used for two places: each place keeps where its photo came from (photoSrc) */
const photoTaken = new Set();
const placeQuery = p => [p.title, p.city || p.area, p.country].filter(Boolean).join(', ');
async function photoFromList(id, list, mine){
  if(!list || !list.length || !state.assets) return '';
  const cur = byId(id); if(cur && cur.photoId && cur.photoId !== mine) return '';   /* someone added their own photo meanwhile */
  const used = new Set([...photoTaken, ...state.places.filter(p => p.id !== id && p.photoSrc).map(p => p.photoSrc)]);
  const c = list.find(x => !x.page || !used.has(x.page)); if(!c) return '';
  if(c.page) photoTaken.add(c.page);
  const a = await state.assets.upload(c.blob);
  await bdoc('places/' + id).update({ photoId: a.id, photoCredit: c.site || '', photoFit: c.fit === 'whole' ? 'whole' : 'fill', photoSrc: c.page || '' });
  return a.id;
}
/* Fill in a saved place: a quick draft in a few seconds, then the researched version, then a good photo.
   It all counts as one import. The place is already saved, so nothing is lost if this is interrupted. */
const filling = new Set();
async function fillPlace(id, { name, url, caption, images } = {}){
  if(filling.has(id) || !state.sample) return; filling.add(id);
  images = images || [];
  const up = patch => bdoc('places/' + id).update({ ...patch, updatedAt: Date.now() }).catch(() => {});
  const imp = newImportId(); let fail = '', wrote = false, mine = '';
  try{
    await up({ fillStatus: 'working', fillClaim: Date.now(), fillError: '' });
    const full = askFull(name, url, caption || '', images, imp); full.catch(() => {});
    const early = url && window.NextStopWeb.findPhotos ? window.NextStopWeb.findPhotos([url], name, imp).catch(() => []) : null;
    const dr = await askDraft(name, url, caption || '', imp).catch(() => null);
    if(dr && !dr.error && dr.title){ await up({ ...fieldsFrom(dr), fillStatus: 'draft', fillClaim: Date.now() }); wrote = true; }
    if(early){ try{ mine = await photoFromList(id, await early, mine) || mine; }catch{} }
    const out = await full;
    if(!out || out.error){ if(!wrote) fail = (out && out.error) ? 'Claude couldn’t tell what place this is (' + out.error + '). Add its name, then try again.' : 'Claude couldn’t tell what place this is. Add its name, then try again.'; }
    else {
      await up({ ...fieldsFrom(out), fillClaim: Date.now(), checkedAt: Date.now() });
      const cur = byId(id) || {};
      if(!cur.photoId || cur.photoId === mine){ try{ mine = await photoFromList(id, await window.NextStopWeb.findPhotos(photoPages({ ...cur, ...fieldsFrom(out), sourceUrl: url }, true), out.title || name, imp, placeQuery({ ...cur, ...fieldsFrom(out) })), mine) || mine; }catch{} }
    }
    const cur = byId(id) || {};
    if(!cur.photoId && images[0] && state.assets){ try{ const a = await state.assets.upload(images[0]); await up({ photoId: a.id, photoCredit: 'your screenshot', photoFit: 'whole' }); }catch{} }
  }catch(e){ fail = claudeErr(e); }
  await up(fail ? { fillStatus: 'failed', fillError: fail } : { fillStatus: 'done', fillError: '' });
  filling.delete(id);
}
const isFilling = p => p && (p.fillStatus === 'working' || p.fillStatus === 'draft' || p.fillStatus === 'photo') && (filling.has(p.id) || Date.now() - (p.fillClaim || 0) < 180000);
const fillStalled = p => p && (p.fillStatus === 'working' || p.fillStatus === 'draft') && !isFilling(p);
function fillNote(p){
  if(isFilling(p)) return `<span class="filling"><span class="spin"></span> ${p.fillStatus === 'photo' ? 'Finding a photo…' : p.fillStatus === 'draft' ? 'Draft ready · checking the details…' : 'Filling in with Claude…'}</span>`;
  if(detailing(p)) return `<span class="filling"><span class="spin"></span> Adding tips and details…</span>`;
  if(p.fillStatus === 'photo') return '';
  if(p.fillStatus === 'failed' || fillStalled(p)) return `<span class="filling bad">${esc(p.fillError || 'Filling in stopped part way.')}</span>`;
  return '';
}

/* ---------- saving ---------- */
async function savePlace(fields){
  const id = newId('p');
  await bdoc('places/' + id).set({ title: '', kind: 'Other', favorite: false, been: false, ...fields, addedBy: state.me, createdAt: Date.now(), updatedAt: Date.now() });
  return id;
}
/* ---------- one link, many places ----------
   A post like "12 hidden beaches in the Algarve" holds many places. Reading a link makes an import
   (books/<id>/imports/<id>): Claude finds every place in it, you tick the ones you want, and each becomes
   its own idea. The whole link counts as one import, however many places it has. */
/* the same place saved under another name: "Janiculum Hill" and "Gianicolo Hill (Janiculum)", or "St. Peter's Basilica" and
   "Basilica di San Pietro (St. Peter's Basilica)". Same Wikidata id, the same name in brackets, or within 150 m with
   mostly the same words (not counting the town or country, so "Trastevere" and a church in Trastevere stay apart). */
const aliasKeys = t => [t, ...String(t || '').split(/[()\/–—]/)].map(titleKey).filter(Boolean);
const placeWords = (x, skip) => new Set(titleKey(x.title).split(' ').filter(w => w.length > 3 && !skip.has(w)).map(w => w.length > 4 ? w.replace(/s$/, '') : w));
const nearM = (a, b, m) => a.lat != null && b.lat != null && a.lng != null && b.lng != null && Math.hypot(a.lat - b.lat, (a.lng - b.lng) * Math.cos(a.lat * Math.PI / 180)) * 111000 < m;
const samePlace = (p, f) => {
  if(p.wikidata && f.wikidata) return p.wikidata === f.wikidata;
  const sameCountry = !f.country || !p.country || titleKey(p.country) === titleKey(f.country);
  const ka = aliasKeys(p.title), kb = aliasKeys(f.title);
  if(sameCountry && ka.some(k => kb.includes(k))) return true;
  if(!nearM(p, f, 150)) return false;
  const skip = new Set([p.city, f.city, p.country, f.country].flatMap(x => titleKey(x).split(' ')));
  const a = placeWords(p, skip), b = placeWords(f, skip), both = [...a].filter(w => b.has(w)).length;
  return both > 0 && both / (a.size + b.size - both) >= 0.5;
};
const alreadySaved = f => state.places.find(p => samePlace(p, f));
const LIST_WORDS = /\b(best|top|things?|what|where|ideas?|places|spots|food|eat|eating|restaurants?|bars?|cafes?|beach(es)?|hikes?|hiking|museums?|near|around|in|to do|visit|guide|day trips?|must|hidden|cheap|romantic|family|kids|nightlife|shopping|markets?)\b/i;
const oneThing = q => { q = String(q || '').trim(); return !!q && q.split(/\s+/).length <= 5 && !LIST_WORDS.test(q); };
const askSearch = (query, imp, exclude, kinds) => {
  kinds = (kinds || []).filter(k => KINDS.includes(k) && k !== 'Other');
  const prompt = `Someone typed this into the search box of a travel app: "${query.slice(0, 300)}"
If it is only the name of a town, city, region or country (for example "Rome", "Tuscany", "Japan"), treat it as asking for the best things to do there, and never return the town, region or country itself as a place.
If it names one particular place (for example "Mount Everest", "Pena Palace", "Noma Copenhagen"), return just that place; if the name could mean several places, return the most famous one.
If it asks for ideas (for example "best beaches in the Algarve", "things to do in Kyoto", "where to eat in Mexico City", "hikes near Denver"), use web_search to find what reputable guides and travelers recommend most, and return many distinct places, best first: 15 to 25 for a broad ask (a whole country, a big city, several places, "things to do in Rome"), 8 to 15 for a narrow one ("rooftop bars in Lisbon"). Mix famous highlights with well-loved lesser-known spots.
If it names more than one place (for example "Rome, France" or "Paris and London"), cover each of them, with a good share of places for each.
Stick strictly to what was asked for: if they ask for food ("food experiences in Naples", "where to eat in Rome"), return only places to eat and drink, never sights, museums or beaches; if they ask for museums, return only museums and galleries; and so on. Stay inside the place they named (a city means that city, not the whole region).${kinds.length ? `
They have filtered the app to ${kinds.join(', ')}, so return ONLY places whose kind is ${kinds.length > 1 ? 'one of ' : ''}${kinds.map(k => JSON.stringify(k)).join(', ')} (for example "Naples" with Food & drink means places to eat and drink in Naples). Leave out everything else, even famous sights. If they named one particular place of another kind, return {"error": "short reason"}.` : ''}
Use web_search to confirm each place's real name and location; you don't need every detail, as tips and hours are added later.${exclude && exclude.length ? `
They already have these, so return only OTHER places (aim for 15 more): ${exclude.slice(0, 120).join('; ')}.` : ''}
Return ONLY a JSON object:
{"source": "a short title for what was searched, e.g. 'Mount Everest' or 'Best beaches in the Algarve'",
 "places": [ one object per place, each with these keys:
${LITE_SCHEMA}
 ]}
Keep every place's text short. If it isn't something a traveler could visit or do, return {"error": "short reason"}.`;
  const one = !(exclude && exclude.length) && oneThing(query);   /* "Pena Palace" needs a quick check, not a survey */
  const opts = { web: true, importId: imp, maxSearch: one ? 3 : 8, maxFetch: one ? 1 : 3 };
  return state.sample.json(prompt, opts).catch(async e => { if(e && e.code === 'rate_limited'){ await sleep(20000); return state.sample.json(prompt, opts); } throw e; });
};
function askList(url, caption, images, imp){
  const prompt = `Someone saved a link in a travel app. It may be about one place, or it may be a list or a video covering many places (for example "12 hidden beaches in the Algarve", "where to eat in Tokyo", "a 5-day Iceland road trip"). Find EVERY distinct place, restaurant, stay, sight, hike or experience it recommends, and describe each one for planning a trip.
Link: ${url || '(none)'}
${caption ? 'Caption or notes they pasted:\n"""\n' + caption.slice(0, 8000) + '\n"""' : ''}
${attachLine(images)}
If the app could read the post's caption or title, it appears below as "What the link says". Read the link with web_fetch too. If web_fetch can't open it (TikTok, Instagram and Facebook often block it), search the web for the exact link and for the post's ID (for example "1641983240776960"), because search engines often keep the caption of a public reel or video; also search for the creator's post, and use the caption, the screenshots and the words in the link. Use web_search to confirm the real name and location of places you are unsure of; you don't need to search every place. Keep the places in the order the post gives them. List each place once, and don't add places the post doesn't mention.
If it's a Google Maps link (a place, a route or a shared list), the app has read it for you below: describe exactly those places, in that order, and use the lat,lng it gives as each place's lat and lng.
Return ONLY a JSON object:
{"source": "a short description of what the link is, e.g. '12 hidden beaches in the Algarve (TikTok)'",
 "places": [ one object per place, each with these keys:
${LITE_SCHEMA}
 ]}
Keep every place's text short. If the link can't be read and nothing else says which places it covers, return {"error": "short reason"}.`;
  const opts = { web: true, importId: imp, maxSearch: 6, maxFetch: 4, link: url || '' }; if(images.length) opts.images = images.slice(0, 10);
  return state.sample.json(prompt, opts).catch(async e => { if(e && e.code === 'rate_limited'){ await sleep(20000); return state.sample.json(prompt, opts); } throw e; });
}
/* A message pasted from a group chat, a text, an email or notes: pick out the places it mentions */
function askMessage(text, imp, kinds){
  kinds = (kinds || []).filter(k => KINDS.includes(k) && k !== 'Other');
  const prompt = `Someone pasted a message into a travel app: from a group chat, a text from a friend, an email or their own notes. Find EVERY distinct place it recommends or mentions as somewhere to go (restaurants, bars, stays, sights, beaches, hikes, shops, experiences), and describe each one for planning a trip.
Message:
"""
${String(text || '').slice(0, 8000)}
"""
Messages are casual: names may be misspelled, shortened or nicknamed ("da michele", "the pink palace in sintra"), and the town may only be clear from the rest of the message. Use web_search to confirm the real name and location of places you are unsure of; you don't need to search every place. Keep the places in the order the message gives them. List each place once. Don't add places the message doesn't mention, and skip things that aren't places to go (flights, dates, people, prices).
${kinds.length ? `They only want ${kinds.join(', ')}, so return ONLY places whose kind is ${kinds.length > 1 ? 'one of ' : ''}${kinds.map(k => JSON.stringify(k)).join(', ')}. Leave out everything else.` : ''}
Return ONLY a JSON object:
{"source": "a short description of the message, e.g. 'Naples tips from the group chat'",
 "places": [ one object per place, each with these keys:
${LITE_SCHEMA}
 ]}
Keep every place's text short. If the message names no places at all, return {"error": "short reason"}.`;
  const opts = { web: true, importId: imp, maxSearch: 6, maxFetch: 2 };
  return state.sample.json(prompt, opts).catch(async e => { if(e && e.code === 'rate_limited'){ await sleep(20000); return state.sample.json(prompt, opts); } throw e; });
}
const reading = new Set();
/* A link, or words: "Mount Everest", "best beaches in the Algarve" */
const isLinky = t => /^https?:\/\//i.test(t) || (/^\S+\.[a-z]{2,}(\/\S*)?$/i.test(t) && !!normUrl(t));
/* Text with a link in it ("Check out this video! https://vm.tiktok.com/…") → the link, with the words kept as notes */
const URL_IN = /https?:\/\/[^\s<>"']+/i;
function splitPaste(t){ t = String(t || '').trim(); const m = t.match(URL_IN); if(!m) return { url: '', rest: t };
  return { url: m[0].replace(/[),.!?;:]+$/, ''), rest: t.replace(m[0], ' ').replace(/[ \t]+/g, ' ').trim() }; }
/* A long paste is a message from a chat or notes, not a search */
const looksLikeMessage = t => /\n/.test(t) || t.length > 100 || (t.length > 50 && /[.!?]\s+\S/.test(t));
async function startImport(url, caption, images, kinds, how){
  const typed = String(url || '').trim(); let query = '', message = !!(how && how.message);
  caption = String(caption || '').trim(); images = images || [];
  if(typed && !isLinky(typed)){
    const sp = splitPaste(typed);
    if(sp.url && normUrl(sp.url)){ url = normUrl(sp.url); caption = [sp.rest, caption].filter(Boolean).join('\n'); }
    else if(message || looksLikeMessage(typed)){ message = true; url = ''; caption = [typed, caption].filter(Boolean).join('\n'); }
    else { query = typed.slice(0, 300); url = ''; }
  } else url = normUrl(typed);
  if(message && !url){ const sp = splitPaste(caption); if(sp.url && normUrl(sp.url)){ url = normUrl(sp.url); caption = sp.rest; } }   /* a message with a link: read the link, with the message as notes */
  message = message && !url && !images.length;
  caption = caption.slice(0, 6000);
  if(!url && !query && !caption && !images.length){ toast('Paste a link or type a place first'); return; }
  if(state.claude === 'checking') await Promise.race([state.sampleReady, sleep(10000)]);   /* in the first moments after opening, wait for Claude */
  if(!state.sample){ toast('Claude isn’t available right now. You can still type places in yourself.'); return; }
  const id = newId('m');
  kinds = query || message ? (kinds || []).filter(k => KINDS.includes(k) && k !== 'Other') : [];
  await bdoc('imports/' + id).set({ url, query, message, kinds, platform: url ? platform(url) : '', caption, shots: images.length, status: 'reading', claim: Date.now(), imp: newImportId(), addedBy: state.me, createdAt: Date.now() });
  location.hash = '#/i/' + id;
  runImport(id, images);
}
async function runImport(id, images){
  const m = state.imports.find(x => x.id === id) || (await bdoc('imports/' + id).get()).data();
  if(!m || reading.has(id)) return; reading.add(id);
  const up = patch => bdoc('imports/' + id).update(patch).catch(() => {});
  await up({ status: 'reading', claim: Date.now(), error: '' });
  try{
    let tour = null;
    if(m.platform === 'Viator' && window.NextStopWeb.tours){ try{ const r = await window.NextStopWeb.tours.fromLink(m.url); tour = r && r.tours && r.tours[0] || null; if(tour) await up({ tour }); }catch{} }
    const out = m.message && !m.url ? await askMessage(m.caption || '', m.imp, m.kinds) : m.query && !m.url && !(images || []).length ? await askSearch([m.query, m.caption].filter(Boolean).join('. '), m.imp, null, m.kinds) : await askList(m.url, m.caption || '', images || [], m.imp);
    const got = (out && Array.isArray(out.places) ? out.places : []).map(fieldsFrom).filter(f => f.title), all = got.filter(f => !justTown(f, m, got.length));
    const found = all.filter(f => kindWanted(m, f)).slice(0, 40);
    if(!found.length) await up({ status: 'failed', error: all.length ? 'Nothing of the kind you picked (' + m.kinds.join(', ') + ') turned up. Try other words, or pick Anything.' : (out && out.error) ? String(out.error).slice(0, 300) : (m.message ? 'No places were found in this message.' : 'No places were found in this link.') });
    else await up({ status: 'ready', source: String((out && out.source) || '').slice(0, 160), places: found });
  }catch(e){ await up({ status: 'failed', error: claudeErr(e) }); }
  reading.delete(id);
}
/* "Find more": search again for places not already in the list, and add them to it */
const findingMore = new Set();
async function findMore(id){
  const m = state.imports.find(x => x.id === id); if(!m || findingMore.has(id)) return;
  findingMore.add(id); render();
  try{
    const have = m.places || [], seen = new Set(have.map(f => titleKey(f.title)));
    const out = await askSearch([m.query, m.caption].filter(Boolean).join('. '), m.imp, have.map(f => f.title + (f.city ? ' (' + f.city + ')' : '')), m.kinds);
    const extra = (out && Array.isArray(out.places) ? out.places : []).map(fieldsFrom).filter(f => f.title && !justTown(f, m, 2) && kindWanted(m, f) && !seen.has(titleKey(f.title)) && seen.add(titleKey(f.title)));
    if(!extra.length) toast('No more places turned up. Try different words.');
    else { const places = [...have, ...extra].slice(0, 80); const pick = state.pick[id]; if(pick) extra.forEach((f, j) => { if(!alreadySaved(f) && have.length + j < 80) pick.add(have.length + j); });
      await bdoc('imports/' + id).update({ places }); m.places = places; toast('Found ' + extra.length + ' more'); }
  }catch(e){ toast(claudeErr(e)); }
  findingMore.delete(id); render();
}
const kindWanted = (m, f) => !(m.kinds || []).length || m.kinds.includes(kindOf(f));
const importBusy = m => m.status === 'reading' && (reading.has(m.id) || Date.now() - (m.claim || 0) < 240000);
async function saveFromImport(m, picks){
  const ids = [];
  for(const i of picks){ const f = m.places[i]; if(!f) continue;
    const t = m.tour && safeTourUrl(m.tour.url) && (picks.length === 1 || titleKey(f.title) === titleKey(m.tour.title)) ? m.tour : null;   /* a tour pasted from Viator keeps its booking link and price */
    ids.push(await savePlace({ ...f, sourceUrl: m.url || '', platform: m.platform || '', fromImport: m.id, fromSource: m.source || '', fillStatus: 'photo', fillClaim: Date.now(),
      ...(t ? { bookUrl: safeTourUrl(t.url), tourCode: t.code || '', tourPrice: t.price ?? null, tourCurrency: t.currency || '', tourRating: t.rating ?? null, tourReviews: t.reviews || 0, tourFreeCancel: !!t.freeCancel } : {}) })); }
  await bdoc('imports/' + m.id).update({ status: 'done', saved: ids, savedAt: Date.now() });
  detailsFor(ids, m.imp).then(() => findPhotosFor(ids, m.imp));   /* the details bring each place's own website, a better photo source than the list it came from */
  return ids;
}
/* Why go, tips, hours, booking and the rest, for places saved from a list: 10 at a time, in the background.
   Only empty fields are filled, so nothing typed in the meantime is replaced. */
const DETAIL_KEYS = ['why', 'tips', 'costNote', 'bestTime', 'bookingNote', 'address', 'hours', 'website'];
const detailing = p => p && p.detailing && Date.now() - (p.detailClaim || 0) < 180000;
async function detailsFor(ids, imp){
  if(!state.sample) return;
  const todo = ids.filter(Boolean), batches = []; for(let i = 0; i < todo.length; i += 10) batches.push(todo.slice(i, i + 10));
  const one = async batch => {
    await Promise.all(batch.map(id => bdoc('places/' + id).update({ detailing: true, detailClaim: Date.now() }).catch(() => {})));
    const ps = batch.map(id => byId(id) || { id });
    const prompt = `Add practical details for these saved places in a travel app. Use web_search where you aren't sure of current details.
${ps.map((p, i) => `${i}: ${p.title || '?'} (${[kindOf(p), p.city, p.area, p.country].filter(Boolean).join(', ')})${p.website ? ' ' + p.website : ''}`).join('\n')}
Return ONLY JSON: {"places": [{"i": the number above, "why": [up to 3 short reasons it's worth going], "tips": [up to 4 short practical tips: when to go, what to bring, what to order, how to beat the crowds, how to get there], "costNote": short price detail or "", "bestTime": short, "bookingNote": short booking advice or "", "address": street address or "", "hours": short opening hours or "", "website": official URL or ""}]}
Keep it short.`;
    let out = null; try{ out = await state.sample.json(prompt, { web: true, importId: imp, maxSearch: 4, maxFetch: 2, nudge: false }); }catch{}
    const got = new Map(((out && out.places) || []).map(x => [Number(x && x.i), x]));
    await Promise.all(batch.map((id, i) => { const p = byId(id) || {}, f = got.has(i) ? fieldsFrom({ title: 'x', ...got.get(i) }) : {}, patch = { detailing: false, ...(got.has(i) ? { checkedAt: Date.now() } : {}) };
      for(const k of DETAIL_KEYS) if(f[k] != null && !(Array.isArray(p[k]) ? p[k].length : p[k])) patch[k] = f[k];
      return bdoc('places/' + id).update(patch).catch(() => {}); }));
  };
  const queue = batches.slice(); await Promise.all([0, 1].map(async () => { while(queue.length) await one(queue.shift()); }));
}
/* ---------- map coordinates ----------
   New places get them from Claude; anything without them is looked up on OpenStreetMap by the server, 25 at a time. */
const hasXY = p => p && isFinite(p.lat) && isFinite(p.lng) && p.lat !== null && p.lng !== null && p.lat !== '' && p.lng !== '';
const geoBusy = new Set();
async function ensureCoords(places){
  if(!canWrite() || !window.NextStopWeb || !window.NextStopWeb.geocode) return 0;
  const week = Date.now() - 7 * 864e5;
  const todo = places.filter(p => p && !hasXY(p) && !geoBusy.has(p.id) && !((p.geoMiss || 0) > week) && (p.title || p.city));
  let found = 0;
  for(let i = 0; i < todo.length; i += 12){
    const batch = todo.slice(i, i + 12); batch.forEach(p => geoBusy.add(p.id));
    const asks = batch.map(p => ({ id: p.id, q: [[p.title, p.city || p.area, p.country], [p.city, p.area, p.country], [p.area, p.country]].map(a => a.filter(Boolean).join(', ')).filter((x, j, arr) => x && arr.indexOf(x) === j) }));
    let got = []; try{ got = await window.NextStopWeb.geocode(asks); }catch{ batch.forEach(p => geoBusy.delete(p.id)); break; }
    const byPid = new Map(got.map(g => [g.id, g])), tried = new Set(got.tried || []);   /* only a place that was really looked up and not found is marked as missing */
    await Promise.all(batch.map(p => { const g = byPid.get(p.id); geoBusy.delete(p.id);
      if(g){ found++; return bdoc('places/' + p.id).update({ lat: g.lat, lng: g.lng, geo: g.src === 'claude' ? 'claude' : g.exact ? 'osm' : 'osm-town' }).catch(() => {}); }
      return tried.has(p.id) ? bdoc('places/' + p.id).update({ geoMiss: Date.now() }).catch(() => {}) : null; }));
  }
  return found;
}
/* The map: Leaflet, shipped with the app, and OpenStreetMap tiles. One map element is kept and moved into each new page,
   so a background sync redrawing the page doesn't throw away where you've panned or zoomed. */
const KIND_HUE = { 'Sight': 28, 'Arts & museums': 280, 'Outdoors': 130, 'Beach': 190, 'Food & drink': 4, 'Nightlife': 320, 'Stay': 220, 'Activity': 45, 'Shopping': 340, 'Day trip': 160, 'Other': 210 };
const DAY_HUES = [8, 210, 140, 280, 40, 180, 330, 95, 250, 20];
let leafletP = null;
const loadLeaflet = () => leafletP || (leafletP = new Promise((res, rej) => {
  if(window.L) return res(window.L);
  const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'vendor/leaflet/leaflet.css'; document.head.append(css);
  const js = document.createElement('script'); js.src = 'vendor/leaflet/leaflet.js'; js.onload = () => res(window.L); js.onerror = () => { leafletP = null; rej(new Error('map')); }; document.head.append(js);
}));
const mapKeep = { el: null, map: null, layer: null, key: '', n: 0 };
async function drawMap(hostSel, key, draw){
  const host = $(hostSel); if(!host) return;
  let L; try{ L = await loadLeaflet(); }catch{ host.innerHTML = '<p class="status">The map couldn’t load. Check your connection.</p>'; return; }
  if(!$(hostSel)) return;
  if(!mapKeep.el){ mapKeep.el = document.createElement('div'); mapKeep.el.className = 'leafmap';
    mapKeep.map = L.map(mapKeep.el, { zoomControl: true, worldCopyJump: true }).setView([30, 0], 2);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors' }).addTo(mapKeep.map);
    mapKeep.layer = L.layerGroup().addTo(mapKeep.map); }
  $(hostSel).replaceChildren(mapKeep.el); mapKeep.map.invalidateSize();
  mapKeep.layer.clearLayers();
  const pts = draw(L, mapKeep.layer) || [];
  const fit = () => { if(pts.length === 1) mapKeep.map.setView(pts[0], 13); else if(pts.length) mapKeep.map.fitBounds(L.latLngBounds(pts).pad(0.15), { maxZoom: 14 }); };
  const fresh = mapKeep.key !== key || mapKeep.n !== pts.length; mapKeep.key = key; mapKeep.n = pts.length;   /* refit when pins arrive, e.g. once places are located */
  if(fresh) fit();
  /* once the page has its final size (phones lay out a moment later), size the map again and, for a new view, refit it */
  setTimeout(() => { if(!mapKeep.map) return; mapKeep.map.invalidateSize(); if(fresh) fit(); }, 120);
}
const pinIcon = (L, hue, text, big) => L.divIcon({ className: '', html: `<span class="pin${big ? ' big' : ''}" style="--h:${hue}"><b>${text}</b></span>`, iconSize: [30, 30], iconAnchor: [15, 30], popupAnchor: [0, -28] });
const pinPopup = p => `<a class="popl" href="#/p/${esc(p.id)}"><b>${esc(p.title || 'Untitled')}</b></a><br><small>${esc([KIND_ICON[kindOf(p)] + ' ' + kindOf(p), p.city || p.area].filter(Boolean).join(' · '))}</small>`;
function placesMap(list, key){
  const on = list.filter(hasXY), off = list.filter(p => !hasXY(p));
  const note = $('#mapNote');
  if(note) note.textContent = off.length ? `${off.length} place${off.length === 1 ? ' isn’t' : 's aren’t'} on the map yet${canWrite() ? ': finding where they are…' : '.'}` : '';
  drawMap('#map', key, (L, layer) => on.map(p => { L.marker([p.lat, p.lng], { icon: pinIcon(L, KIND_HUE[kindOf(p)] ?? 210, KIND_ICON[kindOf(p)]), title: p.title }).bindPopup(pinPopup(p)).addTo(layer); return [p.lat, p.lng]; }));
  if(off.length && canWrite()) ensureCoords(off).then(n => { if(!n && note) note.textContent = `${off.length} place${off.length === 1 ? ' couldn’t' : 's couldn’t'} be found on the map. Adding an address on Edit helps.`; });
}
/* "Plan a trip here": make a trip from the places you're looking at and let Claude sort them into days */
function planTripHere(places, name){
  places = places.slice(0, 60);
  if(!places.length){ toast('Nothing here to plan yet'); return; }
  const n = places.length, days = Math.max(1, Math.min(30, Math.ceil(n / 3)));
  const m = document.createElement('div'); m.className = 'modal';
  m.innerHTML = `<form class="panel" role="dialog" aria-modal="true" aria-label="Plan a trip here"><h3>Plan a trip: ${esc(name)}</h3>
    <p class="muted small">${n} place${n === 1 ? '' : 's'} go into a new trip as a list of things to do. Give it a number of days or a first day${state.sample ? ' and Claude sorts them into days along a route that doesn’t double back' : ' to split it into days'}, or leave that for later. You can change anything after.</p>
    <label class="f"><span>Trip name</span><input class="inp" id="ptName" value="${esc(name)}" maxlength="80"></label>
    <div class="formgrid"><label class="f"><span>How many days (optional)</span><input class="inp" id="ptDays" type="number" min="1" max="30" placeholder="Not sure yet"></label>
      <label class="f"><span>First day (optional)</span><input class="inp" id="ptStart" type="date"></label></div>
    <label class="row small" style="gap:8px"><input type="checkbox" id="ptMaybe" checked> Start it in Planning. Move it to Booked once you’ve booked.</label>
    <div class="row"><button class="btn primary" type="submit">Plan it</button><button class="btn" type="button" data-n>Cancel</button></div></form>`;
  document.body.append(m);
  const close = () => m.remove();
  m.onclick = e => { if(e.target === m || e.target.closest('[data-n]')) close(); };
  /* a maybe is planned as a list first; an official trip starts with days, sorted by Claude */
  const mb = m.querySelector('#ptMaybe'), pd = m.querySelector('#ptDays'); mb.onchange = () => { pd.value = mb.checked ? '' : days; };
  m.querySelector('#ptName').focus();
  m.querySelector('form').onsubmit = async e => { e.preventDefault(); const b = m.querySelector('[type=submit]'); b.disabled = true;
    const start = m.querySelector('#ptStart').value, nDays = pd.value ? Math.max(1, Math.min(30, +pd.value)) : start ? days : 0;
    const end = start ? iso(new Date(fromIso(start).getTime() + (nDays - 1) * 864e5 + 3600e3)) : '';
    const id = newId('t'), items = {}; places.forEach((p, i) => { items[newId('i')] = { day: '', order: i, placeId: p.id, time: '' }; });
    try{ await bdoc('trips/' + id).set({ name: m.querySelector('#ptName').value.trim() || name, destination: name, start: start || '', end, nDays, items, packing: {}, notes: '', ...(m.querySelector('#ptMaybe').checked ? { maybe: true } : { bookedAt: Date.now() }), addedBy: state.me, createdAt: Date.now() });
      close(); if(state.sample && n >= 2 && nDays) state.autoSort = id; location.hash = '#/t/' + id; }
    catch(err){ toast('Couldn’t create it: ' + (err.message || 'try again')); b.disabled = false; } };
}
/* Photos for newly saved places, a few at a time, in the background */
async function findPhotosFor(ids, imp){
  const queue = ids.slice();
  const one = async () => { while(queue.length){ const id = queue.shift(); const p = byId(id) || (await bdoc('places/' + id).get()).data() || {};
    try{ if(!p.photoId && window.NextStopWeb.findPhotos) await photoFromList(id, await window.NextStopWeb.findPhotos(photoPages(p), p.title, imp, placeQuery(p)), ''); }catch{}
    await bdoc('places/' + id).update({ fillStatus: 'done' }).catch(() => {}); } };
  await Promise.all([one(), one(), one()]);
}
/* Places with no photo yet (and not being worked on): find them all, a few at a time */
const noPhoto = () => state.places.filter(p => !p.photoId && !isFilling(p) && p.title);
async function findMissingPhotos(btn){
  const ids = noPhoto().map(p => p.id); if(!ids.length) return;
  if(btn){ btn.disabled = true; btn.innerHTML = '<span class="spin"></span> Finding photos…'; }
  await Promise.all(ids.map(id => bdoc('places/' + id).update({ fillStatus: 'photo', fillClaim: Date.now() }).catch(() => {})));
  await findPhotosFor(ids, '');
  const got = ids.filter(id => (byId(id) || {}).photoId).length;
  toast(got ? 'Found photos for ' + got + ' of ' + ids.length + ' place' + (ids.length === 1 ? '' : 's') + '.' : 'No photos found. You can add your own from a place’s Edit page.');
}
function importStrip(){
  const open = state.imports.filter(m => m.status === 'reading' || m.status === 'ready' || m.status === 'failed').sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  if(!open.length || !canWrite()) return '';
  return `<div class="imports">${open.map(m => { const what = esc(m.source || (m.query ? '“' + m.query + '”' : m.url ? hostOf(m.url) + ' link' : m.message ? 'your message' : 'Your screenshots'));
    const s = importBusy(m) ? `<span class="spin"></span> ${m.query ? 'Searching for' : 'Reading'} ${what}…` : m.status === 'ready' ? `<b>${(m.places || []).length} place${(m.places || []).length === 1 ? '' : 's'} found</b> ${m.query ? 'for' : 'in'} ${what}` : `<span class="bad">Couldn’t ${m.query ? 'find' : 'read'} ${what}</span>`;
    return `<a class="impchip${m.status === 'ready' ? ' ready' : ''}" href="#/i/${esc(m.id)}">${s}<span class="go">${m.status === 'ready' ? 'Review →' : importBusy(m) ? '' : 'Fix →'}</span></a>`; }).join('')}</div>`;
}
function renderImport(id){
  const m = state.imports.find(x => x.id === id);
  if(!m){ view.innerHTML = '<div class="backbar"><a class="btn small" href="#/">← All ideas</a></div><p class="status">This link isn’t here anymore.</p>'; return; }
  const back = '<div class="backbar"><a class="btn small" href="#/">← All ideas</a></div>';
  const src = m.url ? `<a href="${esc(m.url)}" target="_blank" rel="noopener">${esc(m.platform || hostOf(m.url))} ↗</a>` : m.query ? 'Search' + ((m.kinds || []).length ? ' · only ' + m.kinds.map(k => KIND_ICON[k] + ' ' + k).join(', ') : '') : m.message ? 'your message' + ((m.kinds || []).length ? ' · only ' + m.kinds.map(k => KIND_ICON[k] + ' ' + k).join(', ') : '') : 'your screenshots';
  if(importBusy(m)){ view.innerHTML = back + `<div class="box readbox"><h1><span class="spin"></span> ${m.query ? 'Searching…' : 'Finding the places…'}</h1><p>${m.query ? `Claude is searching the web for “${esc(m.query)}” and checking the details of each place. This usually takes under a minute.` : `Claude is reading ${src} and checking each place it mentions. A list of many places can take a minute or two.`}</p><p class="muted small">You can keep browsing. Keep Next Stop open until it finishes; the list will wait for you on the Ideas page.</p></div>`; return; }
  if((m.status === 'failed' || m.status === 'reading') && m.query && !m.url){
    view.innerHTML = back + `<div class="box readbox editor"><h1>Nothing found</h1><p class="note">${esc(m.status === 'reading' ? 'The search stopped part way (the app was closed or lost its connection).' : (m.error || 'Something went wrong.'))}</p>
      <label class="f"><span>Search for</span><input class="inp" id="rQ" value="${esc(m.query)}" placeholder="A place, or an idea like “waterfalls in Iceland”"></label>
      <div class="row"><button class="btn primary" type="button" id="rGo">Search again</button><button class="btn ghost danger" type="button" id="rDrop">Forget this search</button></div></div>`;
    $('#rGo').onclick = async () => { const q = $('#rQ').value.trim().slice(0, 300); if(!q) return; await bdoc('imports/' + id).update({ query: q }).catch(() => {}); m.query = q; runImport(id, []); render(); };
    $('#rDrop').onclick = async () => { await bdoc('imports/' + id).delete().catch(() => {}); location.hash = '#/'; };
    return;
  }
  if(m.status === 'failed' || m.status === 'reading'){
    const err = m.status === 'reading' ? 'Reading stopped part way (the app was closed or lost its connection).' : (m.error || 'Something went wrong.');
    view.innerHTML = back + `<div class="box readbox editor"><h1>Couldn’t find the places</h1><p class="note">${esc(err)}</p>
      <p>${platform(m.url || '') === 'Google Maps' ? 'Google sometimes keeps a shared list’s places to itself. Open the list in Google Maps and share its places one at a time, or paste their names below. Trying again doesn’t use another import.' : m.message ? 'Check the message below. Names with their town work best, like “Da Michele in Naples”. Trying again doesn’t use another import.' : 'Facebook, Instagram and TikTok sometimes hide a post from apps. Paste the caption (it often lists the places), or add the video (save it or screen-record it) or screenshots of the places it shows. Trying again doesn’t use another import.'}</p>
      <label class="f"><span>${m.message ? 'Message' : 'Caption or notes'}</span><textarea class="inp" id="rCap" placeholder="Paste the caption, or type the places you remember">${esc(m.caption || '')}</textarea></label>
      <div class="f" id="rMedia">${mediaRow()}</div>
      <div class="row"><button class="btn primary" type="button" id="rGo">Try again</button><button class="btn ghost danger" type="button" id="rDrop">Forget this ${m.message ? 'message' : 'link'}</button></div></div>`;
    const media = { shots: [], vid: null }; wireMedia($('#rMedia'), media, $('#rGo'));
    $('#rGo').onclick = async () => { const shots = [...media.shots, ...(media.vid ? media.vid.files : [])]; await bdoc('imports/' + id).update({ caption: $('#rCap').value.trim().slice(0, 6000), shots: shots.length }).catch(() => {}); m.caption = $('#rCap').value.trim(); runImport(id, shots); render(); };
    $('#rDrop').onclick = async () => { await bdoc('imports/' + id).delete().catch(() => {}); location.hash = '#/'; };
    return;
  }
  if(m.status === 'done'){
    const saved = (m.saved || []).map(byId).filter(Boolean);
    view.innerHTML = back + `<div class="sechead"><h1>Saved ${saved.length} place${saved.length === 1 ? '' : 's'}</h1></div><p class="muted">From ${esc(m.source || '')} · ${src}</p>${byCountryRegion(saved).map(C => `<section class="cgroup"><h2 class="chead">${flagOf(C.name)}${esc(C.name)}</h2>${C.regions.map(R => `<h3 class="rhead">${esc(R.name)}</h3><div class="grid">${R.items.map(x => cardHTML(x.p)).join('')}</div>`).join('')}</section>`).join('')}`; return;
  }
  const list = m.places || [];
  const dup = list.map(f => alreadySaved(f));
  const picked = state.pick[id] || (state.pick[id] = new Set(list.map((_, i) => i).filter(i => !dup[i])));
  state.pickTrip = state.pickTrip || {};
  const w = canWrite(), trips = w ? openTrips() : [], d0 = destFor(list), dest = trips.some(t => titleKey(t.destination || t.name) === titleKey(d0) || titleKey(t.name) === titleKey(d0)) ? '' : d0;   /* no new plan named like one you have */
  if(!(id in state.pickTrip)) state.pickTrip[id] = '';   /* you pick the trip: nothing goes in one unless you choose it */
  if(state.pickTrip[id] && state.pickTrip[id] !== '_new' && !tripById(state.pickTrip[id])) state.pickTrip[id] = '';
  const toTrip = state.pickTrip[id], toName = toTrip === '_new' ? dest : (tripById(toTrip) || {}).name || '';
  view.innerHTML = back + `<div class="sechead"><div><h1>${list.length} place${list.length === 1 ? '' : 's'} found</h1><p class="muted" style="margin:4px 0 0">${esc(m.source || '')}${m.source ? ' · ' : ''}${src}</p></div></div>
    <div class="row" style="margin:12px 0"><button class="btn small" type="button" id="all">Select all</button><button class="btn small" type="button" id="none">Select none</button><span class="muted small" style="margin-left:auto">Untick anything you don’t want.</span></div>
    ${byCountryRegion(list).map(C => `<section class="cgroup"><label class="chead pickall"><input type="checkbox" data-group="${C.regions.flatMap(R => R.items.map(x => x.i)).join(',')}" aria-label="Select all in ${esc(C.name)}">${flagOf(C.name)}${esc(C.name)} <small>${C.n} place${C.n === 1 ? '' : 's'}</small></label>
      ${C.regions.map(R => `<label class="rhead pickall"><input type="checkbox" data-group="${R.items.map(x => x.i).join(',')}" aria-label="Select all in ${esc(R.name)}">${esc(R.name)} <small>${R.items.length}</small></label>
      <ul class="found">${R.items.map(({ p: f, i }) => `<li><label class="${picked.has(i) ? 'on' : ''}"><input type="checkbox" data-pick="${i}" ${picked.has(i) ? 'checked' : ''}>
      <span class="mini">${coverHTML(f)}</span>
      <span class="ft"><b>${esc(f.title)}</b><small>${esc([kindOf(f), f.city && titleKey(f.city) !== titleKey(R.name) ? f.city : '', f.cost, f.duration].filter(Boolean).join(' · '))}</small>${f.summary ? `<span>${esc(f.summary)}</span>` : ''}${dup[i] ? `<em>Already in your ideas</em>` : ''}${f.bookAhead ? '<em class="warn">Book ahead</em>' : ''}</span></label></li>`).join('')}</ul>`).join('')}</section>`).join('')}
    ${m.query && !m.url ? `<div class="findmore"><button class="btn" type="button" id="more" ${findingMore.has(id) ? 'disabled' : ''}>${findingMore.has(id) ? '<span class="spin"></span> Finding more…' : '＋ Find more places'}</button><span class="muted small">Searches again for places that aren’t in this list. Same import, no extra charge.</span></div>` : ''}
    <div class="savebar">${w ? `<label class="tripto"><span>Add to</span><select class="inp" id="toTrip" aria-label="Add the places to">
      <option value="">Just my ideas</option>${trips.map(t => `<option value="${esc(t.id)}"${t.id === toTrip ? ' selected' : ''}>${esc(t.name || t.destination || 'A trip')}${isMaybe(t) ? ' (planning)' : ''}</option>`).join('')}${dest ? `<option value="_new"${toTrip === '_new' ? ' selected' : ''}>＋ New plan: ${esc(dest)}</option>` : ''}</select></label>` : ''}<button class="btn primary" type="button" id="saveSel"></button><button class="btn ghost danger" type="button" id="drop">Discard all</button></div>`;
  const mb = $('#more'); if(mb) mb.onclick = () => findMore(id);
  const label = () => { const n = picked.size, b = $('#saveSel'), pl = n + ' place' + (n === 1 ? '' : 's');
    b.textContent = !n ? 'Pick places to save' : toTrip ? `Add ${pl} to ${toName}` : 'Save ' + pl; b.disabled = !n; };
  const tt = $('#toTrip'); if(tt) tt.onchange = () => { const was = state.pickTrip[id]; state.pickTrip[id] = tt.value;
    if(tt.value && !was) list.forEach((_, i) => { if(dup[i]) picked.add(i); });   /* adding to a trip: the places you already have go in too */
    if(!tt.value && was) list.forEach((_, i) => { if(dup[i]) picked.delete(i); });   /* just saving: they're saved already, so no copies */
    render(); };
  const groupState = () => $$('[data-group]').forEach(g => { const ix = g.dataset.group.split(',').map(Number); const n = ix.filter(i => picked.has(i)).length; g.checked = n === ix.length; g.indeterminate = n > 0 && n < ix.length; });
  label(); groupState();
  $$('[data-pick]').forEach(c => c.onchange = () => { const i = +c.dataset.pick; if(c.checked) picked.add(i); else picked.delete(i); c.closest('label').classList.toggle('on', c.checked); label(); groupState(); });
  $$('[data-group]').forEach(g => g.onchange = () => { for(const i of g.dataset.group.split(',').map(Number)){ if(g.checked) picked.add(i); else picked.delete(i);
    const c = $(`[data-pick="${i}"]`); if(c){ c.checked = g.checked; c.closest('label').classList.toggle('on', g.checked); } } label(); groupState(); });
  $('#all').onclick = () => { list.forEach((_, i) => picked.add(i)); render(); };
  $('#none').onclick = () => { picked.clear(); render(); };
  $('#saveSel').onclick = async () => { const b = $('#saveSel'); b.disabled = true; b.innerHTML = '<span class="spin"></span> Saving…';
    try{ const order = [...picked].sort((a, b) => a - b);
      if(!toTrip){ const ids = await saveFromImport(m, order); delete state.pick[id]; delete state.pickTrip[id]; toast('Saved ' + ids.length + ' place' + (ids.length === 1 ? '' : 's') + '. Finding photos…'); location.hash = '#/'; return; }
      /* into a trip: new places are saved, ones already in your ideas are used as they are (no copies), then all go in the trip */
      const ids = await saveFromImport(m, order.filter(i => !dup[i])), reuse = order.filter(i => dup[i]).map(i => dup[i].id);
      const pids = [...new Set([...ids, ...reuse])].filter(Boolean);
      let tid = toTrip, had = 0;
      if(tid === '_new'){ tid = newId('t'); const items = {}; pids.forEach((pid, k) => { items[newId('i')] = { day: '', order: k, placeId: pid, time: '' }; });
        await bdoc('trips/' + tid).set({ name: dest, destination: dest, start: '', end: '', nDays: 0, items, packing: {}, notes: '', maybe: true, addedBy: state.me, createdAt: Date.now() }); }
      else { const t = tripById(tid), inT = new Set(Object.values((t && t.items) || {}).map(it => it && it.placeId)); const add = pids.filter(pid => !inT.has(pid)); had = pids.length - add.length; await addManyToTrip(tid, add, ''); }
      delete state.pick[id]; delete state.pickTrip[id];
      const added = pids.length - had, pl = n => n + ' place' + (n === 1 ? '' : 's');
      toast(!added ? `${had === 1 ? 'It’s' : 'They’re all'} already in ${toName}` : `Added ${pl(added)} to ${toName}${had ? ` (${had} already there)` : ''}`); location.hash = '#/t/' + tid; }
    catch(err){ toast('Couldn’t save: ' + (err.message || 'try again')); label(); } };
  $('#drop').onclick = async () => { if(!confirm('Discard everything found in this link?')) return; await bdoc('imports/' + id).delete().catch(() => {}); location.hash = '#/'; };
}
const trips = () => state.trips;
function inTrips(pid){ const out = []; for(const t of state.trips) for(const [iid, it] of Object.entries(t.items || {})) if(it && it.placeId === pid) out.push({ t, iid, it }); return out; }
function itemsOf(t, day){ return Object.entries(t.items || {}).filter(([, it]) => it && (day === '' ? !dayKeys(t).includes(it.day) : it.day === day))
  .map(([iid, it]) => ({ iid, ...it })).sort((a, b) => (a.order || 0) - (b.order || 0)); }
/* Saving from a link straight into a trip you choose: the trips that can still take places, and a name for a new plan */
const openTrips = () => state.trips.filter(t => !isCancelled(t) && !(t.end && t.end < todayIso())).sort((a, b) => (isMaybe(a) - isMaybe(b)) || String(a.name || '').localeCompare(String(b.name || '')));
function destFor(list){
  const n = new Map(); for(const f of list){ const k = [f.city, f.country].filter(Boolean).join(', ') || f.country || ''; if(k) n.set(k, (n.get(k) || 0) + 1); }
  const top = [...n].sort((a, b) => b[1] - a[1])[0]; return top ? niceDest(top[0]) : '';
}
async function addToTrip(tid, pid, day, extra){
  const t = tripById(tid); if(!t) return;
  const list = itemsOf(t, day || '');
  const iid = newId('i');
  await bdoc('trips/' + tid).update({ items: { [iid]: { day: day || '', order: list.length ? (list[list.length - 1].order || 0) + 1 : 0, placeId: pid || '', time: '', ...(extra || {}) } } });
  return iid;
}
async function addManyToTrip(tid, pids, day){
  const t = tripById(tid); if(!t || !pids.length) return;
  const list = itemsOf(t, day || ''); let order = list.length ? (list[list.length - 1].order || 0) + 1 : 0;
  const items = {}; for(const pid of pids) items[newId('i')] = { day: day || '', order: order++, placeId: pid, time: '' };
  await bdoc('trips/' + tid).update({ items });
}
/* Each place's region (US state, or the region a traveller plans around), worked out the same way the Ideas tab groups them */
function regionsById(list){
  const m = new Map();
  for(const C of byCountryRegion(list)) for(const R of C.regions) for(const { p } of R.items) m.set(p.id, { country: C.name, region: R.name, key: titleKey(C.name) + '|' + titleKey(R.name) });
  return m;
}
async function writeOrder(tid, day, list){ const patch = {}; list.forEach((it, i) => { patch[it.iid] = { day, order: i }; }); if(Object.keys(patch).length) await bdoc('trips/' + tid).update({ items: patch }); }

/* ---------- rendering ---------- */
let dirty = false, dragOn = false;
const editing = () => { const a = document.activeElement; return dragOn || !!document.querySelector('.popmenu:not([hidden])') || (a && view.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.type !== 'checkbox'); };
/* Forms (adding or editing a place or trip) are drawn once, so changes arriving from other devices never wipe what you're typing */
function schedule(){ const r = route(); if((r[0] === 'add' || r[0] === 'e' || (r[0] === 't' && r[2] === 'edit')) && render.drawn === location.hash) return; if(editing()){ dirty = true; return; } render(); }
view.addEventListener('focusout', () => setTimeout(() => { if(dirty && !editing()){ dirty = false; render(); } }, 60));
const route = () => location.hash.replace(/^#\/?/, '').split('?')[0].split('/').map(decodeURIComponent);
function render(){
  const r = route(); const sx = window.scrollX, sy = window.scrollY, same = render.last === location.hash; render.last = location.hash;
  const tabsX = (document.querySelector('.subtabs') || {}).scrollLeft || 0; render.same = same;
  const tab = r[0] === 'plan' || r[0] === 'compare' || r[0] === 'trips' || r[0] === 't' ? 'trips' : r[0] === 'add' ? 'add' : 'ideas';
  $$('[data-tab]').forEach(a => { if(a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  $('#addBtn').hidden = $('#bnAdd').hidden = !canWrite();
  if(!state.loadedP || !state.loadedT){ view.innerHTML = '<p class="status"><span class="spin"></span> Opening your trip book…</p>'; return; }
  render.drawn = location.hash;
  if(r[0] === 'p' && r[1]) renderPlace(r[1]);
  else if(r[0] === 'add'){ if(r[1] === 'msg' || r[1] === 'link' || r[1] === 'form') renderEditor.mode = r[1]; renderEditor(null); }
  else if(r[0] === 'share') renderShareHelp();
  else if(r[0] === 'i' && r[1]) renderImport(r[1]);
  else if(r[0] === 'e' && r[1]) renderEditor(r[1]);
  else if(r[0] === 'trips' || r[0] === 'plan') renderTrips();
  else if(r[0] === 'compare') renderCompare(r[1]);
  else if(r[0] === 'c' || r[0] === 'all' || r[0] === 'map') renderIdeas();
  else if(r[0] === 't' && r[1]){ if(r[2] === 'pack') renderPack(r[1]); else if(r[2] === 'costs') renderCosts(r[1]); else if(r[2] === 'go') renderGo(r[1], r[3]); else if(r[2] === 'edit') renderTripEdit(r[1]); else if(r[2] === 'map') renderTripMap(r[1]); else if(r[2] === 'journal') renderJournal(r[1]); else renderTrip(r[1]); }
  else renderIdeas();
  if(same) window.scrollTo(sx, sy); else window.scrollTo(0, 0);
  /* the trip tabs scroll sideways on a phone: keep where they were, or bring the open tab into view */
  const tabs = document.querySelector('.subtabs'); if(tabs){ const cur = tabs.querySelector('[aria-current]');
    tabs.scrollLeft = same ? tabsX : cur ? Math.max(0, cur.offsetLeft - tabs.offsetLeft - 24) : 0; }
  if(r[0] !== 't' || r[2] !== 'go') releaseWake();
}
window.addEventListener('hashchange', () => { dirty = false; clearTimeout(renderIdeas.t); render(); });
/* ＋ Save, from anywhere: the box at the top of Ideas, ready to type (focused inside the tap, so a phone's keyboard opens) */
function openSave(){
  if(!canWrite()) return false;
  if(route()[0] || location.hash.replace(/^#\/?/, '')){ history.pushState(null, '', '#/'); dirty = false; render(); }
  const i = $('#qUrl'); if(!i) return false;
  window.scrollTo(0, 0); i.focus(); return true;
}
document.addEventListener('click', e => { const b = e.target.closest('#addBtn, #bnAdd'); if(!b || e.metaKey || e.ctrlKey) return; if(openSave()) e.preventDefault(); });

/* ---------- Ideas ---------- */
/* Group votes and comments on a place. Each person's vote and each comment is its own key, so two people
   voting or commenting at the same moment never overwrite each other. */
const votesOf = p => { const v = (p && p.votes) || {}, up = [], down = [];
  for(const [u, x] of Object.entries(v)) if(x === 1) up.push(u); else if(x === -1) down.push(u);
  return { up, down, score: up.length - down.length, mine: v[state.me] || 0 }; };
const commentsOf = p => Object.entries((p && p.comments) || {}).filter(([, c]) => c && c.text).map(([id, c]) => ({ id, ...c })).sort((a, b) => (a.at || 0) - (b.at || 0));
const talkBadge = p => { const v = votesOf(p), n = commentsOf(p).length;
  return v.up.length || v.down.length || n ? `<span class="talk">${v.up.length ? `<span aria-label="${v.up.length} want to go">👍 ${v.up.length}</span>` : ''}${v.down.length ? `<span aria-label="${v.down.length} would skip it">👎 ${v.down.length}</span>` : ''}${n ? `<span aria-label="${n} comment${n === 1 ? '' : 's'}">💬 ${n}</span>` : ''}</span>` : ''; };
function cardHTML(p){
  const meta = [p.cost, p.duration].filter(Boolean).map(m => `<span>${esc(m)}</span>`).join('');
  return `<a class="card" href="#/p/${esc(p.id)}">
    ${thumbHTML(p)}<span class="kindtag">${KIND_ICON[kindOf(p)]} ${esc(kindOf(p))}</span>
    ${canWrite() ? `<button class="heart" type="button" data-fav="${esc(p.id)}" aria-label="${p.favorite ? 'Remove from favorites' : 'Add to favorites'}" aria-pressed="${!!p.favorite}">${p.favorite ? '♥' : '♡'}</button>` : ''}
    ${p.been ? '<span class="beenflag">Been ✓</span>' : ''}
    <div class="cbody"><h3>${esc(p.title || 'Untitled')}</h3><div class="where">${esc(whereOf(p) || (p.platform ? 'From ' + p.platform : ''))}</div>${meta ? `<div class="meta">${meta}</div>` : ''}${talkBadge(p)}${fillNote(p)}</div></a>`;
}
/* Words in the search box that mean a kind of place: "food naples" shows only food & drink in Naples */
const KIND_WORDS = { 'Food & drink': 'food foods foodie eat eats eating restaurant restaurants dinner lunch breakfast brunch cafe cafes coffee bakery bakeries pizza pizzeria pasta gelato dessert desserts drink drinks wine winery wineries tapas street-food market-food',
  'Sight': 'sight sights sightseeing landmark landmarks monument monuments church churches cathedral palace palaces castle castles ruins viewpoint viewpoints',
  'Arts & museums': 'art arts museum museums gallery galleries exhibit exhibits exhibition culture cultural theater theatre opera',
  'Outdoors': 'outdoors outdoor hike hikes hiking trail trails nature park parks mountain mountains lake lakes waterfall waterfalls',
  'Beach': 'beach beaches swim swimming cove coves', 'Nightlife': 'nightlife club clubs bar bars cocktail cocktails pub pubs party',
  'Stay': 'stay stays hotel hotels hostel hostels lodging resort resorts', 'Activity': 'activity activities tour tours class classes experience experiences',
  'Shopping': 'shopping shop shops boutique boutiques souvenir souvenirs', 'Day trip': 'daytrip daytrips excursion excursions' };
const KIND_OF_WORD = new Map(Object.entries(KIND_WORDS).flatMap(([k, ws]) => ws.split(' ').map(w => [w, k])));
const STOP_WORDS = new Set('in at on near around the a an of and or for to best top good great things thing places place spots spot what where with do see visit go'.split(' '));
/* a search word matches its singular too: "towers" finds Belém Tower, "cities" a city, "churches" a church */
const wordIn = (hay, w) => hay.includes(w) || (w.length > 3 && /s$/.test(w) && [w.replace(/ies$/, 'y'), w.replace(/es$/, ''), w.slice(0, -1)].some(x => x !== w && x.length > 2 && (' ' + hay).includes(' ' + x)));
function parseQuery(q){
  const words = titleKey(q).replace(/day trips?/g, 'daytrip').split(/[^a-z0-9&'-]+/).filter(w => w && !STOP_WORDS.has(w));
  const kinds = new Set(), rest = [];
  for(const w of words){ const k = KIND_OF_WORD.get(w); if(k) kinds.add(k); else rest.push(w); }
  return { kinds, words: rest };
}
/* Every filter except the kind chips: search words, been/favorites. The chips count against this. */
function filteredNoKind(){
  const f = state.f, pq = parseQuery(f.q);
  return state.places.filter(p => {
    if(f.country && (p.country || '') !== f.country) return false;
    if(f.status === 'want' && p.been) return false;
    if(f.status === 'been' && !p.been) return false;
    if(f.status === 'fav' && !p.favorite) return false;
    if(f.status === 'unplanned' && inTrips(p.id).length) return false;
    if(pq.kinds.size && !pq.kinds.has(kindOf(p))) return false;
    if(pq.words.length){ const hay = titleKey([p.title, p.city, p.area, p.country, p.summary, p.kind, p.myNotes, (p.tips || []).join(' '), (p.why || []).join(' ')].join(' '));
      if(!pq.words.every(w => wordIn(hay, w))) return false; }
    return true; });
}
function filtered(){
  const f = state.f;
  let list = filteredNoKind().filter(p => !f.kinds.length || f.kinds.includes(kindOf(p)));
  const by = { recent: (a, b) => (b.createdAt || 0) - (a.createdAt || 0), name: (a, b) => (a.title || '').localeCompare(b.title || ''),
    place: (a, b) => (a.city || '').localeCompare(b.city || '') || (a.title || '').localeCompare(b.title || '') };
  return list.sort(by[f.sort] || by.recent);
}
/* For someone new: the three steps from a saved place to a planned trip, each ticked off as it's done. Gone once all three are. */
function startSteps(){
  const saved = state.places.length > 0, trip = state.trips.length > 0, filled = state.trips.some(t => Object.values(t.items || {}).some(it => it && it.placeId));
  if(saved && trip && filled) return '';
  const step = (done, n, title, sub, href) => `<li class="${done ? 'done' : ''}"><span class="sn" aria-hidden="true">${done ? '✓' : n}</span><span><b>${href && !done ? `<a href="${href}">${title}</a>` : title}</b><small>${sub}</small></span></li>`;
  return `<section class="startsteps" aria-label="Getting started"><h2>Getting started</h2><ol>
    ${step(saved, 1, 'Find a place you want to go', 'Type it in the box above, or paste a link.', '')}
    ${step(trip, 2, 'Start a trip', 'Just where you’re going. Dates can come later.', '#/trips')}
    ${step(filled, 3, 'Add your places to it', 'Tap ＋ next to a saved idea.', trip ? '#/t/' + encodeURIComponent(state.trips[0].id) : '')}</ol></section>`;
}
function renderIdeas(){
  const all = state.places, f = state.f;
  const first = !all.length, chips = !!state.quickVal || state.findKinds.length > 0;   /* the kind filters only once you've typed something to find */
  const banner = canWrite() ? `<section class="banner${first ? '' : ' slim'}"><div><h2>Found somewhere amazing?</h2><p>${first ? 'Type a place or an idea (“best beaches in the Algarve”), or paste a link from TikTok, Instagram or any website. You pick which places to keep.' : 'Type a place or paste a link.'}</p></div>
    <form class="linkbox" id="quick" novalidate>${sharedBox()}<div class="row"><input class="inp" id="qUrl" type="text" enterkeyhint="search" placeholder="Search or paste a link…" autocomplete="off" aria-label="Search your ideas and new places, or paste a link" value="${esc(state.quickVal || '')}"><button class="btn primary" type="submit">Find places</button></div><div class="geodrop" id="geoDrop" role="listbox" aria-label="Places" hidden></div>
      <div class="findkinds" role="group" aria-label="Only find" ${chips ? '' : 'hidden'}><span>Only find:</span>${[['', 'Anything'], ...KINDS.filter(k => k !== 'Other').map(k => [k, KIND_ICON[k] + ' ' + k])].map(([k, t]) => `<button type="button" data-fkind="${esc(k)}" aria-pressed="${k ? state.findKinds.includes(k) : !state.findKinds.length}">${esc(t)}</button>`).join('')}</div>
      <a class="qmore" href="#/add/link">More ways: a video, a message, or type it in ›</a></form></section>` + importStrip() : '';
  if(!all.length){
    view.innerHTML = banner + (canWrite() ? startSteps() : `<div class="empty"><h2>This idea board is empty</h2></div>`);
    wireQuick(); return;
  }
  const r = route(), w = canWrite();
  state.lastList = location.hash || '#/';
  /* Kind chips count what's in the part of the world you're looking at, so in Naples "Food & drink · 4" means four in Naples */
  const scope = (() => { const g = byCountryRegion(filteredNoKind()); if((r[0] !== 'c' && r[0] !== 'map') || !r[1]) return g.flatMap(C => C.regions.flatMap(R => R.items.map(x => x.p)));
    const C = g.find(x => titleKey(x.name) === titleKey(r[1])); if(!C) return [];
    const R = r[2] ? C.regions.find(x => titleKey(x.name) === titleKey(r[2])) : null; if(!R) return r[2] ? [] : C.regions.flatMap(R => R.items.map(x => x.p));
    const city = r[3] ? cityGroups(R).find(x => titleKey(x.name) === titleKey(r[3])) : null; return (city || R).items.map(x => x.p); })();
  const kindN = new Map(); for(const p of scope) kindN.set(kindOf(p), (kindN.get(kindOf(p)) || 0) + 1);
  const qKinds = parseQuery(f.q).kinds;
  const chipKinds = KINDS.filter(k => kindN.has(k) || f.kinds.includes(k));
  const kindChips = chipKinds.length > 1 || f.kinds.length ? `<div class="chips kinds" role="group" aria-label="Show only">${[['', 'All kinds', !f.kinds.length], ...chipKinds.map(k => [k, KIND_ICON[k] + ' ' + k + ' · ' + (kindN.get(k) || 0), f.kinds.includes(k)])]
      .map(([k, t, on]) => `<button class="chip" type="button" data-kind="${esc(k)}" aria-pressed="${on}">${esc(t)}</button>`).join('')}</div>` : '';
  const qNote = qKinds.size ? `<p class="muted small qnote">Showing only ${[...qKinds].map(k => KIND_ICON[k] + ' ' + esc(k)).join(', ')} because of “${esc(f.q.trim())}”.</p>` : '';
  const where = r[0] === 'c' || r[0] === 'map' ? r.slice(1).filter(Boolean) : [];
  const listHref = where.length ? '#/c/' + where.map(encodeURIComponent).join('/') : '#/', mapHref = '#/map' + where.map(x => '/' + encodeURIComponent(x)).join('');
  const hereActs = r[0] === 'all' ? '' : `<div class="hereacts">${r[0] === 'map' ? `<a class="btn small" href="${listHref}">☰ List</a>` : `<a class="btn small" href="${mapHref}">🗺️ Map</a>`}${w ? `<button class="btn small" type="button" id="planHere">✈️ Plan a trip here</button>` : ''}</div>`;
  /* writers search from the one box at the top; "See all" there leaves its words here as a chip to clear */
  const inLevel = r[0] === 'c' || r[0] === 'map' || r[0] === 'all', hereName = where.length ? where[where.length - 1] : '';
  const qBox = !w || inLevel ? `<input class="inp search" id="q" type="search" placeholder="${hereName ? 'Search your places in ' + esc(hereName) + '…' : 'Search your places: rome, food naples, museums…'}" value="${esc(f.q)}" aria-label="Search your places">`
    : f.q.trim() ? `<button class="chip" type="button" id="qClear" aria-pressed="true" aria-label="Clear the search for ${esc(f.q.trim())}">🔍 “${esc(f.q.trim())}” ✕</button>` : '';
  /* search results: every matching site straight away, under its city (with its region and country) */
  const encs = x => encodeURIComponent(x), searching = !!f.q.trim();
  const sites = Cs => Cs.length ? Cs.map(C => C.regions.map(R => cityGroups(R).map(x => `<h3 class="rhead"><a href="#/c/${encs(C.name)}/${encs(R.name)}/${encs(x.name)}">${esc(x.name)}</a> <small>${esc([R.name !== x.name ? R.name : '', C.name !== x.name ? C.name : ''].filter(Boolean).join(', '))} · ${x.items.length}</small></h3><div class="grid">${x.items.map(i => cardHTML(i.p)).join('')}</div>`).join('')).join('')).join('')
    : '<p class="status">None of your places match. Try a different search.</p>';
  const tools = `<div class="tools">${qBox}
      <select class="inp" id="fStatus" aria-label="Show"><option value="">Everything</option><option value="want"${f.status === 'want' ? ' selected' : ''}>Haven’t been yet</option><option value="been"${f.status === 'been' ? ' selected' : ''}>Been there</option><option value="fav"${f.status === 'fav' ? ' selected' : ''}>Favorites</option><option value="unplanned"${f.status === 'unplanned' ? ' selected' : ''}>Not in a trip yet</option></select></div>` + kindChips + qNote + hereActs;
  const hint = w && state.sample && noPhoto().length ? `<p class="photohint"><span>${noPhoto().length} idea${noPhoto().length === 1 ? ' has' : 's have'} no photo yet.</span><button class="btn small" type="button" id="findPh">Find photos</button></p>` : '';
  const list = filtered();                              /* search, been/favorites filters apply at every level */
  const inScope = new Set(scope.map(p => p.id)), here = list.filter(p => inScope.has(p.id));   /* what this page shows: the map and "Plan a trip here" use it */
  const groups = byCountryRegion(list);
  const findC = c => groups.find(C => titleKey(C.name) === titleKey(c));
  const crumbs = parts => `<nav class="crumbs" aria-label="Where you are">${parts.map(([t, h], i) => i === parts.length - 1 ? `<span aria-current="page">${esc(t)}</span>` : `<a href="${h}">${esc(t)}</a>`).join('<i aria-hidden="true">›</i>')}</nav>`;
  const cHref = C => '#/c/' + encodeURIComponent(C.name), rHref = (C, R) => cHref(C) + '/' + encodeURIComponent(R.name);
  let body;
  if(r[0] === 'map'){                                  /* every place on a map, same filters */
    const title = where.length ? where[where.length - 1] : 'All your places';
    body = crumbs([['All countries', '#/'], ...where.map((x, i) => [x, '#/c/' + where.slice(0, i + 1).map(encodeURIComponent).join('/')]), ['Map', '']])
      + `<div class="lvhead"><h1>🗺️ ${esc(title)}</h1><span class="muted">${here.length} place${here.length === 1 ? '' : 's'}</span></div>` + tools
      + `<div class="mapbox" id="map"></div><p class="muted small" id="mapNote"></p>${here.length ? '<p class="row"><button class="btn small" type="button" id="toGoogle">🗺️ Open in Google Maps</button><span class="muted small">These places, a layer for each kind</span></p>' : ''}`;
  } else if(r[0] === 'all'){                                  /* everything, newest first */
    body = crumbs([['All countries', '#/'], ['Newest first', '']]) + tools + `<div class="grid">${list.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).map(cardHTML).join('')}</div>`;
  } else if(r[0] === 'c' && r[1]){
    const C = findC(r[1]);
    if(!C) body = crumbs([['All countries', '#/'], [r[1], '']]) + tools + '<p class="status">Nothing here matches. Try clearing the search or filter.</p>';
    else {
      const R = r[2] ? C.regions.find(x => titleKey(x.name) === titleKey(r[2])) : C.regions.length === 1 && !searching ? C.regions[0] : null;   /* a search stays on the page it started from */
      if(!R && r[2]){                                  /* the filters leave nothing in this region */
        body = crumbs([['All countries', '#/'], [C.name, cHref(C)], [r[2], '']]) + `<div class="lvhead"><h1>${esc(r[2])}</h1></div>` + tools + '<p class="status">Nothing here matches. Tap “All kinds” or clear the search.</p>';
      } else if(!R){                                   /* a country: its states or regions */
        const word = (isUS(C.name) ? 'state' : 'region') + (C.regions.length === 1 ? '' : 's');
        body = crumbs([['All countries', '#/'], [C.name, '']]) + `<div class="lvhead"><h1>${flagOf(C.name)}${esc(C.name)}</h1><span class="muted">${C.n} place${C.n === 1 ? '' : 's'} in ${C.regions.length} ${word}</span></div>`
          + tools + (searching ? sites([C]) : `<div class="tiles">${C.regions.map(R => tileHTML(R.name, R.items.map(x => x.p), rHref(C, R), cityLine(R))).join('')}</div>`);
      } else {                                         /* a region: its cities; a city: its sites */
        const cities = cityGroups(R);
        const pick = r[3] ? cities.find(x => titleKey(x.name) === titleKey(r[3])) : cities.length === 1 && !searching ? cities[0] : null;
        const tHref = x => rHref(C, R) + '/' + encodeURIComponent(x.name), many = cities.length > 1;
        const trail = [['All countries', '#/']];
        if(C.regions.length > 1) trail.push([C.name, cHref(C)], [R.name, pick && many ? rHref(C, R) : '']);
        else trail.push([C.name + (titleKey(R.name) !== titleKey(C.name) ? ' · ' + R.name : ''), pick && many ? rHref(C, R) : '']);
        if(pick && (many || titleKey(pick.name) !== titleKey(R.name))) trail.push([pick.name, '']);
        if(r[3] && !pick){
          body = crumbs(trail.concat([[r[3], '']])) + `<div class="lvhead"><h1>${esc(r[3])}</h1></div>` + tools + '<p class="status">Nothing here matches. Tap “All kinds” or clear the search.</p>';
        } else if(pick){
          const sub = [titleKey(R.name) !== titleKey(pick.name) ? R.name : '', titleKey(C.name) !== titleKey(pick.name) ? flagOf(C.name) + C.name : ''].filter(Boolean).join(', ');
          body = crumbs(trail) + `<div class="lvhead"><h1>${esc(pick.name)}</h1><span class="muted">${esc(sub)}${sub ? ' · ' : ''}${pick.items.length} place${pick.items.length === 1 ? '' : 's'}</span></div>`
            + tools + `<div class="grid">${pick.items.map(i => cardHTML(i.p)).join('')}</div>`;
        } else {
          body = crumbs(trail) + `<div class="lvhead"><h1>${esc(R.name)}</h1><span class="muted">${flagOf(C.name)}${esc(C.name)} · ${R.items.length} place${R.items.length === 1 ? '' : 's'} in ${cities.length} ${cities.length === 1 ? 'city' : 'cities and towns'}</span></div>`
            + tools + (searching ? sites([{ name: C.name, regions: [R] }]) : `<div class="tiles">${cities.map(x => tileHTML(x.name, x.items.map(i => i.p), tHref(x), kindLine(x.items.map(i => i.p)))).join('')}</div>`);
        }
      }
    }
  } else if(f.q.trim()){                               /* searching from home: results by country and region */
    body = `<div class="lvhead"><h1>🔍 “${esc(f.q.trim())}”</h1><span class="muted">${list.length} of your place${list.length === 1 ? '' : 's'}</span></div>` + tools
      + (groups.length ? groups.map(C => `<section class="cgroup"><h2 class="chead"><a href="${cHref(C)}">${flagOf(C.name)}${esc(C.name)}</a> <small>${C.n}</small></h2>${sites([C])}</section>`).join('') : '<p class="status">None of your places match. Try a different search.</p>');
  } else {                                             /* home: one tile per country */
    body = `<div class="sechead"><h2>Where you want to go</h2><a class="muted small" href="#/all">Newest first →</a></div>` + tools + hint
      + (groups.length ? `<div class="tiles big">${groups.map(C => tileHTML(flagOf(C.name) + C.name, C.regions.flatMap(R => R.items.map(x => x.p)), cHref(C), C.regions.length + (isUS(C.name) ? (C.regions.length === 1 ? ' state' : ' states') : (C.regions.length === 1 ? ' region' : ' regions')))).join('')}</div>` : '<p class="status">Nothing matches that filter.</p>');
  }
  view.innerHTML = (r[0] === 'c' || r[0] === 'all' || r[0] === 'map' ? '' : banner + (w ? startSteps() : '')) + body;
  wireQuick();
  if(r[0] === 'map') placesMap(here, location.hash.split('?')[0] + '|' + f.q + '|' + f.kinds.join() + '|' + f.status);
  const tg = r[0] === 'map' && $('#toGoogle'); if(tg) tg.onclick = () => exportToGoogle(where.length ? where[where.length - 1] + ' · Next Stop' : 'My Next Stop places', () => kindFolders(here), tg);
  const ph = $('#planHere'); if(ph) ph.onclick = () => planTripHere(here, where.length ? where[where.length - 1] : here.length && new Set(here.map(p => p.country)).size === 1 ? here[0].country : 'My trip');
  const fp = $('#findPh'); if(fp) fp.onclick = () => findMissingPhotos(fp);
  const q = $('#q'); if(q){ q.addEventListener('input', e => { f.q = e.target.value; clearTimeout(renderIdeas.t); renderIdeas.t = setTimeout(() => { if(!$('#q')) return; renderIdeas(); const n = $('#q'); if(n){ n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }, 250); }); }
  const st = $('#fStatus'); if(st) st.onchange = e => { f.status = e.target.value; renderIdeas(); };
  const qc = $('#qClear'); if(qc) qc.onclick = () => { f.q = ''; renderIdeas(); };
  $$('[data-kind]').forEach(b => b.onclick = () => { const k = b.dataset.kind;
    f.kinds = !k ? [] : f.kinds.includes(k) ? f.kinds.filter(x => x !== k) : [...f.kinds, k]; renderIdeas(); });
}
const isUS = c => /^(united states( of america)?|usa|us|america)$/.test(titleKey(c));
/* A tile: the best photo among its places, its name and a count */
function tileHTML(name, places, href, sub){
  const withPhoto = places.filter(p => p.photoId).sort((a, b) => (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0))[0];
  const n = places.length;
  return `<a class="tile" href="${href}" style="--h:${hue(name)}">${withPhoto ? `<img src="/_blob/${esc(withPhoto.photoId)}" alt="" loading="lazy">` : ''}<span class="tl"><b>${esc(name)}</b><small>${n} place${n === 1 ? '' : 's'}${sub ? ' · ' + esc(sub) : ''}</small></span></a>`;
}
const kindLine = ps => { const n = new Map(); for(const p of ps) n.set(kindOf(p), (n.get(kindOf(p)) || 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k, c]) => (KIND_ICON[k] || '') + ' ' + c).join('  '); };
const cityLine = R => { const c = cityGroups(R).map(x => x.name); return c.length > 3 ? c.slice(0, 2).join(', ') + ' +' + (c.length - 2) : c.join(', '); };
function cityGroups(R){
  const m = new Map();
  for(const x of R.items){ const name = String(x.p.city || '').trim() || 'Around ' + R.name, k = titleKey(name);
    if(!m.has(k)) m.set(k, { name, items: [] }); m.get(k).items.push(x); }
  return [...m.values()].sort((a, b) => (/^Around /.test(a.name) - /^Around /.test(b.name)) || abc(a.name, b.name));
}
/* Something sent with the Share button (kept by shim.js until the Ideas page can use it) */
function pendingShare(){ try{ const v = JSON.parse(localStorage.getItem('ns:shared') || 'null'); if(v && v.text && Date.now() - (v.at || 0) < 864e5) return v; localStorage.removeItem('ns:shared'); }catch{} return null; }
function sharedBox(){
  const v = pendingShare(); if(!v) return '';
  const sp = splitPaste(v.text), what = sp.url ? (platform(sp.url) || hostOf(sp.url)) + ' link' : 'Message';
  return `<div class="sharedbox"><div><b>📥 Shared to Next Stop</b> <span class="muted small">${esc(what)}</span></div><p>${esc((sp.url ? [sp.rest, sp.url] : [v.text]).filter(Boolean).join(' ').slice(0, 220))}</p>
    <div class="row"><button class="btn primary small" type="button" id="shGo">Find the places</button><button class="btn small" type="button" id="shNo">Not now</button></div></div>`;
}
/* ---------- instant results ----------
   Typing a place in the quick box looks it up in Next Stop's own places database (sights, things to do, places to eat
   and drink from Wikivoyage; towns and countries from GeoNames) and shows matches as you type. Tapping one saves it
   at once, with no import used. A town or country shows its top sights. The web search with Claude is still the
   last line, for anything the database doesn't have. */
const GEO_ICON = { see: '🏛️', do: '🎟️', eat: '🍽️', drink: '🍸', city: '🏙️', region: '🗺️', country: '🌍' };
const geoKind = g => { const t = (g.name + ' ' + g.about).toLowerCase();
  if(/\b(museum|museu|musée|museo|gallery|galerie|galleria)\b/.test(t)) return 'Arts & museums';
  if(/\b(beach|praia|playa|plage|spiaggia)\b/.test(t)) return 'Beach';
  if(g.kind === 'eat') return 'Food & drink';
  if(g.kind === 'drink') return /\b(bar|pub|club|cocktail|nightclub|tavern)\b/.test(t) ? 'Nightlife' : 'Food & drink';
  if(/\b(park|garden|trail|hike|hiking|mountain|lake|waterfall|forest|nature|canyon|gorge|valley|national park)\b/.test(t)) return 'Outdoors';
  return g.kind === 'do' ? 'Activity' : 'Sight'; };
const commonsThumb = (f, w) => 'https://commons.wikimedia.org/wiki/Special:FilePath/' + encodeURIComponent(f) + '?width=' + w;
const geoWhere = g => g.kind === 'city' ? [g.region, g.country].filter(Boolean).join(', ') : g.kind === 'region' || g.kind === 'country' ? g.country && g.country !== g.name ? g.country : '' : [g.city, g.country].filter(Boolean).join(', ');
const geoSaved = g => state.places.find(p => (p.geoId && p.geoId === g.id) || (titleKey(p.title) === titleKey(g.name) && titleKey(p.city || '') === titleKey(g.city || '')));
let geoSeq = 0, geoTimer = 0, geoLast = null, geoMine = [];
/* your own saved places that match what's typed: same words as the old search ("food naples", "museums") */
function mineFor(q){
  const pq = parseQuery(q); if(!pq.words.length && !pq.kinds.size) return [];
  const score = p => { const t = titleKey(p.title || ''); return pq.words.length && pq.words.every(w => wordIn(t, w)) ? 0 : 1; };
  return state.places.filter(p => {
    if(pq.kinds.size && !pq.kinds.has(kindOf(p))) return false;
    if(!pq.words.length) return true;
    const hay = titleKey([p.title, p.city, p.area, p.country, p.summary, p.kind, p.myNotes, (p.tips || []).join(' '), (p.why || []).join(' ')].join(' '));
    return pq.words.every(w => wordIn(hay, w)); }).sort((a, b) => score(a) - score(b) || (b.createdAt || 0) - (a.createdAt || 0));
}
/* the countries, regions and cities among your places whose name matches: one tap goes straight there */
function areasFor(q){
  const pq = parseQuery(q); if(!pq.words.length || pq.kinds.size) return [];
  const hit = n => { const t = titleKey(n); return !!t && pq.words.every(w => wordIn(t, w)); }, enc = encodeURIComponent;
  const out = new Map(), seen = new Map(), reg = regionsById(state.places);
  const add = (key, o) => { if(!out.has(key)) out.set(key, { ...o, n: 0 }); out.get(key).n++; };
  for(const p of state.places){ const g = reg.get(p.id); if(!g) continue;
    const city = String(p.city || '').trim() || 'Around ' + g.region;
    if(hit(g.country)) add('c|' + titleKey(g.country), { icon: flagOf(g.country).trim() || '🌍', name: g.country, sub: 'Country', href: '#/c/' + enc(g.country), lv: 0 });
    if(hit(g.region)) add('r|' + g.key, { icon: '🗺️', name: g.region, sub: 'Region · ' + g.country, href: '#/c/' + enc(g.country) + '/' + enc(g.region), lv: 1 });
    if(hit(city)) add('t|' + g.key + '|' + titleKey(city), { icon: '🏙️', name: city, sub: [titleKey(g.region) !== titleKey(city) ? g.region : '', g.country].filter(Boolean).join(', '), href: '#/c/' + enc(g.country) + '/' + enc(g.region) + '/' + enc(city), lv: 2 }); }
  /* one row per name: the widest one (Vatican City the country holds the region and the city of the same name) */
  for(const a of [...out.values()].sort((a, b) => a.lv - b.lv)){ const k = titleKey(a.name); if(!seen.has(k)) seen.set(k, a); }
  return [...seen.values()].sort((a, b) => b.n - a.n || a.lv - b.lv).slice(0, 3);
}
function geoType(v, now){
  clearTimeout(geoTimer); const q = String(v || '').trim(), box = $('#geoDrop'), api = window.NextStopWeb && window.NextStopWeb.geo;
  if(!box || q.length < 2 || /^https?:|\.\w{2,}\//i.test(q) || q.length > 80){ if(box){ box.hidden = true; box.innerHTML = ''; } return; }
  geoDraw(q, undefined);                     /* your own places at once; new ones when the lookup answers */
  if(!api) return;
  geoTimer = setTimeout(async () => { const seq = ++geoSeq;
    let r = null; try{ r = await api.search(q); }catch{ r = null; }
    if(seq !== geoSeq || !$('#geoDrop')) return; if(r) r.q = q; geoLast = r; geoDraw(q, r); }, now ? 0 : 180);
}
function geoDraw(q, r){
  const box = $('#geoDrop'); if(!box) return;
  const pending = r === undefined;
  if(pending && geoLast && geoLast.q === q) r = geoLast;
  geoMine = mineFor(q); const areas = areasFor(q);
  const mine = geoMine.slice(0, geoMine.length > 6 ? 5 : 6), mineIds = new Set(geoMine.map(p => p.id));
  const list = ((r && r.results) || []).filter(g => { const sv = geoSaved(g); return !(sv && mineIds.has(sv.id)); }).slice(0, mine.length ? 6 : 8), area = r && r.area;
  if(r === null && !mine.length && !areas.length){ box.hidden = true; return; }
  const mineRow = p => `<button type="button" class="georow saved mine" role="option" data-mine="${esc(p.id)}"><span class="gi">${p.photoId ? `<img src="/_blob/${esc(p.photoId)}" alt="" loading="lazy">` : KIND_ICON[kindOf(p)] || '📍'}</span><span class="gt"><b>${esc(p.title || 'Untitled')}</b><span>${esc(whereOf(p) || kindOf(p))}</span></span><span class="ga">✓ Saved</span></button>`;
  const areaRow = a => `<a class="georow saved area" role="option" href="${a.href}" data-area><span class="gi">${a.icon}</span><span class="gt"><b>${esc(a.name)}</b><span>${esc(a.sub)}</span></span><span class="ga">${a.n} place${a.n === 1 ? '' : 's'} ›</span></a>`;
  const mineHTML = mine.length || areas.length ? `<div class="geohd">Your places</div>${areas.map(areaRow).join('')}${mine.map(mineRow).join('')}${geoMine.length > mine.length ? `<button type="button" class="georow more" data-mineall><span class="gi">☰</span><span class="gt"><b>See all ${geoMine.length} of your places</b><span>for “${esc(q.length > 40 ? q.slice(0, 40) + '…' : q)}”</span></span></button>` : ''}` : '';
  const row = (g, i) => { const saved = geoSaved(g), place = !['city', 'region', 'country'].includes(g.kind);
    return `<button type="button" class="georow${saved ? ' saved' : ''}" role="option" data-geo="${i}"><span class="gi">${g.img ? `<img src="${esc(commonsThumb(g.img, 96))}" alt="" loading="lazy" data-icon="${GEO_ICON[g.kind] || '📍'}">` : GEO_ICON[g.kind] || '📍'}</span><span class="gt"><b>${esc(g.name)}</b><span>${esc(geoWhere(g))}</span></span><span class="ga">${place ? saved ? '✓ Saved' : canWrite() ? '＋ Save' : '' : 'Things to do ›'}</span></button>`; };
  box.innerHTML = mineHTML + (area ? `<div class="geohd area">${esc(area.name)}${area.country && area.country !== area.name ? ', ' + esc(area.country) : ''}</div>` : (mine.length || areas.length) && list.length ? '<div class="geohd">More places to save</div>' : '')
    + list.map(g => row(g, r.results.indexOf(g))).join('')
    + (list.length || mine.length || areas.length || pending ? '' : '')
    + (canWrite() ? `<button type="button" class="georow web" data-geoweb><span class="gi">✨</span><span class="gt"><b>Find places for “${esc(q.length > 40 ? q.slice(0, 40) + '…' : q)}”</b><span>Claude searches the web, with tips and photos. ${esc(importsNote())}</span></span></button>` : '')
    + (list.some(g => g.src) ? '<p class="geocredit">Places from <a href="https://en.wikivoyage.org/" target="_blank" rel="noopener">Wikivoyage</a> (CC BY-SA) and GeoNames</p>' : '');
  box.hidden = false;
  box.querySelectorAll('img[data-icon]').forEach(i => i.addEventListener('error', () => i.replaceWith(document.createTextNode(i.dataset.icon)), { once: true }));
}
/* the place's Wikimedia Commons photo, kept like any other place photo, credited to its author and licence */
async function geoPhoto(id, file){
  if(!state.assets || !file) return;
  try{
    const api = 'https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*&prop=imageinfo&iiprop=url%7Cextmetadata&iiurlwidth=1280&titles=' + encodeURIComponent('File:' + file);
    const j = await (await fetch(api)).json(), page = Object.values((j.query && j.query.pages) || {})[0], ii = page && page.imageinfo && page.imageinfo[0]; if(!ii) return;
    const md = ii.extmetadata || {}, text = h => (new DOMParser().parseFromString(String(h || ''), 'text/html').body.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    const blob = await (await fetch(ii.thumburl || ii.url)).blob(); if(!/^image\//.test(blob.type)) return;
    const cur = byId(id); if(cur && cur.photoId) return;   /* someone added their own meanwhile */
    const a = await state.assets.upload(blob);
    await bdoc('places/' + id).update({ photoId: a.id, photoCredit: [text(md.Artist && md.Artist.value), text(md.LicenseShortName && md.LicenseShortName.value), 'Wikimedia Commons'].filter(Boolean).join(' · '), photoFit: 'fill', photoSrc: ii.descriptionurl || '' });
  }catch{}
}
async function geoPick(i, b){
  const g = geoLast && (geoLast.results || [])[i]; if(!g) return;
  if(['city', 'region', 'country'].includes(g.kind)){ const v = 'things to do in ' + g.name; const inp = $('#qUrl'); inp.value = state.quickVal = v; geoType(v, true); inp.focus(); return; }
  const have = geoSaved(g); if(have){ location.hash = '#/p/' + have.id; return; }
  if(!canWrite()) return;
  b.disabled = true;
  const f = { title: g.name, kind: geoKind(g), city: g.city || '', area: g.region || '', country: g.country || '', summary: g.about || '',
    hours: g.hours || '', cost: g.price || '', address: g.address || '', website: safeUrl(g.url || ''), geoId: g.id, wikidata: g.wd || '',
    fromSource: g.src ? 'Wikivoyage' : '', creditUrl: g.src ? 'https://en.wikivoyage.org/wiki/' + encodeURIComponent(g.src.replace(/ /g, '_')).replace(/%2F/g, '/') : '' };
  if(!g.approx){ f.lat = g.lat; f.lng = g.lng; }
  oneIsland(f);
  try{ const id = await savePlace(f); b.classList.add('saved'); b.querySelector('.ga').textContent = '✓ Saved'; if(g.img) geoPhoto(id, g.img);
    toast('Saved “' + g.name + '” to your ideas', { label: 'Open', fn: () => { location.hash = '#/p/' + id; } }); }
  catch{ b.disabled = false; toast('Couldn’t save it'); }
}
view.addEventListener('click', e => {
  const w = e.target.closest('[data-geoweb]'); if(w){ const q = $('#quick'); if(q) q.requestSubmit(); return; }
  const b = e.target.closest('[data-geo]'); if(b){ e.preventDefault(); geoPick(+b.dataset.geo, b); return; }
  const m = e.target.closest('[data-mine]'); if(m){ e.preventDefault(); location.hash = '#/p/' + m.dataset.mine; return; }
  const ar = e.target.closest('[data-area]'); if(ar){ e.preventDefault(); state.quickVal = ''; state.f.q = ''; const box = $('#geoDrop'); if(box) box.hidden = true; location.hash = ar.getAttribute('href'); return; }
  if(e.target.closest('[data-mineall]')){ e.preventDefault(); const inp = $('#qUrl'); state.f.q = inp ? inp.value.trim() : ''; state.quickVal = '';
    if(location.hash.replace(/^#\/?/, '')) location.hash = '#/'; else renderIdeas(); return; }
  const box = $('#geoDrop'); if(box && !box.hidden && !e.target.closest('#quick')){ box.hidden = true; }
});
function wireQuick(){
  const q = $('#quick'); if(!q) return;
  const sg = $('#shGo'); if(sg){ sg.onclick = async () => { const v = pendingShare(); try{ localStorage.removeItem('ns:shared'); }catch{} if(!v) return render(); sg.disabled = true;
      const sp = splitPaste(v.text);
      try{ await startImport(sp.url || '', sp.url ? sp.rest : v.text, [], state.findKinds, { message: !sp.url }); }catch(err){ toast('Couldn’t read it: ' + (err.message || 'try again')); sg.disabled = false; } };
    $('#shNo').onclick = () => { try{ localStorage.removeItem('ns:shared'); }catch{} render(); }; }
  $('#qUrl').addEventListener('input', e => { state.quickVal = e.target.value; geoType(e.target.value); });   /* survives a redraw from a background sync */
  if(state.quickVal && !/^https?:|\.\w{2,}\//i.test(state.quickVal)) geoType(state.quickVal, true);
  const fk = $('.findkinds'); $('#qUrl').addEventListener('input', e => { if(fk) fk.hidden = !e.target.value.trim() && !state.findKinds.length; });
  $$('[data-fkind]').forEach(b => b.onclick = () => { const k = b.dataset.fkind;
    state.findKinds = !k ? [] : state.findKinds.includes(k) ? state.findKinds.filter(x => x !== k) : [...state.findKinds, k];
    $$('[data-fkind]').forEach(x => x.setAttribute('aria-pressed', x.dataset.fkind ? state.findKinds.includes(x.dataset.fkind) : !state.findKinds.length)); });
  q.onsubmit = async e => { e.preventDefault(); const b = q.querySelector('button[type=submit]'); b.disabled = true;
    try{ await startImport($('#qUrl').value, '', [], state.findKinds); state.quickVal = ''; }catch(err){ toast('Couldn’t read it: ' + (err.message || 'try again')); } b.disabled = false; };
}
view.addEventListener('click', async e => {
  const fav = e.target.closest('[data-fav]'); if(fav){ e.preventDefault(); e.stopPropagation(); const p = byId(fav.dataset.fav); if(p) bdoc('places/' + p.id).update({ favorite: !p.favorite }).catch(() => toast('Couldn’t save')); return; }
});

/* ---------- saving from the Share button ---------- */
function renderShareHelp(){
  const base = location.origin + location.pathname, link = base + '?text=', ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const iphone = `<section class="box sharehelp"><h2>📱 iPhone and iPad</h2>
    <p>iPhone doesn’t let web apps join the Share menu by themselves, so you make a small Apple Shortcut once. It takes about two minutes.</p>
    <ol>
      <li>Open the <b>Shortcuts</b> app and tap <b>＋</b>. Name the new shortcut <b>Save to Next Stop</b>.</li>
      <li>Tap <b>ⓘ</b> (or the name at the top, then <b>Details</b>) and turn on <b>Show in Share Sheet</b>. Back in the editor, set the first line to receive <b>URLs</b> and <b>Text</b> from the Share Sheet.</li>
      <li>Add the action <b>URL Encode</b>. It encodes the <b>Shortcut Input</b>.</li>
      <li>Add the action <b>Text</b>. Paste the address below into it, then, straight after it with no space, insert the <b>URL Encoded Text</b> variable.
        <div class="copyrow"><code id="shLink">${esc(link)}</code><button class="btn small" type="button" id="shCopy">Copy</button></div></li>
      <li>Add the action <b>Open URLs</b>. It opens the Text. Tap <b>Done</b>.</li>
    </ol>
    <p><b>To use it:</b> in TikTok, tap <b>Share</b>, then <b>More</b> (or <b>Share to</b>) and pick <b>Save to Next Stop</b>. In Instagram, tap the paper plane, then <b>Share to…</b>. In Safari, tap <b>Share</b>. The first time, you may need to scroll to the end of the list and tap <b>Edit Actions</b> to show it.</p>
    <p class="muted small">It opens Next Stop in Safari with the link ready, so sign in to Next Stop in Safari once.</p></section>`;
  const android = `<section class="box sharehelp"><h2>🤖 Android</h2>
    <ol>
      <li>Open Next Stop in <b>Chrome</b>, tap <b>⋮</b>, then <b>Add to Home screen</b> (or <b>Install app</b>).</li>
      <li>That’s it. When you tap <b>Share</b> in TikTok, Instagram, YouTube, Chrome or a chat, <b>Next Stop</b> is in the list.</li>
    </ol>
    <p class="muted small">If it isn’t there straight away, open Next Stop from the home screen once, then try again.</p></section>`;
  view.innerHTML = `<div class="backbar"><a class="btn small" href="#/">← Ideas</a></div>
    <div class="sechead"><div><h1>Save from the Share button</h1><p class="muted" style="margin:4px 0 0">See a place in TikTok, Instagram or a group chat, tap Share, pick Next Stop. It opens with the link or message ready: tap <b>Find the places</b>.</p></div></div>
    ${ios ? iphone + android : android + iphone}
    <section class="box sharehelp"><h2>💬 Messages work too</h2><p>Share a message, or copy it and use <a href="#/add/msg">Paste a message</a>. Claude picks out every place it mentions.</p></section>`;
  $('#shCopy').onclick = async () => { try{ await navigator.clipboard.writeText(link); toast('Copied'); }catch{ const r = document.createRange(); r.selectNodeContents($('#shLink')); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); toast('Selected: copy it'); } };
}

/* ---------- one place ---------- */
async function loadNames(ids){
  const need = ids.filter(i => i && state.names[i] === undefined); if(!need.length || !state.user) return;
  need.forEach(i => state.names[i] = '');
  try{ const r = await state.user.profiles(need); for(const i of need) state.names[i] = (r[i] && r[i].name) || ''; schedule(); }catch{}
}
/* ---------- tours & tickets (Viator) ----------
   Matching tours for a place or a trip day, booked on viator.com through a tracked link (Next Stop may earn a
   commission). Searches go through the server, which holds the Viator key; with no key it answers "off" and
   nothing shows. Results are kept for a day so opening a place again costs nothing. */
const TOUR_KINDS = ['Sight', 'Arts & museums', 'Outdoors', 'Beach', 'Activity', 'Day trip', 'Nightlife'];
const tourCache = new Map();
const toursOff = () => { if(state.offline) return true; try{ const t = +localStorage.getItem('ns:toursOff') || 0; return Date.now() - t < 36e5; }catch{ return false; } };
const lsTours = { get(k){ try{ const all = JSON.parse(localStorage.getItem('ns:tours') || '{}'), v = all[k]; return v && Date.now() - v.at < 864e5 ? v : null; }catch{ return null; } },
  set(k, v){ try{ const all = JSON.parse(localStorage.getItem('ns:tours') || '{}'); all[k] = v; const keys = Object.keys(all).sort((a, b) => all[b].at - all[a].at); for(const x of keys.slice(40)) delete all[x]; localStorage.setItem('ns:tours', JSON.stringify(all)); }catch{} } };
function toursFor(q){
  const key = titleKey(q); if(!key || toursOff() || !window.NextStopWeb.tours) return { off: true };
  if(tourCache.has(key)) return tourCache.get(key);
  const saved = lsTours.get(key); if(saved){ tourCache.set(key, saved); return saved; }
  const entry = { busy: true }; tourCache.set(key, entry);
  window.NextStopWeb.tours.search(q).then(r => {
    if(r && r.on === false){ try{ localStorage.setItem('ns:toursOff', String(Date.now())); }catch{} tourCache.set(key, { off: true }); }
    else { const v = { tours: (r && r.tours) || [], at: Date.now() }; tourCache.set(key, v); lsTours.set(key, v); }
  }, () => tourCache.set(key, { failed: true })).finally(() => schedule());
  return entry;
}
const money = (n, cur) => { try{ return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur || 'USD', maximumFractionDigits: n % 1 ? 2 : 0 }).format(n); }catch{ return (cur || '$') + ' ' + n; } };
const tourHours = (a, b) => { const h = m => m < 60 ? m + ' min' : (Math.round(m / 6) / 10) + ' hr'; return a == null ? '' : b && b !== a ? h(a) + '–' + h(b) : h(a); };
const tourLine = t => [t.rating != null ? '★ ' + t.rating.toFixed(1) + (t.reviews ? ' (' + t.reviews.toLocaleString() + ')' : '') : '', tourHours(t.minutes, t.maxMinutes), t.freeCancel ? 'Free cancellation' : ''].filter(Boolean).join(' · ');
const safeTourUrl = u => { const x = safeUrl(u); return /^https:\/\/([a-z0-9-]+\.)*viator\.com\//i.test(x) ? x : ''; };
function tourCard(t, i, act, done){
  const url = safeTourUrl(t.url); if(!url) return '';
  return `<div class="tour"><a class="tpic" href="${esc(url)}" target="_blank" rel="noopener sponsored">${/^https:\/\//.test(t.image || '') ? `<img src="${esc(t.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span>🎟️</span>`}</a>
    <div class="tbody"><b>${esc(t.title)}</b><small>${esc(tourLine(t))}</small>
      <div class="row">${t.price != null ? `<span class="tprice">From ${esc(money(t.price, t.currency))}</span>` : ''}<a class="btn small primary" href="${esc(url)}" target="_blank" rel="noopener sponsored">Book on Viator ↗</a>${done ? `<span class="small muted">✓ ${esc(done)}</span>` : act ? `<button class="btn small" type="button" data-tour="${i}">${act}</button>` : ''}</div></div></div>`;
}
const TOUR_NOTE = '<p class="muted small tournote">Tours from Viator. Next Stop may earn a commission if you book.</p>';
/* save a tour as an idea (an Activity), near the place or day it was found for */
async function saveTour(t, near){
  const pid = await savePlace({ title: String(t.title || 'Tour').slice(0, 120), kind: 'Activity', summary: String(t.summary || '').slice(0, 400),
    city: near.city || '', area: near.area || '', country: near.country || '', duration: tourHours(t.minutes, t.maxMinutes).replace(' hr', ' hours').replace(' min', ' minutes'),
    costNote: t.price != null ? 'From ' + money(t.price, t.currency) + ' per person' : '', cost: t.price == null ? '' : t.price < 30 ? '$' : t.price < 90 ? '$$' : t.price < 200 ? '$$$' : '$$$$',
    sourceUrl: safeTourUrl(t.url), platform: 'Viator', bookUrl: safeTourUrl(t.url), basedOn: [safeTourUrl(t.url)].filter(Boolean),
    tourCode: t.code || '', tourPrice: t.price ?? null, tourCurrency: t.currency || '', tourRating: t.rating ?? null, tourReviews: t.reviews || 0, tourFreeCancel: !!t.freeCancel,
    ...(hasXY(near) ? { lat: near.lat, lng: near.lng, geo: 'near' } : {}), fillStatus: 'photo', fillClaim: Date.now() });
  findPhotosFor([pid], '');
  return pid;
}
const savedTour = t => state.places.find(p => p.tourCode && p.tourCode === t.code);
/* Tours have to be good and on point: at least 5 reviews and 3.5 stars, and on a place's page, the place's own name
   in the tour's title ("Ara Pacis", not another Colosseum tour). Generic words like museum or palace don't count. */
const TOUR_GENERIC = new Set('the and with tour tours ticket tickets entry skip line guided private small group visit museum museums gallery church basilica cathedral chapel palace castle park garden gardens national old town city square street market beach hill lake river bridge tower fountain temple monument ruins site historic center centre area'.split(' '));
const tourGood = t => !(t.rating != null && t.rating < 3.5) && (t.reviews || 0) >= 5;
function tourAbout(p){
  const skip = new Set([p.city, p.area, p.country].flatMap(x => titleKey(x).split(' ')));
  const names = aliasKeys(p.title).map(k => k.split(' ').filter(w => w.length > 2 && !TOUR_GENERIC.has(w) && !skip.has(w)));
  const stem = w => w.length > 4 ? w.replace(/s$/, '') : w;
  return t => { const words = new Set(titleKey(t.title).split(' ').map(stem));
    return names.some(ws => ws.length ? ws.every(w => words.has(stem(w))) || ws.filter(w => words.has(stem(w))).length >= 2 : false)
      || aliasKeys(p.title).some(k => k.length > 5 && (' ' + titleKey(t.title) + ' ').includes(' ' + k + ' ')); };
}
function drawTours(host, q, near, act, after, doneOf, about){
  doneOf = doneOf || (t => savedTour(t) ? 'Saved' : '');
  if(!host) return;
  const r = toursFor(q), head = host.closest('.panel') ? '' : '<h3>🎟️ Tours &amp; tickets</h3>';
  if(r.off || r.failed){ host.hidden = true; host.innerHTML = ''; return; }
  host.hidden = false;
  if(r.busy){ host.innerHTML = head + '<p class="muted small"><span class="spin"></span> Looking on Viator…</p>'; return; }
  const list = r.tours.filter(t => safeTourUrl(t.url) && tourGood(t) && (!about || about(t))).slice(0, 6);
  if(!list.length){ if(about){ host.hidden = true; host.innerHTML = ''; return; } host.innerHTML = head + '<p class="muted small">No well-reviewed tours on Viator for this one.</p>'; return; }
  host.innerHTML = `${head}<div class="tours">${list.map((t, i) => tourCard(t, i, act, doneOf(t))).join('')}</div>${TOUR_NOTE}`;
  host.querySelectorAll('[data-tour]').forEach(b => b.onclick = async () => { b.disabled = true; b.textContent = 'Saving…';
    try{ const t = list[+b.dataset.tour], have = savedTour(t), pid = have ? have.id : await saveTour(t, near); await (after ? after(pid) : null);
      b.replaceWith(Object.assign(document.createElement('span'), { className: 'small muted', textContent: after ? '✓ Added' : '✓ Saved' })); toast(after ? 'Added to the day' : 'Saved to your ideas'); }
    catch(err){ b.disabled = false; b.textContent = act; toast('Couldn’t save it: ' + (err.message || 'try again')); } });
}
/* tours for one trip day: around the town most of the day's places are in */
function dayTours(t, k){
  const ps = itemsOf(t, k).map(it => it.placeId && byId(it.placeId)).filter(Boolean);
  const count = new Map(); for(const p of ps){ const c = p.city || p.area; if(c) count.set(c, (count.get(c) || 0) + 1); }
  const town = [...count].sort((a, b) => b[1] - a[1])[0];
  const near = ps.find(p => (p.city || p.area) === (town && town[0])) || ps[0] || {};
  const where = town ? town[0] + (near.country ? ', ' + near.country : '') : t.destination || '';
  const m = document.createElement('div'); m.className = 'modal';
  m.innerHTML = `<div class="panel" role="dialog" aria-modal="true" aria-label="Tours"><h3>🎟️ Tours in ${esc(town ? town[0] : where)}</h3><p class="muted small" style="margin:-6px 0 0">For ${esc(dayLabel(t, k))}</p><div id="dtHost" class="tourbox"></div><div class="row"><button class="btn" type="button" data-n>Close</button></div></div>`;
  document.body.append(m);
  const close = () => { clearInterval(timer); m.remove(); };
  m.onclick = e => { if(e.target === m || e.target.closest('[data-n]')) close(); };
  const draw = () => drawTours($('#dtHost', m), 'tours in ' + where, near, canWrite() ? '＋ Add to this day' : '', async pid => { await addToTrip(t.id, pid, k); },
    x => { const have = savedTour(x); return have && itemsOf(tripById(t.id) || t, k).some(it => it.placeId === have.id) ? 'On this day' : ''; });
  draw(); const timer = setInterval(() => { const r = toursFor('tours in ' + where); if(!r.busy){ clearInterval(timer); draw(); } }, 400);
}

/* "What everyone thinks": a vote per person (want to go / not for me) and comments, on the place page */
/* When Claude last looked the place up on the web. Hours and prices change, so after six months it says so. */
const checkedDate = p => new Date(p.checkedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const staleCheck = p => !!p.checkedAt && Date.now() - p.checkedAt > 182 * 864e5;
const checkedLine = p => p.checkedAt ? `<p class="muted small" style="margin:0 0 8px">${staleCheck(p) ? '⚠️ ' : ''}Last checked on the web ${esc(checkedDate(p))}.${staleCheck(p) ? ' That was a while ago, so hours and prices may have changed.' : ''}${canWrite() && state.sample && !isFilling(p) ? ' <button class="linkbtn" type="button" id="recheck">Check again</button>' : ''}</p>` : '';
/* votes and comments are for books shared with others: hidden while you're the only one who has added or said anything */
const soloBook = () => state.places.every(x => (!x.addedBy || x.addedBy === state.me) && Object.keys(x.votes || {}).every(u => u === state.me) && commentsOf(x).every(c => c.by === state.me));
function talkBox(p, w){
  const v = votesOf(p), cs = commentsOf(p);
  if(soloBook() && !v.up.length && !v.down.length && !cs.length) return '';
  const nm = u => u === state.me ? 'You' : state.names[u] || 'Someone';
  const who = (l, one, many) => l.length ? andList(l.slice().sort((x, y) => (y === state.me) - (x === state.me)).map(nm)) + ' ' + (l.length === 1 && l[0] !== state.me ? one : many) : '';
  const said = [who(v.up, 'wants to go', 'want to go'), who(v.down, 'would skip it', 'would skip it')].filter(Boolean).join(' · ');
  const when = t => t ? new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '';
  return `<div class="box talkbox" id="talk"><h3>What everyone thinks</h3>
    ${w ? `<div class="row votebar" role="group" aria-label="Your vote"><button class="btn small${v.mine === 1 ? ' on' : ''}" type="button" data-vote="1" aria-pressed="${v.mine === 1}">👍 Want to go${v.up.length ? ' · ' + v.up.length : ''}</button><button class="btn small${v.mine === -1 ? ' on' : ''}" type="button" data-vote="-1" aria-pressed="${v.mine === -1}">👎 Not for me${v.down.length ? ' · ' + v.down.length : ''}</button></div>` : ''}
    <p class="muted small" style="margin:6px 0 0">${said ? esc(said) + '.' : w ? 'Vote so everyone in this book can see what you think.' : 'No votes yet.'}</p>
    ${cs.length ? `<ul class="comments">${cs.map(c => `<li><b>${esc(nm(c.by))}</b> <small class="muted">${esc(when(c.at))}</small>${c.by === state.me && w ? ` <button class="linkbtn small" type="button" data-uncomment="${esc(c.id)}" aria-label="Delete your comment">Delete</button>` : ''}<p>${esc(c.text)}</p></li>`).join('')}</ul>` : ''}
    ${w ? `<form class="cform" id="cForm"><textarea class="inp" id="cText" maxlength="500" rows="2" placeholder="Add a comment for everyone in this book" aria-label="Comment"></textarea><button class="btn small primary" type="submit">Post</button></form>` : ''}</div>`;
}
function wireTalk(p){
  const ref = bdoc('places/' + p.id), drop = { __delete__: true };
  $$('[data-vote]').forEach(b => b.onclick = () => { const n = +b.dataset.vote, cur = votesOf(byId(p.id) || p).mine;
    ref.update({ votes: { [state.me]: cur === n ? drop : n } }).catch(() => toast('Couldn’t save your vote')); });
  const f = $('#cForm'); if(f) f.onsubmit = e => { e.preventDefault(); const t = $('#cText').value.trim().slice(0, 500); if(!t) return;
    ref.update({ comments: { [newId('m')]: { by: state.me, text: t, at: Date.now() } } }).then(() => { const x = $('#cText'); if(x) x.value = ''; }, () => toast('Couldn’t post that')); };
  $$('[data-uncomment]').forEach(b => b.onclick = () => ref.update({ comments: { [b.dataset.uncomment]: drop } }).catch(() => toast('Couldn’t delete it')));
}
function renderPlace(id){
  const p = byId(id);
  if(!p){ view.innerHTML = '<div class="backbar"><a class="btn small" href="#/">← All ideas</a></div><p class="status">This place isn’t here anymore. It may have been deleted.</p>'; return; }
  loadNames([p.addedBy, ...Object.keys(p.votes || {}), ...commentsOf(p).map(c => c.by)]);
  const facts = [['Cost', [p.cost, p.costNote].filter(Boolean).join(' · ')], ['Time needed', p.duration], ['Best time', p.bestTime]].filter(x => x[1]);
  const planned = inTrips(p.id);
  const tlist = state.trips.slice().sort((a, b) => (a.start || '9') < (b.start || '9') ? -1 : 1);
  const w = canWrite();
  view.innerHTML = `<div class="backbar"><a class="btn small" href="${esc(state.lastList || '#/')}">← Back</a></div>
  <section class="hero">
    <div>${thumbHTML(p, true)}${p.photoCredit ? `<p class="muted small" style="margin:6px 4px 0">Photo: ${esc(p.photoCredit)}</p>` : ''}${w && !p.photoId && !isFilling(p) && state.sample ? '<p style="margin:8px 4px 0"><button class="btn small" type="button" id="onePh">Find a photo</button></p>' : ''}</div>
    <div>
      <div class="row" style="gap:8px;margin-bottom:8px"><span class="fact" style="padding:3px 10px">${KIND_ICON[kindOf(p)]} ${esc(kindOf(p))}</span>${p.been ? '<span class="fact" style="padding:3px 10px;border-color:var(--sea)">Been there ✓</span>' : ''}</div>
      <h1>${esc(p.title || 'Untitled')}</h1>
      <div class="where">${esc(whereOf(p))}</div>
      ${fillNote(p) ? `<p>${fillNote(p)}</p>` : ''}
      ${w && (p.fillStatus === 'failed' || fillStalled(p)) && state.sample ? '<p class="row"><button class="btn small primary" type="button" id="retry">Try again</button><a class="btn small" href="#/e/' + esc(p.id) + '">Edit the name</a></p>' : ''}
      ${p.summary ? `<p class="summary">${esc(p.summary)}</p>` : ''}
      ${p.fromSource && p.fromImport ? `<p class="muted small" style="margin-top:-6px">From <a href="#/i/${esc(p.fromImport)}">${esc(p.fromSource)}</a></p>` : p.creditUrl ? `<p class="muted small" style="margin-top:-6px">From <a href="${esc(p.creditUrl)}" target="_blank" rel="noopener">${esc(p.fromSource || 'Wikivoyage')}</a> · CC BY-SA</p>` : ''}
      ${facts.length || p.bookAhead ? `<div class="facts">${facts.map(([k, v]) => `<span class="fact"><b>${k}</b>${esc(v)}</span>`).join('')}${p.bookAhead ? `<span class="fact warn"><b>Book ahead</b>${esc(p.bookingNote || 'Reserve before you go')}</span>` : ''}</div>` : ''}
      <div class="row"><a class="btn sea" href="${esc(mapsUrl(p))}" target="_blank" rel="noopener">Open in Maps ↗</a>${p.website ? `<a class="btn" href="${esc(p.website)}" target="_blank" rel="noopener">Website ↗</a>` : ''}${p.sourceUrl && !p.bookUrl ? `<a class="btn" href="${esc(p.sourceUrl)}" target="_blank" rel="noopener">Original post ↗</a>` : ''}</div>
      ${safeTourUrl(p.bookUrl) ? `<div class="bookbar"><a class="btn primary" href="${esc(safeTourUrl(p.bookUrl))}" target="_blank" rel="noopener sponsored">Book on Viator ↗</a><span class="small">${esc([p.tourPrice != null ? 'From ' + money(p.tourPrice, p.tourCurrency) : '', tourLine({ rating: p.tourRating, reviews: p.tourReviews, freeCancel: p.tourFreeCancel })].filter(Boolean).join(' · '))}</span></div>` : ''}
      ${w ? `<div class="addtrip" style="margin-top:16px">${tlist.length ? `<b>Add to a trip</b><div class="row"><select class="inp" id="atTrip" aria-label="Trip">${tlist.map(t => `<option value="${esc(t.id)}">${esc(t.name)}${isMaybe(t) ? ' (planning)' : ''}</option>`).join('')}</select><select class="inp" id="atDay" aria-label="Day"></select><button class="btn primary small" type="button" id="atGo">Add</button></div>` : `<b>Planning a trip?</b><span class="small">Make one, then add this place to a day.</span>`}
        <div class="row small">${planned.map(x => `<a href="#/t/${esc(x.t.id)}">In ${esc(x.t.name)}${isMaybe(x.t) ? ' (planning)' : ''}: ${esc(dayLabel(x.t, x.it.day))}</a>`).join(' · ')}<a href="#/trips?new=1" style="margin-left:auto">＋ Plan a new trip</a></div></div>` : ''}
    </div>
  </section>
  <section class="cols">
    ${(p.why || []).length ? `<div class="box"><h3>Why go</h3><ul>${p.why.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
    ${(p.tips || []).length ? `<div class="box"><h3>Tips</h3><ul>${p.tips.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
    ${p.address || p.hours ? `<div class="box"><h3>Good to know</h3><dl class="kv">${p.address ? `<dt>Address</dt><dd>${esc(p.address)}</dd>` : ''}${p.hours ? `<dt>Hours</dt><dd>${esc(p.hours)}${p.checkedAt ? `<small class="checked${staleCheck(p) ? ' stale' : ''}"> · checked ${esc(checkedDate(p))}</small>` : ''}</dd>` : ''}</dl></div>` : ''}
    <div class="box"><h3>Your notes</h3>
      <div class="row" style="margin-bottom:8px"><label class="row small" style="gap:6px"><input type="checkbox" id="been" ${p.been ? 'checked' : ''} ${w ? '' : 'disabled'}> Been there</label>
        ${p.been ? `<span class="stars" role="group" aria-label="Rating">${[1, 2, 3, 4, 5].map(n => `<button type="button" data-star="${n}" class="${(p.rating || 0) >= n ? 'on' : ''}" aria-label="${n} star${n > 1 ? 's' : ''}" ${w ? '' : 'disabled'}>★</button>`).join('')}</span>` : ''}</div>
      ${w ? `<textarea class="inp" id="myNotes" placeholder="Who recommended it, what to order, which day it’s closed…">${esc(p.myNotes || '')}</textarea>` : `<p>${esc(p.myNotes || 'No notes yet.')}</p>`}
      <p class="muted small" style="margin:8px 0 0">Saved${state.names[p.addedBy] ? ' by ' + esc(state.names[p.addedBy]) : ''}${p.createdAt ? ' on ' + new Date(p.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : ''}</p></div>
    ${talkBox(p, w)}
  </section>
  ${TOUR_KINDS.includes(kindOf(p)) && !p.bookUrl && p.title ? '<section class="box tourbox" id="tourBox" hidden></section>' : ''}
  ${p.inferred ? '<p class="note">The post didn’t name this place outright, so Claude worked out what it most likely is. Give it a quick check.</p>' : ''}
  ${(p.basedOn || []).length || p.checkedAt ? `<div class="box sources" style="margin-top:18px"><h3>Where the details came from</h3>${checkedLine(p)}${(p.basedOn || []).map(u => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(hostOf(u))} · ${esc(u)}</a>`).join('')}</div>` : ''}
  ${w ? `<div class="row" style="margin-top:22px"><a class="btn" href="#/e/${esc(p.id)}">Edit</a>${state.sample && !isFilling(p) ? '<button class="btn" type="button" id="relook">Look it up again with Claude</button>' : ''}<button class="btn danger" type="button" id="del" style="margin-left:auto">Delete</button></div>` : ''}`;
  drawTours($('#tourBox'), [p.title, p.city || p.area, p.country].filter(Boolean).join(' '), p, w ? '＋ Save' : '', null, null, tourAbout(p));
  if(!w) return;
  const tSel = $('#atTrip'), dSel = $('#atDay');
  const fillDays = () => { const t = tripById(tSel.value); if(!t) return; dSel.innerHTML = `<option value="">${esc(listName(t))}</option>` + dayKeys(t).map(k => `<option value="${esc(k)}">${esc(dayLabel(t, k))}</option>`).join(''); };
  if(tSel){ fillDays(); tSel.onchange = fillDays;
    $('#atGo').onclick = async () => { try{ await addToTrip(tSel.value, p.id, dSel.value); toast('Added to ' + (tripById(tSel.value) || {}).name); }catch{ toast('Couldn’t add it'); } }; }
  wireTalk(p);
  $('#been').onchange = e => bdoc('places/' + p.id).update({ been: e.target.checked }).catch(() => toast('Couldn’t save'));
  $$('[data-star]').forEach(b => b.onclick = () => bdoc('places/' + p.id).update({ rating: +b.dataset.star }).catch(() => {}));
  const notes = $('#myNotes'); notes.onchange = () => bdoc('places/' + p.id).update({ myNotes: notes.value.slice(0, 4000) }).then(() => toast('Notes saved'), () => toast('Couldn’t save'));
  const op = $('#onePh'); if(op) op.onclick = async () => { op.disabled = true; op.innerHTML = '<span class="spin"></span> Looking…'; await bdoc('places/' + p.id).update({ fillStatus: 'photo', fillClaim: Date.now() }).catch(() => {}); await findPhotosFor([p.id], ''); if(!(byId(p.id) || {}).photoId) toast('No photo found. Tap Edit to add your own.'); };
  const rt = $('#retry'); if(rt) rt.onclick = () => fillPlace(p.id, { name: p.title && !/^Saved from /.test(p.title) ? p.title : '', url: p.sourceUrl, caption: p.fillCaption });
  const rc = $('#recheck'); if(rc) rc.onclick = () => { const r = $('#relook'); if(r) r.click(); };
  const rl = $('#relook'); if(rl) rl.onclick = () => { if(confirm('Look this place up again? Claude will refresh the details (this counts as one import).')) fillPlace(p.id, { name: p.title, url: p.sourceUrl, caption: p.fillCaption }); };
  $('#del').onclick = async () => { if(!confirm('Delete “' + (p.title || 'this place') + '”? It will also be taken out of any trips.')) return;
    for(const x of planned) try{ await bdoc('trips/' + x.t.id).update({ items: { [x.iid]: { __delete__: true } } }); }catch{}
    await bdoc('places/' + p.id).delete().catch(() => {}); location.hash = '#/'; toast('Deleted'); };
}

/* ---------- add / edit a place ---------- */
function renderEditor(id){
  if(!canWrite()){ view.innerHTML = '<p class="status">You can look around this trip book, but only contributors can add places.</p>'; return; }
  const p = id ? byId(id) : null;
  if(id && !p){ view.innerHTML = '<p class="status">This place isn’t here anymore.</p>'; return; }
  const mode = p ? 'form' : (renderEditor.mode || (state.sample ? 'link' : 'form'));
  const d = p || { kind: 'Other' };
  state.shots = mode === 'link' ? state.shots : []; if(mode !== 'link') state.vid = null;
  const field = (k, label, ph, type) => `<label class="f"><span>${label}</span><input class="inp" id="f_${k}" ${type ? 'type="' + type + '"' : ''} value="${esc(d[k] || '')}" placeholder="${esc(ph || '')}"></label>`;
  view.innerHTML = `<div class="backbar"><a class="btn small" href="${p ? '#/p/' + esc(p.id) : '#/'}">← ${p ? 'Back' : 'Cancel'}</a></div>
  <div class="editor">
    <h1>${p ? 'Edit place' : 'Save a place'}</h1>
    ${p ? '' : `<span class="seg" role="group" aria-label="How to add it"><button type="button" data-mode="link" aria-pressed="${mode === 'link'}">From a link or video</button><button type="button" data-mode="msg" aria-pressed="${mode === 'msg'}">From a message</button><button type="button" data-mode="form" aria-pressed="${mode === 'form'}">Type it in</button></span>`}
    ${p ? '' : '<p class="small"><a href="#/share">📲 Or save straight from TikTok, Instagram and other apps with your phone’s Share button ›</a></p>'}
    ${mode === 'msg' ? `
      ${state.sample || state.claude === 'checking' ? '' : '<p class="note">Claude isn’t available right now, so messages can’t be read. You can still type the place in.</p>'}
      <p class="muted">Paste a message from WhatsApp, iMessage, an email or your notes, like “you have to try Da Michele in Naples, and walk Spaccanapoli at sunset”. Claude picks out every place it mentions and you choose which to keep.</p>
      <label class="f"><span>Message</span><textarea class="inp msgbox" id="mText" maxlength="6000" placeholder="Paste the message here"></textarea></label>
      <div class="row"><button class="btn primary" type="button" id="mGo" ${state.sample || state.claude === 'checking' ? '' : 'disabled'}>Find the places</button><span class="muted small">${esc(importsLine())}</span></div>`
    : mode === 'link' ? `
      ${state.sample || state.claude === 'checking' ? '' : '<p class="note">Claude isn’t available right now, so links can’t be read. You can still type the place in.</p>'}
      <label class="f"><span>Link</span><input class="inp" id="lUrl" type="url" inputmode="url" placeholder="https://www.tiktok.com/@…/video/…" autocomplete="off" value="${esc(state.prefill || '')}"></label>
      <p class="muted small" id="wallNote" ${walled(state.prefill) ? '' : 'hidden'}><span id="wallName">${esc(platform(state.prefill || '') || 'Facebook')}</span> sometimes hides posts from apps. Claude will try the link first; pasting the caption, or adding the video, makes it certain.</p>
      <label class="f"><span>Caption (optional; it helps with Facebook and Instagram)</span><textarea class="inp" id="lCap" placeholder="Paste the post’s caption. It often lists every place."></textarea></label>
      <div class="f" id="lMedia"><span class="muted small">Screenshots or the video (optional): save the reel, or screen-record it, and Claude reads the places shown on screen. Up to 4 screenshots and one video.</span>
        ${mediaRow()}</div>
      <div class="row"><button class="btn primary" type="button" id="lGo" ${state.sample || state.claude === 'checking' ? '' : 'disabled'}>Find the places</button><span class="muted small">${esc(importsLine())}</span></div>`
    : `
      <div class="formgrid">${field('title', 'Name', 'e.g. Pena Palace')}
        <label class="f"><span>Kind</span><select class="inp" id="f_kind">${KINDS.map(k => `<option${kindOf(d) === k ? ' selected' : ''}>${esc(k)}</option>`).join('')}</select></label></div>
      <div class="formgrid">${field('city', 'Town or city', 'Sintra')}${field('area', 'Region', 'Algarve')}${field('country', 'Country', 'Portugal')}</div>
      <label class="f"><span>What is it?</span><textarea class="inp" id="f_summary" placeholder="A sentence or two">${esc(d.summary || '')}</textarea></label>
      <div class="formgrid"><label class="f"><span>Why go (one per line)</span><textarea class="inp" id="f_why">${esc((d.why || []).join('\n'))}</textarea></label>
        <label class="f"><span>Tips (one per line)</span><textarea class="inp" id="f_tips">${esc((d.tips || []).join('\n'))}</textarea></label></div>
      <div class="formgrid"><label class="f"><span>Cost per person</span><select class="inp" id="f_cost"><option value="">Not sure</option>${COSTS.map(c => `<option${d.cost === c ? ' selected' : ''}>${c}</option>`).join('')}</select></label>
        ${field('costNote', 'Price detail', '€20 entry')}${field('duration', 'Time needed', 'Half day')}${field('bestTime', 'Best time', 'Weekday mornings')}</div>
      <div class="formgrid"><label class="f row" style="align-items:center;gap:8px"><input type="checkbox" id="f_bookAhead" ${d.bookAhead ? 'checked' : ''}> <span>Book ahead</span></label>${field('bookingNote', 'Booking note', 'Timed tickets sell out in summer')}</div>
      <div class="formgrid">${field('address', 'Address', '')}${field('hours', 'Hours', '')}</div>
      <div class="formgrid">${field('website', 'Website', 'https://', 'url')}${field('sourceUrl', 'Where you saw it', 'Link to the post', 'url')}</div>
      <div class="f"><span class="muted small">Photo</span><div class="photoedit">${d.photoId ? thumbHTML(d) : ''}<label class="btn small"><input type="file" id="f_photo" accept="image/*" hidden>${d.photoId ? 'Change photo' : 'Add a photo'}</label>${d.photoId ? '<button class="btn small ghost danger" type="button" id="noPhoto">Remove photo</button>' : ''}<span class="muted small" id="photoMsg"></span></div></div>
      <div class="row"><button class="btn primary" type="button" id="fSave">${p ? 'Save changes' : 'Save place'}</button></div>`}
  </div>`;
  $$('[data-mode]').forEach(b => b.onclick = () => { renderEditor.mode = b.dataset.mode; renderEditor(null); });
  if(mode === 'msg'){ $('#mText').focus();
    $('#mGo').onclick = async () => { const t = $('#mText').value.trim(); if(!t){ toast('Paste a message first'); return; } const b = $('#mGo'); b.disabled = true;
      try{ await startImport('', t, [], [], { message: true }); }catch(err){ toast('Couldn’t read it: ' + (err.message || 'try again')); b.disabled = false; } }; return; }
  if(mode === 'link'){
    wireMedia($('#lMedia'), state, $('#lGo')); state.prefill = '';
    const wall = () => { const u = normUrl($('#lUrl').value); $('#wallNote').hidden = !walled(u); if(walled(u)) $('#wallName').textContent = platform(u); };
    $('#lUrl').addEventListener('input', wall);
    $('#lGo').onclick = async () => {
      const b = $('#lGo'); b.disabled = true; const shots = [...state.shots, ...(state.vid ? state.vid.files : [])]; state.shots = []; state.vid = null;
      try{ await startImport($('#lUrl').value, $('#lCap').value, shots); }catch(err){ toast('Couldn’t read it: ' + (err.message || 'try again')); b.disabled = false; } };
    return;
  }
  let photo = null, dropPhoto = false;
  $('#f_photo').onchange = e => { photo = e.target.files[0] || null; dropPhoto = false; $('#photoMsg').textContent = photo ? 'New photo: ' + photo.name : ''; };
  const np = $('#noPhoto'); if(np) np.onclick = () => { dropPhoto = true; photo = null; $('#photoMsg').textContent = 'The photo will be removed when you save.'; };
  $('#fSave').onclick = async () => {
    const v = k => ($('#f_' + k) || {}).value || '';
    const f = { title: v('title').trim().slice(0, 120), kind: v('kind'), city: v('city').trim(), area: v('area').trim(), country: v('country').trim(), summary: v('summary').trim(),
      why: lines(v('why')).slice(0, 6), tips: lines(v('tips')).slice(0, 8), cost: v('cost'), costNote: v('costNote').trim(), duration: v('duration').trim(), bestTime: v('bestTime').trim(),
      bookAhead: $('#f_bookAhead').checked, bookingNote: v('bookingNote').trim(), address: v('address').trim(), hours: v('hours').trim(), website: safeUrl(v('website')), sourceUrl: normUrl(v('sourceUrl')), updatedAt: Date.now() };
    if(!f.title){ toast('Give it a name'); $('#f_title').focus(); return; }
    /* a region typed by hand is kept; otherwise the database sets it from the town (Rome is in Lazio) */
    const ar = $('#f_area'); if(ar && ar.value.trim() !== ar.defaultValue.trim()) f.areaByHand = !!f.area;
    f.platform = f.sourceUrl ? platform(f.sourceUrl) : '';
    const b = $('#fSave'); b.disabled = true; b.textContent = 'Saving…';
    try{
      if(photo && state.assets){ const a = await state.assets.upload(photo); f.photoId = a.id; f.photoCredit = ''; f.photoFit = 'fill'; f.photoSrc = ''; }
      else if(dropPhoto){ f.photoId = ''; f.photoCredit = ''; f.photoSrc = ''; }
      let pid = p && p.id;
      if(p){ if(p.fillStatus === 'failed' || fillStalled(p)) f.fillStatus = ''; await bdoc('places/' + p.id).update(f); }
      else pid = await savePlace(f);
      location.hash = '#/p/' + pid; toast('Saved');
    }catch(err){ b.disabled = false; b.textContent = 'Save'; toast('Couldn’t save: ' + (err.message || 'try again')); }
  };
}
/* ---------- a video of the post (saved, or screen-recorded): the moments it shows, for Claude to read ----------
   Everything happens on the phone: the video is sampled about once a second, a frame is kept whenever the picture changes
   (a new scene, or new words on screen such as "📍 Giolitti"), and up to 24 kept frames are laid out four to a sheet, each
   marked with its time. Claude reads the sheets like screenshots. The video itself is never uploaded. Words that are only
   spoken aren't heard. */
const VID_FRAMES = 24, VID_PER = 4;
const isSheet = f => !!f && /^frames-\d+\.jpg$/.test(f.name || '');
const mmss = t => Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0');
async function videoSheets(file, onp){
  const url = URL.createObjectURL(file), v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.setAttribute('playsinline', ''); v.preload = 'auto'; v.src = url;
  try{
    await new Promise((ok, no) => { v.onloadeddata = ok; v.onerror = () => no(new Error('unsupported')); setTimeout(() => no(new Error('slow')), 20000); });
    const dur = isFinite(v.duration) ? v.duration : 0, vw = v.videoWidth, vh = v.videoHeight;
    if(!dur || !vw || !vh) throw new Error('unsupported');
    const step = Math.max(1, dur / 90), times = []; for(let t = Math.min(0.4, dur / 2); t < dur; t += step) times.push(t);
    const a = vw / vh, tw = Math.round(Math.sqrt(1.1e6 * a / VID_PER)), th = Math.round(tw / a);   /* each sheet ≈ 1.1 megapixels, what Claude reads at full detail */
    const sm = document.createElement('canvas'); sm.width = 48; sm.height = Math.max(8, Math.round(48 / a)); const sx = sm.getContext('2d', { willReadFrequently: true });
    const fr = document.createElement('canvas'); fr.width = tw; fr.height = th; const fx = fr.getContext('2d');
    const seek = t => new Promise(ok => { let done = false; const fin = () => { if(done) return; done = true; v.removeEventListener('seeked', fin); ok(); }; v.addEventListener('seeked', fin); v.currentTime = t; setTimeout(fin, 4000); });
    const kept = []; let last = null, lastT = -99;
    for(const [i, t] of times.entries()){
      await seek(t); onp && onp(Math.round(i / times.length * 90));
      sx.drawImage(v, 0, 0, sm.width, sm.height); const px = sx.getImageData(0, 0, sm.width, sm.height).data, g = new Int32Array(px.length / 4);
      for(let j = 0; j < g.length; j++) g[j] = px[j * 4] * 65536 + px[j * 4 + 1] * 256 + px[j * 4 + 2];   /* the colour, packed */
      /* changed: the whole picture moved on, or a patch of it did (new words on screen), or six seconds have passed */
      let changed = !last || t - lastT >= 6;
      if(!changed){ let tot = 0; const B = 8, bw = Math.ceil(sm.width / B), bh = Math.ceil(sm.height / B), blk = new Float32Array(bw * bh), cnt = new Float32Array(bw * bh);
        for(let y = 0; y < sm.height; y++) for(let x = 0; x < sm.width; x++){ const k = y * sm.width + x, c1 = g[k], c0 = last[k], d = (Math.abs((c1 >> 16) - (c0 >> 16)) + Math.abs((c1 >> 8 & 255) - (c0 >> 8 & 255)) + Math.abs((c1 & 255) - (c0 & 255))) / 3; tot += d; const b = Math.floor(y / B) * bw + Math.floor(x / B); blk[b] += d; cnt[b]++; }
        changed = tot / g.length > 14 || blk.some((d, b) => d / cnt[b] > 40); }
      if(!changed) continue;
      last = g; lastT = t; fx.drawImage(v, 0, 0, tw, th);
      kept.push({ t, blob: await new Promise(ok => fr.toBlob(ok, 'image/jpeg', 0.85)) });
    }
    let pick = kept.filter(k => k.blob);
    if(pick.length > VID_FRAMES) pick = [...Array(VID_FRAMES)].map((_, i) => pick[Math.round(i * (pick.length - 1) / (VID_FRAMES - 1))]);
    const files = [], gap = 6;
    for(let s0 = 0; s0 < pick.length; s0 += VID_PER){
      const part = pick.slice(s0, s0 + VID_PER), cols = part.length > 1 ? 2 : 1, rows = Math.ceil(part.length / cols);
      const c = document.createElement('canvas'); c.width = cols * tw + (cols - 1) * gap; c.height = rows * th + (rows - 1) * gap; const x = c.getContext('2d');
      x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
      for(const [i, k] of part.entries()){
        const bmp = await createImageBitmap(k.blob), ox = (i % cols) * (tw + gap), oy = Math.floor(i / cols) * (th + gap);
        x.drawImage(bmp, ox, oy, tw, th);
        const lab = `${s0 + i + 1} · ${mmss(k.t)}`, fs = Math.max(14, Math.round(tw / 22)); x.font = `600 ${fs}px system-ui, sans-serif`;
        const w = x.measureText(lab).width + fs; x.fillStyle = 'rgba(0,0,0,.72)'; x.fillRect(ox + 6, oy + 6, w, fs * 1.5); x.fillStyle = '#fff'; x.fillText(lab, ox + 6 + fs / 2, oy + 6 + fs * 1.1);
      }
      const blob = await new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.84));
      if(blob) files.push(new File([blob], `frames-${files.length + 1}.jpg`, { type: 'image/jpeg' }));
    }
    onp && onp(100);
    return { files, frames: pick.length, dur };
  } finally { URL.revokeObjectURL(url); v.removeAttribute('src'); try{ v.load(); }catch{} }
}
/* What Claude is told about the pictures: screenshots, and frames from the video */
function attachLine(images){
  const nv = images.filter(isSheet).length, ns = images.length - nv;
  return [ns ? `Attached: ${ns} screenshot(s) of the post. Read any on-screen text, captions, location tags, signs and landmarks.` : '',
    nv ? `Attached: ${nv} image(s) of frames from the video itself, in the order they appear. Each image holds up to ${VID_PER} frames (left to right, then top to bottom), each marked with its number and time in the video. Videos like this usually show each place's name on screen as it comes up (a title, a caption, a location pin like "📍 Giolitti", a sign, a menu or a storefront): read every one, and treat each place shown as one the video recommends. Words that were only spoken aren't included.` : ''].filter(Boolean).join('\n');
}
/* The "Add screenshots" and "Add the video" buttons, shared by the link form and the try-again screen */
function wireMedia(box, store, go){
  const sh = box.querySelector('[data-shots]'), vi = box.querySelector('[data-vid]'), list = box.querySelector('.shots'), msg = box.querySelector('[data-vidmsg]');
  const draw = () => {
    list.innerHTML = store.shots.map((f, i) => `<figure><img src="${URL.createObjectURL(f)}" alt="Screenshot ${i + 1}"><button type="button" data-sx="${i}" aria-label="Remove screenshot ${i + 1}">×</button></figure>`).join('')
      + (store.vid ? `<figure class="vidfig"><img src="${URL.createObjectURL(store.vid.files[0])}" alt="Frames from your video"><span>🎬 ${store.vid.frames}</span><button type="button" data-vx aria-label="Remove the video">×</button></figure>` : '');
    list.querySelectorAll('[data-sx]').forEach(b => b.onclick = () => { store.shots.splice(+b.dataset.sx, 1); draw(); });
    const vx = list.querySelector('[data-vx]'); if(vx) vx.onclick = () => { store.vid = null; msg.textContent = ''; draw(); };
  };
  sh.onchange = e => { store.shots = [...store.shots, ...e.target.files].filter(f => /^image\//.test(f.type)).slice(0, 4); e.target.value = ''; draw(); };
  vi.onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if(!f) return;
    if(!/^video\//.test(f.type) && !/\.(mp4|mov|m4v|webm|3gp)$/i.test(f.name)){ msg.textContent = 'That isn’t a video. Pick the saved reel or a screen recording.'; return; }
    const label = vi.closest('label'), was = go && go.disabled; label.classList.add('busy'); if(go) go.disabled = true;
    msg.textContent = 'Reading the video on this phone…';
    try{
      const r = await videoSheets(f, n => { msg.textContent = `Reading the video on this phone… ${n}%`; });
      if(!r.files.length) throw new Error('empty');
      store.vid = r; msg.textContent = `${r.frames} moment${r.frames === 1 ? '' : 's'} from your ${mmss(r.dur)} video, ready for Claude. Names only said out loud aren’t picked up: type them in the caption.`;
    }catch(err){ store.vid = null; msg.textContent = 'This phone couldn’t play that video. Try a screen recording, or add screenshots instead.'; }
    label.classList.remove('busy'); if(go) go.disabled = was; draw();
  };
  draw();
}
const mediaRow = () => `<div class="row"><label class="btn small"><input type="file" data-shots accept="image/*" multiple hidden>Add screenshots</label><label class="btn small"><input type="file" data-vid accept="video/*" hidden>🎬 Add the video</label><div class="shots"></div></div><p class="muted small" data-vidmsg aria-live="polite" style="margin:4px 0 0"></p>`;
function importsLine(){ const i = window.NextStopWeb.imports(); return i.unlimited ? '' : i.left != null ? i.left + ' of ' + i.limit + ' free link imports left this week (one link counts once, however many places it has)' : ''; }

/* ---------- trips ---------- */
function tripCover(t){ for(const it of Object.values(t.items || {})){ const p = it && byId(it.placeId); if(p && p.photoId) return p.photoId; } return ''; }
function tripCard(t){
  if(isMaybe(t)) return planCard(t);
  const n = Object.values(t.items || {}).filter(it => it && it.placeId).length, cd = countdown(t), cov = tripCover(t);
  return `<a class="tripcard" href="#/t/${esc(t.id)}"><div class="band" style="--h:${hue(t.destination || t.name)}">${cov ? `<img src="/_blob/${esc(cov)}" alt="">` : ''}<b>${esc(t.name || 'Trip')}</b></div>
    <div class="tb"><span>${esc(t.destination || '')}</span><span class="muted small">${esc(tripDates(t))}</span><span class="row small" style="justify-content:space-between">${isCancelled(t) ? '<span class="maybetag">Cancelled</span>' : isMaybe(t) ? '<span class="maybetag">Maybe</span>' : cd ? `<span class="countdown">${esc(cd)}</span>` : '<span></span>'}<span class="muted">${n} stop${n === 1 ? '' : 's'}</span></span></div></a>`;
}
/* ---------- Planning ----------
   A plan is a place you're thinking about (a country, region or city) with the ideas you'd like to do there:
   no dates or days needed. Stored as a trip with maybe:true, so a plan becomes a trip by turning that off. */
function planCard(t){
  const need = tripNeeds(t), cov = tripCover(t), days = dayKeys(t).length;
  return `<a class="tripcard plancard" href="#/t/${esc(t.id)}"><div class="band" style="--h:${hue(t.destination || t.name)}">${cov ? `<img src="/_blob/${esc(cov)}" alt="">` : ''}<b>${esc(t.name || 'Plan')}</b></div>
    <div class="tb"><span>${esc(t.destination && t.destination !== t.name ? t.destination : '')}</span><span class="muted small">${need.places ? `${need.places} idea${need.places === 1 ? '' : 's'} · about ${esc(fmtM(Math.max(30, Math.round(need.mins / 30) * 30)))}` : 'No ideas yet'}</span>
    <span class="row small" style="justify-content:space-between"><span class="muted">${days ? `${days} day${days === 1 ? '' : 's'} planned` : need.days ? `Roughly ${need.days} day${need.days === 1 ? '' : 's'}` : ''}</span><span class="muted">${t.start ? esc(fmt(t.start, { month: 'short', day: 'numeric' })) : ''}</span></span>${goMini(t)}</div></a>`;
}
const goMini = t => { const C = costOf(t, null); if(!C) return ''; const P = goPlan(t);
  return `<span class="small gomini">💰 About ${esc(money(round10(C.share), C.cur))}${C.people > 1 ? ' each' : ''}${P && P.first && !P.by ? ` · go from ${esc(goMonth(P.first))}` : ''}</span>`; };
function placeNames(){
  const seen = new Map(), add = (x, n) => { x = String(x || '').trim(); if(x.length > 1) seen.set(x, (seen.get(x) || 0) + n); };
  const reg = regionsById(state.places);
  for(const p of state.places){ add(p.country, 3); add((reg.get(p.id) || {}).region, 2); add(p.city, 1); }
  return [...seen].sort((a, b) => b[1] - a[1]).map(x => x[0]).slice(0, 60);
}
function renderTrips(){
  const today = todayIso(), w = canWrite();
  /* the trip list redraws when anything syncs; keep a half-filled New trip form as it was */
  const was = $('#tripForm'), kept = was && !was.hidden ? [...was.querySelectorAll('input')].map(i => [i.id, i.type === 'checkbox' ? i.checked : i.value]) : null;
  const plans = state.trips.filter(isMaybe).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const real = state.trips.filter(t => !isMaybe(t));
  const past = real.filter(t => isCancelled(t) || (t.end && t.end < today)).sort((a, b) => (b.end || b.start || iso(new Date(b.cancelledAt || 0))).localeCompare(a.end || a.start || iso(new Date(a.cancelledAt || 0))));
  const nCan = past.filter(isCancelled).length;
  const next = real.filter(t => !past.includes(t)).sort((a, b) => (a.start || '9999') .localeCompare(b.start || '9999') || (b.createdAt || 0) - (a.createdAt || 0));
  const showNew = /booked=1/.test(location.hash);
  const names = placeNames(), planned = new Set(plans.map(t => String(t.destination || t.name).toLowerCase()));
  const sugg = names.filter(n => !planned.has(n.toLowerCase())).slice(0, 6);
  /* every trip starts in Planning; one you've already booked can skip straight to Booked */
  view.innerHTML = `<div class="sechead"><h1>Trips</h1></div>
    <section id="plans" class="plansec"><div class="sechead" style="margin-top:6px"><h2>Planning</h2>${plans.length >= 2 ? `<a class="btn small" href="#/compare/${esc(plans.slice(0, 2).map(t => t.id).join(','))}">⇄ Compare</a>` : ''}</div>
    <p class="muted small" style="margin-top:-6px">Where are you thinking of going? No dates needed yet. Or start from a <a href="explore.html">trip idea</a>.</p>
    ${w ? `<form class="planadd" id="planAdd" novalidate><div class="row"><input class="inp" id="plWhere" list="plNames" placeholder="Where to?" maxlength="80" autocomplete="off" aria-label="Where are you thinking of going?" style="flex:1;min-width:0"><button class="btn primary" type="submit">＋ Plan it</button></div>
      <datalist id="plNames">${names.map(n => `<option value="${esc(n)}">`).join('')}</datalist>
      ${sugg.length ? `<div class="chips">${sugg.map(n => `<button class="chip" type="button" data-plwhere="${esc(n)}">＋ ${esc(n)}</button>`).join('')}</div>` : ''}</form>
      <p class="small" style="margin:10px 0 0"${showNew ? ' hidden' : ''} id="bookedLink"><button class="linkbtn" type="button" id="newT">Already booked? Skip to Booked →</button></p>
      <form class="box newtrip" id="tripForm" ${showNew ? '' : 'hidden'} novalidate>
      <h3>Add a booked trip</h3>
      <div class="formgrid"><label class="f"><span>Trip name</span><input class="inp" id="tName" placeholder="e.g. Portugal in May" maxlength="80"></label>
        <label class="f"><span>Where to</span><input class="inp" id="tDest" placeholder="e.g. Lisbon & the Algarve, Portugal" maxlength="120"></label></div>
      <div class="formgrid"><label class="f"><span>First day</span><input class="inp" id="tStart" type="date"></label><label class="f"><span>Last day</span><input class="inp" id="tEnd" type="date"></label>
        <label class="f"><span>No dates yet? Number of days (optional)</span><input class="inp" id="tDays" type="number" min="1" max="30" placeholder="Not sure yet"></label></div>
      <div class="row"><button class="btn primary" type="submit">Add to Booked</button><button class="btn ghost" type="button" id="tCancel">Cancel</button></div></form>` : ''}
    ${plans.length ? `<div class="tripgrid" style="margin-top:14px">${plans.map(planCard).join('')}</div>` : ''}</section>
    ${next.length ? `<div class="sechead" style="margin-top:28px"><h2>Booked</h2></div><div class="tripgrid">${next.map(tripCard).join('')}</div>` : ''}
    ${past.length ? `<section id="history"><div class="sechead" style="margin-top:28px"><h2>Travel history</h2></div><p class="muted small" style="margin-top:-6px">${past.length - nCan} trip${past.length - nCan === 1 ? '' : 's'} taken${nCan ? ` · ${nCan} cancelled` : ''}</p><div class="tripgrid">${past.map(tripCard).join('')}</div></section>` : ''}`;
  if(/new=1/.test(location.hash) && w && !render.same) requestAnimationFrame(() => { const i = $('#plWhere'); if(i) i.focus(); });
  if(route()[0] === 'plan' && !render.same) requestAnimationFrame(() => { const p = $('#plans'); if(p) window.scrollTo(0, p.getBoundingClientRect().top + window.scrollY - 70); });
  const form = $('#tripForm'), nb = $('#newT');
  if(!form) return;
  if(kept && w){ form.hidden = false; $('#bookedLink').hidden = true; for(const [k, v] of kept){ const i = k && $('#' + k); if(i){ if(i.type === 'checkbox') i.checked = v; else i.value = v; } } }
  if(nb) nb.onclick = () => { form.hidden = false; $('#bookedLink').hidden = true; $('#tName').focus(); };
  const cx = $('#tCancel'); if(cx) cx.onclick = () => { form.hidden = true; $('#bookedLink').hidden = false; if(/booked=1/.test(location.hash)) location.hash = '#/trips'; };
  form.onsubmit = async e => { e.preventDefault();
    const name = $('#tName').value.trim(), dest = niceDest($('#tDest').value); let start = $('#tStart').value, end = $('#tEnd').value;
    if(!name && !dest){ toast('Give the trip a name or a destination'); return; }
    if(start && !end) end = start; if(end && !start) start = end; if(start && end && end < start) [start, end] = [end, start];
    if(start && daysBetween(start, end) > 44){ toast('Trips can be up to 45 days long'); return; }
    const id = newId('t');
    try{ await bdoc('trips/' + id).set({ name: name || dest, destination: dest, start: start || '', end: end || '', nDays: $('#tDays').value ? Math.max(1, Math.min(30, +$('#tDays').value)) : 0, items: {}, packing: {}, notes: '', addedBy: state.me, createdAt: Date.now(), bookedAt: Date.now() });
      location.hash = '#/t/' + id; }catch(err){ toast('Couldn’t create it: ' + (err.message || 'try again')); } };
  if(!w) return;
  const go = async where => { where = niceDest(String(where || '').slice(0, 80)); if(!where){ $('#plWhere').focus(); toast('Type a place'); return; }
    const same = plans.find(t => String(t.destination || t.name).toLowerCase() === where.toLowerCase()); if(same){ location.hash = '#/t/' + same.id; return; }
    const id = newId('t');
    try{ await bdoc('trips/' + id).set({ name: where, destination: where, start: '', end: '', nDays: 0, items: {}, packing: {}, notes: '', maybe: true, addedBy: state.me, createdAt: Date.now() });
      location.hash = '#/t/' + id; }catch(err){ toast('Couldn’t add it: ' + (err.message || 'try again')); } };
  $('#planAdd').onsubmit = e => { e.preventDefault(); go($('#plWhere').value); };
  $$('[data-plwhere]').forEach(b => b.onclick = () => { b.disabled = true; go(b.dataset.plwhere); });
}
/* A trip's frame, the same on every tab: back, the name and dates on two short lines, a ⋯ menu for the trip's actions,
   what's next while the trip is on, and the tabs on one row that scrolls sideways on a phone. Only "It’s booked"
   stays out of the menu, on a plan: it's the one thing to do there. */
function tripHead(t, sub){
  const cd = countdown(t), npack = Object.values(t.packing || {}).filter(Boolean), done = npack.filter(x => x.checked).length;
  const spentList = costList(t).filter(c => !c.settle && !c.unpaid), nCost = spentList.length, spentOn = spentList.reduce((a, c) => a + c.amount, 0), nJournal = journalList(t).length;
  const w = canWrite(), maybe = isMaybe(t), keys = dayKeys(t), nPlaced = Object.values(t.items || {}).filter(it => it && it.placeId && keys.includes(it.day)).length;
  const acts = [
    w ? `<button type="button" role="menuitem" data-sharetrip="${esc(t.id)}">🔗 Share a link</button>` : '',
    maybe ? `<a role="menuitem" href="#/compare/${esc([t.id, ...state.trips.filter(x => isMaybe(x) && x.id !== t.id).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 1).map(x => x.id)].join(','))}">⇄ Compare plans</a>` : '',
    !maybe && keys.some(fromIso) && Object.values(t.items || {}).some(Boolean) ? `<button type="button" role="menuitem" data-caltrip="${esc(t.id)}">📅 Add to calendar</button>` : '',
    !maybe && w && state.sample ? `<button type="button" role="menuitem" data-importbk="${esc(t.id)}">📥 Import bookings</button>` : '',
    w && keys.length && state.sample && nPlaced >= 2 ? `<button type="button" role="menuitem" data-resort="${esc(t.id)}">✨ Sort into days again</button>` : '',
    FILES && (w || nDocs(t)) ? `<button type="button" role="menuitem" data-docs="${esc(t.id)}">📎 Travel documents${nDocs(t) ? ' (' + nDocs(t) + ')' : ''}</button>` : '',
    w && !maybe && !isCancelled(t) && !(t.end && t.end < todayIso()) ? `<button type="button" role="menuitem" data-canceltrip="${esc(t.id)}">✕ Cancel trip</button>` : '',
    w && isCancelled(t) ? `<button type="button" role="menuitem" data-restoretrip="${esc(t.id)}">↩ Restore trip</button>` : '',
    w ? `<a role="menuitem" href="#/t/${esc(t.id)}/edit">✎ ${maybe ? 'Edit plan' : 'Edit trip'}</a>` : '',
    w ? `<button type="button" role="menuitem" class="danger" data-deltrip="${esc(t.id)}">🗑 Delete ${maybe ? 'plan' : 'trip'}</button>` : ''].filter(Boolean);
  prefetchDocs(t);
  const tab = (key, href, label) => `<a href="${href}" ${sub === key ? 'aria-current="page"' : ''}>${label}</a>`;
  return `<div class="triptop"><a class="back" href="${maybe ? '#/plan' : '#/trips'}" aria-label="Back to Trips">←</a>
    <div class="tt">${maybe ? '<span class="maybetag">Planning</span>' : isCancelled(t) ? '<span class="maybetag">Cancelled</span>' : ''}<h1>${esc(t.name || 'Trip')}</h1><div class="muted small">${esc([t.destination, tripDates(t)].filter(Boolean).join(' · '))}${cd ? ` · <span class="countdown">${esc(cd)}</span>` : ''}</div></div>
    ${acts.length ? `<div class="menuwrap"><button class="more" type="button" data-menu aria-haspopup="menu" aria-expanded="false" aria-label="Trip options" title="Trip options">⋯</button><div class="popmenu" role="menu" hidden>${acts.join('')}</div></div>` : ''}</div>
  ${maybe && w ? (gp => `<p class="small" style="margin:-4px 0 10px"><button class="linkbtn" type="button" data-official="${esc(t.id)}"${gp && gp.first ? ` data-go="${esc(iso(gp.first))}"` : ''}>Already booked? Move to Booked →</button></p>`)(t.start ? null : goPlan(t)) : ''}
  ${sub !== 'go' && !maybe && !isCancelled(t) ? liveStrip(t) : ''}${sub !== 'journal' && !maybe ? recapStrip(t) : ''}
  ${foldTabs(`<nav class="subtabs" aria-label="Trip sections">${tab('plan', `#/t/${esc(t.id)}`, maybe && noDays(t) ? 'Ideas' : 'Plan')}${maybe && noDays(t) ? '' : tab('go', `#/t/${esc(t.id)}/go`, 'On the day')}${maybe && !npack.length ? '' : tab('pack', `#/t/${esc(t.id)}/pack`, `Packing${npack.length ? ' ' + done + '/' + npack.length : ''}${sub !== 'pack' && w && !tripStarted(t) && packHints(t).list.some(h => h.why.some(y => /^(Rain|Snow|Highs|Lows|Below)/.test(y))) ? '<span class="newdot" title="Suggestions for the weather"></span>' : ''}`)}${tab('costs', `#/t/${esc(t.id)}/costs`, `Costs${nCost ? ' ' + esc(money(spentOn, tripCur(t))) : ''}`)}${tab('map', `#/t/${esc(t.id)}/map`, 'Map')}${maybe ? '' : tab('journal', `#/t/${esc(t.id)}/journal`, `Journal${nJournal ? ' ' + nJournal : ''}`)}</nav>`)}`;
}
/* A trip shows at most four tabs: Plan, On the day and Costs, plus whichever you're on; the rest sit under More */
function foldTabs(html){
  const tabs = html.match(/<a [^>]*>[\s\S]*?<\/a>/g) || [];
  if(tabs.length <= 4) return html;
  const main = /\/(go|costs)"|href="#\/t\/[^/"]+"/, cur = a => /aria-current/.test(a);
  let keep = tabs.filter(a => main.test(a)); const rest = tabs.filter(a => !keep.includes(a)), on = rest.find(cur);
  const dot = rest.some(a => /newdot/.test(a)) ? '<span class="newdot" title="Something new"></span>' : '';
  const label = on ? on.replace(/<[^>]+>/g, '').trim() : 'More';   /* on Packing, Map or Journal the button says where you are */
  const text = a => a.replace(/<[^>]+>/g, '').trim();
  /* on a phone the four must fit on one line: a long Costs total gives way first */
  if(keep.map(text).join('').length + label.length > 34) keep = keep.map(a => /\/costs"/.test(a) ? a.replace(/>Costs [^<]*/, '>Costs') : a);
  return `<nav class="subtabs fit" aria-label="Trip sections">${keep.join('')}<div class="menuwrap tabmore"><button class="more${on ? ' on' : ''}" type="button" data-menu aria-haspopup="menu" aria-expanded="false">${esc(label)} ▾${dot}</button><div class="popmenu" role="menu" hidden>${rest.map(a => a.replace('<a ', '<a role="menuitem" ').replace(/<span class="newdot"[^>]*><\/span>/, ' •')).join('')}</div></div></nav>`;
}
const notFoundTrip = () => { view.innerHTML = '<div class="backbar"><a class="btn small" href="#/trips">← Trips</a></div><p class="status">This trip isn’t here anymore.</p>'; };
/* A destination as people write it, tidied: names your places already use keep their spelling ("malaga" → "Málaga"),
   other lowercase words get a capital ("rome italy" → "Rome Italy"), and small joining words stay small. */
const SMALL_WORDS = new Set('and of the de di da do del della la le las los el y e et in on to'.split(' '));
function niceDest(s){
  const known = new Map(); for(const p of state.places) for(const v of [p.city, p.area, p.country]) if(v && !/\s/.test(v.trim())) known.set(titleKey(v), v.trim());
  return String(s || '').trim().replace(/\s+/g, ' ').split(' ').map((w, i) => { const k = titleKey(w), lead = w.match(/^[^\p{L}\d]*/u)[0], tail = w.match(/[^\p{L}\d]*$/u)[0];
    if(known.has(k) && w.toLowerCase() === w) return lead + known.get(k) + tail;
    if(w !== w.toLowerCase() || (i && SMALL_WORDS.has(k))) return w;
    return w.replace(/\p{L}/u, c => c.toUpperCase()); }).join(' ');
}
/* Which saved places belong to a trip: matched on the places' own city, region and country, never on their titles
   or parts of words (so "TEST Portugal" doesn't pick up Mercato di Testaccio). Each part of the destination ("Lisbon
   & Porto", "Rome, Italy") is read for the town, region or country names your places use, and the most specific one
   wins: "Rome italy" means the city of Rome, not all of Italy. A country named alongside narrows it down. */
const destCache = { key: '', arr: null, fn: null };
function destRule(t){
  const dest = String(t.destination || t.name || ''), key = dest + '|' + state.places.length;
  if(destCache.key === key && destCache.arr === state.places) return destCache.fn;
  const names = { city: new Set(), area: new Set(), country: new Set() };
  for(const p of state.places) for(const lv of ['city', 'area', 'country']){ const k = titleKey(p[lv]); if(k) names[lv].add(k); }
  const has = (part, n) => (' ' + part + ' ').includes(' ' + n + ' ');
  const rules = dest.split(/[,&/+]| and /i).map(titleKey).filter(Boolean).map(part => {
    const found = lv => [...names[lv]].filter(n => has(part, n));
    const country = found('country');
    for(const lv of ['city', 'area']){ const f = found(lv).filter(n => !country.includes(n) || lv === 'city'); if(f.length) return { lv, f, country }; }
    return country.length ? { lv: 'country', f: country, country: [] } : null; }).filter(Boolean);
  /* "Rome, Italy" splits into a city part and a country part: the country only narrows the city */
  const specific = rules.filter(r => r.lv !== 'country'), cs = rules.filter(r => r.lv === 'country').flatMap(r => r.f);
  const use = specific.length ? specific.map(r => ({ ...r, country: [...r.country, ...cs] })) : rules;
  const hit = (r, p) => r.f.includes(titleKey(p[r.lv])) && (!r.country.length || r.country.includes(titleKey(p.country)));
  /* a city also takes in what's right next to it, like the Vatican for Rome: anything within 10 km of its places */
  for(const r of use) if(r.lv === 'city'){ const at = state.places.filter(p => hit(r, p) && isFinite(+p.lat) && isFinite(+p.lng) && p.lat !== '' && p.lat != null);
    if(at.length) r.mid = { lat: at.reduce((a, p) => a + +p.lat, 0) / at.length, lng: at.reduce((a, p) => a + +p.lng, 0) / at.length }; }
  const fn = p => use.some(r => hit(r, p) || (r.mid && p.lat != null && p.lat !== '' && nearM(r.mid, { lat: +p.lat, lng: +p.lng }, 10000)));
  fn.label = use.length ? use.map(r => { const hit = state.places.find(p => r.f.includes(titleKey(p[r.lv]))); return hit ? hit[r.lv] : r.f[0]; }).join(' & ') : '';
  destCache.key = key; destCache.arr = state.places; destCache.fn = fn; return fn;
}
function matchesDest(t, p){ return destRule(t)(p); }
/* A stop on the Plan tab: its time (tap to set one), the place, and one ⋯ for everything else: time and booking,
   move up or down, move to another day, remove. Or drag it: press and hold on a phone, or just drag with a mouse. */
function itemHTML(t, it, keys, pos, len){
  const p = it.placeId ? byId(it.placeId) : null, w = canWrite(), name = it.placeId ? (p ? p.title : 'Deleted place') : (it.text || 'Note');
  const acts = w ? `<div class="menuwrap"><button class="more" type="button" data-menu aria-haspopup="menu" aria-expanded="false" aria-label="More for ${esc(name)}" title="Time, move, remove">⋯</button><div class="popmenu" role="menu" hidden>
    <button type="button" role="menuitem" data-time="${esc(it.iid)}">🕘 ${it.time ? 'Change time or booking' : 'Set a time or booking'}</button>
    ${len > 1 ? `<button type="button" role="menuitem" data-up="${esc(it.iid)}" ${pos === 0 ? 'disabled' : ''}>↑ Move up</button><button type="button" role="menuitem" data-down="${esc(it.iid)}" ${pos === len - 1 ? 'disabled' : ''}>↓ Move down</button>` : ''}
    ${len > 1 || keys.length ? `<p class="pmtip">Or press and hold a stop, then drag it</p>` : ''}
    ${keys.length ? `<div class="pmhead">Move to</div>${['', ...keys].filter(k => (it.day || '') !== k).map(k => `<button type="button" role="menuitem" data-moveto="${esc(it.iid)}" data-to="${k ? esc(k) : '_'}">${k ? esc(dayLabel(t, k)) : 'Not scheduled'}</button>`).join('')}` : ''}
    <button type="button" role="menuitem" class="danger" data-rm="${esc(it.iid)}">Remove from ${isMaybe(t) ? 'plan' : 'trip'}</button></div></div>` : '';
  const tm = it.time ? `<button class="tm" type="button" ${w ? `data-time="${esc(it.iid)}"` : 'disabled'} aria-label="Time and booking">${esc(it.time)}${it.end ? `<small>${esc(it.end)}</small>` : ''}</button>` : '<span class="tm" aria-hidden="true"></span>';
  const booked = it.booked ? '✓ Booked' + (it.conf ? ' · ' + it.conf : '') : p && p.bookAhead ? 'Book ahead' : '';
  if(!it.placeId) return `<li class="item note-item" ${w ? `data-drag="item:${esc(it.iid)}"` : ''}>${tm}<div class="it"><b>${it.icon && it.icon !== '📝' ? esc(it.icon) + ' ' : ''}${esc(it.text || 'Note')}</b><small>${esc(booked || 'Note')}</small></div>${acts}</li>`;
  return `<li class="item" ${w ? `data-drag="item:${esc(it.iid)}"` : ''}>${tm}<a class="mini" href="#/p/${esc(it.placeId)}">${miniHTML(p || { title: 'Deleted place' })}</a>
    <div class="it"><a href="#/p/${esc(it.placeId)}"><b>${esc(name)}</b></a><small>${esc(p ? [booked, kindOf(p), p.city || p.area, p.duration].filter(Boolean).join(' · ') : 'This place was deleted')}</small></div>${acts}</li>`;
}
/* Days a place is closed, read from its saved hours when they say so plainly: "closed Mon", "closed Mondays and Tuesdays",
   or opening days listed ("Tue–Sun 9:00–19:00", "Tue–Sat …, Sun …" means closed Monday). Hours that change with the
   season or month, or only hedge ("check the site", "varies"), give nothing: a wrong warning is worse than none. */
const WDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const WDAY_NAMES = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
const WD = '(sun|mon|tue|wed|thu|fri|sat)(?:[a-z]*days?|s|r|rs)?\\b\\.?';
function closedDays(hours){
  const h = String(hours || '').toLowerCase().replace(/\([^)]*\)/g, ' ');
  if(!h || /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b.*\b(to|–|-)\b|season|summer|winter|varies|vary|check|confirm|conflict|disagree|roughly|about|selected|some days/.test(h) && !/closed\s+(on\s+)?(sun|mon|tue|wed|thu|fri|sat)/.test(h)) return new Set();
  const day = w => WDAYS.indexOf(w.slice(0, 3));
  const out = new Set();
  /* "closed Mon", "closed Mondays and Tuesdays", "closed Mon, 1 May, 25 Dec" (dates are ignored) */
  const closedRe = new RegExp('closed\\s+(?:on\\s+)?((?:' + WD + '(?:\\s*(?:,|and|&|/)\\s*)?)+)', 'g');
  let m; const shut = [];
  while((m = closedRe.exec(h))){ for(const w of m[1].match(new RegExp(WD, 'g')) || []) out.add(day(w)); shut.push([m.index, m.index + m[0].length]); }
  /* opening days: ranges ("tue–sun") and single days mentioned outside the "closed …" parts */
  let rest = h; for(const [a, b] of shut.reverse()) rest = rest.slice(0, a) + ' ' + rest.slice(b);
  if(/\b(daily|every day|all week|24 hours|always)\b/.test(rest)) return out;
  const open = new Set(), rangeRe = new RegExp(WD + '\\s*(?:–|-|to)\\s*' + WD, 'g');
  rest = rest.replace(rangeRe, (all, a, b) => { let i = day(a); const j = day(b); for(let n = 0; n < 7; n++){ open.add(i); if(i === j) break; i = (i + 1) % 7; } return ' '; });
  for(const w of rest.match(new RegExp('\\b' + WD + '\\b', 'g')) || []) open.add(day(w));
  if(open.size && open.size < 7) for(let i = 0; i < 7; i++) if(!open.has(i)) out.add(i);
  return out;
}
/* A place planned on a dated day it's closed: "Closed on Mondays (hours: …)" */
function closedWarn(p, k){
  const d = fromIso(k); if(!p || !d || !p.hours) return '';
  return closedDays(p.hours).has(d.getDay()) ? `Probably closed on ${WDAY_NAMES[d.getDay()]}. Its hours: “${String(p.hours).slice(0, 140)}”` : '';
}
/* The Plan tab's list for a day, with what the day planner noticed between the stops: overlaps, too little time to get
   somewhere, times out of order, and drives long enough to matter. Short walks and free time stay on the On the day timeline. */
function planList(t, k, list, keys){
  if(!k) return list.map((it, i) => itemHTML(t, it, keys, i, list.length)).join('');
  const d = dayPlan(t, k), by = new Map(d.rows.map(r => [r.it.iid, r])), w = canWrite();
  return list.map((it, i) => { const r = by.get(it.iid), bits = [];
    if(r && r.tr && r.tr.mode === 'drive' && r.tr.mins >= 20) bits.push(`<span>${esc(travelText(r.tr))}</span>`);
    if(r && r.warn) bits.push(`<span class="warn">⚠️ ${esc(r.warn)}${r.order && w ? ` <button class="linkbtn" type="button" data-sorttime="${esc(k)}">Put in time order</button>` : ''}</span>`);
    const shut = it.placeId ? closedWarn(byId(it.placeId), k) : ''; if(shut) bits.push(`<span class="warn closed">🚫 ${esc(shut)}</span>`);
    return (bits.length ? `<li class="plan-gap">${bits.join('')}</li>` : '') + itemHTML(t, it, keys, i, list.length); }).join('');
}
/* A one-time pointer to the day planner: shown once a day has a place on it, until the first time or note is added
   (that's the planner found) or it's closed. Not while places still wait for a day: sorting them comes first. */
const TIP_KEY = 'ns:tip:planner';
function plannerTip(t, keys){
  if(!canWrite()) return '';
  try{ if(localStorage.getItem(TIP_KEY)) return ''; }catch{ return ''; }
  const items = Object.values(t.items || {}).filter(Boolean);
  if(items.some(it => it.time || !it.placeId)){ try{ localStorage.setItem(TIP_KEY, '1'); }catch{} return ''; }
  if(!items.some(it => it.placeId && keys.includes(it.day))) return '';
  if(state.sample && items.some(it => it.placeId && !keys.includes(it.day))) return '';
  const first = keys.find(k => itemsOf(t, k).some(it => it.placeId));
  return `<div class="tipbar" role="note"><span>🗓️ <b>Plan your days.</b> Tap <b>⋯</b> on a stop to give it a time or save a booking, or <b>📝 Note or plan</b> on a day for plans like “Flight 9:40” or “Dinner 8pm”${state.sample ? ', or tap <b>✨ Plan day</b> and Claude fits the day together' : ''}. <a href="#/t/${esc(t.id)}/go/${esc(first)}">See the day’s timeline →</a></span><button class="x" type="button" id="tipX" aria-label="Close tip">×</button></div>`;
}
/* the Plan tab shows one suggestion at a time: the first that applies of [more ideas from here, split into days,
   sort into days, the planner tip]. Once there are a couple of places, the next planning step (split, then sort)
   comes before more ideas. */
const oneHint = (list, planFirst) => (planFirst ? [list[1], list[2], list[0], list[3]] : list).find(Boolean) || '';
function renderTrip(id){
  const t = tripById(id); if(!t) return notFoundTrip();
  const keys = dayKeys(t), w = canWrite();
  const chosen = state.target[id] != null, target = chosen ? state.target[id] : '';   /* where ＋ adds; highlighted only once someone picks a day */
  const unsched = itemsOf(t, '');
  const inPlan = new Set(Object.values(t.items || {}).map(it => it && it.placeId).filter(Boolean));
  const nPlaces = inPlan.size;
  const tripPlaces = [...inPlan].map(byId).filter(Boolean), reg = regionsById(tripPlaces);
  const regionsOf = list => { const seen = new Map(); for(const it of list){ const r = it.placeId && reg.get(it.placeId); if(r && !seen.has(r.key)) seen.set(r.key, r.region); } return [...seen.values()]; };
  const regTag = list => { const r = regionsOf(list); return r.length ? `<span class="dregion" title="${esc(r.join(', '))}">📍 ${esc(r.length > 2 ? r.slice(0, 2).join(' & ') + ' +' + (r.length - 2) : r.join(' & '))}</span>` : ''; };
  const nRegions = new Set([...reg.values()].map(r => r.key)).size;
  const stayBar = k => { const st = stayOf(t, k), from = startOf(t, k);
    const moving = from && st && from.id !== st.id;
    return `<div class="staybar${st ? ' set' : ''}">${from && !moving ? '' : from ? `<span class="muted small">From ${esc(from.title)} →</span>` : ''}
      ${st ? `<span>🛏️ <b><a href="#/p/${esc(st.id)}">${esc(st.title)}</a></b>${st.city ? ` <small class="muted">${esc(st.city)}</small>` : ''}</span>${w ? `<button class="linkbtn" type="button" data-stay="${esc(k)}">Change</button>` : ''}`
        : w ? `<button class="linkbtn" type="button" data-stay="${esc(k)}">${stayBar.asked ? '🛏️ Hotel' : (stayBar.asked = true, '🛏️ Where are you staying tonight?')}</button>` : ''}</div>`; };
  const dayBox = (k, label, list, extra) => `<section class="day${k === '' ? (keys.length ? ' unsched' : ' wish') : list.length ? '' : ' bare'}${w && chosen && target === k ? ' target' : ''}" data-day="${k === '' ? '_' : esc(k)}">
      <div class="dayhead"><h3>${k && list.some(it => it.placeId) ? `<a href="#/t/${esc(t.id)}/go/${esc(k)}" title="This day, stop by stop">${label} <span class="go" aria-hidden="true">›</span></a>` : label}${k === todayIso() ? ' <span class="todaytag">Today</span>' : ''}</h3>${k ? wxChip(dayWx(t, k)) : ''}${k ? regTag(list) : ''}
        <span class="dayacts">${k && w && state.sample && canPlanDay(t, k) ? `<button class="btn small ghost" type="button" data-planday="${esc(k)}">✨ Plan day</button>` : ''}${w ? `<button class="btn small" type="button" data-target="${k === '' ? '_' : esc(k)}">${chosen && target === k ? 'Adding here ✓' : '＋ Add'}</button>` : ''}</span></div>
      ${k ? stayBar(k) : ''}
      ${list.length ? `<ul class="items">${planList(t, k, list, keys)}</ul>${k ? (rainHint(t, k) || routeHint(t, k)) : ''}` : (h => h ? `<p class="hint">${h}</p>` : '')(extra || (w ? (k && dayBox.hinted ? '' : (k && (dayBox.hinted = true), 'Drag ideas here, or tap “＋ Add”.')) : 'Nothing planned.'))}
      ${w && (k !== '' || !keys.length) ? (list.length || keys.length ? `<button class="linkbtn notebtn" type="button" data-addnote="${esc(k)}">📝 Note or plan</button>` : '') + `<form class="daynote" data-note="${esc(k)}" ${list.length || keys.length ? 'hidden' : ''}><input class="inp" placeholder="Add a note or plan: Flight 9:40–12:10, Dinner 8pm…" maxlength="160" aria-label="Add a note to ${esc(label)}"><button class="btn small" type="submit">Add</button></form>` : ''}
    </section>`;
  const ideas = state.places.slice().sort((a, b) => (matchesDest(t, b) - matchesDest(t, a)) || (b.createdAt || 0) - (a.createdAt || 0));
  const near = ideas.filter(p => matchesDest(t, p)), rest = ideas.filter(p => !matchesDest(t, p));
  if(state.ideaQFor !== id){ state.ideaQFor = id; state.ideaQ = ''; }   /* each trip starts with an empty search */
  dayBox.hinted = stayBar.asked = false;   /* "Drag ideas here" and the full hotel question on the first day that needs them only */
  view.innerHTML = tripHead(t, 'plan') + `
    ${oneHint([w && isMaybe(t) ? (() => { const where = destRule(t).label || String(t.destination || t.name || '').trim(), todo = near.filter(p => !inPlan.has(p.id) && kindOf(p) !== 'Stay'); return todo.length ? `<div class="claudebar"><span>💡 ${todo.length === 1 ? `You’ve saved another idea in ${esc(where)}: ${esc(todo[0].title || 'a place')}.` : `You’ve saved ${todo.length} more ideas in ${esc(where)}. Add the ones you like with ＋, or all of them at once.`}</span><button class="btn small sea" type="button" id="addNear" data-ids="${esc(todo.map(p => p.id).join(','))}">${todo.length === 1 ? '＋ Add it' : `＋ Add all ${todo.length}`}</button></div>` : ''; })() : '',
    w && !keys.length && nPlaces >= 2 ? daysAsk(t) : w && !keys.length && !(isMaybe(t) && !nPlaces) ? (() => { const need = tripNeeds(t); return `<div class="claudebar"><span>🗓️ No days yet: plan what you’d like to do first.${need.places ? ` That’s about ${esc(fmtM(Math.round(need.mins / 30) * 30))} of things to do, roughly ${need.days} day${need.days === 1 ? '' : 's'} at a relaxed pace.` : ''} When you know how long you’ll go, split it into days.</span><button class="btn small sea" type="button" id="splitDays">Split into days</button></div>`; })() : '',
    w && keys.length && state.sample && nPlaces >= 2 && unsched.some(it => it.placeId) ? `<div class="claudebar"><span>✨ Let Claude plan this trip’s ${nPlaces} places by region${nRegions > 1 ? ` (${nRegions} regions)` : ''}: each day stays in one region, and nearby places share a day.</span><button class="btn small sea" type="button" id="sortDays">Sort into days</button></div>` : '',
    plannerTip(t, keys)], nPlaces >= 2)}
    ${t.notes ? `<p class="note">${esc(t.notes)}</p>` : ''}
    <div class="planlayout"><div class="days">
      ${keys.length ? (unsched.length || !nPlaces || (chosen && target === '') ? dayBox('', 'Not scheduled yet', unsched, w ? 'Ideas you want on this trip but haven’t given a day. Tap “＋ Add”, then ＋ on an idea.' : 'Nothing here.') : '')
        : dayBox('', 'Things to do', unsched, w ? (isMaybe(t) ? 'Everything you’d like to do here. No days or dates needed: add ideas with ＋, or write a note.' : 'Everything you’d like to do on this trip, with no days or dates yet. Tap “＋ Add”, then ＋ on an idea, or add a note.') : 'Nothing here yet.')}
      ${keys.map(k => dayBox(k, `Day ${keys.indexOf(k) + 1}${fromIso(k) ? ` <small>${esc(fmt(k))}</small>` : ''}`, itemsOf(t, k))).join('')}
    </div>
    ${w ? `<aside class="sidebar${chosen || (isMaybe(t) && !nPlaces) ? '' : ' folded'}" aria-label="Your saved ideas"><button class="sbtoggle" type="button" id="sbToggle" aria-expanded="${chosen}"><h3>Your saved ideas</h3><span aria-hidden="true">▾</span></button><div class="sbody">
      <div class="target-pick"><span>Tap ＋ to add to:</span><select class="inp" id="tgt" aria-label="Add to which day"><option value="_">${esc(listName(t))}</option>${keys.map(k => `<option value="${esc(k)}"${target === k ? ' selected' : ''}>${esc(dayLabel(t, k))}</option>`).join('')}</select></div>
      <input class="inp" type="search" id="ideaQ" placeholder="Search your ideas" aria-label="Search your ideas" autocomplete="off" value="${esc(state.ideaQ || '')}">
      <div id="ideaList"></div>
      <div class="row"><a class="btn small" href="#/add">＋ Save a new place</a>${chosen && target && !toursOff() && window.NextStopWeb.tours ? `<button class="btn small" type="button" data-daytours="${esc(target)}">🎟️ Tours for ${esc(dayLabel(t, target).split(' · ')[0])}</button>` : ''}${chosen ? '<button class="btn small ghost" type="button" id="doneAdding">Done adding</button>' : ''}</div></div></aside>` : ''}</div>`;
  const drawIdeas = () => { const host = $('#ideaList'); if(!host) return; const q = (state.ideaQ || '').toLowerCase();
    const f = list => list.filter(p => !q || [p.title, p.city, p.area, p.country, p.kind].join(' ').toLowerCase().includes(q));
    const row = p => `<div class="idea${inPlan.has(p.id) ? ' inplan' : ''}" draggable="true" data-drag="place:${esc(p.id)}"><span class="mini">${miniHTML(p)}</span><div style="min-width:0"><b>${esc(p.title || 'Untitled')}</b><small>${esc([kindOf(p), p.city || p.country].filter(Boolean).join(' · '))}${inPlan.has(p.id) ? (isMaybe(t) ? ' · in this plan' : ' · in this trip') : ''}</small>${talkBadge(p)}</div><button class="add" type="button" data-addp="${esc(p.id)}" aria-label="Add ${esc(p.title)} to ${esc(target ? dayLabel(t, target) : listName(t))}">＋</button></div>`;
    const grouped = list => byCountryRegion(list).map(C => C.regions.map(R => { const ps = R.items.map(x => x.p), todo = ps.filter(p => !inPlan.has(p.id));
      return `<div class="sbreg"><b>${flagOf(C.name)}${esc(R.name)}</b><small>${esc(C.name === R.name ? '' : C.name)}</small>${todo.length > 1 ? `<button class="btn small ghost" type="button" data-addreg="${esc(todo.map(p => p.id).join(','))}" aria-label="Add all ${todo.length} places in ${esc(R.name)} to ${esc(target ? dayLabel(t, target) : listName(t))}">＋ All ${todo.length}</button>` : ''}</div>${ps.slice().sort((x, y) => votesOf(y).score - votesOf(x).score).map(row).join('')}`; }).join('')).join('');
    const a = f(near), b = f(rest);
    /* places elsewhere stay folded away under "Everything else" unless you search, or there's nothing here yet */
    const openRest = !!q || !a.length || state.restOpen === id;
    host.innerHTML = (a.length ? `<p class="hint" style="margin:4px 0">${esc(destRule(t).label || t.destination || 'This trip')}</p>${grouped(a)}` : '')
      + (b.length ? (a.length ? `<details class="sbrest" id="sbRest"${openRest ? ' open' : ''}><summary class="hint">Everything else · ${b.length}</summary>${grouped(b)}</details>` : `<p class="hint" style="margin:10px 0 4px">All your ideas</p>${grouped(b)}`) : '')
      + (!a.length && !b.length ? `<p class="hint">${state.places.length ? 'No ideas match.' : 'Save some places first, then plan them here.'}</p>` : '');
    const rd = $('#sbRest'); if(rd && !q) rd.ontoggle = () => { state.restOpen = rd.open ? id : null; }; };
  drawIdeas();
  /* while the trip is on, open on today: each time you arrive here, not when the page redraws while you work */
  const td = todayIso(); if(keys.includes(td) && !render.same){ const sec = view.querySelector(`section.day[data-day="${td}"]`);
    if(sec && keys.indexOf(td) > 0) requestAnimationFrame(() => window.scrollTo(0, sec.getBoundingClientRect().top + window.scrollY - 70)); }
  $$('[data-daytours]').forEach(b => b.onclick = () => dayTours(t, b.dataset.daytours));
  if(!w) return;
  const iq = $('#ideaQ'); iq.addEventListener('input', () => { state.ideaQ = iq.value; drawIdeas(); });
  $('#sbToggle').onclick = () => { const s = $('.sidebar'); s.classList.toggle('folded'); $('#sbToggle').setAttribute('aria-expanded', !s.classList.contains('folded')); };
  const da = $('#doneAdding'); if(da) da.onclick = () => { delete state.target[id]; render(); };
  $('#tgt').onchange = e => { state.target[id] = e.target.value === '_' ? '' : e.target.value; render(); };
  $$('[data-target]').forEach(b => b.onclick = () => { state.target[id] = b.dataset.target === '_' ? '' : b.dataset.target; render(); const s = $('.sidebar'); if(s && window.innerWidth <= 960) s.scrollIntoView({ behavior: 'smooth' }); else if(iq) iq.focus(); });
  $('#ideaList').addEventListener('click', async e => { const all = e.target.closest('[data-addreg]');
    if(all){ all.disabled = true; const ids = all.dataset.addreg.split(',').filter(Boolean);
      try{ await addManyToTrip(id, ids, target); toast(`Added ${ids.length} places to ` + (target ? dayLabel(t, target) : listName(t))); }catch{ toast('Couldn’t add them'); all.disabled = false; } return; }
    const b = e.target.closest('[data-addp]'); if(!b) return; b.disabled = true;
    try{ await addToTrip(id, b.dataset.addp, target); toast('Added to ' + (target ? dayLabel(t, target) : listName(t))); }catch{ toast('Couldn’t add it'); b.disabled = false; } });
  $$('[data-addnote]').forEach(b => b.onclick = () => { const f = view.querySelector(`form[data-note="${CSS.escape(b.dataset.addnote)}"]`); if(!f) return; f.hidden = false; b.hidden = true; const i = f.querySelector('input'); i.focus(); });
  $$('[data-note]').forEach(f => f.onsubmit = async e => { e.preventDefault(); const inp = f.querySelector('input'), txt = inp.value.trim(); if(!txt) return; inp.value = '';
    try{ await addNote(t, f.dataset.note, txt.slice(0, 160)); }catch{ toast('Couldn’t add the note'); } });
  view.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { const iid = b.dataset.rm, old = (t.items || {})[iid]; if(!old) return;
    const name = old.placeId ? (byId(old.placeId) || {}).title || 'It' : old.text || 'The note';
    bdoc('trips/' + id).update({ items: { [iid]: { __delete__: true } } })
      .then(() => toast(`Removed ${name}`, { label: 'Undo', fn: () => bdoc('trips/' + id).update({ items: { [iid]: old } }).catch(() => toast('Couldn’t undo')) }))
      .catch(() => toast('Couldn’t remove it')); });
  view.querySelectorAll('[data-moveto]').forEach(b => b.onclick = () => moveItem(t, b.dataset.moveto, b.dataset.to === '_' ? '' : b.dataset.to).then(ok => ok && !((t.items || {})[b.dataset.moveto] || {}).booked && toast('Moved to ' + (b.dataset.to === '_' ? 'Not scheduled' : dayLabel(t, b.dataset.to).split(' · ')[0]))));
  const nudge = async (iid, dir) => { const it = (t.items || {})[iid]; if(!it) return; const day = keys.includes(it.day) ? it.day : ''; const list = itemsOf(t, day);
    const i = list.findIndex(x => x.iid === iid), j = i + dir; if(i < 0 || j < 0 || j >= list.length) return; [list[i], list[j]] = [list[j], list[i]]; await writeOrder(id, day, list).catch(() => toast('Couldn’t move it')); };
  view.querySelectorAll('[data-up]').forEach(b => b.onclick = () => nudge(b.dataset.up, -1));
  view.querySelectorAll('[data-down]').forEach(b => b.onclick = () => nudge(b.dataset.down, 1));
  view.querySelectorAll('[data-time]').forEach(b => b.onclick = () => editItem(t, b.dataset.time));
  view.querySelectorAll('[data-sorttime]').forEach(b => b.onclick = () => sortByTime(t, b.dataset.sorttime));
  view.querySelectorAll('[data-planday]').forEach(b => b.onclick = () => planDay(t, b.dataset.planday, b));
  wireDrag(t); wireItemDrag(t);
  view.querySelectorAll('[data-stay]').forEach(b => b.onclick = () => stayPicker(t, b.dataset.stay));
  const tx = $('#tipX'); if(tx) tx.onclick = () => { try{ localStorage.setItem(TIP_KEY, '1'); }catch{} $('.tipbar').remove(); };
  const sp = $('#splitDays'); if(sp) sp.onclick = () => splitIntoDays(t);
  $$('[data-autodays]').forEach(b => b.onclick = () => autoDays(t, +b.dataset.autodays, b));
  const an = $('#addNear'); if(an) an.onclick = async () => { an.disabled = true; const ids = an.dataset.ids.split(',').filter(Boolean);
    try{ await addManyToTrip(id, ids, ''); toast(`Added ${ids.length} idea${ids.length === 1 ? '' : 's'}`); }catch{ toast('Couldn’t add them'); an.disabled = false; } };
  const sd = $('#sortDays'); if(sd) sd.onclick = () => sortIntoDays(t, sd);
  if(state.autoSort === id){ state.autoSort = null; setTimeout(() => sortIntoDays(t, sd || document.createElement('button')), 50); }
}
/* ---------- one step: how many days? ----------
   Tap a number and the trip gets that many days with the places already in them: nearby places share a day, each day
   in a sensible order, the days balanced by how long things take. Worked out on the phone, so it's instant and free.
   Everything can be moved after, and Undo puts the list back. */
function daysAsk(t){
  const need = tripNeeds(t), sugg = Math.max(1, need.days || 3), top = Math.max(7, sugg);
  const ns = [...new Set([1, 2, 3, 4, 5, 6, 7, sugg])].filter(n => n <= top).sort((a, b) => a - b);
  return `<div class="daysask"><div><b>How many days?</b><span class="muted small">${need.places} places, about ${esc(fmtM(Math.round(need.mins / 30) * 30))} of things to do: roughly ${sugg} day${sugg === 1 ? '' : 's'} at a relaxed pace.</span></div>
    <div class="dachips">${ns.map(n => `<button class="chip${n === sugg ? ' sugg' : ''}" type="button" data-autodays="${n}" aria-label="${n} day${n === 1 ? '' : 's'}${n === sugg ? ' (suggested)' : ''}">${n}</button>`).join('')}<button class="chip" type="button" id="splitDays">More…</button></div>
    <p class="muted small">Nearby places go on the same day, in a sensible order. Move anything after.</p></div>`;
}
/* cut a route into n days: each day close to an even share of the time (things to do plus getting between them),
   so a long drive tends to fall between two days rather than inside one */
function cutRoute(route, n){
  const m = route.length, dur = route.map(x => durMins(x.p.duration) ?? 90), leg = i => legMins(route[i].p, route[i + 1].p);
  const pre = [0]; for(let i = 0; i < m; i++) pre.push(pre[i] + dur[i]);
  const lpre = [0], xpre = [0]; for(let i = 0; i < m - 1; i++){ const l = leg(i); lpre.push(lpre[i] + l); xpre.push(xpre[i] + Math.max(0, l - 20)); }
  const legsIn = (i, j) => j - i > 1 ? lpre[j - 1] - lpre[i] : 0, longIn = (i, j) => j - i > 1 ? xpre[j - 1] - xpre[i] : 0;   /* a drive over 20 minutes inside a day counts extra */
  let total = pre[m] + (m > 1 ? lpre[m - 1] : 0); const target = Math.max(60, total / n);
  const cost = (i, j) => { if(j === i) return target; const d = pre[j] - pre[i] + legsIn(i, j); return (d - target) ** 2 / target + longIn(i, j) * 3 + (d > 600 ? (d - 600) * 2 : 0); };
  const best = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(Infinity)), from = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  best[0][0] = 0;
  for(let k = 1; k <= n; k++) for(let j = 0; j <= m; j++) for(let i = 0; i <= j; i++){ const c = best[k - 1][i] + cost(i, j); if(c < best[k][j]){ best[k][j] = c; from[k][j] = i; } }
  const out = []; let j = m; for(let k = n; k >= 1; k--){ const i = from[k][j]; out.unshift(route.slice(i, j)); j = i; }
  return out;
}
async function autoDays(t, n, btn){
  n = Math.max(1, Math.min(30, n || 3));
  const entries = Object.entries(t.items || {}).filter(([, it]) => it && it.placeId && byId(it.placeId));
  if(!entries.length) return;
  $$('[data-autodays], #splitDays').forEach(b => { b.disabled = true; }); btn.innerHTML = '<span class="spin"></span>';
  await Promise.race([ensureCoords(entries.map(([, it]) => byId(it.placeId))), sleep(15000)]).catch(() => {});
  const P = entries.map(([iid, it]) => ({ iid, it, p: byId(it.placeId) }));
  const hotels = P.filter(x => kindOf(x.p) === 'Stay'), hotel = hotels.length === 1 && hasXY(hotels[0].p) ? hotels[0] : null;
  const go = P.filter(x => kindOf(x.p) !== 'Stay'), on = go.filter(x => hasXY(x.p)), off = go.filter(x => !hasXY(x.p));
  const route = bestPath(hotel && hotel.p, on.map(x => x.p), hotel && hotel.p).map(p => on.find(x => x.p === p));
  const days = cutRoute(route, n);
  /* places with no location yet: the day already in their town, or the lightest day */
  const load = d => d.reduce((a, x) => a + (durMins(x.p.duration) ?? 90), 0);
  for(const x of off){ const town = titleKey(x.p.city || x.p.area || ''); let d = town && days.find(d => d.some(y => titleKey(y.p.city || y.p.area || '') === town));
    if(!d) d = days.reduce((a, b) => load(b) < load(a) ? b : a); d.push(x); }
  /* each day in its shortest order, the way the Plan tab checks it: from last night's hotel, back to tonight's */
  days.forEach((d, k) => { const has = d.filter(x => hasXY(x.p)), rest = d.filter(x => !hasXY(x.p));
    const h = hotel && hotel.p, best = bestPath(k > 0 ? h : null, has.map(x => x.p), h).map(p => has.find(x => x.p === p)); d.splice(0, d.length, ...best, ...rest); });
  const keys = Array.from({ length: n }, (_, i) => 'd' + (i + 1));
  const patch = {}, undo = {};
  days.forEach((d, k) => d.forEach((x, i) => { patch[x.iid] = { day: keys[k], order: i }; undo[x.iid] = { day: x.it.day || '', order: x.it.order ?? 0 }; }));
  const upd = { nDays: n, start: '', end: '', items: patch };
  /* one hotel saved: it's where they sleep every night, not a stop */
  if(hotels.length === 1){ upd.stays = Object.fromEntries(keys.map(k => [k, hotels[0].p.id])); patch[hotels[0].iid] = { __delete__: true }; undo[hotels[0].iid] = hotels[0].it; }
  try{ await bdoc('trips/' + t.id).update(upd);
    toast(`Planned ${n} day${n === 1 ? '' : 's'}`, { label: 'Undo', fn: () => bdoc('trips/' + t.id).update({ nDays: 0, ...(upd.stays ? { stays: Object.fromEntries(keys.map(k => [k, { __delete__: true }])) } : {}), items: undo }).catch(() => toast('Couldn’t undo')) }); }
  catch{ toast('Couldn’t plan the days'); render(); }
}
function splitIntoDays(t){
  const need = tripNeeds(t), sugg = need.days || 3;
  const m = document.createElement('div'); m.className = 'modal';
  m.innerHTML = `<form class="panel" role="dialog" aria-modal="true" aria-label="Split into days"><h3>Split into days</h3>
    <p style="margin:0">${need.places ? `${need.places} place${need.places === 1 ? '' : 's'}, about ${esc(fmtM(Math.round(need.mins / 30) * 30))} of things to do: roughly <b>${sugg} day${sugg === 1 ? '' : 's'}</b> at a relaxed pace, plus time to get between them.` : 'How long will you go?'}</p>
    <div class="formgrid"><label class="f"><span>How many days</span><input class="inp" id="spDays" type="number" min="1" max="30" value="${sugg}"></label>
      <label class="f"><span>First day (optional)</span><input class="inp" id="spStart" type="date"></label></div>
    <p class="muted small" style="margin:0">${state.sample && need.places >= 2 ? 'Claude then sorts your list into the days, and you see the plan before it’s used. ' : ''}You can change the days or go back to a list on Edit trip.</p>
    <div class="row"><button class="btn primary" type="submit">Split into days</button><button class="btn" type="button" data-n>Cancel</button></div></form>`;
  document.body.append(m);
  m.onclick = e => { if(e.target === m || e.target.closest('[data-n]')) m.remove(); };
  m.querySelector('#spDays').focus();
  m.querySelector('form').onsubmit = async e => { e.preventDefault();
    const n = Math.max(1, Math.min(30, +m.querySelector('#spDays').value || sugg)), start = m.querySelector('#spStart').value;
    const end = start ? iso(new Date(fromIso(start).getTime() + (n - 1) * 864e5 + 3600e3)) : '';
    try{ await bdoc('trips/' + t.id).update({ nDays: n, start: start || '', end }); m.remove();
      if(state.sample && need.places >= 2) state.autoSort = t.id; else toast('Split into ' + n + ' days'); render(); }
    catch{ toast('Couldn’t save'); } };
}
/* ---------- where you sleep ----------
   t.stays maps a day to the saved place you sleep in that night. The day after starts from it. */
const stayOf = (t, k) => { const pid = (t.stays || {})[k]; return pid ? byId(pid) : null; };
const startOf = (t, k) => { const keys = dayKeys(t), i = keys.indexOf(k); return i > 0 ? stayOf(t, keys[i - 1]) : null; };
function stayPicker(t, k){
  const keys = dayKeys(t), cur = (t.stays || {})[k] || '';
  const stays = state.places.filter(p => kindOf(p) === 'Stay').sort((a, b) => (matchesDest(t, b) - matchesDest(t, a)) || abc(a.title, b.title));
  const lab = d => dayLabel(t, d).replace(/^Day/, 'night of Day');
  let last = keys.indexOf(k); while(last + 1 < keys.length && (t.stays || {})[keys[last + 1]] === cur && cur) last++;
  const m = document.createElement('div'); m.className = 'modal';
  m.innerHTML = `<form class="panel" role="dialog" aria-modal="true" aria-label="Where you’re staying"><h3>🛏️ Where are you staying?</h3>
    <label class="f"><span>Hotel or place</span><select class="inp" id="stPick">${stays.map(p => `<option value="${esc(p.id)}"${p.id === cur ? ' selected' : ''}>${esc(p.title)}${p.city ? ' · ' + esc(p.city) : ''}</option>`).join('')}<option value="_new"${stays.length ? '' : ' selected'}>＋ A new place…</option></select></label>
    <div id="stNew" ${stays.length ? 'hidden' : ''}><div class="formgrid"><label class="f"><span>Name</span><input class="inp" id="stName" maxlength="120" placeholder="Hotel Lisboa Plaza"></label><label class="f"><span>Town</span><input class="inp" id="stCity" maxlength="80" placeholder="Lisbon"></label></div>
      <p class="muted small" style="margin:0 0 8px">It’s saved as a Stay in your ideas, so it shows on the map.</p></div>
    <div class="formgrid"><label class="f"><span>From</span><select class="inp" id="stFrom">${keys.map(d => `<option value="${esc(d)}"${d === k ? ' selected' : ''}>${esc(lab(d))}</option>`).join('')}</select></label>
      <label class="f"><span>To</span><select class="inp" id="stTo">${keys.map((d, i) => `<option value="${esc(d)}"${i === last ? ' selected' : ''}>${esc(lab(d))}</option>`).join('')}</select></label></div>
    <div class="row"><button class="btn primary" type="submit">Save</button>${cur ? '<button class="btn ghost danger" type="button" id="stDel">Remove</button>' : ''}<button class="btn" type="button" data-n>Cancel</button></div></form>`;
  document.body.append(m);
  const close = () => m.remove();
  m.onclick = e => { if(e.target === m || e.target.closest('[data-n]')) close(); };
  const pick = m.querySelector('#stPick'); pick.onchange = () => { m.querySelector('#stNew').hidden = pick.value !== '_new'; if(pick.value === '_new') m.querySelector('#stName').focus(); };
  (pick.value === '_new' ? m.querySelector('#stName') : pick).focus();
  const range = () => { let a = keys.indexOf(m.querySelector('#stFrom').value), b = keys.indexOf(m.querySelector('#stTo').value); if(b < a) [a, b] = [b, a]; return keys.slice(a, b + 1); };
  const del = m.querySelector('#stDel'); if(del) del.onclick = async () => { const patch = {}; for(const d of range()) if((t.stays || {})[d] === cur) patch[d] = { __delete__: true };
    if(!patch[k]) patch[k] = { __delete__: true };
    await bdoc('trips/' + t.id).update({ stays: patch }).catch(() => toast('Couldn’t remove it')); close(); };
  m.querySelector('form').onsubmit = async e => { e.preventDefault(); const b = m.querySelector('[type=submit]'); b.disabled = true;
    let pid = pick.value;
    try{
      if(pid === '_new'){ const name = m.querySelector('#stName').value.trim(); if(!name){ toast('Give it a name'); b.disabled = false; return; }
        const near = stays.concat(state.places).find(p => matchesDest(t, p)) || {};
        pid = await savePlace({ title: name.slice(0, 120), kind: 'Stay', city: m.querySelector('#stCity').value.trim().slice(0, 80) || '', country: near.country || '', area: m.querySelector('#stCity').value.trim() ? '' : (near.area || '') });
        ensureCoords([{ id: pid, title: name, city: m.querySelector('#stCity').value.trim(), country: near.country || '' }]).catch(() => {}); }
      const patch = {}; for(const d of range()) patch[d] = pid;
      await bdoc('trips/' + t.id).update({ stays: patch }); close();
      const n = Object.keys(patch).length; toast(`Staying ${n} night${n === 1 ? '' : 's'}`);
    }catch(err){ toast('Couldn’t save: ' + (err.message || 'try again')); b.disabled = false; } };
}
/* The trip on a map: each day its own colour, stops numbered in order and joined by a line */
function renderTripMap(id){
  const t = tripById(id); if(!t) return notFoundTrip();
  const keys = dayKeys(t);
  const days = [...keys.map((k, i) => ({ k, label: 'Day ' + (i + 1) + (fromIso(k) ? ' · ' + fmt(k) : ''), hue: DAY_HUES[i % DAY_HUES.length], list: itemsOf(t, k) })), { k: '', label: listName(t), hue: null, list: itemsOf(t, '') }]
    .map(d => ({ ...d, places: d.list.map(it => it.placeId && byId(it.placeId)).filter(Boolean) })).filter(d => d.places.length);
  if(!days.length && !Object.keys(t.stays || {}).length){ view.innerHTML = tripHead(t, 'map') + '<p class="status">Add places to this trip to see them on a map.</p>'; return; }
  const hotels = [...new Set(keys.map(k => (t.stays || {})[k]).filter(Boolean))].map(byId).filter(Boolean);
  const nightsAt = h => keys.map((k, i) => (t.stays || {})[k] === h.id ? i + 1 : 0).filter(Boolean);
  const all = [...days.flatMap(d => d.places), ...hotels], off = all.filter(p => !hasXY(p));
  view.innerHTML = tripHead(t, 'map') + (all.length ? `<div class="maplegend" role="list">${days.map(d => `<span role="listitem"><i style="--h:${d.hue ?? 0}"${d.hue == null ? ' class="grey"' : ''}></i>${esc(d.label)} · ${d.places.length}</span>`).join('')}${hotels.length ? `<span role="listitem">🛏️ Where you stay</span>` : ''}</div>
    <div class="mapbox" id="map"></div><p class="muted small" id="mapNote">${off.length ? `${off.length} place${off.length === 1 ? ' isn’t' : 's aren’t'} on the map yet.` : 'Numbers show the order of each day’s stops. Tap a pin for the place.'}</p>
    <p class="row"><button class="btn small" type="button" id="toGoogle">🗺️ Open in Google Maps</button><span class="muted small">Your days as layers in Google My Maps</span></p>`
    : '<p class="status">Add places to this trip to see them on a map.</p>');
  if(!all.length) return;
  drawMap('#map', 'trip|' + id, (L, layer) => { const pts = [];
    for(const d of days){ const xy = d.places.filter(hasXY); const color = d.hue == null ? '#8a96a0' : `hsl(${d.hue} 70% 42%)`;
      if(d.k && xy.length > 1) L.polyline(xy.map(p => [p.lat, p.lng]), { color, weight: 3, opacity: .75, dashArray: '6 6' }).addTo(layer);
      xy.filter(p => !hotels.includes(p)).forEach(p => { const n = d.places.indexOf(p) + 1; L.marker([p.lat, p.lng], { icon: pinIcon(L, d.hue ?? 210, d.k ? n : '•', !!d.k), title: p.title }).bindPopup(`<small>${esc(d.label)}${d.k ? ' · stop ' + n : ''}</small><br>` + pinPopup(p)).addTo(layer); pts.push([p.lat, p.lng]); }); }
    hotels.filter(hasXY).forEach(h => { const n = nightsAt(h); L.marker([h.lat, h.lng], { icon: L.divIcon({ className: '', html: '<span class="hotelpin">🛏️</span>', iconSize: [32, 32], iconAnchor: [16, 16], popupAnchor: [0, -14] }), title: h.title, zIndexOffset: 500 })
      .bindPopup(`<small>Night${n.length > 1 ? "s" : ""} ${n.length > 2 ? n[0] + '–' + n[n.length - 1] : n.join(' & ')}</small><br>` + pinPopup(h)).addTo(layer); pts.push([h.lat, h.lng]); });
    return pts; });
  $('#toGoogle').onclick = e => exportToGoogle(t.name || 'Trip', () => tripFolders(tripById(id) || t), e.currentTarget);
  if(off.length && canWrite()) ensureCoords(off);
}
/* ---------- export to Google Maps ----------
   A KML file of a trip (a layer per day, in order, and where you stay) or of the ideas you're looking at (a layer per
   kind). Google My Maps imports it, and the map then shows in the Google Maps app under Saved → Maps. Only what's
   useful on a map goes in: never confirmation numbers or booking links, so the map can be shared. */
const xmlEsc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
function kmlColor(hue){   /* KML colours are aabbggrr */
  if(hue == null) return 'ff9a968a';
  const h = hue / 360, s = .7, l = .45, q = l + s - l * s, p = 2 * l - q;
  const f = t => { t = (t + 1) % 1; const v = t < 1 / 6 ? p + (q - p) * 6 * t : t < .5 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; return Math.round(v * 255).toString(16).padStart(2, '0'); };
  return 'ff' + f(h - 1 / 3) + f(h) + f(h + 1 / 3);
}
function kmlText(name, folders){
  const desc = x => { const p = x.p, bits = [x.when, [KIND_ICON[kindOf(p)] + ' ' + kindOf(p), p.city || p.area, p.country].filter(Boolean).join(' · '), p.summary, p.hours ? 'Hours: ' + p.hours : '', p.address, safeUrl(p.website || '')];
    return bits.filter(Boolean).map(b => String(b).replace(/]]>/g, ']] >')).join('\n'); };
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${xmlEsc(name)}</name>
${folders.map((f, i) => `<Style id="s${i}"><IconStyle><color>${kmlColor(f.hue)}</color><Icon><href>https://maps.google.com/mapfiles/kml/paddle/wht-blank.png</href></Icon></IconStyle></Style>`).join('\n')}
${folders.map((f, i) => `<Folder><name>${xmlEsc(f.name)}</name>
${f.places.map(x => `<Placemark><name>${xmlEsc(x.label || x.p.title || 'Place')}</name><styleUrl>#s${i}</styleUrl><description><![CDATA[${desc(x)}]]></description>${x.p.address ? `<address>${xmlEsc(x.p.address)}</address>` : ''}<Point><coordinates>${(+x.p.lng).toFixed(6)},${(+x.p.lat).toFixed(6)},0</coordinates></Point></Placemark>`).join('\n')}
</Folder>`).join('\n')}
</Document></kml>
`;
}
/* My Maps takes up to 10 layers: the smallest ones after that are put together */
function capFolders(folders, rest){
  if(folders.length <= 10) return folders;
  const keep = folders.slice(0, 9), more = folders.slice(9);
  return [...keep, { name: rest, hue: null, places: more.flatMap(f => f.places.map(x => ({ ...x, when: [f.name, x.when].filter(Boolean).join(' · ') }))) }];
}
async function exportToGoogle(name, build, btn){
  const old = btn.innerHTML; btn.disabled = true; btn.innerHTML = '<span class="spin"></span> Getting the map ready…';
  const need = build().flatMap(f => f.places.map(x => x.p)).filter(p => !hasXY(p));
  if(need.length) await Promise.race([ensureCoords(need), sleep(20000)]).catch(() => {});
  btn.disabled = false; btn.innerHTML = old;
  const folders = build().map(f => ({ ...f, places: f.places.map(x => ({ ...x, p: byId(x.p.id) || x.p })) }));
  const on = folders.map(f => ({ ...f, places: f.places.filter(x => hasXY(x.p)) })).filter(f => f.places.length);
  const n = on.reduce((a, f) => a + f.places.length, 0), missing = folders.reduce((a, f) => a + f.places.filter(x => !hasXY(x.p)).length, 0);
  if(!n){ toast('None of these places are on the map yet, so there’s nothing to export'); return; }
  const file = (String(name || 'Next Stop').replace(/[^\w -]+/g, '').trim() || 'Next Stop') + '.kml';
  const url = URL.createObjectURL(new Blob([kmlText(name, capFolders(on, 'More'))], { type: 'application/vnd.google-earth.kml+xml' }));
  const m = document.createElement('div'); m.className = 'modal';
  m.innerHTML = `<div class="panel" role="dialog" aria-modal="true" aria-label="Export to Google Maps"><h3>🗺️ Open in Google Maps</h3>
    <p style="margin:0">A map file with ${n} place${n === 1 ? '' : 's'}${on.length > 1 ? `, in ${Math.min(on.length, 10)} layers` : ''}.${missing ? ` ${missing} place${missing === 1 ? ' isn’t' : 's aren’t'} included because ${missing === 1 ? 'it isn’t' : 'they aren’t'} on the map yet.` : ''}</p>
    <a class="btn primary" id="kmlGo" href="${url}" download="${esc(file)}">⬇️ Download the map file</a>
    <ol class="kmlsteps"><li>On a computer, go to <b>mymaps.google.com</b> and sign in with your Google account.</li>
      <li>Click <b>＋ Create a new map</b>, then <b>Import</b> under the first layer, and choose <b>${esc(file)}</b>.</li>
      <li>On your phone, open <b>Google Maps</b>, tap <b>You</b> (or <b>Saved</b>), then <b>Maps</b>, and pick the map. Its pins show while you get around.</li></ol>
    <p class="muted small" style="margin:0">Confirmation numbers and booking links aren’t in the file, so you can share the map. It’s a copy: changes in Next Stop don’t show on it. Export again for the latest.</p>
    <div class="row"><button class="btn" type="button" data-n>Done</button></div></div>`;
  document.body.append(m);
  const close = () => { m.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000); document.removeEventListener('keydown', k); }, k = e => { if(e.key === 'Escape') close(); };
  document.addEventListener('keydown', k);
  m.onclick = e => { if(e.target === m || e.target.closest('[data-n]')) close(); };
  m.querySelector('#kmlGo').focus({ preventScroll: true });
}
/* a trip: a layer per day, the places in the order you'll visit them, then the ones without a day, then where you stay */
function tripFolders(t){
  const keys = dayKeys(t), out = [];
  keys.forEach((k, i) => { const list = itemsOf(t, k).filter(it => it.placeId && byId(it.placeId));
    if(list.length) out.push({ name: `Day ${i + 1}${fromIso(k) ? ' · ' + fmt(k) : ''}`, hue: DAY_HUES[i % DAY_HUES.length],
      places: list.map((it, j) => ({ p: byId(it.placeId), label: `${j + 1}. ${byId(it.placeId).title || 'Place'}`, when: [`Day ${i + 1}${fromIso(k) ? ', ' + fmt(k, { weekday: 'long', month: 'long', day: 'numeric' }) : ''}`, it.time ? (it.time + (it.end ? '–' + it.end : '')) : '', it.booked ? 'Booked' : ''].filter(Boolean).join(' · ') })) }); });
  const loose = itemsOf(t, '').filter(it => it.placeId && byId(it.placeId));
  if(loose.length) out.push({ name: listName(t), hue: null, places: loose.map(it => ({ p: byId(it.placeId) })) });
  const hotels = [...new Set(keys.map(k => (t.stays || {})[k]).filter(Boolean))].map(byId).filter(Boolean);
  if(hotels.length) out.push({ name: 'Where you stay', hue: 220, places: hotels.map(h => { const n = keys.map((k, i) => (t.stays || {})[k] === h.id ? i + 1 : 0).filter(Boolean);
    return { p: h, when: `Night${n.length > 1 ? 's' : ''} ${n.length > 2 ? n[0] + '–' + n[n.length - 1] : n.join(' & ')}` }; }) });
  return out;
}
/* ideas: a layer per kind, the biggest first */
function kindFolders(list){
  const by = new Map(); for(const p of list){ const k = kindOf(p); if(!by.has(k)) by.set(k, []); by.get(k).push(p); }
  return [...by].sort((a, b) => b[1].length - a[1].length).map(([k, ps]) => ({ name: KIND_ICON[k] + ' ' + k, hue: KIND_HUE[k] ?? 210, places: ps.sort((a, b) => abc(a.title, b.title)).map(p => ({ p })) }));
}
/* ---------- shortest route ----------
   The order of a day's stops that means the least travel, worked out on the phone in an instant (no Claude, so it
   works offline). What has a set time, is booked, or is a note stays where it is: only the stops in between move, and
   only among themselves. The day starts from last night's hotel and ends at tonight's. A day only offers it when the
   new order saves at least 10 minutes. */
const legMins = (a, b) => { const tr = a && b ? travel(a, b) : null; return tr ? tr.mins + tr.km / 100 : 0; };   /* km breaks ties between equal times */
function bestPath(start, pts, end){
  const cost = order => { let c = 0, prev = start; for(const p of order){ c += legMins(prev, p); prev = p; } return c + legMins(prev, end); };
  if(pts.length <= 1) return pts.slice();
  if(pts.length <= 7){   /* every order */
    let best = pts.slice(), bc = cost(best);
    const perm = (rest, acc) => { if(!rest.length){ const c = cost(acc); if(c < bc - 1e-9){ bc = c; best = acc.slice(); } return; }
      for(let i = 0; i < rest.length; i++){ acc.push(rest[i]); perm([...rest.slice(0, i), ...rest.slice(i + 1)], acc); acc.pop(); } };
    perm(pts, []); return best; }
  /* more stops: nearest first, then untangle crossings (2-opt) */
  let left = pts.slice(), cur = start || left[0], route = [];
  if(!start){ route.push(left.shift()); cur = route[0]; }
  while(left.length){ let j = 0; for(let i = 1; i < left.length; i++) if(legMins(cur, left[i]) < legMins(cur, left[j])) j = i; cur = left.splice(j, 1)[0]; route.push(cur); }
  for(let better = true, guard = 0; better && guard < 50; guard++){ better = false;
    for(let i = 0; i < route.length - 1; i++) for(let j = i + 1; j < route.length; j++){
      const next = [...route.slice(0, i), ...route.slice(i, j + 1).reverse(), ...route.slice(j + 1)];
      if(cost(next) < cost(route) - 1e-9){ route = next; better = true; } } }
  return route;
}
const routeCache = new Map();
function shortestFor(t, day){
  const list = itemsOf(t, day), stay0 = startOf(t, day), stay1 = stayOf(t, day);
  const sig = [list.map(it => { const p = it.placeId && byId(it.placeId); return it.iid + (it.time || '') + (it.booked ? 'b' : '') + (p && hasXY(p) ? p.lat + ',' + p.lng : ''); }).join('|'), stay0 && stay0.id, stay1 && stay1.id].join('#');
  if(routeCache.has(day + t.id) && routeCache.get(day + t.id).sig === sig) return routeCache.get(day + t.id).out;
  const fixed = it => !it.placeId || it.time || it.booked || !byId(it.placeId);
  const where = it => { const p = it.placeId && byId(it.placeId); return p && hasXY(p) ? p : null; };
  /* the day in stretches between fixed stops; the stops in a stretch are reordered from the place before it to the place after it */
  const order = [], segs = []; let seg = [];
  for(const it of list){ if(fixed(it)){ segs.push(seg); segs.push(it); seg = []; } else seg.push(it); }
  segs.push(seg);
  let prev = stay0;
  segs.forEach((s, i) => {
    if(!Array.isArray(s)){ order.push(s); prev = where(s) || prev; return; }
    const next = segs.slice(i + 1).find(x => !Array.isArray(x) && where(x)), end = next ? where(next) : stay1;
    const on = s.filter(where), off = s.filter(it => !where(it));
    const best = bestPath(prev, on.map(where), end).map(p => on.find(it => where(it) === p));
    order.push(...best, ...off); if(best.length) prev = where(best[best.length - 1]);
  });
  const total = items => { let c = 0, p = stay0; for(const it of items){ const w = where(it); if(w){ c += legMins(p, w); p = w; } } return Math.round(c + legMins(p, stay1)); };
  const before = total(list), after = total(order), changed = order.some((it, i) => it.iid !== list[i].iid);
  const out = { order, before, after, saves: changed ? before - after : 0 };
  routeCache.set(day + t.id, { sig, out });
  return out;
}
const routeHint = (t, day) => { if(!canWrite() || !day) return ''; const r = shortestFor(t, day);
  return r.saves >= 10 ? `<p class="routehint"><span>🧭 A different order saves about <b>${esc(fmtM(r.saves))}</b> of travel.</span><button class="btn small" type="button" data-shortest="${esc(day)}">Reorder</button></p>` : ''; };
async function reorderShortest(t, day){
  const r = shortestFor(t, day); if(r.saves < 1){ toast('This day is already in the shortest order'); return; }
  const old = itemsOf(t, day);
  try{ await writeOrder(t.id, day, r.order); toast(`Reordered: about ${fmtM(r.saves)} less travel`, { label: 'Undo', fn: () => writeOrder(t.id, day, old).catch(() => toast('Couldn’t undo')) }); }
  catch{ toast('Couldn’t reorder'); }
}
/* A timed item keeps its time on the new day and lands in time order there. A booking is for a date, so say so. */
async function moveItem(t, iid, day){
  const it = (t.items || {})[iid]; if(!it) return;
  const list = itemsOf(t, day).filter(x => x.iid !== iid); list.splice(slotFor(t, day, iid, it.time || ''), 0, { iid });
  const patch = {}; list.forEach((x, i) => { patch[x.iid] = { day, order: i }; });
  try{ await bdoc('trips/' + t.id).update({ items: patch }); if(it.booked && day) toast('Moved. It’s booked: check the booking is for ' + dayLabel(t, day) + '.'); return true; }catch{ toast('Couldn’t move it'); return false; }
}
function wireDrag(t){
  let dragging = '';
  view.querySelectorAll('[data-drag]').forEach(el => {
    el.addEventListener('dragstart', e => { dragging = el.dataset.drag; e.dataTransfer.setData('text/plain', dragging); e.dataTransfer.effectAllowed = 'move'; el.classList.add('dragging'); });
    el.addEventListener('dragend', () => { el.classList.remove('dragging'); view.querySelectorAll('.day.over').forEach(d => d.classList.remove('over')); });
  });
  view.querySelectorAll('.day').forEach(d => {
    d.addEventListener('dragover', e => { e.preventDefault(); d.classList.add('over'); });
    d.addEventListener('dragleave', e => { if(!d.contains(e.relatedTarget)) d.classList.remove('over'); });
    d.addEventListener('drop', async e => { e.preventDefault(); d.classList.remove('over');
      const what = e.dataTransfer.getData('text/plain') || dragging; const day = d.dataset.day === '_' ? '' : d.dataset.day;
      const [kind, ref] = what.split(':'); if(!ref) return;
      if(kind === 'place'){ try{ await addToTrip(t.id, ref, day); }catch{ toast('Couldn’t add it'); } }
      else if(kind === 'item'){ const it = (t.items || {})[ref]; if(it && it.day !== day) await moveItem(t, ref, day); } });
  });
}
/* Drag a stop to a new place in its day, or onto another day. On a phone: press and hold until it lifts, then drag
   (a quick swipe still scrolls). With a mouse: just drag. The page scrolls when you hold it near the top or bottom. */
document.addEventListener('touchmove', e => { if(dragOn && e.cancelable) e.preventDefault(); }, { passive: false });
function wireItemDrag(t){
  if(!canWrite()) return;
  view.querySelectorAll('.item[data-drag^="item:"]').forEach(li => {
    li.addEventListener('dragstart', e => e.preventDefault());                  /* no native link or picture drag */
    li.addEventListener('contextmenu', e => { if(li.classList.contains('pressing') || dragOn) e.preventDefault(); });
    li.addEventListener('pointerdown', e => pressItem(t, li, e));
  });
}
function pressItem(t, li, e){
  if(e.button > 0 || dragOn || e.target.closest('.menuwrap, input, select, textarea')) return;
  const touch = e.pointerType !== 'mouse', x0 = e.clientX, y0 = e.clientY; let timer = 0, over = false;
  const stop = () => { over = true; clearTimeout(timer); li.classList.remove('pressing');
    removeEventListener('pointermove', move); removeEventListener('pointerup', stop); removeEventListener('pointercancel', stop); };
  const move = ev => { if(ev.pointerId !== e.pointerId) return; const d = Math.hypot(ev.clientX - x0, ev.clientY - y0);
    if(touch){ if(d > 10) stop(); } else if(d > 6){ stop(); dragItem(t, li, ev); } };
  addEventListener('pointermove', move); addEventListener('pointerup', stop); addEventListener('pointercancel', stop);
  if(touch){ li.classList.add('pressing'); timer = setTimeout(() => { if(over) return; stop(); dragItem(t, li, e); }, 380); }
}
function dragItem(t, li, e){
  const iid = li.dataset.drag.slice(5); if(!(t.items || {})[iid]) return;
  dragOn = true; try{ navigator.vibrate && navigator.vibrate(12); }catch{}
  const r = li.getBoundingClientRect(), dy = e.clientY - r.top, pid = e.pointerId;
  const ghost = li.cloneNode(true); ghost.classList.add('dragghost'); ghost.removeAttribute('data-drag');
  ghost.style.cssText = `width:${r.width}px;left:${r.left}px;transform:translateY(${r.top}px)`;
  document.body.appendChild(ghost); li.classList.add('dragging'); document.documentElement.classList.add('dragmode');
  const line = document.createElement('li'); line.className = 'dropline'; line.setAttribute('aria-hidden', 'true');
  let x = e.clientX, y = e.clientY, target = null, raf = 0;
  const place = () => {
    ghost.style.transform = `translateY(${y - dy}px)`;
    const el = document.elementFromPoint(Math.min(Math.max(x, 4), innerWidth - 4), y), day = el && el.closest('section.day[data-day]');
    view.querySelectorAll('.day.over').forEach(d => { if(d !== day) d.classList.remove('over'); });
    if(!day){ line.remove(); target = null; return; }
    const ul = day.querySelector('ul.items'), items = ul ? [...ul.children].filter(n => n.classList.contains('item') && n !== li) : [];
    let idx = items.findIndex(n => { const b = n.getBoundingClientRect(); return y < b.top + b.height / 2; }); if(idx < 0) idx = items.length;
    if(ul && items.length){ let ref = items[idx]; if(ref){ const g = ref.previousElementSibling; if(g && g.classList.contains('plan-gap')) ref = g; if(ref.previousElementSibling !== line) ul.insertBefore(line, ref); }
      else if(items[items.length - 1].nextElementSibling !== line) items[items.length - 1].after(line);
      day.classList.remove('over'); }
    else { line.remove(); day.classList.add('over'); }
    target = { day: day.dataset.day === '_' ? '' : day.dataset.day, idx };
  };
  const tick = () => { if(!dragOn) return; const top = 70, bottom = innerHeight - 100;
    if(y < top) scrollBy(0, -Math.ceil((top - y) / 3)); else if(y > bottom) scrollBy(0, Math.ceil((y - bottom) / 3));
    place(); raf = requestAnimationFrame(tick); };
  const move = ev => { if(ev.pointerId !== pid) return; x = ev.clientX; y = ev.clientY; };
  const end = keep => { if(!dragOn) return; dragOn = false; cancelAnimationFrame(raf);
    removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', cancel); removeEventListener('keydown', esc_);
    ghost.remove(); line.remove(); li.classList.remove('dragging'); document.documentElement.classList.remove('dragmode');
    view.querySelectorAll('.day.over').forEach(d => d.classList.remove('over'));
    const eat = ev => { ev.preventDefault(); ev.stopPropagation(); }; addEventListener('click', eat, true); setTimeout(() => removeEventListener('click', eat, true), 350);
    if(keep && target) dropItem(t, iid, target.day, target.idx); else if(dirty){ dirty = false; render(); } };
  const up = ev => { if(ev.pointerId === pid){ place(); end(true); } }, cancel = ev => { if(ev.pointerId === pid) end(false); }, esc_ = ev => { if(ev.key === 'Escape') end(false); };
  addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', cancel); addEventListener('keydown', esc_);
  place(); raf = requestAnimationFrame(tick);
}
/* Put a stop at position idx of a day ('' = not scheduled). Moving it to another day can be undone. */
async function dropItem(t, iid, day, idx){
  const it = (t.items || {})[iid]; if(!it) return; const keys = dayKeys(t), from = keys.includes(it.day) ? it.day : '';
  const src = itemsOf(t, from), dst = from === day ? src : itemsOf(t, day);
  if(from === day && src.findIndex(x => x.iid === iid) === idx){ if(dirty){ dirty = false; render(); } return; }
  const before = {}; [...src, ...dst].forEach(x => { before[x.iid] = { day: x.day || '', order: x.order || 0 }; });
  const list = dst.filter(x => x.iid !== iid); list.splice(Math.min(idx, list.length), 0, { iid });
  const patch = {}; list.forEach((x, i) => { patch[x.iid] = { day, order: i }; });
  try{ await bdoc('trips/' + t.id).update({ items: patch }); }catch{ toast('Couldn’t move it'); return; }
  if(from !== day) toast((it.booked && day ? 'Moved. It’s booked: check the booking is for ' : 'Moved to ') + (day ? dayLabel(t, day) : 'Not scheduled'),
    { label: 'Undo', fn: () => bdoc('trips/' + t.id).update({ items: before }).catch(() => toast('Couldn’t undo')) });
}
/* Claude groups the trip's places into days by what's near what, and suggests start times. You see the plan first. */
async function sortIntoDays(t, btn){
  const keys = dayKeys(t);
  /* booked stops are fixed, like notes: Claude plans around them and never moves them */
  const fixed = it => it && keys.includes(it.day) && (!it.placeId || it.booked);
  const entries = Object.entries(t.items || {}).filter(([, it]) => it && it.placeId && byId(it.placeId) && !fixed(it));
  if(entries.length < 2){ toast('Add at least two places first'); return; }
  const places = entries.map(([iid, it]) => ({ iid, p: byId(it.placeId), it }));
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span> Planning…';
  const hotelPs = [...new Set(keys.map(k => (t.stays || {})[k]).filter(Boolean))].map(byId).filter(Boolean);
  await Promise.race([ensureCoords([...places.map(x => x.p), ...hotelPs]), sleep(25000)]).catch(() => {});      /* coordinates make the route */
  places.forEach(x => { x.p = byId(x.p.id) || x.p; });
  const reg = regionsById(places.map(x => x.p)), regOf = p => (reg.get(p.id) || {}).region || '?';
  const regions = [...new Set(places.map(x => regOf(x.p)))];
  const notes = Object.values(t.items || {}).filter(fixed).map(it => `${it.day}: ${it.placeId ? (byId(it.placeId) || {}).title + ' (booked)' : it.text}${it.time ? ' at ' + it.time + (it.end ? '–' + it.end : '') : ''}`);
  const prompt = `Plan the days of a trip in a travel app.
Trip: ${t.name || ''}${t.destination ? ', ' + t.destination : ''}.
Days (use these keys exactly): ${keys.map((k, i) => `"${k}" = Day ${i + 1}${fromIso(k) ? ' (' + fmt(k, { weekday: 'long', month: 'long', day: 'numeric' }) + ')' : ''}`).join('; ')}.
${notes.length ? 'Fixed plans and bookings already on some days (plan around them, never over them):\n' + notes.join('\n') + '\n' : ''}${keys.some(k => stayOf(t, k)) ? 'Where they sleep each night (plan around these: each day starts from the previous night\'s place and ends at that night\'s place, so keep the day near them; a day when the place changes is a travel day between the two):\n' + keys.filter(k => stayOf(t, k)).map(k => { const h = stayOf(t, k); return `night of ${k}: ${h.title}${h.city ? ', ' + h.city : ''}${hasXY(h) ? ' @ ' + (+h.lat).toFixed(4) + ',' + (+h.lng).toFixed(4) : ''}`; }).join('\n') + '\n' : ''}Places to fit in (key: name | region | latitude,longitude | kind | where | time needed | best time | opening hours | booking):
${places.map(({ iid, p, it }) => `${iid}: ${p.title} | ${regOf(p)} | ${hasXY(p) ? (+p.lat).toFixed(4) + ',' + (+p.lng).toFixed(4) : '?'} | ${kindOf(p)} | ${whereOf(p) || '?'} | ${p.duration || '?'} | ${p.bestTime || '?'} | ${p.hours || '?'} | ${p.bookAhead ? 'book ahead' : '-'}${keys.includes(it.day) ? ' | now on ' + it.day : ''}`).join('\n')}
Plan by region. ${regions.length > 1 ? `The places are in ${regions.length} regions (${regions.join(', ')}). Give each region its own block of consecutive days, roughly in proportion to how much there is to do there, and order the regions along a sensible route so the traveller never doubles back. Never put places from two regions on the same day, except on a travel day between two neighbouring regions. ` : ''}Inside a region, group places that are near each other (same city or area) on the same day. Use the coordinates: list each day's stops in the order to visit them along an efficient route with no zig-zagging, and start each day near where the previous day ended, keep every day realistic (roughly 6 to 9 hours of plans plus meals and travel time), put restaurants and bars at meal or evening times, sunrise and sunset spots at the right time of day, respect opening hours and closed days, and spread the biggest things across the trip. A place that is far from the rest (a day trip) can have a day to itself. Leave a place out only if it truly can't fit.
Return ONLY JSON: {"days": {"<day key>": [{"key": place key, "time": "HH:MM" 24-hour start time}]}, "unscheduled": [place keys], "note": "one or two plain sentences explaining which days go to which region and why"}`;
  const old = 'Sort into days';
  let out; try{ out = await state.sample.json(prompt, {}); }catch(e){ toast(claudeErr(e)); btn.disabled = false; btn.textContent = old; return; }
  btn.disabled = false; btn.textContent = old;
  const valid = new Set(places.map(x => x.iid)), plan = {}, seen = new Set();
  for(const [k, arr] of Object.entries((out && out.days) || {})){ if(!keys.includes(k) || !Array.isArray(arr)) continue;
    plan[k] = arr.map(x => typeof x === 'string' ? { key: x } : x).filter(x => x && valid.has(x.key) && !seen.has(x.key) && seen.add(x.key)).map(x => ({ key: x.key, time: /^\d{2}:\d{2}$/.test(x.time || '') ? x.time : '' })); }
  if(!seen.size){ toast('Claude’s plan couldn’t be used. Try again.'); return; }
  const name = iid => (byId(t.items[iid].placeId) || {}).title || '';
  const left = places.filter(x => !seen.has(x.iid));
  const ok = await confirmPanel('Use this plan?', `${out.note ? `<p>${esc(out.note)}</p>` : ''}<ol>${keys.filter(k => (plan[k] || []).length).map(k => `<li><b>${esc(dayLabel(t, k))}</b> <span class="dregion">📍 ${esc([...new Set(plan[k].map(x => regOf(byId(t.items[x.key].placeId))))].join(' & '))}</span>: ${plan[k].map(x => esc((x.time ? x.time + ' ' : '') + name(x.key))).join(', ')}</li>`).join('')}</ol>${left.length ? `<p class="muted small">Not scheduled: ${left.map(x => esc(name(x.iid))).join(', ')}</p>` : ''}<p class="muted small">Your notes and booked stops stay where they are.</p>`, 'Use this plan');
  if(!ok) return;
  const patch = {};
  /* a new start time moves the end with it, so the stop keeps its length */
  const endFor = (iid, time) => { const it = t.items[iid], s = hm(it.time), e = hm(it.end); return s != null && e != null && time ? hhmm(hm(time) + (e - s + 1440) % 1440) : ''; };
  for(const k of keys){ const keep = itemsOf(t, k).filter(fixed); const placed = (plan[k] || []).map(x => ({ iid: x.key, time: x.time }));
    const merged = [...placed, ...keep.map(n => ({ iid: n.iid, time: n.time || '', keep: true }))].sort((a, b) => (a.time || '99') < (b.time || '99') ? -1 : (a.time || '99') > (b.time || '99') ? 1 : 0);
    merged.forEach((x, i) => { patch[x.iid] = x.keep ? { day: k, order: i } : { day: k, order: i, time: x.time, end: endFor(x.iid, x.time), auto: !!x.time }; }); }
  left.forEach((x, i) => { patch[x.iid] = { day: '', order: i }; });
  try{ await bdoc('trips/' + t.id).update({ items: patch }); toast('Days planned'); }catch{ toast('Couldn’t save the plan'); }
}
function confirmPanel(title, html, yes, wire, read){
  return new Promise(res => {
    const m = document.createElement('div'); m.className = 'modal';
    m.innerHTML = `<div class="panel" role="dialog" aria-modal="true" aria-label="${esc(title)}"><h3>${esc(title)}</h3>${html}<div class="row"><button class="btn primary" type="button" data-y>${esc(yes)}</button><button class="btn" type="button" data-n>Cancel</button></div></div>`;
    document.body.append(m);
    const done = v => { const out = v && read ? read(m) : v; m.remove(); document.removeEventListener('keydown', k); res(out); };
    if(wire) wire(m);
    const k = e => { if(e.key === 'Escape') done(false); };
    document.addEventListener('keydown', k);
    m.onclick = e => { if(e.target === m || e.target.closest('[data-n]')) done(false); else if(e.target.closest('[data-y]')) done(true); };
    m.querySelector('[data-y]').focus({ preventScroll: true });   /* open at the top, so the explanation is read first */
  });
}
/* ---------- Import bookings ----------
   Paste confirmation emails, or choose calendar files (.ics). Claude reads each booking, and you see the list before
   anything is added: what, which day, the time and confirmation number, and anything already in the trip. Flights,
   trains, ferries and cars become notes on their day; tours, tables and tickets become stops at their place (saved as
   an idea if it's new); a hotel becomes the night's stay. Each one is marked as booked, with its confirmation number
   and link. Only those details are kept: the pasted text isn't saved, and payment details are never read out. */
const BK_ICON = { flight: '✈️', train: '🚆', ferry: '⛴️', bus: '🚗', car: '🚗', transfer: '🚗', hotel: '🏨', restaurant: '🍽️', tour: '🎟️', activity: '🎟️', event: '🎟️', other: '📝' };
const BK_MOVING = new Set(['flight', 'train', 'ferry', 'bus', 'car', 'transfer']);
/* A calendar file's events, as plain text for Claude */
function icsText(src){
  const lines = String(src || '').replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n'), out = [];
  const un = v => v.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
  const when = (params, v) => { const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(?:\d{2})?)?(Z)?/.exec(v); if(!m) return v;
    const tz = (/TZID=([^;:]+)/i.exec(params) || [])[1]; return `${m[1]}-${m[2]}-${m[3]}${m[4] ? ` ${m[4]}:${m[5]}${m[6] ? ' UTC' : tz ? ' (' + tz + ')' : ''}` : ''}`; };
  let ev = null;
  for(const l of lines){
    if(/^BEGIN:VEVENT/i.test(l)){ ev = {}; continue; }
    if(/^END:VEVENT/i.test(l)){ if(ev) out.push(['Event: ' + (ev.SUMMARY || ''), ev.DTSTART && 'Starts: ' + ev.DTSTART, ev.DTEND && 'Ends: ' + ev.DTEND, ev.LOCATION && 'Where: ' + ev.LOCATION,
      ev.URL && 'Link: ' + ev.URL, ev.DESCRIPTION && 'Details: ' + ev.DESCRIPTION.slice(0, 800)].filter(Boolean).join('\n')); ev = null; continue; }
    if(!ev) continue;
    const m = /^([A-Z-]+)((?:;[^:]*)?):(.*)$/i.exec(l); if(!m) continue;
    const k = m[1].toUpperCase();
    if(k === 'DTSTART' || k === 'DTEND') ev[k] = when(m[2], m[3]);
    else if(['SUMMARY', 'LOCATION', 'DESCRIPTION', 'URL'].includes(k)) ev[k] = un(m[3]).trim();
  }
  return out.join('\n\n');
}
function readBooking(b){
  const s = (v, n) => String(v == null ? '' : v).trim().slice(0, n || 160);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(b.date || '') && fromIso(b.date) ? b.date : '', endDate = /^\d{4}-\d{2}-\d{2}$/.test(b.endDate || '') && fromIso(b.endDate) && b.endDate >= date ? b.endDate : '';
  const tm = v => /^\d{2}:\d{2}$/.test(v || '') && +v.slice(0, 2) < 24 && +v.slice(3) < 60 ? v : '';
  const type = BK_ICON[b.type] ? b.type : 'other';
  const out = { type, title: s(b.title, 140), place: s(b.place, 120), date, time: tm(b.time), endDate, endTime: tm(b.endTime), conf: s(b.conf, 60), link: safeUrl(b.link) || '', provider: s(b.provider, 60),
    fields: fieldsFrom({ title: b.place, kind: type === 'hotel' ? 'Stay' : b.kind, city: b.city, area: b.area, country: b.country, address: b.address, lat: b.lat, lng: b.lng }) };
  if(!out.title) out.title = out.place || (out.provider ? out.provider + ' booking' : '');
  if(!BK_MOVING.has(type) && !out.place && type !== 'other') out.type = 'other';
  return out;
}
/* Where a booking goes: as a stop at a place, or as a note on the day */
const bkPlace = b => !BK_MOVING.has(b.type) && b.type !== 'other' && !!b.fields.title;
/* "Lisboa Plaza Hotel" is the saved "Hotel Lisboa Plaza": the same words in any order, in the same town */
const wordsKey = s => titleKey(s).split(' ').filter(Boolean).sort().join(' ');
const savedMatch = f => alreadySaved(f) || state.places.find(p => wordsKey(p.title) === wordsKey(f.title) && (!f.city || !p.city || titleKey(p.city) === titleKey(f.city)) && (!f.country || !p.country || titleKey(p.country) === titleKey(f.country)));
const bkConf = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
function bookingsDialog(t){
  if(!canWrite() || !state.sample) return;
  const m = document.createElement('div'); m.className = 'modal';
  m.innerHTML = `<form class="panel bkpanel" role="dialog" aria-modal="true" aria-label="Import bookings" novalidate><h3>📥 Import bookings</h3>
    <p style="margin:0">Paste your confirmation emails: flights, trains, hotels, tours, tables, tickets. Several at once is fine. Claude puts each one on its day, marked as booked, and you check the list first.</p>
    <label class="f"><span>Confirmation emails</span><textarea class="inp" id="bkText" rows="7" maxlength="30000" placeholder="Paste the whole email, or just the booking part"></textarea></label>
    <label class="f"><span>Or calendar files (.ics)</span><input class="inp" type="file" id="bkFile" accept=".ics,text/calendar" multiple></label>
    <p class="muted small" style="margin:0">Only what the trip needs is kept: what, where, when, the confirmation number and the booking link. The pasted text isn’t saved, and payment details are left out.</p>
    <div class="row"><button class="btn primary" type="submit" id="bkGo">Read bookings</button><button class="btn" type="button" data-n>Cancel</button></div></form>`;
  document.body.append(m);
  const close = () => { m.remove(); document.removeEventListener('keydown', esck); };
  const esck = e => { if(e.key === 'Escape') close(); };
  document.addEventListener('keydown', esck);
  m.onclick = e => { if(e.target === m || e.target.closest('[data-n]')) close(); };
  m.querySelector('#bkText').focus();
  m.querySelector('form').onsubmit = async e => { e.preventDefault();
    const go = m.querySelector('#bkGo');
    let text = m.querySelector('#bkText').value.trim();
    for(const f of m.querySelector('#bkFile').files || []){ if(f.size > 2e6) continue; try{ text += '\n\n' + icsText(await f.text()); }catch{} }
    text = text.trim().slice(0, 40000);
    if(!text){ toast('Paste a confirmation email or choose a calendar file'); return; }
    go.disabled = true; go.innerHTML = '<span class="spin"></span> Reading…';
    const keys = dayKeys(t);
    const prompt = `Read these travel booking confirmations for a trip planner. Today is ${todayIso()}.
Trip: ${t.name || ''}${t.destination ? ', ' + t.destination : ''}${t.start && t.end ? `, ${t.start} to ${t.end}` : ''}.
Find every booking: flights, trains, ferries, buses, transfers, rental cars, hotels and other stays, tours, activities, tickets, restaurant tables.
- A flight or train with several legs is one entry per leg. A rental car is two entries: picking it up and returning it.
- A hotel or other stay is one entry: "date" and "time" are check-in, "endDate" and "endTime" are check-out.
- Dates as YYYY-MM-DD (work out the year from the email or the trip), times as 24-hour HH:MM in the local time where it happens; convert UTC times to local time. Leave a time "" if it isn't given.
- "title" is how it should read on the day's plan, short: "Flight TP 1234 Lisbon → Porto", "Train Madrid → Seville", "Pick up rental car · Hertz Faro Airport", "Dinner at Taberna da Rua", "Alhambra Nasrid Palaces tickets".
- "place" is the named venue, hotel or attraction to save on the map ("" for flights, trains, ferries, buses, transfers and cars). "kind" is one of: ${KINDS.join(', ')}.
- Never include card numbers, prices paid, passport numbers, phone numbers or email addresses. Ignore anything that isn't a booking (adverts, other offers).
Return ONLY JSON: {"bookings": [{"type": "flight|train|ferry|bus|transfer|car|hotel|restaurant|tour|activity|event|other", "title": "", "place": "", "kind": "", "city": "", "area": "", "country": "", "address": "", "lat": number or null, "lng": number or null, "date": "", "time": "", "endDate": "", "endTime": "", "conf": "confirmation or booking number", "link": "link to manage the booking, if one is given", "provider": "airline, hotel group or booking site"}]}
If there are no bookings, return {"bookings": []}.

${text}`;
    let out; try{ out = await state.sample.json(prompt, {}); }catch(err){ toast(claudeErr(err)); go.disabled = false; go.textContent = 'Read bookings'; return; }
    const list = ((out && Array.isArray(out.bookings)) ? out.bookings : []).filter(b => b && typeof b === 'object').map(readBooking).filter(b => b.title).slice(0, 40)
      .sort((a, b) => ((a.date || '9') + (a.time || '99')).localeCompare((b.date || '9') + (b.time || '99')));
    if(!list.length){ go.disabled = false; go.textContent = 'Read bookings'; toast('No bookings found in that. Try pasting the whole confirmation email.'); return; }
    close(); bookingsPreview(tripById(t.id) || t, list);
  };
}
function bookingsPreview(t, list){
  const keys0 = dayKeys(t), real = !!(t.start && t.end && keys0.some(fromIso)), all = Object.values(t.items || {}).filter(Boolean);
  const dated = list.filter(b => b.date), lo = dated.length ? dated.map(b => b.date).sort()[0] : '', hi = dated.length ? dated.map(b => b.endDate || b.date).sort().slice(-1)[0] : '';
  /* the dates the trip could take so every booking has a day */
  let fit = null;
  if(lo && real){ const s = lo < t.start ? lo : t.start, e = hi > t.end ? hi : t.end; if((s !== t.start || e !== t.end) && daysBetween(s, e) <= 44) fit = { start: s, end: e, stretch: true }; }
  else if(lo && daysBetween(lo, hi) <= 44) fit = { start: lo, end: hi };
  const keysWith = useFit => useFit && fit ? dayKeys({ ...t, start: fit.start, end: fit.end }) : keys0;
  const dup = b => { const c = bkConf(b.conf), tk = titleKey(b.type === 'hotel' ? 'Check in: ' + b.place : b.title), pk = titleKey(b.fields.title || '');
    return all.some(it => (c && bkConf(it.conf) === c && (!b.date || !keys0.includes(it.day) || it.day === b.date)) || ((!b.date || it.day === b.date) && (titleKey(it.text) === tk || (pk && it.placeId && it.booked && titleKey((byId(it.placeId) || {}).title) === pk)))); };
  /* the place is already planned for that day but not booked: the booking marks that stop as booked, instead of adding it again */
  const planned = b => { if(!bkPlace(b) || b.type === 'hotel') return null; const pk = titleKey(b.fields.title), wk = wordsKey(b.fields.title);
    const hit = Object.entries(t.items || {}).find(([, it]) => it && it.placeId && !it.booked && (it.day || '') === (keys0.includes(b.date) ? b.date : (keys0.length ? '' : it.day || '')) && byId(it.placeId) && (titleKey(byId(it.placeId).title) === pk || wordsKey(byId(it.placeId).title) === wk));
    return hit ? hit[0] : null; };
  list.forEach(b => { b.dup = dup(b); b.match = b.dup ? null : planned(b); });
  const when = b => [b.date ? fmt(b.date) : '', b.time ? b.time + (b.endTime && (!b.endDate || b.endDate === b.date) ? '–' + b.endTime : '') : '', b.type === 'hotel' && b.endDate ? `${daysBetween(b.date, b.endDate)} night${daysBetween(b.date, b.endDate) === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
  const where = (b, keys) => { if(b.date && keys.includes(b.date)) return `<span class="bkday">${esc(dayLabel({ ...t, ...(keys === keys0 ? {} : { start: fit.start, end: fit.end }) }, b.date).replace(/ ·.*/, ''))}</span>`;
    return `<span class="bkday off">${keys.length ? (b.date ? 'Not in the trip’s dates: goes to Not scheduled' : 'No date: goes to Not scheduled') : 'Goes to Things to do'}</span>`; };
  const rows = keys => list.map((b, i) => `<label class="bkrow"><input type="checkbox" data-bk="${i}" ${b.dup ? '' : 'checked'}><span class="bkico" aria-hidden="true">${BK_ICON[b.type]}</span>
    <span class="bkwhat"><b>${esc(b.title)}</b><small>${esc([when(b), b.conf ? 'Conf ' + b.conf : ''].filter(Boolean).join(' · '))}</small>
    <small>${where(b, keys)}${b.dup ? ' <span class="bkdup">Already in this trip</span>' : ''}${b.match ? ` <span class="muted">· marks the planned stop as booked</span>` : bkPlace(b) && !b.dup ? ` <span class="muted">${savedMatch(b.fields) ? '· a saved idea' : '· saved as a new idea'}</span>` : ''}</small></span></label>`).join('');
  const fitText = fit && (fit.stretch ? `Change the trip’s dates to ${esc(tripDates({ start: fit.start, end: fit.end }))}, so every booking has its day`
    : `Set the trip’s dates to ${esc(tripDates({ start: fit.start, end: fit.end }))}, from these bookings${keys0.length ? '. What’s on Day 1 moves to the first date, and so on' : ''}`);
  const m = document.createElement('div'); m.className = 'modal';
  m.innerHTML = `<div class="panel bkpanel" role="dialog" aria-modal="true" aria-label="Add these bookings?"><h3>${list.every(b => b.dup) ? (list.length === 1 ? 'This booking is already in the trip' : 'These bookings are already in the trip') : `Add ${list.length === 1 ? 'this booking' : 'these ' + list.length + ' bookings'}?`}</h3>
    ${fit ? `<label class="row small bkfit"><input type="checkbox" id="bkFit" ${isMaybe(t) ? '' : 'checked'}> ${fitText}</label>` : ''}
    <div class="bklist" id="bkList">${rows(keysWith(fit && !isMaybe(t)))}</div>
    <p class="muted small" style="margin:0">Each is marked as booked, with its confirmation number. Change a time or detail later with ✎ on the stop.</p>
    <div class="row"><button class="btn primary" type="button" id="bkAdd">Add to trip</button><button class="btn" type="button" data-n>Cancel</button></div></div>`;
  document.body.append(m);
  const close = () => { m.remove(); document.removeEventListener('keydown', esck); };
  const esck = e => { if(e.key === 'Escape') close(); };
  document.addEventListener('keydown', esck);
  m.onclick = e => { if(e.target === m || e.target.closest('[data-n]')) close(); };
  const fb = m.querySelector('#bkFit'), add = m.querySelector('#bkAdd');
  const count = () => { const n = m.querySelectorAll('[data-bk]:checked').length; add.disabled = !n; add.textContent = n ? `Add ${n} to trip` : 'Add to trip'; };
  if(fb) fb.onchange = () => { const on = new Set([...m.querySelectorAll('[data-bk]:checked')].map(x => x.dataset.bk)); m.querySelector('#bkList').innerHTML = rows(keysWith(fb.checked));
    m.querySelectorAll('[data-bk]').forEach(x => { x.checked = on.has(x.dataset.bk); }); count(); };
  m.querySelector('#bkList').addEventListener('change', count); count();
  add.focus({ preventScroll: true });
  add.onclick = async () => {
    const picks = [...m.querySelectorAll('[data-bk]:checked')].map(x => list[+x.dataset.bk]); if(!picks.length) return;
    add.disabled = true; add.innerHTML = '<span class="spin"></span> Adding…';
    try{ const n = await addBookings(tripById(t.id) || t, picks, !!(fb && fb.checked && fit) ? fit : null); close(); toast(`Added ${n} booking${n === 1 ? '' : 's'}`); }
    catch(err){ add.disabled = false; count(); toast('Couldn’t add them: ' + (err && err.message || 'try again')); }
  };
}
async function addBookings(t, picks, fit){
  const top = {}, items = {}, stays = {};
  /* new dates: plans on Day 1, Day 2… move to the dates, in order; plans already on a date stay on it */
  let tw = { ...t, items: { ...(t.items || {}) } };
  if(fit){ const oldK = dayKeys(t), next = { ...t, start: fit.start, end: fit.end }, newK = dayKeys(next), byDate = oldK.some(fromIso);
    Object.assign(top, { start: fit.start, end: fit.end });
    for(const [iid, it] of Object.entries(t.items || {})){ if(!it) continue; const i = oldK.indexOf(it.day);
      const nd = i < 0 ? '' : byDate ? (newK.includes(it.day) ? it.day : '') : (i < newK.length ? newK[i] : '');
      if(nd !== (it.day || '')){ items[iid] = { day: nd }; tw.items[iid] = { ...it, day: nd }; } }
    if(!byDate){ oldK.forEach((k, i) => { const pid = (t.stays || {})[k]; if(pid){ stays[k] = { __delete__: true }; if(i < newK.length) stays[newK[i]] = pid; } }); }
    tw = { ...tw, start: fit.start, end: fit.end }; }
  const keys = dayKeys(tw);
  /* the places: one already saved is used again, a new one is saved as an idea (and filled in afterwards) */
  const pidOf = new Map(), fresh = [];
  for(const b of picks){ if(!bkPlace(b)) continue; const k = titleKey(b.fields.title); if(pidOf.has(k)) continue;
    const have = savedMatch(b.fields);
    if(have) pidOf.set(k, have.id);
    else { const id = await savePlace({ ...b.fields, fromSource: 'booking', fillStatus: 'photo', fillClaim: Date.now() }); pidOf.set(k, id); fresh.push(id); } }
  const put = (day, time, fields, first, reuse) => { const iid = reuse || newId('i');
    if(reuse){ delete tw.items[reuse]; }
    if(day && keys.includes(day)){ const list = itemsOf(tw, day); list.splice(first ? 0 : slotFor(tw, day, iid, time), 0, { iid }); list.forEach((x, i) => { const cur = x.iid === iid ? fields : {}; items[x.iid] = { ...(items[x.iid] || {}), ...cur, day, order: i }; tw.items[x.iid] = { ...(tw.items[x.iid] || {}), ...cur, day, order: i }; }); }
    else { const list = itemsOf(tw, ''), order = list.length ? (list[list.length - 1].order || 0) + 1 : 0; items[iid] = { ...fields, day: '', order }; tw.items[iid] = items[iid]; } };
  const base = b => ({ booked: true, auto: false, ...(b.conf ? { conf: b.conf } : {}), ...(b.link ? { link: b.link } : {}) });
  const onDay = d => d && keys.includes(d) ? d : '';
  const dated = (b, s) => !onDay(b.date) && b.date ? `${s} (${fmt(b.date)})` : s;
  for(const b of picks){
    const sameDay = !b.endDate || b.endDate === b.date;
    if(b.type === 'hotel'){
      const pid = pidOf.get(titleKey(b.fields.title)) || '';
      put(onDay(b.date), b.time, { placeId: '', text: dated(b, 'Check in: ' + (b.fields.title || b.title)).slice(0, 160), icon: '🏨', time: b.time, ...base(b) });
      /* check-out is a deadline, not a start time: it goes at the top of the day, before the train or the drive */
      if(b.endDate && onDay(b.endDate)) put(b.endDate, '', { placeId: '', text: (`Check out${b.endTime ? ' by ' + b.endTime : ''}: ` + (b.fields.title || b.title)).slice(0, 160), icon: '🏨', time: '', booked: true, auto: false }, true);
      if(pid && b.date && keys.some(fromIso)){ const d = fromIso(b.date), last = b.endDate || b.date;
        if(b.endDate === b.date || !b.endDate){ if(keys.includes(b.date)) stays[b.date] = pid; }
        else while(iso(d) < last){ if(keys.includes(iso(d))) stays[iso(d)] = pid; d.setDate(d.getDate() + 1); } }
      continue; }
    if(b.match && (t.items || {})[b.match]){ const it = t.items[b.match]; put(keys.includes(b.date) ? b.date : (it.day || ''), b.time, { placeId: it.placeId, time: b.time, ...(b.endTime && sameDay ? { end: b.endTime } : {}), ...base(b) }, false, b.match); continue; }
    if(bkPlace(b)){ put(onDay(b.date), b.time, { placeId: pidOf.get(titleKey(b.fields.title)) || '', time: b.time, ...(b.endTime && sameDay ? { end: b.endTime } : {}), ...base(b) }); continue; }
    put(onDay(b.date), b.time, { placeId: '', text: dated(b, b.title).slice(0, 160), icon: BK_ICON[b.type], time: b.time, ...(b.endTime && (sameDay || daysBetween(b.date, b.endDate) === 1) ? { end: b.endTime } : {}), ...base(b) });
  }
  await bdoc('trips/' + t.id).update({ ...top, items, ...(Object.keys(stays).length ? { stays } : {}) });
  if(fresh.length) detailsFor(fresh, '').then(() => findPhotosFor(fresh, ''));
  return picks.length;
}
/* ---------- Compare trips ----------
   Two or three trips side by side, worked out from what's planned in them: when, how many places and where, what kind
   of trip it is, how full the days are, how much time goes on getting around, what needs booking, a rough spend on
   entries and tours, hotels, and timing problems. Claude can add who each suits and what to watch for.
   The chosen trips live in the address (#/compare/a,b), so a comparison can be reopened or shared with your book. */
const COST_RANGE = { 'Free': [0, 0], '$': [0, 20], '$$': [20, 60], '$$$': [60, 150], '$$$$': [150, 300] };
function tripStats(t){
  const keys = dayKeys(t), all = Object.values(t.items || {}).filter(Boolean);
  const placeIds = [...new Set(all.map(it => it.placeId).filter(pid => pid && byId(pid)))], places = placeIds.map(byId);
  const unsched = all.filter(it => it.placeId && byId(it.placeId) && !keys.includes(it.day)).length;
  const reg = regionsById(places), regions = [...new Set(places.map(p => (reg.get(p.id) || {}).region).filter(Boolean))];
  const kinds = {}; places.forEach(p => { const k = kindOf(p); kinds[k] = (kinds[k] || 0) + 1; });
  let travel = 0, longest = null, warns = 0, busiest = null, planned = 0, fullDays = 0;
  keys.forEach((k, i) => { const d = dayPlan(t, k); let dayMins = 0;
    for(const tr of [...d.rows.map(r => r.tr), d.trEnd]) if(tr && tr.mins){ travel += tr.mins; if(!longest || tr.mins > longest.tr.mins) longest = { tr, day: i + 1 }; }
    d.rows.forEach(r => { if(r.warn) warns++; if(r.p) dayMins += r.mins; });
    if(dayMins){ planned += dayMins; fullDays++; if(!busiest || dayMins > busiest.mins) busiest = { mins: dayMins, day: i + 1 }; } });
  const needBook = all.filter(it => it.placeId && byId(it.placeId) && byId(it.placeId).bookAhead && !it.booked).length, booked = all.filter(it => it.booked).length;
  const priced = places.filter(p => COST_RANGE[p.cost]), lo = priced.reduce((a, p) => a + COST_RANGE[p.cost][0], 0), hi = priced.reduce((a, p) => a + COST_RANGE[p.cost][1], 0);
  const nights = keys.filter(k => (t.stays || {})[k]).length;
  return { keys, needs: tripNeeds(t), places, unsched, regions, kinds, travel, longest, warns, busiest, perDay: fullDays ? planned / fullDays : 0, needBook, booked, priced: priced.length, lo, hi, nights };
}
function compareIds(arg){ return String(arg || '').split(',').filter(id => tripById(id)).filter((id, i, a) => a.indexOf(id) === i).slice(0, 3); }
function renderCompare(arg){
  const ids = compareIds(arg), trips = ids.map(tripById);
  const order = state.trips.slice().sort((a, b) => (isMaybe(b) - isMaybe(a)) || (a.start || '9999').localeCompare(b.start || '9999'));
  const href = list => '#/compare/' + list.map(encodeURIComponent).join(',');
  const chip = t => { const on = ids.includes(t.id), next = on ? ids.filter(x => x !== t.id) : [...ids, t.id];
    return `<a class="chip${on ? ' on' : ''}" href="${esc(href(next))}" aria-pressed="${on}"${!on && ids.length >= 3 ? ' aria-disabled="true" tabindex="-1"' : ''}>${on ? '✓ ' : ''}${esc(t.name || 'Trip')}${isMaybe(t) ? '' : ' <small>booked</small>'}</a>`; };
  const S = trips.map(tripStats), ai = state.cmpAI && state.cmpAI[ids.slice().sort().join(',')];
  const row = (label, cells, cls) => `<tr${cls ? ` class="${cls}"` : ''}><th scope="row">${label}</th>${cells.map(c => `<td>${c}</td>`).join('')}</tr>`;
  const kindsOf = st => Object.entries(st.kinds).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, n]) => `${KIND_ICON[k] || '📍'} ${esc(k)} ${n}`).join('<br>') || '–';
  const usd = n => '$' + Math.round(n / 10) * 10, later = '–<br><small>Once it has days</small>';
  const table = trips.length < 2 ? '' : `<div class="cmpwrap"><table class="cmp" style="--n:${trips.length}">
    <thead><tr><th></th>${trips.map(t => `<th scope="col"><a href="#/t/${esc(t.id)}">${esc(t.name || 'Trip')}</a>${isMaybe(t) ? '' : '<span class="maybetag">Booked</span>'}<small>${esc(t.destination || '')}</small></th>`).join('')}</tr></thead>
    <tbody>
    ${row('When', trips.map(t => esc(tripDates(t)) + (countdown(t) ? `<br><span class="countdown">${esc(countdown(t))}</span>` : '')))}
    ${row('Places', S.map(st => `${st.places.length} place${st.places.length === 1 ? '' : 's'}${st.unsched && st.keys.length ? `<br><small>${st.unsched} not on a day yet</small>` : ''}`))}
    ${row('Time needed', S.map(st => st.needs.mins ? `About ${esc(fmtM(Math.max(30, Math.round(st.needs.mins / 30) * 30)))} of things to do<br><small>Roughly ${st.needs.days} day${st.needs.days === 1 ? '' : 's'}${st.keys.length ? ` · trip has ${st.keys.length}` : ''}</small>` : '–'))}
    ${row('Where', S.map(st => esc(st.regions.join(', ') || '–')))}
    ${row('What kind', S.map(kindsOf))}
    ${row('Pace', S.map(st => !st.keys.length ? later : st.perDay ? `About ${esc(fmtM(Math.max(15, Math.round(st.perDay / 15) * 15)))} of plans a day${st.busiest ? `<br><small>Busiest: Day ${st.busiest.day}, ${esc(fmtM(Math.round(st.busiest.mins / 15) * 15))}</small>` : ''}` : '–'))}
    ${row('Getting around', S.map(st => !st.keys.length ? later : st.travel ? `~${esc(fmtM(st.travel < 60 ? st.travel : Math.round(st.travel / 15) * 15))} in all${st.longest ? `<br><small>Longest: ${esc(fmtM(st.longest.tr.mins))} ${st.longest.tr.mode === 'walk' ? 'walk' : 'drive'} on Day ${st.longest.day}</small>` : ''}` : '–'))}
    ${row('To book', S.map(st => st.needBook || st.booked ? [st.needBook ? `${st.needBook} to book ahead` : '', st.booked ? `${st.booked} booked` : ''].filter(Boolean).join('<br>') : 'Nothing to book'))}
    ${row('Spend', S.map(st => st.priced ? `${st.hi ? `≈ ${usd(st.lo)}–${usd(st.hi)}` : 'Free'} per person<br><small>for ${st.priced} place${st.priced === 1 ? '' : 's'} with a price</small>` : '–'))}
    ${trips.some(t => t.budget) ? row('💰 Cost', trips.map(t => { const C = costOf(t, t.start ? fromIso(t.start).getMonth() : null), P = goPlan(t);
      return C ? `About ${esc(money(round10(C.total), C.cur))}${C.people > 1 ? `<br><small>${esc(money(round10(C.share), C.cur))} each</small>` : ''}${P && P.by ? `<br><small>${P.by.ok ? 'You’ll have it in time' : 'Short at your rate'}</small>` : P && P.first ? `<br><small>You can go from ${esc(goMonth(P.first))}</small>` : ''}` : '–<br><small>No estimate yet: see Costs</small>'; })) : ''}
    ${row('Hotels', S.map(st => !st.keys.length ? later : `${st.nights} of ${st.keys.length} night${st.keys.length === 1 ? '' : 's'} set`))}
    ${row('Timing problems', S.map(st => !st.keys.length ? later : st.warns ? `⚠️ ${st.warns}` : 'None'))}
    ${ai ? row('✨ Good for', trips.map(t => esc((ai.trips[t.id] || {}).goodFor || '–')), 'ai') + row('✨ Watch out', trips.map(t => esc((ai.trips[t.id] || {}).watchOut || '–')), 'ai') + row('✨ Timing', trips.map(t => esc((ai.trips[t.id] || {}).timing || '–')), 'ai') : ''}
    </tbody></table></div>
    <p class="muted small">Rough figures from your saved places: travel is estimated from the map, and spend counts entries and tours only, not flights, hotels or meals.</p>
    ${ai ? `<div class="box cmpai"><h3>✨ Claude’s take</h3><p>${esc(ai.verdict)}</p></div>` : state.sample ? `<p><button class="btn sea" type="button" id="cmpAI">✨ Compare with Claude</button></p>` : ''}`;
  view.innerHTML = `<div class="backbar"><a class="btn small" href="#/plan">← Trips</a></div>
    <div class="sechead"><h1>Compare places</h1></div>
    ${state.trips.length < 2 ? `<div class="empty"><h2>Plan two places to compare them</h2><p>Add a couple of places you’re thinking about under Planning in Trips, collect ideas for each, then see them side by side. <a href="#/plan">Go to Planning</a></p></div>` : `
    <p class="muted" style="margin-top:-6px">Pick two or three. Your plans come first; booked trips are here too.</p>
    <div class="chips cmpchips">${order.map(chip).join('')}</div>
    ${trips.length === 1 ? '<p class="hint">Pick one more to compare.</p>' : ''}${table}`}`;
  const b = $('#cmpAI'); if(b) b.onclick = () => compareWithClaude(trips, S, b);
}
async function compareWithClaude(trips, S, btn){
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span> Comparing…';
  const line = (t, st) => `Trip "${t.id}": ${t.name || ''}${t.destination ? ' (' + t.destination + ')' : ''}, ${tripDates(t)}${isMaybe(t) ? ', still being decided' : ', already a booked trip'}. ${st.keys.length ? `${st.keys.length} days, ${st.nights} nights with a hotel set` : `No days or dates yet: just a list of things to do, about ${Math.round(st.needs.mins / 6) / 10} hours in all (roughly ${st.needs.days} days)`}. Regions: ${st.regions.join(', ') || '?'}.
Places: ${st.places.map(p => `${p.title} (${kindOf(p)}${p.cost ? ', ' + p.cost : ''}${p.duration ? ', ' + p.duration : ''}${p.bestTime ? ', best ' + p.bestTime : ''}${p.bookAhead ? ', book ahead' : ''})`).join('; ') || 'none yet'}.
${st.keys.length ? `About ${Math.round(st.perDay / 6) / 10} hours of plans a day, about ${Math.round(st.travel / 6) / 10} hours of travel between stops in all.` : ''}`;
  const prompt = `Compare these trip options for a traveller deciding between them, in a travel app.
${trips.map((t, i) => line(t, S[i])).join('\n\n')}
For each trip say who or what it suits best, the main thing to watch out for (pace, long drives, bookings, crowds, cost), and how its timing looks (weather and crowds for its dates, or the best months if it has no dates). Then give a short, even-handed verdict on how to choose between them. Plain, friendly sentences; no markdown.
Return ONLY JSON: {"trips": {"<trip id>": {"goodFor": "under 20 words", "watchOut": "under 20 words", "timing": "under 20 words"}}, "verdict": "two or three sentences"}`;
  let out; try{ out = await state.sample.json(prompt, {}); }catch(e){ btn.disabled = false; btn.textContent = '✨ Compare with Claude'; toast(claudeErr(e)); return; }
  const clean = x => String(x || '').trim().slice(0, 200), res = { trips: {}, verdict: clean(out && out.verdict).slice(0, 600) };
  for(const t of trips){ const x = ((out && out.trips) || {})[t.id] || {}; res.trips[t.id] = { goodFor: clean(x.goodFor), watchOut: clean(x.watchOut), timing: clean(x.timing) }; }
  if(!res.verdict && !trips.some(t => res.trips[t.id].goodFor)){ btn.disabled = false; btn.textContent = '✨ Compare with Claude'; toast('Claude’s comparison couldn’t be used. Try again.'); return; }
  (state.cmpAI = state.cmpAI || {})[trips.map(t => t.id).sort().join(',')] = res; render();
}
function renderTripEdit(id){
  const t = tripById(id); if(!t) return notFoundTrip();
  if(!canWrite()){ location.hash = '#/t/' + id; return; }
  const goP = !t.start && /official=1/.test(location.hash) ? (/[?&]go=(\d{4}-\d{2}-\d{2})/.exec(location.hash) || [])[1] || '' : '';
  const goEnd = goP ? (d => { d.setDate(d.getDate() + tripLen(t).days - 1); return iso(d); })(fromIso(goP)) : '';
  view.innerHTML = `<div class="backbar"><a class="btn small" href="#/t/${esc(id)}">← Back to the trip</a></div>
  <form class="box newtrip editor" id="te" novalidate><h1>${isMaybe(t) ? 'Edit plan' : 'Edit trip'}</h1>
    <div class="formgrid"><label class="f"><span>Trip name</span><input class="inp" id="tName" value="${esc(t.name || '')}" maxlength="80"></label>
      <label class="f"><span>Where to</span><input class="inp" id="tDest" value="${esc(t.destination || '')}" maxlength="120"></label></div>
    <div class="formgrid"><label class="f"><span>First day</span><input class="inp" id="tStart" type="date" value="${esc(t.start || goP)}"></label><label class="f"><span>Last day</span><input class="inp" id="tEnd" type="date" value="${esc(t.end || goEnd)}"></label>
      <label class="f"><span>No dates? Number of days (empty for none yet)</span><input class="inp" id="tDays" type="number" min="1" max="30" placeholder="No days yet" value="${t.nDays === 0 || t.nDays === '0' ? '' : esc(t.nDays || 3)}"></label></div>
    <label class="row small" style="gap:8px"><input type="checkbox" id="tMaybe" ${isMaybe(t) && !/official=1/.test(location.hash) ? 'checked' : ''}> Still planning: not booked yet (no countdown or calendar)</label>
    ${/official=1/.test(location.hash) ? `<p class="note" style="margin:0">${goP ? 'These are the first dates you’ll have the money for. Change them to your booking’s dates, then Save to move it to Booked.' : 'Add your booking’s dates, then Save to move it to Booked. You can also save without dates.'}</p>` : ''}
    <label class="f"><span>Trip notes (shown at the top of the plan)</span><textarea class="inp" id="tNotes" placeholder="Flights, where you’re staying, confirmation numbers…">${esc(t.notes || '')}</textarea></label>
    <p class="muted small">If you change the dates, each day’s plans move with it: what was on Day 1 stays on Day 1.</p>
    <div class="row"><button class="btn primary" type="submit">Save</button><button class="btn" type="button" id="tDup">Make a copy</button><button class="btn danger" type="button" id="tDel" style="margin-left:auto">Delete trip</button></div>
    <p class="muted small">Make a copy to reuse this trip: same days, places, times, hotels and notes, with the packing list unticked and booking details left out.</p></form>`;
  $('#te').onsubmit = async e => { e.preventDefault();
    let start = $('#tStart').value, end = $('#tEnd').value; if(start && !end) end = start; if(end && !start) start = end; if(start && end && end < start) [start, end] = [end, start];
    if(start && daysBetween(start, end) > 44){ toast('Trips can be up to 45 days long'); return; }
    const next = { ...t, start, end, nDays: $('#tDays').value ? Math.max(1, Math.min(30, +$('#tDays').value)) : 0 };
    const oldK = dayKeys(t), newK = dayKeys(next), items = {};
    if(oldK.length && !newK.length && Object.values(t.items || {}).some(it => it && oldK.includes(it.day))
      && !(await confirmPanel('Go back to a list?', '<p style="margin:0">With no dates or days, everything planned on a day goes back into one list of things to do, and the hotels come off the nights. The places, notes and bookings stay.</p>', 'Go back to a list'))) return;
    for(const [iid, it] of Object.entries(t.items || {})){ if(!it) continue; const i = oldK.indexOf(it.day); const nd = i >= 0 && i < newK.length ? newK[i] : ''; if(nd !== it.day) items[iid] = { day: nd }; }
    const moved = {}; oldK.forEach((k, i) => { const pid = (t.stays || {})[k]; if(pid && i < newK.length) moved[newK[i]] = pid; });
    const stays = {}; for(const k of Object.keys(t.stays || {})) if(!(k in moved)) stays[k] = { __delete__: true }; Object.assign(stays, moved);
    try{ await bdoc('trips/' + id).update({ name: $('#tName').value.trim() || t.name, destination: $('#tDest').value.trim(), start, end, nDays: next.nDays, notes: $('#tNotes').value.trim().slice(0, 2000), maybe: $('#tMaybe').checked, ...(isMaybe(t) && !$('#tMaybe').checked ? { bookedAt: Date.now(), keepPlanning: false } : !isMaybe(t) && $('#tMaybe').checked ? { keepPlanning: true } : {}), ...(Object.keys(items).length ? { items } : {}), ...(Object.keys(stays).length ? { stays } : {}) });
      location.hash = '#/t/' + id; toast(isMaybe(t) && !$('#tMaybe').checked ? 'Moved to Booked. Enjoy the countdown!' : 'Saved'); }catch(err){ toast('Couldn’t save: ' + (err.message || 'try again')); } };
  $('#tDup').onclick = async e => { e.target.disabled = true; const nid = newId('t'), packing = {};
    for(const [k, x] of Object.entries(t.packing || {})) if(x && x.text) packing[k] = { ...x, checked: false };
    const items = {}; for(const [k, x] of Object.entries(t.items || {})) if(x){ const { done, booked, conf, link, ...rest } = x; items[k] = rest; }   /* bookings belong to the old trip */
    try{ await bdoc('trips/' + nid).set({ name: ((t.name || 'Trip') + ' (copy)').slice(0, 80), destination: t.destination || '', start: t.start || '', end: t.end || '', nDays: t.nDays ?? 3, maybe: !!t.maybe, notes: t.notes || '', items, stays: { ...(t.stays || {}) }, packing, addedBy: state.me, createdAt: Date.now() });
      location.hash = '#/t/' + nid + '/edit'; toast('Copied. Change the name and dates here.'); }catch(err){ e.target.disabled = false; toast('Couldn’t copy it: ' + (err.message || 'try again')); } };
  $('#tDel').onclick = () => deleteTrip(t);
}
/* Delete a trip: asked in the app, then a few seconds to undo. Its travel documents go only once Undo has passed. */
async function deleteTrip(t){
  const maybe = isMaybe(t), what = maybe ? 'plan' : 'trip';
  const ok = await confirmPanel(`Delete this ${what}?`, `<p style="margin:0"><b>${esc(t.name || 'This ' + what)}</b> and its days, notes and packing list are deleted for everyone in this book.</p><p class="muted small" style="margin:0">Your saved places stay on your idea board.${nDocs(t) ? ' Its travel documents are deleted too.' : ''}</p>`, `Delete ${what}`);
  if(!ok) return;
  const id = t.id, keep = { ...t }; delete keep.id;
  try{ await bdoc('trips/' + id).delete(); }catch{ toast('Couldn’t delete it'); return; }
  let undone = false;
  const docsLater = FILES && nDocs(t) ? setTimeout(() => { if(!undone) FILES.delTrip(id).catch(() => {}); }, 7000) : null;
  location.hash = maybe ? '#/plan' : '#/trips';
  toast(maybe ? 'Plan deleted' : 'Trip deleted', { label: 'Undo', fn: async () => { undone = true; clearTimeout(docsLater);
    try{ await bdoc('trips/' + id).set(keep); location.hash = '#/t/' + id; toast('Back again'); }catch{ toast('Couldn’t bring it back'); } } });
}

/* ---------- one trip as a read-only link ----------
   The link shows this trip's days, places, hotels, notes and map to anyone who has it, without an account.
   Never the packing list or who added what. Turning it off stops it at once; a new link is a new address. */
async function shareTrip(t){
  const api = window.NextStopWeb.tripLink;
  const m = document.createElement('div'); m.className = 'modal';
  m.innerHTML = `<div class="panel" role="dialog" aria-modal="true" aria-label="Share this trip"><h3>🔗 Share “${esc(t.name || 'this trip')}”</h3><div id="shBody"><p class="muted">Checking…</p></div><section class="shpub" id="shPub"></section><div class="row"><button class="btn" type="button" data-n>Close</button></div></div>`;
  document.body.append(m);
  const close = () => { m.remove(); document.removeEventListener('keydown', k); };
  const k = e => { if(e.key === 'Escape') close(); };
  document.addEventListener('keydown', k);
  m.onclick = e => { if(e.target === m || e.target.closest('[data-n]')) close(); };
  const body = m.querySelector('#shBody');
  const jl = t.journalShared && journalList(t).length;
  const what = `<ul class="sharelist"><li>They see the days, places, hotels${t.notes ? ', <b>your trip notes</b>' : ''}${jl ? (tripOver(t) ? ', <b>the trip recap, the journal and its photos</b>' : ', <b>the journal and its photos</b>') : ''} and the map, without needing an account.</li><li>They don’t see your packing list, who added what, or anything else in your book, and they can’t change anything.</li><li>They can copy the trip into their own Next Stop.</li>${journalList(t).length && !t.journalShared ? `<li>Your journal stays private. To show it too, turn it on at the bottom of the <a href="#/t/${esc(t.id)}/journal" data-n>Journal</a> tab.</li>` : ''}</ul>`;
  const draw = c => {
    if(!c){ body.innerHTML = `<p>Make a link anyone can open to see this trip.</p>${what}${t.notes ? '<p class="muted small">Check the trip notes first: anything in them, like confirmation numbers, will show.</p>' : ''}<button class="btn primary" type="button" id="shMake">Make a link</button>`;
      $('#shMake', body).onclick = async e => { e.target.disabled = true; try{ draw(await api.make(t.id)); }catch(err){ e.target.disabled = false; toast('Couldn’t make the link: ' + (err.message || 'try again')); } };
      return; }
    const url = api.url(c);
    body.innerHTML = `<p><b>This trip has a link.</b> Anyone you send it to can see it.</p>
      <div class="sharelink"><input class="inp" id="shUrl" readonly value="${esc(url)}" aria-label="The trip's link"><button class="btn small primary" type="button" id="shCopy">Copy</button></div>
      <div class="row">${navigator.share ? '<button class="btn small" type="button" id="shSend">Send…</button>' : ''}<a class="btn small" href="${esc(url)}" target="_blank" rel="noopener">See what they see</a><button class="btn small ghost danger" type="button" id="shOff">Turn off the link</button></div>${what}`;
    $('#shUrl', body).onfocus = e => e.target.select();
    $('#shCopy', body).onclick = async () => { try{ await navigator.clipboard.writeText(url); toast('Link copied'); }catch{ $('#shUrl', body).select(); toast('Press copy to copy the link'); } };
    const send = $('#shSend', body); if(send) send.onclick = () => navigator.share({ title: t.name || 'A trip', text: (t.name || 'A trip') + ' on Next Stop', url }).catch(() => {});
    $('#shOff', body).onclick = async e => { if(!confirm('Turn off this link? Anyone who has it won’t be able to open the trip any more. You can make a new link later.')) return;
      e.target.disabled = true; try{ await api.off(t.id); toast('Link turned off'); draw(''); }catch(err){ e.target.disabled = false; toast('Couldn’t turn it off: ' + (err.message || 'try again')); } };
  };
  try{ draw(await api.get(t.id)); }catch(err){ body.innerHTML = `<p class="status">Couldn’t check the link (${esc(err.message || 'no connection')}).</p>`; }
  publishBox(t, m.querySelector('#shPub'));
}
/* ---------- publish a trip as a public trip idea ----------
   A second, separate link, listed on the Trip ideas page for anyone to find and start their own trip from.
   It shows less than the private link: days as Day 1, Day 2…, never the dates, trip notes, journal or bookings,
   under a title of your choosing. Taking it down removes it from the page and stops its link. */
const tripIdeasUrl = () => new URL('explore.html', location.href.split('#')[0].split('?')[0]).href;
async function publishBox(t, box){
  const api = window.NextStopWeb.tripLink; if(!box || !api.publish) return;
  const nPlaces = new Set(Object.values(t.items || {}).map(it => it && it.placeId).filter(Boolean)).size, nd = dayKeys(t).length;
  const dest = t.destination || t.name || '';
  const guess = dest ? (nd ? `${nd} day${nd === 1 ? '' : 's'} in ${dest}` : dest) : '';
  const rules = `<ul class="sharelist"><li>Anyone can find it on <a href="${esc(tripIdeasUrl())}" target="_blank" rel="noopener">Trip ideas</a> and copy it to start their own trip.</li><li>It shows the days (as Day 1, Day 2…), places, hotels and map, under the title you choose.</li><li>It never shows your dates, trip notes, journal, bookings or who’s in your book.</li></ul>`;
  const draw = info => {
    if(!info || !info.code){
      if(nPlaces < 3){ box.innerHTML = `<h4>🌍 Publish as a trip idea</h4><p class="muted small">Plan at least 3 places on this trip, then you can publish it on Trip ideas for others to use.</p>`; return; }
      box.innerHTML = `<h4>🌍 Publish as a trip idea</h4><p class="small">Help someone else plan: put this trip on Next Stop’s Trip ideas page.</p>${rules}
        <label class="f"><span>Public title</span><input class="inp" id="pubTitle" maxlength="80" value="${esc(guess)}" placeholder="e.g. Five slow days on the Amalfi Coast"></label>
        <p class="muted small">Leave out names and anything personal.</p>
        <button class="btn" type="button" id="pubGo">🌍 Publish</button>`;
      $('#pubGo', box).onclick = async e => { const title = $('#pubTitle', box).value.trim();
        if(title.length < 3){ toast('Give it a title'); $('#pubTitle', box).focus(); return; }
        e.target.disabled = true;
        try{ const code = await api.publish(t.id, title); toast('Published on Trip ideas'); draw({ code, title }); }
        catch(err){ e.target.disabled = false; toast(err.message === 'too_small' ? 'Plan at least 3 places first' : err.message === 'too_many' ? 'You’ve published the most trips allowed' : 'Couldn’t publish it: ' + (err.message || 'try again')); } };
      return; }
    const url = api.pubUrl(info.code);
    box.innerHTML = `<h4>🌍 Published as a trip idea</h4>${info.hidden ? '<p class="warn small">Next Stop took this one off the Trip ideas page.</p>' : `<p class="small">It’s on <a href="${esc(tripIdeasUrl())}" target="_blank" rel="noopener">Trip ideas</a> as <b>“${esc(info.title || '')}”</b>, without your dates, notes or journal.</p>`}
      <div class="sharelink"><input class="inp" id="pubUrl" readonly value="${esc(url)}" aria-label="The trip idea's link"><button class="btn small" type="button" id="pubCopy">Copy</button></div>
      <label class="f"><span>Public title</span><span class="row"><input class="inp" id="pubTitle" maxlength="80" value="${esc(info.title || '')}" style="flex:1;min-width:0"><button class="btn small" type="button" id="pubRename">Save</button></span></label>
      <div class="row"><a class="btn small" href="${esc(url)}" target="_blank" rel="noopener">See it</a><button class="btn small ghost danger" type="button" id="pubOff">Take it down</button></div>`;
    $('#pubUrl', box).onfocus = e => e.target.select();
    $('#pubCopy', box).onclick = async () => { try{ await navigator.clipboard.writeText(url); toast('Link copied'); }catch{ $('#pubUrl', box).select(); } };
    $('#pubRename', box).onclick = async e => { const title = $('#pubTitle', box).value.trim(); if(title.length < 3){ toast('Give it a title'); return; }
      e.target.disabled = true; try{ await api.publish(t.id, title); toast('Title saved'); draw({ ...info, title }); }catch(err){ e.target.disabled = false; toast('Couldn’t save: ' + (err.message || 'try again')); } };
    $('#pubOff', box).onclick = async e => { if(!confirm('Take this trip off Trip ideas? Its public link will stop working. You can publish it again later.')) return;
      e.target.disabled = true; try{ await api.unpublish(t.id); toast('Taken down'); draw(null); }catch(err){ e.target.disabled = false; toast('Couldn’t take it down: ' + (err.message || 'try again')); } };
  };
  try{ draw(await api.pubGet(t.id)); }catch{ box.innerHTML = ''; }
}

/* ---------- the trip journal ----------
   Photos and a few lines for each day, written during the trip or after it. Entries live in the trip
   (t.journal[jid] = { day, text, photos: [photo ids], placeId, at, by }) so they work offline like the rest of the plan;
   only adding photos needs a connection. The journal shows on the trip's link only when someone turns that on. */
const JOURNAL_MAX_PHOTOS = 8;
const journalList = t => Object.entries(t.journal || {}).filter(([, e]) => e && (e.text || (e.photos || []).length)).map(([jid, e]) => ({ jid, ...e }));
/* the day a new entry is for: the day asked for, today while the trip is on, else the last day with something planned or written */
function journalDay(t, want){
  const keys = dayKeys(t); if(!keys.length) return '';
  if(keys.includes(want)) return want;
  const today = todayIso(); if(keys.includes(today)) return today;
  if(fromIso(keys[0]) && today > keys[keys.length - 1]){ const used = keys.filter(k => itemsOf(t, k).length || journalList(t).some(e => e.day === k)); return used[used.length - 1] || keys[keys.length - 1]; }
  return keys[0];
}
const journalPhotos = (ids, alt) => { const l = (ids || []).slice(0, JOURNAL_MAX_PHOTOS); if(!l.length) return '';
  return `<div class="jphotos n${Math.min(l.length, 4)}">${l.map((id, n) => `<button class="jph" type="button" data-jphoto="${esc(id)}" aria-label="See photo ${n + 1} larger"><img src="/_blob/${esc(id)}" alt="${esc(alt || '')}" loading="lazy"></button>`).join('')}</div>`; };
/* ---------- trip recap ----------
   Once a trip is over, the top of its Journal tab sums it up: the days, places, distance and photos, the route on a
   map, and each day in one line with its first photo and a few words from the journal. Made from what's already
   there, so it's ready the morning after, with nothing to fill in. */
const tripOver = t => { const k = dayKeys(t), last = k[k.length - 1]; return !isMaybe(t) && !!last && !!fromIso(last) && todayIso() > last; };
const daysSinceEnd = t => { const k = dayKeys(t); return Math.round((fromIso(todayIso()) - fromIso(k[k.length - 1])) / 864e5); };
function recapData(t){
  const keys = dayKeys(t), hotels = new Set(keys.map(k => (t.stays || {})[k]).filter(Boolean)), jl = journalList(t);
  const days = keys.map((k, i) => {
    const places = [...new Map(itemsOf(t, k).map(it => it.placeId && byId(it.placeId)).filter(p => p && !hotels.has(p.id)).map(p => [p.id, p])).values()];
    const d = dayPlan(t, k), km = d.rows.reduce((a, r) => a + (r.tr ? r.tr.km : 0), 0) + (d.trEnd ? d.trEnd.km : 0);
    const ents = jl.filter(e => (keys.includes(e.day) ? e.day : keys[0]) === k).sort((a, b) => (a.at || 0) - (b.at || 0));
    const withPhoto = ents.find(e => (e.photos || []).length), withText = ents.find(e => e.text);
    return { k, i, places, km, photo: withPhoto ? withPhoto.photos[0] : '', words: withText ? withText.text : '', nEnt: ents.length };
  });
  const places = [...new Map(days.flatMap(d => d.places).map(p => [p.id, p])).values()];
  return { days, places, km: days.reduce((a, d) => a + d.km, 0),
    towns: new Set(places.map(p => p.city || p.area).filter(Boolean)), countries: new Set(places.map(p => p.country).filter(Boolean)),
    photos: jl.reduce((a, e) => a + (e.photos || []).length, 0), spent: costList(t).filter(c => !c.settle).reduce((a, c) => a + c.amount, 0) };
}
const recapReady = t => tripOver(t) && dayKeys(t).some(k => itemsOf(t, k).some(it => it.placeId) || journalList(t).some(e => e.day === k));
function recapHTML(t){
  const r = recapData(t), w = canWrite(), pl = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  const stat = (big, small) => `<div><b>${esc(big)}</b><span>${esc(small)}</span></div>`;
  const stats = [r.places.length ? stat(String(r.places.length), r.places.length === 1 ? 'place' : 'places') : '',
    r.km >= 1 ? stat('~' + (r.km < 10 ? r.km.toFixed(1) : Math.round(r.km).toLocaleString()) + ' km', 'getting around') : '',
    r.countries.size > 1 ? stat(String(r.countries.size), 'countries') : r.towns.size > 1 ? stat(String(r.towns.size), 'towns & cities') : '',
    r.photos ? stat(String(r.photos), r.photos === 1 ? 'photo' : 'photos') : '',
    r.spent ? stat(money(r.spent, tripCur(t)), 'spent') : ''].filter(Boolean);
  const cut = (x, n) => { x = String(x).replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n).replace(/\s+\S*$/, '') + '…' : x; };
  const rows = r.days.filter(d => d.places.length || d.nEnt).map(d => {
    const pic = d.photo ? `<img src="/_blob/${esc(d.photo)}" alt="" loading="lazy">` : d.places[0] ? miniHTML(d.places[0]) : '<i aria-hidden="true">📔</i>';
    const names = d.places.slice(0, 4).map(p => p.title).join(' · ') + (d.places.length > 4 ? ` · ${d.places.length - 4} more` : '');
    const inner = `<span class="rcpic">${pic}</span><span class="rctext"><b>Day ${d.i + 1}</b>${fromIso(d.k) ? ` <small class="muted">${esc(fmt(d.k))}</small>` : ''}
      ${names ? `<span class="rcplaces">${esc(names)}</span>` : ''}${d.words ? `<span class="rcwords">“${esc(cut(d.words, 130))}”</span>` : ''}</span>`;
    return `<li>${d.nEnt ? `<a href="#/t/${esc(t.id)}/journal?day=${esc(d.k)}">${inner}</a>` : `<div>${inner}</div>`}</li>`; }).join('');
  const onMap = r.places.filter(hasXY).length >= 2;
  return `<section class="recap" id="recap" aria-label="Trip recap">
    <div class="rctop"><h2><span class="rctag">🎞️ Trip recap</span></h2></div>
    <div class="rcstats">${stats.join('')}</div>
    ${onMap ? '<div class="mapbox rcmap" id="rcMap"></div>' : ''}
    ${rows ? `<ol class="rcdays">${rows}</ol>` : ''}
    ${w ? `<div class="rcshare"><button class="btn small" type="button" id="rcShare">🔗 Share the recap</button><span class="muted small">${t.journalShared ? 'It’s on the trip’s link, with the journal.' : 'Shows it, and the journal, on the trip’s link.'}</span></div>` : ''}
  </section>`;
}
function wireRecap(t){
  if($('#rcMap')){ const keys = dayKeys(t), hotels = new Set(keys.map(k => (t.stays || {})[k]).filter(Boolean));
    drawMap('#rcMap', 'recap|' + t.id, (L, layer) => { const pts = [];
      keys.forEach((k, i) => { const hue = DAY_HUES[i % DAY_HUES.length], color = `hsl(${hue} 70% 42%)`;
        const xy = itemsOf(t, k).map(it => it.placeId && byId(it.placeId)).filter(p => p && hasXY(p) && !hotels.has(p.id));
        if(xy.length > 1) L.polyline(xy.map(p => [p.lat, p.lng]), { color, weight: 3, opacity: .8 }).addTo(layer);
        xy.forEach(p => { L.circleMarker([p.lat, p.lng], { radius: 6, color: '#fff', weight: 2, fillColor: color, fillOpacity: 1 }).bindPopup(`<small>Day ${i + 1}</small><br>` + pinPopup(p)).addTo(layer); pts.push([p.lat, p.lng]); }); });
      return pts; }); }
  const sb = $('#rcShare'); if(sb) sb.onclick = async () => {
    if(!t.journalShared){ try{ await bdoc('trips/' + t.id).update({ journalShared: true }); toast('The recap and journal now show on the trip’s link. Turn that off at the bottom of Journal.'); }catch{ toast('Couldn’t save'); return; } }
    shareTrip(tripById(t.id) || t); };
}
/* the one-line pointer to it on the trip's other tabs, for a month after the trip */
const recapStrip = t => recapReady(t) && daysSinceEnd(t) <= 30
  ? `<a class="livestrip recapstrip" href="#/t/${esc(t.id)}/journal"><span aria-hidden="true">🎞️</span><span>Your <b>trip recap</b> is ready</span><span class="lv-more" aria-hidden="true">›</span></a>` : '';
function renderJournal(id){
  const t = tripById(id); if(!t) return notFoundTrip();
  if(isMaybe(t)){ location.hash = '#/t/' + id; return; }
  const w = canWrite(), keys = dayKeys(t), list = journalList(t), many = Object.keys(t.people || {}).length > 1 || new Set(list.map(e => e.by)).size > 1;
  loadNames(list.map(e => e.by));
  const groups = (keys.length ? keys : ['']).map(k => [k, list.filter(e => keys.length ? (keys.includes(e.day) ? e.day : keys[0]) === k : true).sort((a, b) => (a.at || 0) - (b.at || 0))]).filter(([, l]) => l.length);
  const who = e => e.by === state.me ? 'You' : state.names[e.by] || personName(t, e.by);
  const entry = e => { const p = e.placeId ? byId(e.placeId) : null;
    return `<article class="jentry">${journalPhotos(e.photos, p ? p.title : '')}
      ${e.text ? `<div class="jtext">${esc(e.text).split(/\n{2,}/).map(x => `<p>${x.replace(/\n/g, '<br>')}</p>`).join('')}</div>` : ''}
      <div class="jmeta">${p ? `<a class="jplace" href="#/p/${esc(p.id)}">📍 ${esc(p.title)}</a>` : ''}<span>${esc([many ? who(e) : '', e.at ? new Date(e.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : ''].filter(Boolean).join(' · '))}</span>
        ${w ? `<button class="x" type="button" data-jedit="${esc(e.jid)}" aria-label="Edit this entry" title="Edit">✎</button>` : ''}</div></article>`; };
  const nPhotos = list.reduce((a, e) => a + (e.photos || []).length, 0);
  const recap = recapReady(t);
  view.innerHTML = tripHead(t, 'journal') + `${recap ? recapHTML(t) : ''}<div class="jwrap">
    ${recap && list.length ? '<h2 class="jhead">The journal</h2>' : ''}
    ${!list.length ? `<div class="empty jempty"><h2>📔 Your trip journal</h2><p>${recap ? 'Add photos and a few lines from the trip: the view from the castle, the best thing you ate, what made you laugh. They go into the recap above, day by day.' : 'Add photos and a few lines as you go: the view from the castle, the best thing you ate, what made you laugh. Day by day it becomes the story of the trip.'}</p>${w ? `<button class="btn primary" type="button" data-jnew="">＋ Write the first entry</button>` : '<p class="muted small">Nothing written yet.</p>'}</div>` : `
    <section class="box jtop"><div><b>📔 ${list.length} entr${list.length === 1 ? 'y' : 'ies'}</b>${nPhotos ? ` <span class="muted">· ${nPhotos} photo${nPhotos === 1 ? '' : 's'}</span>` : ''}</div>${w ? `<button class="btn primary" type="button" data-jnew="">＋ Add to the journal</button>` : ''}</section>
    ${groups.map(([k, l]) => `<section class="jday" id="j-${esc(k || 'all')}"><div class="sechead"><h2>${k ? esc(dayLabel(t, k)) : 'The trip'}</h2>${w && k ? `<button class="btn small" type="button" data-jnew="${esc(k)}">＋ Add</button>` : ''}</div>
      ${(() => { const places = itemsOf(t, k).map(it => it.placeId && byId(it.placeId)).filter(Boolean); return k && places.length ? `<p class="muted small jplan">${places.length} stop${places.length === 1 ? '' : 's'}: ${esc(places.slice(0, 6).map(p => p.title).join(', '))}${places.length > 6 ? '…' : ''}</p>` : ''; })()}
      ${l.map(entry).join('')}</section>`).join('')}`}
    ${w ? `<section class="box jshare"><label class="row" style="gap:10px;align-items:flex-start"><input type="checkbox" id="jShare" ${t.journalShared ? 'checked' : ''} style="margin-top:4px"><span><b>Show the journal on the trip’s link</b><br><span class="muted small">Anyone you’ve sent the trip’s 🔗 Share link to can read it and see its photos. Names aren’t shown. Off, it stays in your book.</span></span></label></section>` : ''}
  </div>`;
  if(recap) wireRecap(t);
  const js = $('#jShare'); if(js) js.onchange = () => bdoc('trips/' + id).update({ journalShared: js.checked }).then(() => toast(js.checked ? 'The journal shows on the trip’s link' : 'The journal is off the trip’s link')).catch(() => toast('Couldn’t save'));
  const want = (location.hash.split('?')[1] || '').match(/day=([\w-]+)/);   /* arriving from "See it": go to that day, once */
  if(want && renderJournal.went !== location.hash){ renderJournal.went = location.hash; const el = document.getElementById('j-' + want[1]); if(el) setTimeout(() => el.scrollIntoView({ block: 'start' }), 30); }
}
/* ---------- travel documents ----------
   Passports, insurance, tickets and booking PDFs kept with a trip. The trip lists them
   (t.files[fid] = { name, type: 'pdf'|'image', size, day, at, by }) and the file itself is stored apart, readable only
   by people in the book: never on the trip's link, never copied with a trip. A file opened, or fetched in the three days
   before a trip, is kept on this phone so it opens with no signal. Adding or deleting one needs a connection. */
const FILES = window.NextStopWeb && window.NextStopWeb.files;
const docList = t => Object.entries(t.files || {}).filter(([, f]) => f && f.name).map(([fid, f]) => ({ fid, ...f })).sort((a, b) => (a.at || 0) - (b.at || 0));
const nDocs = t => docList(t).length;
const docIcon = f => f.type === 'pdf' ? '📄' : '🖼️';
const docSize = n => !n ? '' : n < 1e6 ? Math.max(1, Math.round(n / 1024)) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
const docsFetched = new Set();
function prefetchDocs(t){
  if(!FILES || !nDocs(t) || isMaybe(t) || !t.start) return;
  const k = dayKeys(t), end = k[k.length - 1] || t.start, today = todayIso();
  if(today > end || (fromIso(t.start) - fromIso(today)) / 864e5 > 3) return;
  for(const f of docList(t)) if(!docsFetched.has(f.fid)){ docsFetched.add(f.fid); FILES.get(f.fid); }
}
function docsToday(t, day){
  const l = docList(t).filter(f => f.day === day); if(!l.length) return '';
  return `<div class="docsday"><span class="muted small">📎 ${day === todayIso() ? 'For today' : 'For this day'}</span>${l.map(f => `<button class="chip" type="button" data-doc="${esc(f.fid)}">${docIcon(f)} ${esc(f.name)}</button>`).join('')}</div>`;
}
async function openDoc(t, fid){
  const f = (t.files || {})[fid]; if(!f || !FILES) return;
  const m = document.createElement('div'); m.className = 'modal jview';
  m.innerHTML = `<div class="jvbox docview" role="dialog" aria-modal="true" aria-label="${esc(f.name)}"><p class="muted">Opening…</p><div class="row jvnav"><button class="btn small" type="button" data-n>Close</button></div></div>`;
  document.body.append(m);
  let blobUrl = '';
  const close = () => { m.remove(); document.removeEventListener('keydown', k); if(blobUrl) setTimeout(() => URL.revokeObjectURL(blobUrl), 60000); };
  const k = e => { if(e.key === 'Escape') close(); };
  document.addEventListener('keydown', k);
  m.onclick = e => { if(e.target === m || e.target.closest('[data-n]')) close(); };
  const data = await FILES.get(fid);
  if(!m.isConnected) return;
  const box = m.querySelector('.docview');
  if(!data){ box.innerHTML = `<p class="docmsg">Couldn’t open “${esc(f.name)}”. It needs a connection the first time it’s opened on this phone.</p><div class="row jvnav"><button class="btn small" type="button" data-n>Close</button></div>`; return; }
  const ext = f.type === 'pdf' ? '.pdf' : '.jpg', file = /\.[a-z0-9]{2,4}$/i.test(f.name) ? f.name : f.name + ext;
  try{ blobUrl = URL.createObjectURL(await (await fetch(data)).blob()); }catch{ blobUrl = ''; }
  const href = blobUrl || data;
  box.innerHTML = `<h3 class="dvname">${docIcon(f)} ${esc(f.name)}</h3>${f.type === 'pdf' ? `<iframe class="docpdf" src="${esc(href)}" title="${esc(f.name)}"></iframe>` : `<img src="${esc(data)}" alt="${esc(f.name)}">`}
    <div class="row jvnav"><a class="btn small" href="${esc(href)}" target="_blank" rel="noopener">Open ↗</a><a class="btn small" href="${esc(href)}" download="${esc(file)}">Save</a><button class="btn small" type="button" data-n>Close</button></div>`;
}
function docsPanel(t){
  const w = canWrite(), keys = dayKeys(t);
  const m = document.createElement('div'); m.className = 'modal';
  m.innerHTML = `<div class="panel" role="dialog" aria-modal="true" aria-label="Travel documents"><h3>📎 Travel documents</h3><div id="dcList"></div>
    ${w ? `<form id="dcAdd" class="dcadd"><label class="btn" for="dcFile">＋ Add a PDF or photo</label><input id="dcFile" type="file" accept="application/pdf,image/*" hidden>
      <div id="dcMore" hidden><label class="small">Name<input class="inp" id="dcName" maxlength="80" required placeholder="Boarding pass"></label>
      ${keys.length ? `<label class="small">Show it on<select class="inp" id="dcDay"><option value="">No particular day</option>${keys.map(k => `<option value="${esc(k)}">${esc(dayLabel(t, k))}</option>`).join('')}</select></label>` : ''}
      <div class="row"><button class="btn primary" type="submit" id="dcGo">Add</button><span class="muted small" id="dcMsg"></span></div></div></form>` : ''}
    <p class="muted small">Only people in your trip book can open these. They’re never on the trip’s link. Each one you open is kept on this phone, so it opens with no signal.</p>
    <div class="row"><button class="btn" type="button" data-n>Close</button></div></div>`;
  document.body.append(m);
  const close = () => { m.remove(); document.removeEventListener('keydown', k); };
  const k = e => { if(e.key === 'Escape') close(); };
  document.addEventListener('keydown', k);
  const list = m.querySelector('#dcList');
  const draw = () => { const cur = tripById(t.id) || t, l = docList(cur);
    list.innerHTML = l.length ? `<ul class="doclist">${l.map(f => `<li><button class="docopen" type="button" data-open="${esc(f.fid)}"><span class="di">${docIcon(f)}</span><span><b>${esc(f.name)}</b><span class="muted small">${esc([keys.includes(f.day) ? dayLabel(cur, f.day) : '', docSize(f.size)].filter(Boolean).join(' · '))}</span></span></button>${w ? `<button class="x" type="button" data-del="${esc(f.fid)}" aria-label="Delete ${esc(f.name)}">×</button>` : ''}</li>`).join('')}</ul>`
      : `<p class="muted">${w ? 'Keep passports, insurance, tickets and booking confirmations here, so everyone on the trip can find them.' : 'No documents yet.'}</p>`; };
  draw();
  m.onclick = async e => {
    if(e.target === m || e.target.closest('[data-n]')){ close(); return; }
    const o = e.target.closest('[data-open]'); if(o){ openDoc(tripById(t.id) || t, o.dataset.open); return; }
    const d = e.target.closest('[data-del]'); if(d){ const cur = tripById(t.id) || t, f = (cur.files || {})[d.dataset.del]; if(!f || !confirm('Delete “' + f.name + '” for everyone in the book?')) return;
      d.disabled = true;
      try{ await FILES.del(d.dataset.del); await bdoc('trips/' + t.id).update({ files: { [d.dataset.del]: { __delete__: true } } }); const c = tripById(t.id); if(c && c.files) delete c.files[d.dataset.del]; draw(); toast('Deleted'); }
      catch(err){ d.disabled = false; toast(err && err.code === 'unavailable' ? 'Deleting a document needs a connection' : 'Couldn’t delete it'); } }
  };
  const form = m.querySelector('#dcAdd'); if(!form) return;
  const inp = $('#dcFile', form), more = $('#dcMore', form), nm = $('#dcName', form), msg = $('#dcMsg', form);
  inp.onchange = () => { const f = inp.files[0]; if(!f) return;
    if(f.size > FILES.MAX * 1.6 || (f.type === 'application/pdf' && f.size > FILES.MAX)){ inp.value = ''; toast('That file is too big. The limit is 5 MB.'); return; }
    more.hidden = false; nm.value = f.name.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_-]+/g, ' ').trim().slice(0, 80); nm.focus(); nm.select();
    const today = todayIso(), dd = $('#dcDay', form); if(dd && keys.includes(today)) dd.value = today; };
  form.onsubmit = async e => { e.preventDefault(); const f = inp.files[0]; if(!f) return;
    const go = $('#dcGo', form); go.disabled = true; msg.textContent = 'Adding…';
    try{ const r = await FILES.put(t.id, f), dd = $('#dcDay', form);
      const meta = { name: nm.value.trim().slice(0, 80) || f.name, type: r.type, size: r.size, day: dd ? dd.value : '', at: Date.now(), by: state.me };
      await bdoc('trips/' + t.id).update({ files: { [r.id]: meta } });
      const c = tripById(t.id); if(c){ c.files = { ...(c.files || {}), [r.id]: meta }; }
      form.reset(); more.hidden = true; msg.textContent = ''; draw(); toast('Added'); }
    catch(err){ msg.textContent = err && err.code === 'unavailable' ? 'Adding a document needs a connection.' : (err && err.message) || 'Couldn’t add it.'; }
    go.disabled = false; };
}
function photoViewer(ids, at){
  let i = Math.max(0, ids.indexOf(at));
  const m = document.createElement('div'); m.className = 'modal jview';
  const draw = () => { m.innerHTML = `<div class="jvbox" role="dialog" aria-modal="true" aria-label="Photo ${i + 1} of ${ids.length}"><img src="/_blob/${esc(ids[i])}?full" alt="">
    <div class="row jvnav">${ids.length > 1 ? `<button class="btn small" type="button" data-v="-1" ${i ? '' : 'disabled'}>←</button><span>${i + 1} / ${ids.length}</span><button class="btn small" type="button" data-v="1" ${i < ids.length - 1 ? '' : 'disabled'}>→</button>` : ''}<button class="btn small" type="button" data-n>Close</button></div></div>`; };
  draw(); document.body.append(m);
  const close = () => { m.remove(); document.removeEventListener('keydown', k); };
  const k = e => { if(e.key === 'Escape') close(); else if(e.key === 'ArrowRight' && i < ids.length - 1){ i++; draw(); } else if(e.key === 'ArrowLeft' && i){ i--; draw(); } };
  document.addEventListener('keydown', k);
  m.onclick = e => { const v = e.target.closest('[data-v]'); if(v){ i += +v.dataset.v; draw(); return; } if(e.target === m || e.target.closest('[data-n]')) close(); };
}
function journalEditor(t, dayArg, jid){
  const old = jid ? (t.journal || {})[jid] : null, keys = dayKeys(t);
  let day = old ? (keys.includes(old.day) ? old.day : journalDay(t)) : journalDay(t, dayArg);
  const kept = [...((old && old.photos) || [])], fresh = [];   /* fresh: { file, url } waiting to upload on Save */
  const m = document.createElement('div'); m.className = 'modal';
  m.innerHTML = `<form class="panel jedit" role="dialog" aria-modal="true" aria-label="${old ? 'Edit journal entry' : 'Add to the journal'}" novalidate>
    <h3>📔 ${old ? 'Edit entry' : 'Add to the journal'}</h3>
    ${keys.length ? `<label class="fl">Day<select class="inp" id="jDay">${keys.map(k => `<option value="${esc(k)}" ${k === day ? 'selected' : ''}>${esc(dayLabel(t, k))}</option>`).join('')}</select></label>` : ''}
    <label class="fl">What happened<textarea class="inp" id="jText" rows="5" maxlength="4000" placeholder="The view from the top was worth every step…">${esc((old && old.text) || '')}</textarea></label>
    <div class="fl"><span>Photos</span><div class="jpick" id="jPick"></div>
      ${state.offline ? '<p class="muted small" style="margin:0">You’re offline. Write now, and add photos when you’re back online.</p>' : `<label class="btn small jadd"><input type="file" id="jFiles" accept="image/*" multiple hidden>📷 Add photos</label>`}</div>
    <label class="fl" id="jPlaceL"><span>About a place <span class="muted small">(optional)</span></span><select class="inp" id="jPlace"></select></label>
    <p class="muted small" id="jMsg" role="status" style="margin:0"></p>
    <div class="row"><button class="btn primary" type="submit" id="jSave">Save</button><button class="btn" type="button" data-n>Cancel</button>${old ? '<button class="btn ghost danger" type="button" id="jDel" style="margin-left:auto">Delete entry</button>' : ''}</div></form>`;
  document.body.append(m);
  const form = m.querySelector('form'), msg = $('#jMsg', m);
  const places = () => { const seen = new Set(); return itemsOf(t, keys.length ? day : '').map(it => it.placeId && byId(it.placeId)).filter(p => p && !seen.has(p.id) && seen.add(p.id)); };
  const drawPlaces = () => { const l = places(), cur = $('#jPlace', m).value || (old && old.placeId) || '', sel = $('#jPlace', m);
    sel.innerHTML = '<option value="">No place</option>' + l.map(p => `<option value="${esc(p.id)}" ${p.id === cur ? 'selected' : ''}>${esc(p.title)}</option>`).join('');
    if(old && old.placeId && !l.some(p => p.id === old.placeId) && byId(old.placeId)) sel.insertAdjacentHTML('beforeend', `<option value="${esc(old.placeId)}" ${cur === old.placeId ? 'selected' : ''}>${esc(byId(old.placeId).title)}</option>`);
    $('#jPlaceL', m).hidden = sel.options.length < 2; };
  const drawPick = () => { const n = kept.length + fresh.length;
    $('#jPick', m).innerHTML = [...kept.map(id => ['k', id, '/_blob/' + id]), ...fresh.map((f, i) => ['f', i, f.url])].map(([kind, key, src]) => `<span class="jthumb"><img src="${esc(src)}" alt=""><button class="x" type="button" data-jrm="${kind}:${esc(key)}" aria-label="Remove this photo">×</button></span>`).join('');
    const add = $('.jadd', m); if(add) add.hidden = n >= JOURNAL_MAX_PHOTOS; };
  drawPlaces(); drawPick();
  const ds = $('#jDay', m); if(ds) ds.onchange = () => { day = ds.value; drawPlaces(); };
  const fi = $('#jFiles', m); if(fi) fi.onchange = () => { const files = [...fi.files].filter(f => /^image\//.test(f.type) || /\.(jpe?g|png|heic|heif|webp|gif)$/i.test(f.name)); fi.value = '';
    const room = JOURNAL_MAX_PHOTOS - kept.length - fresh.length; files.slice(0, room).forEach(f => fresh.push({ file: f, url: URL.createObjectURL(f) }));
    msg.textContent = files.length > room ? `An entry holds up to ${JOURNAL_MAX_PHOTOS} photos. Add the rest in another entry.` : ''; drawPick(); };
  m.addEventListener('click', e => { const r = e.target.closest('[data-jrm]'); if(!r) return; const [kind, key] = r.dataset.jrm.split(':');
    if(kind === 'k') kept.splice(kept.indexOf(key), 1); else { const f = fresh.splice(+key, 1)[0]; if(f) URL.revokeObjectURL(f.url); } drawPick(); });
  let busy = false;
  const close = () => { if(busy) return; fresh.forEach(f => URL.revokeObjectURL(f.url)); m.remove(); document.removeEventListener('keydown', k); };
  const k = e => { if(e.key === 'Escape') close(); };
  document.addEventListener('keydown', k);
  m.addEventListener('click', e => { if(e.target === m || e.target.closest('[data-n]')) close(); });
  const del = $('#jDel', m); if(del) del.onclick = async () => { if(!confirm('Delete this journal entry' + (kept.length ? ' and its photos' : '') + '?')) return;
    bdoc('trips/' + t.id).update({ journal: { [jid]: { __delete__: true } } }).then(() => toast('Entry deleted')).catch(() => toast('Couldn’t delete it')); busy = false; close(); };
  form.onsubmit = async e => { e.preventDefault(); if(busy) return;
    const text = $('#jText', m).value.trim().slice(0, 4000);
    if(!text && !kept.length && !fresh.length){ msg.textContent = 'Write something or add a photo first.'; $('#jText', m).focus(); return; }
    if(fresh.length && state.offline){ msg.textContent = 'You’re offline. Remove the new photos to save the words now, or save once you’re back online.'; return; }
    busy = true; const save = $('#jSave', m); save.disabled = true;
    const ids = [...kept];
    try{ for(let i = 0; i < fresh.length; i++){ msg.textContent = fresh.length > 1 ? `Adding photo ${i + 1} of ${fresh.length}…` : 'Adding the photo…';
        const a = await state.assets.upload(fresh[i].file); ids.push(a.id); } }
    catch(err){ busy = false; save.disabled = false; msg.textContent = 'Couldn’t add the photos (' + (err.message || 'no connection') + '). Your words are still here: try again.'; return; }
    const val = { day: keys.length ? day : '', text, photos: ids, placeId: $('#jPlace', m).value || '' };
    const nid = jid || newId('j');
    bdoc('trips/' + t.id).update({ journal: { [nid]: old ? val : { ...val, at: Date.now(), by: state.me } } })
      .then(() => { if(!old && route()[2] !== 'journal') toast('Added to the journal', { label: 'See it', fn: () => { location.hash = '#/t/' + t.id + '/journal?day=' + val.day; } }); else if(!old) toast('Added to the journal'); })
      .catch(err => toast('Couldn’t save: ' + (err.message || 'try again')));
    busy = false; close(); };
  setTimeout(() => $('#jText', m).focus(), 50);
}

/* ---------- packing ---------- */
/* Suggestions from the forecast and the places on the plan: rain, heat, cold and snow, beaches, walks and day trips.
   Each says why. One already on the list (in any words we recognise) isn't suggested; one you dismiss stays dismissed
   for this trip (t.packHide), for everyone on it. */
const andList = a => a.length < 3 ? a.join(' and ') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
function packHints(t){
  if(isMaybe(t)) return { list: [], wxDays: 0, waiting: false };
  const keys = dayKeys(t), today = todayIso(), out = new Map();
  const add = (key, text, cat, why, re) => { const h = out.get(key); if(h){ if(!h.why.includes(why)) h.why.push(why); } else out.set(key, { key, text, cat, why: [why], re }); };
  const label = days => days.length === keys.length && keys.length > 1 ? 'every day' : andList(days.map(k => 'Day ' + (keys.indexOf(k) + 1)));
  const wx = keys.filter(k => fromIso(k) && k >= today).map(k => [k, dayWx(t, k)]).filter(([, w]) => w && w.max != null);
  const wet = wx.filter(([, w]) => wxRainy(w) || (w.pop != null && w.pop >= 50)).map(([k]) => k);
  if(wet.length){ const why = `Rain likely on ${label(wet)}`; add('umbrella', 'Umbrella', 'Gear', why, /umbrella/i); add('rainjacket', 'Rain jacket', 'Clothes', why, /rain ?(jacket|coat)|waterproof|poncho|anorak/i); }
  const snow = wx.filter(([, w]) => [71, 73, 75, 77, 85, 86].includes(w.code)).map(([k]) => k);
  if(snow.length) add('boots', 'Waterproof boots', 'Clothes', `Snow on ${label(snow)}`, /boots/i);
  const hi = Math.max(...wx.map(([, w]) => w.max)), lo = Math.min(...wx.map(([, w]) => w.min));
  if(wx.length && hi >= 28){ const why = `Highs up to ${deg(hi)}`; add('sunscreen', 'Sunscreen', 'Health', why, /sun ?(screen|cream|block)|spf/i); add('sunhat', 'Sun hat', 'Clothes', why, /\b(sun ?)?hat\b|cap\b/i); add('water', 'Water bottle', 'Gear', why, /water ?bottle|bottle/i); }
  if(wx.length && lo <= 5) add('warm', 'Warm jacket', 'Clothes', `Lows down to ${deg(lo)}`, /warm|coat|down jacket|puffer|fleece|jumper|sweater/i);
  if(wx.length && lo <= 0) add('gloves', 'Hat and gloves', 'Clothes', `Below freezing`, /gloves|beanie|woolly hat/i);
  /* the places on the plan */
  const places = Object.values(t.items || {}).map(it => it && it.placeId && byId(it.placeId)).filter(Boolean);
  const of = kind => places.filter(p => kindOf(p) === kind), names = ps => andList([...new Set(ps.map(p => p.title))].slice(0, 2)) + (new Set(ps.map(p => p.title)).size > 2 ? ' and more' : '');
  const beach = of('Beach'); if(beach.length){ const why = 'Beach: ' + names(beach); add('swim', 'Swimwear', 'Clothes', why, /swim|bikini|trunks|bathing/i); add('towel', 'Beach towel', 'Gear', why, /towel/i); add('sunscreen', 'Sunscreen', 'Health', why, /sun ?(screen|cream|block)|spf/i); }
  const outd = of('Outdoors'); if(outd.length){ const why = 'Outdoors: ' + names(outd); add('shoes', 'Comfortable walking shoes', 'Clothes', why, /shoes|trainers|sneakers|boots/i); add('water', 'Water bottle', 'Gear', why, /water ?bottle|bottle/i); }
  const trips = [...of('Day trip'), ...outd]; if(of('Day trip').length || outd.length >= 2) add('daypack', 'Day bag', 'Gear', (of('Day trip').length ? 'Day trips: ' : 'Outdoors: ') + names(trips), /day ?(bag|pack)|backpack|rucksack/i);
  const have = Object.values(t.packing || {}).filter(x => x && x.text).map(x => x.text), hide = t.packHide || {};
  const list = [...out.values()].filter(h => !hide[h.key] && !have.some(x => h.re.test(x)));
  const dated = keys.filter(k => fromIso(k) && k >= today);
  return { list, wxDays: wx.length, waiting: dated.length > 0 && !wx.length && fromIso(dated[0]).getTime() - Date.now() > 14 * 864e5 };
}
/* one Suggestions area on Packing: the weather and plan suggestions, and Claude's list. Open while the list is
   empty, folded to one line after that, and gone once the trip has started (you've packed by then). */
const tripStarted = t => !!t.start && todayIso() >= t.start;
function packSuggest(t, items){
  if(tripStarted(t) || isMaybe(t)) return '';
  const { list, waiting } = packHints(t), claude = !!state.sample;
  const wait = '<p class="muted small packwait">🌦️ About two weeks before the trip, suggestions for the weather show here.</p>';
  if(!list.length && !claude) return waiting ? wait : '';
  const open = !items.length || state.packOpen === t.id;
  return `<details class="packhint" id="phBox" ${open ? 'open' : ''}><summary><b>💡 Suggestions</b> <span class="muted small">${list.length ? `${list.length} for the weather and your plans` : 'from Claude'}</span></summary>
    ${list.length ? `<div class="row" style="justify-content:space-between;margin-top:8px"><span class="muted small">🌦️ For the weather and your plans</span>${list.length > 1 ? `<button class="btn small sea" type="button" id="phAll">Add all ${list.length}</button>` : ''}</div>
    <ul>${list.map(h => `<li><span><b>${esc(h.text)}</b> <small class="muted">${esc(h.why.join(' · '))}</small></span><span class="row" style="gap:6px;flex-wrap:nowrap"><button class="btn small" type="button" data-phadd="${esc(h.key)}">＋ Add</button><button class="x" type="button" data-phno="${esc(h.key)}" aria-label="Not needed: ${esc(h.text)}" title="Not needed">×</button></span></li>`).join('')}</ul>` : waiting ? wait : ''}
    ${claude ? `<div class="phclaude"><span>✨ ${list.length ? 'Or ask' : 'Ask'} Claude for a list made for ${esc(t.destination || 'this trip')}${t.start ? ' in ' + esc(fmt(t.start, { month: 'long' })) : ''} and the things you’ve planned.</span><button class="btn small sea" type="button" id="suggest">${items.length ? 'Suggest more' : 'Suggest a list'}</button></div>` : ''}</details>`;
}
function renderPack(id){
  const t = tripById(id); if(!t) return notFoundTrip();
  const w = canWrite(), items = Object.entries(t.packing || {}).filter(([, x]) => x && x.text).map(([pid, x]) => ({ pid, ...x }));
  const done = items.filter(x => x.checked).length;
  const groups = PACK_CATS.map(c => [c, items.filter(x => (PACK_CATS.includes(x.cat) ? x.cat : 'Other') === c).sort((a, b) => (a.order || 0) - (b.order || 0))]).filter(([, l]) => l.length);
  view.innerHTML = tripHead(t, 'pack') + `<div class="packwrap">
    ${items.length ? `<div><div class="row small" style="justify-content:space-between;margin-bottom:6px"><b>${done} of ${items.length} packed</b>${w && done ? '<button class="btn small ghost" type="button" id="uncheck">Uncheck all</button>' : ''}</div><div class="progress"><span style="width:${Math.round(done / items.length * 100)}%"></span></div></div>` : ''}
    ${w ? packSuggest(t, items) : ''}
    ${w ? `<form class="row" id="addPack"><input class="inp grow" id="pText" placeholder="Add something: passport, hiking boots, adapter…" maxlength="80" aria-label="Item"><select class="inp" id="pCat" style="width:auto" aria-label="Category">${PACK_CATS.map(c => `<option>${c}</option>`).join('')}</select><button class="btn primary" type="submit">Add</button></form>` : ''}
    ${items.length ? groups.map(([c, l]) => `<section class="box cat"><h3>${esc(c)}</h3><ul class="checks">${l.map(x => `<li class="${x.checked ? 'done' : ''}"><label><input type="checkbox" data-ck="${esc(x.pid)}" ${x.checked ? 'checked' : ''} ${w ? '' : 'disabled'}><span>${esc(x.text)}</span></label>${w ? `<button class="x del" type="button" data-prm="${esc(x.pid)}" aria-label="Remove ${esc(x.text)}">×</button>` : ''}</li>`).join('')}</ul></section>`).join('')
      : '<div class="empty"><h2>Nothing on the list yet</h2><p>Add things as you think of them, or let Claude suggest a list.</p></div>'}
  </div>`;
  if(!w) return;
  $('#addPack').onsubmit = async e => { e.preventDefault(); const txt = $('#pText').value.trim(); if(!txt) return; $('#pText').value = '';
    await bdoc('trips/' + id).update({ packing: { [newId('k')]: { text: txt.slice(0, 80), cat: $('#pCat').value, checked: false, order: Date.now() } } }).catch(() => toast('Couldn’t add it')); $('#pText').focus(); };
  view.querySelectorAll('[data-ck]').forEach(c => c.onchange = () => bdoc('trips/' + id).update({ packing: { [c.dataset.ck]: { checked: c.checked } } }).catch(() => toast('Couldn’t save')));
  view.querySelectorAll('[data-prm]').forEach(b => b.onclick = () => bdoc('trips/' + id).update({ packing: { [b.dataset.prm]: { __delete__: true } } }).catch(() => {}));
  const pb = $('#phBox'); if(pb) pb.ontoggle = () => { state.packOpen = pb.open ? id : null; };
  const hintAdd = keys => { const hs = packHints(t).list.filter(h => keys.includes(h.key)); if(!hs.length) return; const patch = {}; let o = Date.now();
    hs.forEach(h => { patch[newId('k')] = { text: h.text, cat: h.cat, checked: false, order: o++ }; });
    bdoc('trips/' + id).update({ packing: patch }).then(() => toast(hs.length === 1 ? `Added ${hs[0].text}` : `Added ${hs.length} things`)).catch(() => toast('Couldn’t add it')); };
  view.querySelectorAll('[data-phadd]').forEach(b => b.onclick = () => { b.disabled = true; hintAdd([b.dataset.phadd]); });
  const all = $('#phAll'); if(all) all.onclick = () => { all.disabled = true; hintAdd(packHints(t).list.map(h => h.key)); };
  view.querySelectorAll('[data-phno]').forEach(b => b.onclick = () => { const k = b.dataset.phno;
    bdoc('trips/' + id).update({ packHide: { [k]: true } }).then(() => toast('Won’t suggest it again', { label: 'Undo', fn: () => bdoc('trips/' + id).update({ packHide: { [k]: { __delete__: true } } }).catch(() => {}) })).catch(() => {}); });
  const un = $('#uncheck'); if(un) un.onclick = () => { const patch = {}; items.forEach(x => { if(x.checked) patch[x.pid] = { checked: false }; }); bdoc('trips/' + id).update({ packing: patch }).catch(() => {}); };
  const sg = $('#suggest'); if(sg) sg.onclick = async () => {
    const stops = Object.values(t.items || {}).map(it => it && (it.placeId ? byId(it.placeId) : null)).filter(Boolean);
    const nights = t.start && t.end ? daysBetween(t.start, t.end) : dayKeys(t).length - 1;
    const prompt = `Write a packing list for a trip.
Trip: ${t.name || ''}. Destination: ${t.destination || 'not given'}. ${t.start ? 'Dates: ' + fmt(t.start, { month: 'long', day: 'numeric', year: 'numeric' }) + ' to ' + fmt(t.end, { month: 'long', day: 'numeric', year: 'numeric' }) + '.' : 'Dates not set.'} About ${Math.max(1, nights)} night(s).
${(() => { const f = dayKeys(t).filter(k => fromIso(k) && k >= todayIso()).map(k => [k, dayWx(t, k)]).filter(([, w]) => w && w.max != null); return f.length ? 'Weather forecast: ' + f.map(([k, w]) => dayLabel(t, k).split(' · ')[0] + ' ' + wxName(w) + ' ' + Math.round(w.max) + '/' + Math.round(w.min) + '°C' + (w.pop != null ? ', ' + w.pop + '% rain' : '')).join('; ') + '.\n' : ''; })()}Planned stops: ${stops.length ? stops.map(p => p.title + ' (' + kindOf(p) + (p.tips && p.tips.length ? '; tip: ' + p.tips[0] : '') + ')').join('; ') : 'none yet'}.
Already on the list (don't repeat these): ${items.map(x => x.text).join(', ') || 'nothing'}.
Give 15 to 30 items specific to this destination, the season and the activities: the weather, the terrain, the plug type, any entry documents, dress codes for the places planned. Skip obvious basics if the list already covers them.
Return ONLY JSON: {"items": [{"text": "short item name", "cat": one of ${PACK_CATS.map(c => JSON.stringify(c)).join(', ')}}]}`;
    sg.disabled = true; sg.innerHTML = '<span class="spin"></span> Thinking…';
    try{ const out = await state.sample.json(prompt, {}); const have = new Set(items.map(x => x.text.toLowerCase())); const patch = {}; let n = 0, o = Date.now();
      for(const x of (out && out.items) || []){ const txt = String((x && x.text) || '').trim().slice(0, 80); if(!txt || have.has(txt.toLowerCase())) continue; have.add(txt.toLowerCase());
        patch[newId('k')] = { text: txt, cat: PACK_CATS.includes(x.cat) ? x.cat : 'Other', checked: false, order: o++ }; n++; }
      if(n) await bdoc('trips/' + id).update({ packing: patch }); toast(n ? 'Added ' + n + ' things' : 'Nothing new to add');
    }catch(e){ toast(claudeErr(e)); }
    sg.disabled = false; sg.textContent = 'Suggest more'; };
}

/* ---------- costs: who paid, and who owes who ----------
   A trip keeps its own costs (t.costs), the people sharing them (t.people) and one currency (t.currency). Each cost
   says who paid and who it's for (everyone, unless you pick). The page works out each person's share, and the fewest
   payments that settle everything; "Settle up" records a payment, which evens the balances. Costs are private to the
   book: they aren't in a trip's share link or in copies. */
const COST_CATS = [['Flights', '✈️'], ['Stay', '🛏️'], ['Transport', '🚆'], ['Food & drink', '🍽️'], ['Activities', '🎟️'], ['Shopping', '🛍️'], ['Other', '💳']];
const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'NZD', 'JPY', 'MXN', 'CHF', 'SEK', 'NOK', 'DKK', 'ISK', 'CZK', 'PLN', 'HUF', 'TRY', 'MAD', 'AED', 'THB', 'INR', 'SGD', 'HKD', 'KRW', 'CNY', 'ZAR', 'BRL', 'ARS', 'COP', 'PEN'];
const EURO = /\b(portugal|spain|france|italy|germany|austria|belgium|netherlands|ireland|greece|finland|croatia|slovenia|slovakia|estonia|latvia|lithuania|luxembourg|malta|cyprus|montenegro|kosovo)\b/i;
function guessCurrency(t){
  const where = [t.destination, ...Object.values(t.items || {}).map(it => it && it.placeId && (byId(it.placeId) || {}).country)].join(' ');
  if(EURO.test(where)) return 'EUR';
  const by = [[/united kingdom|england|scotland|wales|\buk\b|london/i, 'GBP'], [/japan|tokyo|kyoto/i, 'JPY'], [/mexico/i, 'MXN'], [/canada/i, 'CAD'], [/australia/i, 'AUD'], [/new zealand/i, 'NZD'], [/switzerland/i, 'CHF'], [/iceland/i, 'ISK'], [/thailand/i, 'THB'], [/morocco/i, 'MAD'], [/united states|\busa\b|california|new york|hawaii|florida|utah|texas/i, 'USD']];
  const hit = by.find(([re]) => re.test(where)); if(hit) return hit[1];
  return /-US$/i.test(navigator.language || '') ? 'USD' : /-GB$/i.test(navigator.language || '') ? 'GBP' : 'USD';
}
/* a trip's costs are in one currency: the one picked, or the estimate's, or a guess from where it is */
const tripCur = t => t.currency || (t.budget && t.budget.cur) || guessCurrency(t);
const costList = t => Object.entries(t.costs || {}).filter(([, c]) => c && isFinite(c.amount) && c.amount > 0).map(([cid, c]) => ({ cid, ...c }));
/* who a cost is for: the people it names who are still on the trip, or everyone */
const costFor = (t, c) => { const all = Object.keys(t.people || {}); const s = (c.split || []).filter(p => all.includes(p)); return s.length ? s : all; };
/* each person's balance in cents: what they paid, less their share (shares split to the cent, the odd cents to the first people) */
function balances(t){
  const bal = {}; for(const p of Object.keys(t.people || {})) bal[p] = { paid: 0, share: 0 };
  for(const c of costList(t)){ if(c.unpaid) continue; const cents = Math.round(c.amount * 100), who = costFor(t, c); if(!who.length) continue;
    if(bal[c.paidBy]) bal[c.paidBy].paid += cents;
    const each = Math.floor(cents / who.length); let odd = cents - each * who.length;
    for(const p of who){ bal[p].share += each + (odd > 0 ? 1 : 0); odd--; } }
  return bal;
}
/* the fewest payments that settle up: the one who owes most pays the one owed most, until everyone's even */
function settlements(bal){
  const owe = [], get = [];
  for(const [p, b] of Object.entries(bal)){ const v = b.paid - b.share; if(v < 0) owe.push([p, -v]); else if(v > 0) get.push([p, v]); }
  owe.sort((a, b) => b[1] - a[1]); get.sort((a, b) => b[1] - a[1]);
  const out = []; let i = 0, j = 0;
  while(i < owe.length && j < get.length){ const n = Math.min(owe[i][1], get[j][1]); if(n > 0) out.push({ from: owe[i][0], to: get[j][0], cents: n });
    owe[i][1] -= n; get[j][1] -= n; if(!owe[i][1]) i++; if(!get[j][1]) j++; }
  return out;
}
const personName = (t, p) => (p === state.me ? 'You' : ((t.people || {})[p] || {}).name) || 'Someone';
async function bookMembers(){
  try{ const s = await state.db.collection('books/' + state.book + '/members').get(); return s.docs.map(d => ({ id: d.id, ...(d.data() || {}) })).filter(m => m.name || m.id === state.me); }catch{ return []; }
}
const myName = () => { const me = window.NextStopWeb.signedInAs ? window.NextStopWeb.signedInAs() : {}; return (me && me.name) || state.names[state.me] || 'Me'; };
function renderCosts(id){
  const t = tripById(id); if(!t) return notFoundTrip();
  const w = canWrite(), cur = tripCur(t), people = Object.keys(t.people || {}), list = costList(t);
  const spent = list.filter(c => !c.settle && !c.unpaid), total = spent.reduce((a, c) => a + c.amount, 0), maybe = isMaybe(t);
  const bal = balances(t), owes = settlements(bal), keys = dayKeys(t);
  const catOf = c => COST_CATS.find(([k]) => k === c.cat) || COST_CATS[COST_CATS.length - 1];
  const dayOf = c => keys.includes(c.day) ? c.day : '';
  const groups = ['', ...keys].map(k => [k, list.filter(c => !c.unpaid && dayOf(c) === k).sort((a, b) => (a.at || 0) - (b.at || 0))]).filter(([, l]) => l.length);
  const byCat = COST_CATS.map(([k, ic]) => [k, ic, spent.filter(c => catOf(c)[0] === k).reduce((a, c) => a + c.amount, 0)]).filter(x => x[2] > 0);
  const forText = c => { const who = costFor(t, c); return c.settle ? 'to ' + personName(t, who[0]) : who.length === people.length ? (people.length > 1 ? `split ${people.length} ways` : '') : 'for ' + who.map(p => personName(t, p)).join(' & '); };
  const row = c => `<li class="costrow${c.settle ? ' settle' : ''}"><span class="cico" aria-hidden="true">${c.settle ? '🤝' : catOf(c)[1]}</span><div class="cwhat"><b>${esc(c.what || catOf(c)[0])}</b><small>${esc(c.settle ? 'Settle-up payment' : [personName(t, c.paidBy) + ' paid', forText(c)].filter(Boolean).join(' · '))}</small></div>
    <span class="camt">${esc(money(c.amount, cur))}</span>${w ? `<button class="x" type="button" data-cedit="${esc(c.cid)}" aria-label="Edit ${esc(c.what || 'cost')}">✎</button>` : ''}</li>`;
  const due = list.filter(c => c.unpaid).sort((a, b) => (a.due || '9').localeCompare(b.due || '9'));
  const dueBox = due.length ? `<section class="box duebox"><h3>Still to pay · ${esc(money(due.reduce((a, c) => a + c.amount, 0), cur))}</h3><ul class="costs">${due.map(c => `<li class="costrow"><span class="cico" aria-hidden="true">${catOf(c)[1]}</span><div class="cwhat"><b>${esc(c.what || catOf(c)[0])}</b><small>${esc([c.due ? (c.due < todayIso() ? 'Was due ' : 'Due ') + fmt(c.due, { day: 'numeric', month: 'short' }) : 'Not paid yet', personName(t, c.paidBy) + (c.paidBy === state.me ? ' pay' : ' pays')].join(' · '))}</small></div>
    <span class="camt">${esc(money(c.amount, cur))}</span>${w ? `<button class="btn small" type="button" data-cpaid="${esc(c.cid)}">Paid</button><button class="x" type="button" data-cedit="${esc(c.cid)}" aria-label="Edit ${esc(c.what || 'cost')}">✎</button>` : ''}</li>`).join('')}</ul></section>` : '';
  const kept = render.same ? [...view.querySelectorAll('#gocard input:not([type=checkbox]), #gocard select, #farecard input')].map(i => [i.id, i.value]) : [], foc = document.activeElement && document.activeElement.closest && document.activeElement.closest('#gocard, #farecard') ? document.activeElement.id : '';
  view.innerHTML = tripHead(t, 'costs') + `<div class="costwrap">${fareBox(t)}${goCard(t)}${dueBox}
    ${!people.length ? maybe && state.costsOpen !== t.id ? (w ? '<p style="margin:0"><button class="btn" type="button" id="startCosts">＋ Add a booking or cost</button></p>' : '') : (w ? `<section class="box"><h3>Who’s sharing costs on this trip?</h3><p class="muted small" style="margin:4px 0 10px">Add everyone who pays or is paid for. You can add more later.</p><div id="whoSetup"><p class="muted small">Loading…</p></div></section>`
      : '<div class="empty"><h2>No costs yet</h2><p>Someone who can edit this book can add what the trip costs and who paid.</p></div>') : `
    <section class="box costsum"><div class="ctotal"><small>Spent so far</small><b>${esc(money(total, cur))}</b>${people.length > 1 && total ? `<small>${esc(money(total / people.length, cur))} a person on average</small>` : ''}</div>
      ${w ? '<button class="btn primary" type="button" id="addCost">＋ Add a cost</button>' : ''}</section>
    ${byCat.length > 1 ? `<div class="catbar" aria-label="By category">${byCat.map(([k, ic, n]) => `<span>${ic} ${esc(k)} <b>${esc(money(n, cur))}</b></span>`).join('')}</div>` : ''}
    ${people.length > 1 ? `<section class="box"><h3>Who owes who</h3>
      ${owes.length ? `<ul class="owes">${owes.map((o, i) => `<li><span><b>${esc(personName(t, o.from))}</b> ${o.from === state.me ? 'owe' : 'owes'} <b>${esc(personName(t, o.to))}</b> ${esc(money(o.cents / 100, cur))}</span>${w ? `<button class="btn small" type="button" data-settle="${i}">Settle up</button>` : ''}</li>`).join('')}</ul>`
        : `<p class="muted" style="margin:6px 0 0">${spent.length ? 'All square. Nobody owes anything.' : 'Add a cost and this shows who owes who.'}</p>`}
      <details class="pbal"><summary>Each person</summary><ul>${people.map(p => { const b = bal[p], v = b.paid - b.share; return `<li><span>${esc(personName(t, p))}</span><small>paid ${esc(money(b.paid / 100, cur))} · share ${esc(money(b.share / 100, cur))}</small><b class="${v > 0 ? 'pos' : v < 0 ? 'neg' : ''}">${v > 0 ? 'is owed ' : v < 0 ? 'owes ' : ''}${esc(v ? money(Math.abs(v) / 100, cur) : 'even')}</b></li>`; }).join('')}</ul></details></section>` : ''}
    ${groups.length ? groups.map(([k, l]) => `<section class="box"><h3>${k ? esc(dayLabel(t, k)) : keys.length ? 'Before the trip, or no day' : 'Costs'}</h3><ul class="costs">${l.map(row).join('')}</ul></section>`).join('')
      : `<div class="empty"><h2>No costs yet</h2><p>${w ? 'Add flights, hotels, meals and tickets as you pay for them. Next Stop keeps the total and works out who owes who.' : 'Nothing’s been added yet.'}</p></div>`}
    <section class="box whobox"><div class="row" style="justify-content:space-between"><h3>Sharing costs</h3>${w ? '<button class="linkbtn" type="button" id="editWho">Change</button>' : ''}</div>
      <p class="muted small" style="margin:4px 0 0">${people.map(p => esc(personName(t, p))).join(', ')} · amounts in ${esc(cur)}</p></section>`}
  </div>`;
  for(const [k, v] of kept){ const i = k && document.getElementById(k); if(i && i.closest('#gocard, #farecard')) i.value = v; }
  if(foc){ const i = document.getElementById(foc); if(i) i.focus(); }
  wireGoCard(t); wireFares(t);
  if(!w) return;
  view.querySelectorAll('[data-cpaid]').forEach(b => b.onclick = () => { b.disabled = true; bdoc('trips/' + id).update({ costs: { [b.dataset.cpaid]: { unpaid: false } } }).then(() => toast('Marked paid')).catch(() => toast('Couldn’t save')); });
  if(!people.length){ const sc = $('#startCosts'); if(sc) sc.onclick = () => { state.costsOpen = t.id; render(); }; const ws = $('#whoSetup'); if(ws) whoSetup(t, ws); return; }
  view.querySelectorAll('.duebox [data-cedit]').forEach(b => b.onclick = () => costEditor(t, b.dataset.cedit));
  $('#addCost').onclick = () => costEditor(t, null);
  $('#editWho').onclick = () => { const m = document.createElement('div'); m.className = 'modal'; m.innerHTML = '<div class="panel" role="dialog" aria-modal="true" aria-label="Sharing costs"><h3>Sharing costs</h3><div id="whoSetup"></div></div>'; document.body.append(m);
    m.onclick = e => { if(e.target === m) m.remove(); }; whoSetup(t, m.querySelector('#whoSetup'), () => m.remove()); };
  view.querySelectorAll('[data-cedit]').forEach(b => b.onclick = () => costEditor(t, b.dataset.cedit));
  view.querySelectorAll('[data-settle]').forEach(b => b.onclick = async () => { const o = owes[+b.dataset.settle]; if(!o) return;
    const ok = await confirmPanel('Settle up?', `<p style="margin:0"><b>${esc(personName(t, o.from))}</b> ${o.from === state.me ? 'pay' : 'pays'} <b>${esc(personName(t, o.to))}</b> ${esc(money(o.cents / 100, cur))}. It’s saved as a payment, so you both come out even. You can remove it later if it didn’t happen.</p>`, 'It’s paid');
    if(ok) bdoc('trips/' + id).update({ costs: { [newId('c')]: { what: personName(t, o.from) + ' paid ' + personName(t, o.to), amount: o.cents / 100, paidBy: o.from, split: [o.to], settle: true, cat: 'Other', day: '', at: Date.now(), addedBy: state.me } }, ...(t.currency ? {} : { currency: cur }) })
      .then(() => toast('Settled')).catch(() => toast('Couldn’t save')); });
}
/* who's sharing: people in the book (ticked) and anyone else, by name */
async function whoSetup(t, host, done){
  const cur = tripCur(t), have = t.people || {};
  const mem = await bookMembers(); if(!mem.some(m => m.id === state.me)) mem.unshift({ id: state.me, name: myName() });
  const extra = Object.entries(have).filter(([p]) => !mem.some(m => m.id === p)).map(([p, v]) => ({ id: p, name: v.name, guest: true }));
  const used = new Set(costList(t).flatMap(c => [c.paidBy, ...(c.split || [])]));
  let rows = [...mem.map(m => ({ id: m.id, name: m.id === state.me ? myName() : m.name, on: Object.keys(have).length ? !!have[m.id] : m.id === state.me })), ...extra.map(x => ({ ...x, on: true }))];
  /* the list as you're editing it outlives a redraw (a sync, a photo arriving), so names you added aren't lost before Save */
  if(state.whoDraft && state.whoDraft.tid === t.id) rows = state.whoDraft.rows; else state.whoDraft = { tid: t.id, rows };
  const draw = () => { host.innerHTML = `<div class="whoset">${rows.map((r, i) => `<label class="row small"><input type="checkbox" data-who="${i}" ${r.on ? 'checked' : ''} ${r.on && used.has(r.id) ? 'disabled title="They’re in some costs"' : ''}> ${esc(r.name || 'Someone')}${r.id === state.me ? ' (you)' : r.guest ? '' : ' <small class="muted">in this book</small>'}</label>`).join('')}</div>
    <form class="row" id="whoAdd" style="margin-top:8px"><input class="inp grow" id="whoName" maxlength="40" placeholder="Someone else, by name" aria-label="Add someone by name"><button class="btn small" type="submit">Add</button></form>
    <label class="f" style="margin-top:8px"><span>Currency</span><select class="inp" id="whoCur">${[...new Set([cur, ...CURRENCIES])].map(c => `<option${c === cur ? ' selected' : ''}>${c}</option>`).join('')}</select></label>
    <p class="muted small" style="margin:4px 0 0">Add every cost in this currency. Changing it later doesn’t convert amounts already added.</p>
    <div class="row" style="margin-top:10px"><button class="btn primary" type="button" id="whoSave">Save</button>${done ? '<button class="btn" type="button" id="whoX">Cancel</button>' : ''}</div>`;
    host.querySelectorAll('[data-who]').forEach(c => c.onchange = () => { rows[+c.dataset.who].on = c.checked; });
    host.querySelector('#whoAdd').onsubmit = e => { e.preventDefault(); const n = host.querySelector('#whoName').value.trim().slice(0, 40); if(!n) return;
      if(rows.some(r => titleKey(r.name) === titleKey(n))){ toast(n + ' is already on the list'); return; } rows.push({ id: newId('u'), name: n, guest: true, on: true }); draw(); host.querySelector('#whoName').focus(); };
    const x = host.querySelector('#whoX'); if(x) x.onclick = () => { state.whoDraft = null; done(); };
    host.querySelector('#whoSave').onclick = async () => { const on = rows.filter(r => r.on); if(!on.length){ toast('Pick at least one person'); return; }
      const people = {}; for(const r of on) people[r.id] = { name: r.name || 'Someone' };
      for(const p of Object.keys(have)) if(!people[p]) people[p] = { __delete__: true };
      try{ await bdoc('trips/' + t.id).update({ people, currency: host.querySelector('#whoCur').value }); state.whoDraft = null; if(done) done(); }catch{ toast('Couldn’t save'); } }; };
  draw();
}
function costEditor(t, cid){
  const c = cid ? (t.costs || {})[cid] : null, people = Object.keys(t.people || {}), keys = dayKeys(t), cur = tripCur(t);
  const today = todayIso(), defDay = c ? (keys.includes(c.day) ? c.day : '') : keys.includes(today) ? today : '';
  const split = new Set(c && c.split && c.split.length ? c.split.filter(p => people.includes(p)) : people);
  const m = document.createElement('div'); m.className = 'modal';
  m.innerHTML = `<form class="panel" role="dialog" aria-modal="true" aria-label="${c ? 'Edit cost' : 'Add a cost'}" novalidate><h3>${c ? (c.settle ? 'Payment' : 'Edit cost') : 'Add a cost'}</h3>
    <div class="formgrid"><label class="f"><span>What</span><input class="inp" id="cWhat" maxlength="80" placeholder="Dinner at Taberna, train tickets…" value="${esc(c ? c.what || '' : '')}"></label>
      <label class="f"><span>Amount (${esc(cur)})</span><input class="inp" id="cAmt" type="number" inputmode="decimal" min="0" step="0.01" placeholder="0.00" value="${c ? esc(String(c.amount)) : ''}"></label></div>
    <div class="formgrid"><label class="f"><span>Paid by</span><select class="inp" id="cBy">${people.map(p => `<option value="${esc(p)}"${(c ? c.paidBy : state.me) === p ? ' selected' : ''}>${esc(personName(t, p))}</option>`).join('')}</select></label>
      <label class="f"><span>Kind</span><select class="inp" id="cCat">${COST_CATS.map(([k, ic]) => `<option value="${esc(k)}"${(c ? c.cat : 'Food & drink') === k ? ' selected' : ''}>${ic} ${esc(k)}</option>`).join('')}</select></label></div>
    ${people.length > 1 ? `<fieldset class="f splitf"><legend>For</legend><div class="chips">${people.map(p => `<button type="button" class="chip" data-sp="${esc(p)}" aria-pressed="${split.has(p)}">${esc(personName(t, p))}</button>`).join('')}</div><small class="muted" id="cEach"></small></fieldset>` : ''}
    ${c && c.settle ? '' : `<label class="row small" style="gap:8px"><input type="checkbox" id="cUnpaid"${c && c.unpaid ? ' checked' : ''}> Not paid yet: it’s due later</label>
    <label class="f" id="cDueF"${c && c.unpaid ? '' : ' hidden'}><span>Due by</span><input class="inp" id="cDue" type="date" value="${esc((c && c.due) || '')}"></label>`}
    ${keys.length ? `<label class="f"><span>Day</span><select class="inp" id="cDay"><option value="">Before the trip, or no day</option>${keys.map(k => `<option value="${esc(k)}"${k === defDay ? ' selected' : ''}>${esc(dayLabel(t, k))}</option>`).join('')}</select></label>` : ''}
    <div class="row"><button class="btn primary" type="submit">${c ? 'Save' : 'Add'}</button>${c ? '<button class="btn ghost danger" type="button" id="cDel">Remove</button>' : ''}<button class="btn" type="button" data-n>Cancel</button></div></form>`;
  document.body.append(m);
  const close = () => { m.remove(); document.removeEventListener('keydown', k); }, k = e => { if(e.key === 'Escape') close(); };
  document.addEventListener('keydown', k);
  m.onclick = e => { if(e.target === m || e.target.closest('[data-n]')) close(); };
  const each = () => { const el = m.querySelector('#cEach'), a = parseFloat(m.querySelector('#cAmt').value); if(el) el.textContent = split.size && a > 0 ? `${money(a / split.size, cur)} each` + (split.size === people.length ? ', split between everyone' : '') : ''; };
  m.querySelectorAll('[data-sp]').forEach(b => b.onclick = () => { const p = b.dataset.sp; if(split.has(p)){ if(split.size === 1) return; split.delete(p); } else split.add(p); b.setAttribute('aria-pressed', split.has(p)); each(); });
  m.querySelector('#cAmt').addEventListener('input', each); each();
  const up = m.querySelector('#cUnpaid'); if(up) up.onchange = () => { m.querySelector('#cDueF').hidden = !up.checked; if(up.checked) m.querySelector('#cDue').focus(); };
  (c ? m.querySelector('#cAmt') : m.querySelector('#cWhat')).focus();
  const del = m.querySelector('#cDel'); if(del) del.onclick = () => { bdoc('trips/' + t.id).update({ costs: { [cid]: { __delete__: true } } }).catch(() => toast('Couldn’t remove it')); close(); };
  m.querySelector('form').onsubmit = async e => { e.preventDefault();
    const amount = Math.round(parseFloat(String(m.querySelector('#cAmt').value).replace(',', '.')) * 100) / 100;
    if(!(amount > 0) || amount > 1e7){ toast('Enter the amount'); m.querySelector('#cAmt').focus(); return; }
    const all = split.size === people.length;
    const val = { what: m.querySelector('#cWhat').value.trim().slice(0, 80), amount, paidBy: m.querySelector('#cBy').value, split: all ? [] : [...split], cat: m.querySelector('#cCat').value, day: m.querySelector('#cDay') ? m.querySelector('#cDay').value : '' };
    if(up){ val.unpaid = up.checked; val.due = up.checked ? m.querySelector('#cDue').value : ''; }
    try{ await bdoc('trips/' + t.id).update({ costs: { [cid || newId('c')]: c ? val : { ...val, at: Date.now(), addedBy: state.me } }, ...(t.currency ? {} : { currency: cur }) }); close(); if(!c && !(isMaybe(t) && !t.keepPlanning && !hasBooking(t) && BOOKING_CATS.includes(val.cat))) toast('Added ' + money(amount, cur)); }   /* else the move to Booked says so */
    catch{ toast('Couldn’t save'); } };
}
/* ---------- when can I go? ----------
   Not "can I afford it" but "when". The trip keeps a rough cost (t.budget: Claude's estimate or your own numbers,
   shared with the book). You keep, privately, what you can put aside and what you've saved: users/<you>/money/<book>,
   a document only you can read. From the two it works out the first date you'll have your share, month by month,
   since flights and hotels cost more in some months. Bookings you've added replace the guesses for their kind, and
   costs marked "not paid yet" are checked against what you'll have put aside by their due date. */
const BLINES = [['flights', '✈️', 'Flights', 'trip'], ['night', '🛏️', 'Stay', 'night'], ['food', '🍽️', 'Food & drink', 'day'], ['around', '🚆', 'Getting around', 'day'], ['fun', '🎟️', 'Things to do', 'day'], ['other', '💳', 'Other', 'trip']];
const LINE_CAT = { flights: ['Flights'], night: ['Stay'], food: ['Food & drink'], around: ['Transport'], fun: ['Activities'], other: ['Shopping', 'Other'] };
const EVERY = { week: ['a week', 7], '2weeks': ['every 2 weeks', 14], month: ['a month', 0] };
function homeCur(){
  const r = ((navigator.language || '').split('-')[1] || '').toUpperCase();
  if(/^(DE|FR|ES|IT|PT|NL|BE|AT|IE|FI|GR|SK|SI|EE|LV|LT|LU|MT|CY|HR)$/.test(r)) return 'EUR';
  return { GB: 'GBP', CA: 'CAD', AU: 'AUD', NZ: 'NZD', JP: 'JPY', MX: 'MXN', CH: 'CHF', IN: 'INR', SE: 'SEK', NO: 'NOK', DK: 'DKK', SG: 'SGD', ZA: 'ZAR', BR: 'BRL' }[r] || 'USD';
}
const round10 = n => n >= 100 ? Math.round(n / 10) * 10 : Math.round(n);
const tripLen = t => { const d = dayKeys(t).length || +t.nDays || tripNeeds(t).days || 3; return { days: d, nights: Math.max(1, d - 1) }; };
const myMoney = t => ((state.money || {}).trips || {})[t.id] || null;
const savedOf = S => Object.values((S && S.log) || {}).reduce((a, x) => a + (x && +x.amt > 0 ? +x.amt : 0), 0);
const goFmt = d => d.toLocaleDateString(undefined, { day: 'numeric', month: 'long', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
const goMonth = d => d.toLocaleDateString(undefined, { month: 'short', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
/* what the trip costs, for a month (0-11) or an average one: each line is the guess, or what's booked if that's more */
function costOf(t, month){
  const B = t.budget; if(!B) return null;
  const { days, nights } = tripLen(t), f = month == null || !Array.isArray(B.months) ? 1 : (+B.months[month] || 1);
  const booked = {};
  if(!t.currency || t.currency === B.cur) for(const c of costList(t)) if(!c.settle){ const k = Object.keys(LINE_CAT).find(x => LINE_CAT[x].includes(c.cat)) || 'other'; booked[k] = (booked[k] || 0) + c.amount; }
  const lines = BLINES.map(([k, ic, label, per]) => { const v = +B[k] || 0, base = per === 'night' ? v * nights : per === 'day' ? v * days : v;
    const fare = k === 'flights' && month != null && v > 0 ? fareFor(t, month) : null;   /* a real fare for that month beats the guess (not when flights were left out) */
    const guess = fare ? fare * Math.max(1, +B.people || 1) : k === 'flights' || k === 'night' ? base * f : base, b = booked[k] || 0;
    return { k, ic, label, per, v, guess, booked: b, total: Math.max(guess, b) }; });
  const total = lines.reduce((a, l) => a + l.total, 0), people = Math.max(1, +B.people || 1);
  return { lines, total, share: total / people, people, days, nights, cur: B.cur || 'USD' };
}
function addPeriod(d, every, n){
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  if(every === 'month'){ const day = x.getDate(); x.setDate(1); x.setMonth(x.getMonth() + n); x.setDate(Math.min(day, new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate())); }
  else x.setDate(x.getDate() + n * (EVERY[every] || EVERY.week)[1]);
  return x;
}
/* paydays from today until a date; today's counts unless you've already put something aside today */
function paydays(S, until){
  const base = fromIso(S.next) || fromIso(todayIso()), today = fromIso(todayIso()), out = [];
  const putToday = Object.values(S.log || {}).some(x => x && x.day === todayIso() && !x.base);
  let n = 0; while(addPeriod(base, S.every, n) < today && n < 5000) n++;
  for(let i = n; out.length < 600; i++){ const d = addPeriod(base, S.every, i); if(d > until) break; if(!(putToday && iso(d) === todayIso())) out.push(d); }
  return out;
}
function goPlan(t){
  const S = myMoney(t), C = costOf(t, null); if(!C || !S || !(+S.amt > 0)) return null;
  const today = fromIso(todayIso()), until = new Date(today.getFullYear() + 4, today.getMonth(), today.getDate());
  const pays = paydays(S, until), saved = savedOf(S), covered = saved;   /* bookings are paid from what you put aside, so they don't add to it */
  const have = d => { let n = 0; for(const p of pays){ if(p > d) break; n++; } return covered + S.amt * n; };
  const byMonth = [...Array(12)].map((_, m) => costOf(t, m).share);
  const cands = [today, ...pays]; for(let i = 1; i <= 48; i++) cands.push(new Date(today.getFullYear(), today.getMonth() + i, 1));
  cands.sort((a, b) => a - b);
  const ok = d => have(d) >= byMonth[d.getMonth()] - 0.5;
  const first = cands.find(ok) || null;
  /* a cheaper month within the year after, if it's worth waiting for */
  let alt = null;
  if(first && Array.isArray(t.budget.months)){
    for(const d of cands){ if(d <= first || d > new Date(first.getFullYear() + 1, first.getMonth(), first.getDate())) continue;
      const save = byMonth[first.getMonth()] - byMonth[d.getMonth()];
      if(ok(d) && save >= Math.max(50, byMonth[first.getMonth()] * 0.1) && (!alt || byMonth[d.getMonth()] < byMonth[alt.getMonth()])) alt = d; } }
  /* a dated trip: will you have it by the first day? */
  let by = null;
  if(t.start && !isMaybe(t)){ const s = fromIso(t.start), need = byMonth[s.getMonth()], n = pays.filter(p => p <= s).length, h = have(s);
    by = { date: s, need, have: h, ok: h >= need - 0.5, per: n ? Math.ceil(Math.max(0, need - covered) / n) : 0 }; }
  /* bills due later that you're paying: will what you've put aside cover each one when it's due? */
  let short = null, cum = 0;
  for(const c of costList(t).filter(c => c.unpaid && c.due && c.due >= todayIso() && c.paidBy === state.me).sort((a, b) => a.due.localeCompare(b.due))){
    cum += c.amount; const d = fromIso(c.due), n = pays.filter(p => p <= d).length, h = saved + S.amt * n;
    if(h < cum - 0.5){ short = { c, have: h, need: cum, more: Math.ceil((cum - h) / Math.max(1, n)) }; break; } }
  return { S, C, saved, covered, first, alt, by, short, need: first ? byMonth[first.getMonth()] : C.share, byMonth, pays };
}
function goCard(t){
  if(tripStarted(t) || isCancelled(t)) return '';
  const w = canWrite(), B = t.budget, S = myMoney(t), C = costOf(t, null), maybe = isMaybe(t);
  const nm = esc(t.destination || t.name || 'this trip');
  if(!B) return `<section class="box gocard" id="gocard"><h3>💰 When can I go?</h3>
    <p class="muted small" style="margin:2px 0 10px">See what ${nm} costs and the date you’ll have it.</p>
    ${w ? `<div class="gorow"><label class="f grow"><span>Flying from</span><input class="inp" id="goFrom" maxlength="60" placeholder="Your city or airport" value="${esc(localStorage.getItem('ns:homeCity') || '')}"></label>
      <label class="f sm"><span>People</span><input class="inp" id="goPpl" type="number" inputmode="numeric" min="1" max="20" value="${Math.max(1, Object.keys(t.people || {}).length)}"></label></div>
      <div class="row" style="margin-top:10px">${state.sample ? (state.goBusy === t.id ? '<button class="btn sea" type="button" id="goAI" disabled><span class="spin"></span> Estimating…</button>' : '<button class="btn sea" type="button" id="goAI">✨ Estimate the cost</button>') : ''}<button class="linkbtn" type="button" id="goOwn">${state.sample ? 'or type your own numbers' : 'Type in what it costs'}</button></div>
      <p class="goerr" id="goErr" role="alert" ${state.goErr && state.goErr.id === t.id ? '' : 'hidden'}>${state.goErr && state.goErr.id === t.id ? esc(state.goErr.msg) : ''}</p>
      ${state.sample ? `<p class="muted small" style="margin:8px 0 0">Claude looks up current flight and hotel prices for ${tripLen(t).days} day${tripLen(t).days === 1 ? '' : 's'} and your places. ${importsNote()}</p>` : ''}`
      : '<p class="muted small" style="margin:0">Someone who can edit this book can add what it costs.</p>'}</section>`;
  const cur = C.cur, P = goPlan(t), edit = state.goEdit === t.id || !S || !(+S.amt > 0);
  const cost = `<div class="gocost"><b>About ${esc(money(round10(C.total), cur))}</b><small>${C.people > 1 ? `for ${C.people} · ${esc(money(round10(C.share), cur))} each · ` : ''}${C.days} day${C.days === 1 ? '' : 's'}</small></div>`;
  const mo = Array.isArray(B.months) ? B.months.map((f, m) => [m, +f]) : null;
  const lo = mo && mo.slice().sort((a, b) => a[1] - b[1])[0], hi = mo && mo.slice().sort((a, b) => b[1] - a[1])[0];
  const mname = m => new Date(2026, m, 1).toLocaleDateString(undefined, { month: 'long' });
  const breakdown = `<details class="gobreak"${edit && S ? ' open' : ''}><summary>What it costs</summary><ul>${C.lines.filter(l => l.total || l.v).map(l => `<li><span>${l.ic} ${esc(l.label)}</span><small>${l.per === 'night' ? `${esc(money(l.v, cur))} a night × ${C.nights}` : l.per === 'day' ? `${esc(money(l.v, cur))} a day × ${C.days}` : ''}${l.booked >= l.guess && l.booked ? `${l.per === 'trip' ? '' : ' · '}booked` : l.booked ? `${l.per === 'trip' ? '' : ' · '}${esc(money(l.booked, cur))} booked so far` : ''}</small><b>${esc(money(round10(l.total), cur))}</b></li>`).join('')}</ul>
    <p class="muted small" style="margin:6px 0 0">${B.note ? esc(wholeNote(B.note, 260)) + ' ' : ''}${lo && hi && hi[1] - lo[1] >= 0.1 ? `Flights and hotels cost least in ${esc(mname(lo[0]))} and most in ${esc(mname(hi[0]))}. ` : ''}${B.est ? 'Estimated by Claude: rough, so check before you book.' : ''}</p>
    ${w ? '<button class="linkbtn" type="button" id="goNums" style="margin-top:6px">Change the numbers</button>' : ''}</details>`;
  if(edit){ const S0 = S || {};
    return `<section class="box gocard" id="gocard"><h3>💰 When can I go?</h3>${cost}${breakdown}
    <form id="goSave" class="goform" novalidate><b>What can you put aside?</b>
      <div class="gorow"><label class="f grow"><span>Amount (${esc(cur)})</span><input class="inp" id="goAmt" type="number" inputmode="decimal" min="1" step="1" placeholder="e.g. 50" value="${S0.amt ? esc(String(S0.amt)) : ''}"></label>
        <label class="f grow"><span>How often</span><select class="inp" id="goEvery">${Object.entries(EVERY).map(([k, [l]]) => `<option value="${k}"${(S0.every || 'week') === k ? ' selected' : ''}>${esc(l[0].toUpperCase() + l.slice(1))}</option>`).join('')}</select></label></div>
      <div class="gorow"><label class="f grow"><span>Next payday</span><input class="inp" id="goNext" type="date" value="${esc(S0.next && S0.next >= todayIso() ? S0.next : todayIso())}"></label>
        <label class="f grow"><span>Saved so far</span><input class="inp" id="goHave" type="number" inputmode="decimal" min="0" step="1" placeholder="0" value="${S ? esc(String(Math.round(savedOf(S)))) : ''}"></label></div>
      <div class="row"><button class="btn primary" type="submit">Show me when</button>${S && S.amt ? '<button class="btn ghost" type="button" id="goX">Cancel</button>' : ''}</div>
      <p class="muted small" style="margin:0">Only you see what you put aside.</p></form></section>`; }
  const S1 = P.S, every = EVERY[S1.every] || EVERY.week, nextPay = P.pays[0];
  let ans, sub = '';
  if(P.by){ ans = P.by.ok ? `You’ll have it by <b>${esc(goFmt(P.by.date))}</b> ✓` : `<b>${esc(money(round10(P.by.need - P.by.have), cur))} short</b> by ${esc(goFmt(P.by.date))}`;
    if(!P.by.ok) sub = P.by.per ? `Put aside ${esc(money(P.by.per, cur))} ${esc(every[0])} to be ready in time.` : 'The trip is too soon to save the rest from paydays.'; }
  else if(!P.first) ans = 'More than 4 years at this rate: try putting more aside';
  else if(iso(P.first) === todayIso()) ans = 'You have enough now. <b>You can go!</b>';
  else ans = `You can go from <b>${esc(goFmt(P.first))}</b>`;
  const target = P.by ? P.by.need : P.need, pct = Math.max(2, Math.min(100, Math.round(P.covered / Math.max(1, target) * 100)));
  const lines = [];
  if(!P.by && P.first && S1.first && S1.first !== iso(P.first)){ const wk = Math.round((fromIso(S1.first) - P.first) / 6048e5);
    if(wk >= 1) lines.push(`🎉 Ahead of plan: that’s ${wk} week${wk === 1 ? '' : 's'} earlier than when you started.`);
    else if(wk <= -1) lines.push(`Behind plan by ${-wk} week${wk === -1 ? '' : 's'}. Add what you’ve put aside to catch up.`); }
  if(!P.by && P.alt) lines.push(`Or wait until ${esc(goMonth(P.alt))}: about ${esc(money(round10(P.need - P.byMonth[P.alt.getMonth()]), cur))} less${C.people > 1 ? ' each' : ''}.`);
  if(P.short) lines.push(`⚠️ ${esc(P.short.c.what || 'A payment')} is due ${esc(fmt(P.short.c.due, { day: 'numeric', month: 'short' }))}, and you’ll have ${esc(money(Math.round(P.short.have), cur))} put aside by then. Add ${esc(money(P.short.more, cur))} ${esc(every[0])} to cover it.`);
  return `<section class="box gocard" id="gocard"><h3>💰 ${P.by ? 'Saving for it' : 'When can I go?'}</h3>
    <p class="goans">${ans}</p>${sub ? `<p class="muted small" style="margin:0">${sub}</p>` : ''}
    <div class="gobar" role="img" aria-label="${pct}% saved"><span style="width:${pct}%"></span></div>
    <small class="muted">${esc(money(Math.round(P.covered), cur))} of ${esc(money(round10(target), cur))}${C.people > 1 ? ' (your share)' : ''} · ${esc(money(S1.amt, cur))} ${esc(every[0])}${nextPay ? iso(nextPay) === todayIso() ? ' · payday today' : ` · next ${esc(fmt(iso(nextPay), { weekday: 'short', day: 'numeric', month: 'short' }))}` : ''}</small>
    ${lines.map(l => `<p class="small" style="margin:6px 0 0">${l}</p>`).join('')}
    <div class="row" style="margin-top:12px"><button class="btn primary" type="button" id="goAdd">＋ Add to savings</button></div>
    ${cost.replace('gocost', 'gocost small')}${breakdown}
    <p class="small" style="margin:8px 0 0"><button class="linkbtn" type="button" id="goChange">Change what I put aside</button>${state.push === 'on' ? ` · <label class="row small" style="display:inline-flex;gap:6px"><input type="checkbox" id="goRemind"${S1.remind ? ' checked' : ''}> 🔔 Remind me on payday</label>` : ''}</p></section>`;
}
/* ---------- flight prices: the cheapest month, and an alert when the price drops ----------
   Real round-trip fares from Aviasales (Travelpayouts), from your city to the trip's destination, per person:
   the cheapest in each of the next 12 months, and for the trip's dates. They're kept on the trip (t.fares), so everyone
   in the book sees them and "When can I go?" uses them for the flights. "Tell me if it drops" is yours alone: the server
   looks the price up once a day and sends a phone alert when it falls 5% or more. Hidden until the server has the key. */
const faresApi = () => window.NextStopWeb && window.NextStopWeb.fares;
function faresOnNow(){
  const api = faresApi(); if(!api) return false;
  if(state.faresOn === undefined){ state.faresOn = null; api.on().then(on => { state.faresOn = !!on; schedule(); }).catch(() => { state.faresOn = false; }); }
  return !!state.faresOn;
}
const fareMonthName = (m, long) => { const d = new Date(+m.slice(0, 4), +m.slice(5, 7) - 1, 1); return d.toLocaleDateString(undefined, { month: long ? 'long' : 'short', ...(long && d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) }); };
/* the fare for a month index (0-11), the next time that month comes round, in the budget's currency */
/* Claude's note on an estimate, cut to whole sentences (or whole words and "…"), never mid-word. Older notes were cut at 200 characters. */
function wholeNote(n, max){
  n = String(n || '').replace(/\s+/g, ' ').trim(); if(!n) return '';
  const cut = n.length > max ? n.slice(0, max) : n; if(n.length <= max && /[.!?)”"]$/.test(n)) return n;
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '), /[.!?]$/.test(cut) ? cut.length - 1 : -1);
  if(end > 30) return cut.slice(0, end + 1);
  const sp = cut.lastIndexOf(' '); return (sp > 30 ? cut.slice(0, sp) : cut).replace(/[\s,;:–-]+$/, '') + '…';
}
function fareFor(t, month){
  const F = t.fares, B = t.budget; if(!F || !Array.isArray(F.months) || (B && B.cur && F.cur !== B.cur)) return null;
  const now = new Date(), y = now.getMonth() > month ? now.getFullYear() + 1 : now.getFullYear();
  const key = y + '-' + String(month + 1).padStart(2, '0'), f = F.months.find(x => x.m === key);
  return f ? f.price : null;
}
const fareTo = t => { const c = new Map(); for(const it of Object.values(t.items || {})){ const p = it && it.placeId && byId(it.placeId); if(p && p.city && kindOf(p) !== 'Stay') c.set(p.city, (c.get(p.city) || 0) + 1); }
  const cities = [...c].sort((a, b) => b[1] - a[1]).map(x => x[0]), first = (t.items && Object.values(t.items).map(it => it && it.placeId && byId(it.placeId)).find(Boolean)) || {};
  return [...new Set([t.destination, ...cities.slice(0, 2), first.country].filter(Boolean).map(String))]; };
const fareDates = t => !isCancelled(t) && fromIso(t.start) && fromIso(t.end) && t.end > t.start && t.start >= todayIso() ? { depart: t.start, ret: t.end } : null;
function fareBox(t){
  if(isCancelled(t) || tripStarted(t) || !faresOnNow()) return '';
  const w = canWrite(), F = t.fares, D = fareDates(t), cur = (t.budget && t.budget.cur) || t.currency || homeCur();
  const from = (F && F.from && F.from.name) || (t.budget && t.budget.from) || localStorage.getItem('ns:homeCity') || '';
  const busy = state.fareBusy === t.id;
  const ask = `<form class="fareask" id="fareAsk" novalidate><label class="f grow"><span>Flying from</span><input class="inp" id="fareFrom" maxlength="60" placeholder="Your city or airport" value="${esc(from)}"></label>
    <button class="btn sea" type="submit"${busy ? ' disabled' : ''}>${busy ? '<span class="spin"></span> Looking…' : F ? 'Check again' : '✈️ Check flight prices'}</button></form>`;
  if(!F || !Array.isArray(F.months)) return `<section class="box farecard" id="farecard"><h3>✈️ Flight prices</h3>
    <p class="muted small" style="margin:2px 0 10px">Real round-trip fares to ${esc(t.destination || t.name || 'this trip')}: the cheapest month to go${D ? ' and the price for your dates' : ''}, and an alert if it drops.</p>
    ${w ? ask : '<p class="muted small" style="margin:0">Someone who can edit this book can look up flight prices.</p>'}
    ${fareErrHTML(t)}</section>`;
  const months = F.months.filter(x => x.m >= todayIso().slice(0, 7)), lo = months.slice().sort((a, b) => a.price - b.price)[0];
  const max = Math.max(...months.map(x => x.price), 1), pick = (state.fareMonth || {})[t.id] || (lo && lo.m);
  const W = state.fareWatch && state.fareWatch[t.id], watching = W && W.o;
  const bars = months.length ? `<ol class="farebars" aria-label="Cheapest round trip each month">${months.map(x => `<li><button type="button" data-faremonth="${esc(x.m)}" class="${x === lo ? 'lo' : ''}${x.m === pick && !D ? ' on' : ''}" aria-label="${esc(fareMonthName(x.m, true))}: ${esc(money(x.price, F.cur))}">
      <span class="fb" style="height:${Math.max(12, Math.round(x.price / max * 100))}%"></span><b>${esc(money(x.price, F.cur).replace(/\.00$/, ''))}</b><small>${esc(fareMonthName(x.m))}</small></button></li>`).join('')}</ol>` : '<p class="muted small">No recent prices for this route by month.</p>';
  const sel = months.find(x => x.m === pick);
  const dl = F.dates && D && F.dates.depart === D.depart ? F.dates : null;
  const stops = n => n == null ? '' : n === 0 ? ' · nonstop' : ` · ${n} stop${n === 1 ? '' : 's'}`;
  const target = D ? (dl ? { what: 'for your dates', price: dl.price } : null) : sel ? { what: 'in ' + fareMonthName(sel.m, true), price: sel.price } : null;
  const watchLine = watching ? `<div class="farewatch on"><span>🔔 <b>Watching ${W.depart ? 'your dates' : esc(fareMonthName(W.month, true))}</b>: ${esc(money(W.first, W.cur))} when you started${W.last != null && W.last !== W.first ? `, ${esc(money(W.last, W.cur))} now` : ''}${W.checked ? ` · checked ${esc(fmt(String(W.checked).slice(0, 10), { day: 'numeric', month: 'short' }))}` : ''}.${state.push === 'on' ? ' We’ll tell you on this phone if it drops 5% or more.' : ''}</span><button class="btn small ghost" type="button" id="fareUnwatch">Stop</button></div>
      ${state.push !== 'on' ? `<p class="muted small" style="margin:4px 0 0">${state.push === 'install' ? 'To get the alert as a notification, add Next Stop to your Home Screen, then turn on alerts.' : state.push === 'denied' ? 'Notifications are blocked for Next Stop, so check back here: the price updates every day.' : state.push === 'off' ? '<button class="linkbtn" type="button" id="farePush">Turn on alerts on this phone</button> to get a notification when it drops.' : 'This browser can’t show notifications, so check back here: the price updates every day.'}</p>` : ''}`
    : target ? `<button class="btn small" type="button" id="fareWatch">🔔 Tell me if ${D ? 'it' : esc(fareMonthName(sel.m, true))} drops</button>` : '';
  return `<section class="box farecard" id="farecard"><h3>✈️ Flight prices</h3>
    <p class="small" style="margin:2px 0 8px"><b>${esc(F.from.name)}</b> (${esc(F.from.code)}) → <b>${esc(F.to.name)}</b> (${esc(F.to.code)}) · round trip, per person, ${F.nights} night${F.nights === 1 ? '' : 's'}</p>
    ${D ? `<div class="faredates">${dl ? `<span>For your dates (${esc(fmt(D.depart, { day: 'numeric', month: 'short' }))} – ${esc(fmt(D.ret, { day: 'numeric', month: 'short' }))}): <b>${esc(money(dl.price, F.cur))}</b>${esc(stops(dl.transfers))}</span>${dl.url ? `<a class="btn small primary" href="${esc(dl.url)}" target="_blank" rel="noopener sponsored">See these flights ›</a>` : ''}` : '<span class="muted">No recent prices for your exact dates. The months below show what it usually costs.</span>'}</div>` : ''}
    ${lo ? `<p class="farelo">Cheapest month: <b>${esc(fareMonthName(lo.m, true))}</b>, from ${esc(money(lo.price, F.cur))}${lo.url ? ` · <a href="${esc(lo.url)}" target="_blank" rel="noopener sponsored">See flights ›</a>` : ''}</p>` : ''}
    ${bars}
    ${sel && !D && sel !== lo && sel.url ? `<p class="small" style="margin:6px 0 0">${esc(fareMonthName(sel.m, true))}: from ${esc(money(sel.price, F.cur))}${esc(stops(sel.transfers))} · <a href="${esc(sel.url)}" target="_blank" rel="noopener sponsored">See flights ›</a></p>` : ''}
    <div class="row" style="margin-top:10px">${watchLine}</div>
    <p class="muted small" style="margin:10px 0 0">Prices from searches on Aviasales in the last couple of days; the link shows today’s price. Looked up ${esc(fmt(iso(new Date(F.at || Date.now())), { day: 'numeric', month: 'short' }))}${F.cur !== cur ? ` in ${esc(F.cur)}` : ''}. Next Stop may earn a small commission if you book.</p>
    ${w ? `<details class="fareagain"><summary>Change where you fly from</summary>${ask}</details>` : ''}
    ${fareErrHTML(t)}</section>`;
}
/* A message under the flight-price form, with an optional link (a live search when there are no saved prices) */
const fareErrInner = E => esc(E.msg) + (E.link ? ` <a href="${esc(E.link.href)}" target="_blank" rel="noopener sponsored">${esc(E.link.text)}</a>` : '');
const fareErrHTML = t => { const E = state.fareErr && state.fareErr.id === t.id ? state.fareErr : null; return `<p class="goerr" id="fareErr" role="alert" ${E ? '' : 'hidden'}>${E ? fareErrInner(E) : ''}</p>`; };
function fareErr(msg, t, link){ state.fareErr = msg && t ? { id: t.id, msg, link: link || null } : null; const e = $('#fareErr'); if(!e){ if(msg) toast(msg); return; } e.innerHTML = state.fareErr ? fareErrInner(state.fareErr) : ''; e.hidden = !msg; }
async function lookFares(t, from){
  const api = faresApi(); if(!api) return;
  fareErr('');
  from = String(from || '').trim().slice(0, 60); if(!from){ fareErr('Enter the city or airport you’d fly from.', t); const f = $('#fareFrom'); if(f) f.focus(); return; }
  try{ localStorage.setItem('ns:homeCity', from); }catch{}
  const D = fareDates(t), cur = (t.budget && t.budget.cur) || t.currency || homeCur();
  state.fareBusy = t.id; render();
  let out; try{ out = await api.look({ from, to: fareTo(t), nights: tripLen(t).nights, cur, ...(D || {}) }); }
  catch(e){ state.fareBusy = null; render(); fareErr(claudeErr(e), t); return; }
  state.fareBusy = null;
  if(!out || out.on === false){ state.faresOn = false; render(); toast('Flight prices aren’t available right now'); return; }
  if(out.error){ render(); fareErr(out.error === 'from' ? `Couldn’t find an airport for “${from}”. Try the nearest big city, or its airport code.` : out.error === 'same' ? 'That’s where the trip is. Enter the city you’d fly from.' : `Couldn’t find an airport for ${t.destination || 'this trip'}. Add the trip’s main city to its destination (Edit trip) and try again.`, t); return; }
  if(!(out.months || []).length && !out.dates){ render();   /* Aviasales keeps only fares people searched lately: a quiet route has none, though its flights exist */
    fareErr(`Aviasales has no saved fares from ${out.from.name} to ${out.to.name} yet. It only keeps prices people searched in the last few days, so smaller airports often have none, but the flights are there.`, t,
      /^https:\/\/www\.aviasales\.com\//.test(out.search || '') ? { href: out.search, text: `Search ${out.from.name} → ${out.to.name} live ›` } : null); return; }
  const fares = { from: out.from, to: out.to, cur: out.cur, nights: out.nights, at: Date.now(), months: (out.months || []).slice(0, 12), dates: out.dates ? { ...out.dates, depart: D ? D.depart : out.dates.depart } : null };
  try{ await bdoc('trips/' + t.id).update({ fares }); toast(out.months.length ? 'Flight prices are in' : 'Price for your dates is in'); }
  catch{ fareErr('Couldn’t save the prices. Check your connection and try again.', t); }
}
async function loadFareWatch(t){
  const api = faresApi(); if(!api || !state.faresOn) return;
  state.fareWatch = state.fareWatch || {};
  if(t.id in state.fareWatch) return;
  state.fareWatch[t.id] = null;
  try{ state.fareWatch[t.id] = (await api.watch.get(t.id)) || null; schedule(); }catch{ delete state.fareWatch[t.id]; }
}
function wireFares(t){
  const card = $('#farecard'); if(!card) return;
  loadFareWatch(t);
  const form = $('#fareAsk'); if(form) form.onsubmit = e => { e.preventDefault(); lookFares(t, $('#fareFrom').value); };
  $$('[data-faremonth]').forEach(b => b.onclick = () => { state.fareMonth = { ...(state.fareMonth || {}), [t.id]: b.dataset.faremonth }; render(); });
  const W = $('#fareWatch'); if(W) W.onclick = async () => {
    const F = t.fares, D = fareDates(t), pick = (state.fareMonth || {})[t.id] || ((F.months || []).slice().sort((a, b) => a.price - b.price)[0] || {}).m;
    const m = D ? null : (F.months || []).find(x => x.m === pick), dl = D && F.dates;
    if(!m && !dl) return;
    W.disabled = true;
    try{ state.fareWatch[t.id] = await faresApi().watch.set(t.id, { o: F.from.code, d: F.to.code, o_name: F.from.name, d_name: F.to.name, cur: F.cur, nights: F.nights,
        ...(D ? { depart: D.depart, ret: D.ret, price: dl.price, url: dl.url } : { month: m.m, price: m.price, url: m.url }) }); }
    catch(e){ W.disabled = false; toast(e.message === 'too_many' ? 'You’re watching the most prices allowed. Stop one first.' : 'Couldn’t start watching: ' + (e.message || 'try again')); return; }
    if(state.push === 'off'){ try{ await window.NextStopWeb.push.enable(); state.push = 'on'; syncAlerts(true); }catch{ state.push = await window.NextStopWeb.push.state().catch(() => 'off'); } }
    toast(state.push === 'on' ? 'Watching. We’ll tell you if it drops.' : 'Watching. Check back here: the price updates every day.'); render(); };
  const un = $('#fareUnwatch'); if(un) un.onclick = async () => { un.disabled = true;
    try{ await faresApi().watch.off(t.id); state.fareWatch[t.id] = null; toast('Stopped watching'); }catch{ un.disabled = false; toast('Couldn’t stop it. Try again.'); return; } render(); };
  const pu = $('#farePush'); if(pu) pu.onclick = async () => { try{ await window.NextStopWeb.push.enable(); state.push = 'on'; syncAlerts(true); toast('Alerts are on for this phone'); }catch(e){ state.push = await window.NextStopWeb.push.state().catch(() => 'off'); toast(e && e.code === 'denied' ? 'Notifications weren’t allowed. You can allow them in your settings.' : 'Couldn’t turn them on'); } render(); };
}
async function saveMoney(tid, val){
  const all = { ...(state.money || {}), trips: { ...((state.money || {}).trips || {}) } };
  if(val === null) delete all.trips[tid]; else all.trips[tid] = val;
  state.money = all; schedule();
  await state.db.doc('users/' + state.me + '/money/' + state.book).set(all);
}
function wireGoCard(t){
  const card = $('#gocard'); if(!card) return;
  const ai = $('#goAI'), own = $('#goOwn');
  const people = () => Math.max(1, Math.min(20, +($('#goPpl') || {}).value || 1));
  const from = () => { const v = (($('#goFrom') || {}).value || '').trim().slice(0, 60); try{ localStorage.setItem('ns:homeCity', v); }catch{} return v; };
  if(ai) ai.onclick = () => estimateCost(t, from(), people(), ai);
  if(own) own.onclick = () => costNumbers(t, { people: people(), from: from() });
  const nums = $('#goNums'); if(nums) nums.onclick = () => costNumbers(t);
  const form = $('#goSave');
  if(form){ const x = $('#goX'); if(x) x.onclick = () => { state.goEdit = null; render(); };
    form.onsubmit = async e => { e.preventDefault();
      const amt = Math.round(parseFloat($('#goAmt').value) * 100) / 100; if(!(amt > 0) || amt > 1e6){ toast('Enter how much you can put aside'); $('#goAmt').focus(); return; }
      const have = Math.max(0, Math.round((parseFloat($('#goHave').value) || 0) * 100) / 100), S = myMoney(t) || {};
      const log = Math.abs(have - savedOf(S)) < 0.005 && S.log ? S.log : have ? { base: { amt: have, day: todayIso(), base: true } } : {};
      const val = { every: $('#goEvery').value, amt, next: $('#goNext').value || todayIso(), log, remind: !!S.remind };
      state.goEdit = null;
      const tmp = { ...(state.money || {}), trips: { ...((state.money || {}).trips || {}), [t.id]: val } }, keep = state.money; state.money = tmp;
      const plan = goPlan(t); state.money = keep;
      if(plan && plan.first) val.first = iso(plan.first);
      try{ await saveMoney(t.id, val); }catch{ toast('Couldn’t save'); } }; }
  const ch = $('#goChange'); if(ch) ch.onclick = () => { state.goEdit = t.id; render(); requestAnimationFrame(() => { const a = $('#goAmt'); if(a) a.focus(); }); };
  const rm = $('#goRemind'); if(rm) rm.onchange = () => { const S = myMoney(t); if(S) saveMoney(t.id, { ...S, remind: rm.checked }).then(() => toast(rm.checked ? 'We’ll remind you on payday' : 'Payday reminders off')).catch(() => toast('Couldn’t save')); };
  const add = $('#goAdd'); if(add) add.onclick = () => {
    const S = myMoney(t); if(!S) return; const cur = (t.budget || {}).cur || 'USD';
    const m = document.createElement('div'); m.className = 'modal';
    m.innerHTML = `<form class="panel" role="dialog" aria-modal="true" aria-label="Add to savings" novalidate><h3>＋ Add to savings</h3>
      <label class="f"><span>How much did you put aside? (${esc(cur)})</span><input class="inp" id="gaAmt" type="number" inputmode="decimal" min="0" step="1" value="${esc(String(S.amt))}"></label>
      <p class="muted small" style="margin:0">Saved so far: ${esc(money(Math.round(savedOf(S)), cur))}</p>
      <div class="row"><button class="btn primary" type="submit">Add</button><button class="btn" type="button" data-n>Cancel</button></div></form>`;
    document.body.append(m);
    const close = () => m.remove(); m.onclick = e => { if(e.target === m || e.target.closest('[data-n]')) close(); };
    const inp = m.querySelector('#gaAmt'); inp.focus(); inp.select();
    m.querySelector('form').onsubmit = async e => { e.preventDefault(); const a = Math.round(parseFloat(inp.value) * 100) / 100;
      if(!(a > 0) || a > 1e6){ toast('Enter the amount'); return; }
      const id = newId('s'), before = goPlan(t);
      close();
      try{ await saveMoney(t.id, { ...S, log: { ...(S.log || {}), [id]: { amt: a, day: todayIso() } } }); }catch{ toast('Couldn’t save'); return; }
      const after = goPlan(t), moved = before && after && before.first && after.first && after.first < before.first;
      toast(`Added ${money(a, cur)}${moved ? ' · you can go from ' + goFmt(after.first) : ''}`, { label: 'Undo', fn: () => { const S2 = myMoney(t); if(!S2) return; const log = { ...(S2.log || {}) }; delete log[id]; saveMoney(t.id, { ...S2, log }); } }); }; };
}
/* what a web search with Claude costs you, in words: it uses one of the week's place imports */
function importsNote(){
  const I = (window.NextStopWeb && window.NextStopWeb.imports && window.NextStopWeb.imports()) || {};
  if(I.unlimited) return '';
  return typeof I.left === 'number' ? `Uses 1 of your ${I.limit || 10} free place imports this week (${I.left} left).` : 'Uses 1 of your free place imports this week.';
}
/* a problem with the estimate stays in the card until the next try, so it can't be missed */
function goErr(msg, t){ state.goErr = msg && t ? { id: t.id, msg } : null; const e = $('#goErr'); if(!e){ if(msg) toast(msg); return; } e.textContent = msg || ''; e.hidden = !msg; }
/* Claude's estimate: current prices from the web where it helps, in your home currency, for the whole group */
async function estimateCost(t, from, people, btn){
  goErr('');
  if(!from){ goErr('Enter where you’re flying from, so flights can be included.', t); const f = $('#goFrom'); if(f) f.focus(); return; }
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span> Estimating…'; state.goBusy = t.id;
  const reset = msg => { state.goBusy = null; btn = $('#goAI') || btn; btn.disabled = false; btn.textContent = '✨ Estimate the cost'; goErr(msg, t); };
  const { days, nights } = tripLen(t), cur = t.currency || homeCur();
  const places = [...new Set(Object.values(t.items || {}).map(it => it && it.placeId).filter(Boolean))].map(byId).filter(Boolean).slice(0, 40);
  const prompt = `Estimate what this trip will cost, for someone saving up for it in a travel app.
Trip: ${t.name || ''}${t.destination ? ' to ' + t.destination : ''}. ${days} days, ${nights} nights. ${people} ${people === 1 ? 'person' : 'people'} travelling together. Flying from: ${from}.
${t.start ? 'Dates: ' + t.start + ' to ' + (t.end || t.start) + '.' : 'No dates yet.'}
Places they want to see: ${places.map(p => `${p.title} (${kindOf(p)}${p.city ? ', ' + p.city : ''}${p.cost ? ', ' + p.cost : ''})`).join('; ') || 'none listed yet'}.
Assume mid-range choices: a well-reviewed 3-star hotel or apartment for the group, a mix of casual and sit-down meals, public transport (or a rental car if the places are far apart), and tickets for the places listed. Search the web for current prices where it helps, above all round-trip economy flights from the home city and hotel prices.
All amounts in ${cur}, whole numbers, for the whole group of ${people}.
Return ONLY JSON: {"flights": round-trip flights for everyone, "night": one night's stay for the group, "food": food and drink a day for the group, "around": getting around a day for the group, "fun": tickets and activities a day for the group, "other": anything else for the whole trip (travel insurance, visas, airport transfers), "months": [12 numbers for January to December: how flight and hotel prices that month compare with the yearly average, where 1 is average, like 0.85 or 1.3], "note": "one short sentence on what you assumed"}`;
  let out; try{ out = await state.sample.json(prompt, { web: true, importId: newImportId(), maxSearch: 3, maxFetch: 1, effort: 'low', nudge: false }); }
  catch(e){ reset(claudeErr(e)); return; }
  const num = x => { const n = Math.round(+x); return isFinite(n) && n >= 0 && n < 1e7 ? n : 0; };
  const B = { cur, people, from, est: true, at: Date.now() };
  for(const [k] of BLINES) B[k] = num(out && out[k]);
  const mo = out && Array.isArray(out.months) && out.months.length === 12 ? out.months.map(Number) : null;
  if(mo && mo.every(f => isFinite(f) && f >= 0.4 && f <= 3)){ const avg = mo.reduce((a, f) => a + f, 0) / 12; B.months = mo.map(f => Math.round(f / avg * 100) / 100); }
  B.note = wholeNote(String((out && out.note) || '').trim(), 260);
  if(!BLINES.some(([k]) => B[k])){ reset('Claude’s estimate couldn’t be used. Try again, or type your own numbers.'); return; }
  state.goBusy = null;
  try{ await bdoc('trips/' + t.id).update({ budget: B }); toast('Estimated. Now, what can you put aside?'); requestAnimationFrame(() => { const a = $('#goAmt'); if(a) a.focus(); }); }
  catch{ reset('Couldn’t save the estimate. Check your connection and try again.'); }
}
/* your own numbers, or Claude's changed */
function costNumbers(t, first){
  const B = t.budget || { cur: t.currency || homeCur(), ...(first || {}) }, { days, nights } = tripLen(t);
  const m = document.createElement('div'); m.className = 'modal';
  m.innerHTML = `<form class="panel" role="dialog" aria-modal="true" aria-label="What it costs" novalidate><h3>What it costs</h3>
    <p class="muted small" style="margin:0">For everyone going, in ${days} day${days === 1 ? '' : 's'} and ${nights} night${nights === 1 ? '' : 's'}. Leave out what you don’t need.</p>
    <div class="formgrid">${BLINES.map(([k, ic, label, per]) => `<label class="f"><span>${ic} ${esc(label)}${per === 'night' ? ' a night' : per === 'day' ? ' a day' : ''}</span><input class="inp" data-bl="${k}" type="number" inputmode="decimal" min="0" step="1" placeholder="0" value="${B[k] ? esc(String(B[k])) : ''}"></label>`).join('')}</div>
    <div class="formgrid"><label class="f"><span>People going</span><input class="inp" id="bnP" type="number" inputmode="numeric" min="1" max="20" value="${Math.max(1, +B.people || 1)}"></label>
      <label class="f"><span>Currency</span><select class="inp" id="bnC">${[...new Set([B.cur || 'USD', ...CURRENCIES])].map(c => `<option${c === (B.cur || 'USD') ? ' selected' : ''}>${c}</option>`).join('')}</select></label></div>
    <div class="row"><button class="btn primary" type="submit">Save</button>${t.budget ? '<button class="btn ghost danger" type="button" id="bnDel">Remove</button>' : ''}<button class="btn" type="button" data-n>Cancel</button></div></form>`;
  document.body.append(m);
  const close = () => m.remove(); m.onclick = e => { if(e.target === m || e.target.closest('[data-n]')) close(); };
  m.querySelector('[data-bl]').focus();
  const del = m.querySelector('#bnDel'); if(del) del.onclick = () => { close(); bdoc('trips/' + t.id).update({ budget: { __delete__: true } }).catch(() => toast('Couldn’t remove it')); };
  m.querySelector('form').onsubmit = async e => { e.preventDefault();
    const val = { cur: m.querySelector('#bnC').value, people: Math.max(1, Math.min(20, +m.querySelector('#bnP').value || 1)) };
    for(const i of m.querySelectorAll('[data-bl]')){ const n = Math.round(parseFloat(i.value) || 0); val[i.dataset.bl] = n > 0 && n < 1e7 ? n : 0; }
    if(!BLINES.some(([k]) => val[k])){ toast('Add at least one cost'); return; }
    close();
    try{ await bdoc('trips/' + t.id).update({ budget: t.budget ? { ...val, est: false } : { ...val, from: (first || {}).from || '', at: Date.now() } }); }catch{ toast('Couldn’t save'); } };
}
/* payday reminders and bills due, for the alerts on this phone */
function moneyAlerts(t, until){
  const out = [], now = Date.now(), at9 = d => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 9, 0); return x; };
  if(isCancelled(t)) return out;
  const S = myMoney(t), P = S && S.remind && !tripStarted(t) ? goPlan(t) : null;
  if(P && !(P.by ? P.by.ok && P.covered >= P.by.need : P.first && iso(P.first) === todayIso())){ const cur = P.C.cur;
    for(const d of P.pays){ const at = at9(d); if(at.getTime() > until) break; if(at.getTime() < now - 60000) continue;
      out.push({ at: at.toISOString(), tag: ('pay-' + t.id + '-' + iso(d)).slice(0, 80), url: `#/t/${t.id}/costs`, title: `💰 Payday: ${money(S.amt, cur)} towards ${t.name || 'your trip'}`,
        body: P.by ? `Put it aside and tap “Add to savings” to stay on track for ${goFmt(P.by.date)}.` : P.first ? `Put it aside and tap “Add to savings”. You’re on track to go from ${goFmt(P.first)}.` : 'Put it aside and tap “Add to savings”.' }); } }
  for(const c of costList(t)){ if(!c.unpaid || !c.due || c.paidBy !== state.me) continue;
    const d = fromIso(c.due); if(!d) continue; let at = at9(new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1)), when = 'tomorrow';
    if(at.getTime() < now - 60000){ at = at9(d); when = 'today'; } if(at.getTime() < now - 60000 || at.getTime() > until) continue;
    out.push({ at: at.toISOString(), tag: ('due-' + t.id + '-' + c.cid).slice(0, 80), url: `#/t/${t.id}/costs`, title: `${c.what || 'A payment'} is due ${when}`,
      body: `${money(c.amount, tripCur(t))} for ${t.name || 'your trip'}. Tap “Paid” on Costs once it’s paid.` }); }
  return out;
}
/* ---------- on the day: one stop at a time ---------- */
let wake = null;
async function keepAwake(){ try{ if(!wake && navigator.wakeLock) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); } }catch{} }
function releaseWake(){ if(wake){ wake.release().catch(() => {}); wake = null; } }
document.addEventListener('visibilitychange', () => { if(!document.hidden && route()[2] === 'go') keepAwake(); });
/* ---------- day planner ----------
   Each trip item can have a start (time), an end, and booking details (booked, conf, link). Places without an end
   last as long as their "time needed" says. Travel between stops is estimated from the map positions. */
const hm = s => { const m = /^(\d{2}):(\d{2})$/.exec(s || ''); return m ? +m[1] * 60 + +m[2] : null; };
const hhmm = n => { n = ((Math.round(n) % 1440) + 1440) % 1440; return String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0'); };
const fmtM = m => { m = Math.round(m); if(m < 60) return m + ' min'; const h = Math.floor(m / 60), r = m % 60; return h + ' hr' + (r ? ' ' + r + ' min' : ''); };
const ceil5 = m => Math.ceil(m / 5) * 5;
/* "2 hours", "1-2 hours", "45 minutes", "1 hour 30 minutes", "half day" → minutes */
function durMins(s){
  s = String(s || '').toLowerCase(); if(!s) return null;
  if(/full[- ]?day|all[- ]?day|whole day|\b\d+\s*(days?|nights?)\b/.test(s)) return 480;
  if(/half[- ]?day/.test(s)) return 240;
  const N = '(\\d+(?:[.,]\\d+)?)', U = '(h|hrs?|hours?|m|mins?|minutes?)\\b', num = x => parseFloat(x.replace(',', '.'));
  const r = new RegExp(N + '\\s*(?:-|–|—|to)\\s*' + N + '\\s*' + U).exec(s);
  if(r){ const v = (num(r[1]) + num(r[2])) / 2; return Math.min(720, Math.round(r[3][0] === 'h' ? v * 60 : v)); }
  let tot = 0; const h = new RegExp(N + '\\s*(?:h|hrs?|hours?)\\b').exec(s), m = new RegExp(N + '\\s*(?:m|mins?|minutes?)\\b').exec(s);
  if(h) tot += num(h[1]) * 60; if(m) tot += num(m[1]);
  return tot > 0 ? Math.min(720, Math.round(tot)) : null;
}
function itemMins(it, p){ const s = hm(it.time), e = hm(it.end); if(s != null && e != null){ const d = e - s; return d > 0 ? d : d + 1440; } return p ? (durMins(p.duration) ?? 60) : 0; }
/* A rough guess, not directions: straight-line distance stretched for real roads, walked if it's short */
function travel(a, b){
  if(!hasXY(a) || !hasXY(b)) return null;
  const R = 6371, r = x => x * Math.PI / 180, dl = r(b.lat - a.lat), dn = r(b.lng - a.lng);
  const km = 2 * R * Math.asin(Math.sqrt(Math.sin(dl / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dn / 2) ** 2)) * 1.3;
  if(km < 0.15) return { mins: 0, km, mode: 'here' };
  if(km <= 2) return { mins: Math.max(2, Math.round(km / 4.5 * 60)), km, mode: 'walk' };
  const mins = km / (km < 15 ? 25 : km < 60 ? 45 : 70) * 60 + 5;
  return { mins: mins > 10 ? ceil5(mins) : Math.round(mins), km, mode: 'drive' };
}
const travelText = tr => `${tr.mode === 'walk' ? '🚶' : '🚗'} ~${fmtM(tr.mins)} ${tr.mode === 'walk' ? 'walk' : 'drive'}${tr.from ? ' from ' + tr.from : ''} · ${tr.km < 10 ? tr.km.toFixed(1) : Math.round(tr.km)} km`;
const itemTitle = r => r.p ? r.p.title : (r.it.text || 'Note');
/* The day as a schedule: each stop's start and end (set, or estimated after the one before), the travel to it,
   free time before it, and a warning when it overlaps the stop before or leaves too little time to get there */
function dayPlan(t, day){
  const stops = itemsOf(t, day), morning = startOf(t, day), tonight = stayOf(t, day);
  const rows = []; let cursor = null, cursorBy = null, prevPlace = hasXY(morning) ? morning : null, prev = null, lastSet = null, outOfOrder = false;
  stops.forEach((it, n) => {
    const p = it.placeId ? byId(it.placeId) : null;
    const tr = p && prevPlace && hasXY(p) && prevPlace.id !== p.id ? travel(prevPlace, p) : null;
    if(tr) tr.origin = prevPlace;   /* travel is measured from the last place, even when a note sits between */
    const mins = itemMins(it, p);
    let start = hm(it.time), est = false;
    /* a note with no end ("Flight lands 9:40") is a moment: leave half an hour before the next guessed stop */
    const slack = prev && !prev.p && !prev.it.end ? 30 : 0;
    if(start == null && p){ start = cursor != null ? ceil5(cursor + slack + (tr ? tr.mins : 0)) : 9 * 60; est = true; }
    const row = { it, p, n, start, end: start != null ? start + mins : null, mins, est, tr };
    if(!est && start != null && lastSet && start < lastSet.start){ row.warn = `Set for ${hhmm(start)}, but it’s listed after ${itemTitle(lastSet)} (${hhmm(lastSet.start)})`; row.order = true; outOfOrder = true; }
    else if(start != null && !est && cursor != null && start < cursor) row.warn = cursorBy && cursorBy.est
      ? `No time for ${itemTitle(cursorBy)} before this: it would run until about ${hhmm(cursor)}`
      : `Starts before ${itemTitle(cursorBy || prev)} ends (${hhmm(cursor)})`;
    else if(start != null && !est && cursor != null && prev && !prev.est){
      const need = tr ? tr.mins : 0, gap = start - cursor;
      if(gap < need) row.warn = `Only ${fmtM(gap)} to get here from ${tr.origin ? tr.origin.title : itemTitle(prev)}: about ${fmtM(need)} ${tr.mode === 'walk' ? 'on foot' : 'by car'}`;
      else if(gap - need >= 30) row.free = gap - need;
    }
    rows.push(row);
    if(start != null && !est) lastSet = row;
    /* the day carries on from whichever stop ends last; after an out-of-order stop it carries on from that one, so one
       misplaced stop gives one warning, not a chain of them */
    if(start != null){ const e = row.end ?? start; if(row.order || cursor == null || e >= cursor){ cursor = e; cursorBy = row; } prev = row; }
    if(p && hasXY(p)) prevPlace = p;
  });
  const trEnd = tonight && prevPlace && hasXY(tonight) && tonight.id !== prevPlace.id ? travel(prevPlace, tonight) : null;
  const last = rows[rows.length - 1]; if(trEnd && last && last.p !== prevPlace) trEnd.from = prevPlace.title;   /* the last stop is a note: say where the trip back starts */
  return { rows, morning, tonight, trEnd, outOfOrder };
}
function bookingBits(it, p){
  const out = [];
  if(it.booked) out.push(`<span class="badge ok">✓ Booked${it.conf ? ' · ' + esc(it.conf) : ''}</span>`);
  else if(p && p.bookAhead) out.push('<span class="badge warn">Book ahead</span>');
  const link = safeUrl(it.link || '');
  if(link) out.push(`<a class="small" href="${esc(link)}" target="_blank" rel="noopener">${it.booked ? 'Booking' : 'Tickets'} ↗</a>`);
  else if(p && safeTourUrl(p.bookUrl) && !it.booked) out.push(`<a class="small" href="${esc(safeTourUrl(p.bookUrl))}" target="_blank" rel="noopener sponsored">Book on Viator ↗</a>`);
  return out.join('');
}
function timelineHTML(t, day, cur, preview){
  const d = dayPlan(t, day), w = canWrite() && !preview;
  const stay = p => preview ? `<b>${esc(p.title)}</b>` : `<a href="#/p/${esc(p.id)}">${esc(p.title)}</a>`;
  const go = tr => tr && tr.mode !== 'here' && tr.mins ? `<li class="tl-go">${esc(travelText(tr))}</li>` : '';
  return `<ol class="timeline">
    ${d.morning ? `<li class="tl-stay">🛏️ Starts from ${stay(d.morning)}</li>` : ''}
    ${d.rows.map(r => `${r.free ? `<li class="tl-free">Free time · ${esc(fmtM(r.free))}</li>` : ''}${go(r.tr)}${r.warn ? `<li class="tl-warn">⚠️ ${esc(r.warn)}${r.order && w ? ' <button class="linkbtn" type="button" data-sorttime="' + esc(day) + '">Put in time order</button>' : ''}</li>` : ''}
      <li class="tl-item${r.est ? ' est' : ''}${r.it.done ? ' done' : ''}${r.n === cur ? ' cur' : ''}${r.mins ? '' : ' point'}" style="--len:${Math.round(Math.min(240, r.mins * .8))}px">
        <span class="tl-time">${r.start != null ? `${r.est ? '<i>about</i>' : ''}<b>${hhmm(r.start)}</b>${r.mins ? `<small>${hhmm(r.end)}</small>` : ''}` : '<b>–</b>'}</span>
        <div class="tl-card"><${preview ? 'div' : 'a'} class="tl-main"${preview ? '' : ` href="#" data-goto="${r.n}"`}>${r.p ? `<span class="mini">${miniHTML(r.p)}</span>` : `<span class="tl-ico">${esc(r.it.icon || '📝')}</span>`}
          <span class="grow"><b>${r.it.done ? '✓ ' : ''}${esc(itemTitle(r))}</b><small>${esc([r.mins ? fmtM(r.mins) : '', r.p ? (r.p.city || r.p.area) : ''].filter(Boolean).join(' · '))}</small></span></${preview ? 'div' : 'a'}>
          ${!preview && bookingBits(r.it, r.p) ? `<div class="tl-book">${bookingBits(r.it, r.p)}</div>` : preview && r.it.booked ? '<div class="tl-book"><span class="badge ok">✓ Booked</span></div>' : ''}
        </div>
        ${w ? `<button class="x tl-edit" type="button" data-edit="${esc(r.it.iid)}" aria-label="Time and booking for ${esc(itemTitle(r))}">✎</button>` : ''}
      </li>`).join('')}
    ${go(d.trEnd)}${d.tonight ? `<li class="tl-stay">🛏️ Tonight: ${stay(d.tonight)}</li>` : ''}
  </ol>
  ${preview ? '' : `<p class="muted small" style="margin:8px 0 0">“About” times follow on from the stop before. Travel times are rough guesses from the map; tap Directions for the real route.</p>`}`;
}
/* Where an item at `time` fits in a day (without item `iid`): before the first set time that's later, and before the first
   untimed stop that the planner expects to still be going on then. So "Flight lands 9:40" goes ahead of a day of
   sightseeing, "Dinner 8pm" goes after it, and "Lunch 12:00" lands between the morning and afternoon stops. */
function slotFor(t, day, iid, time){
  const rest = Object.fromEntries(Object.entries(t.items || {}).filter(([k]) => k !== iid)), list = itemsOf({ ...t, items: rest }, day);
  if(!time) return list.length;
  const at = hm(time), d = dayPlan({ ...t, items: rest }, day);
  const j = d.rows.findIndex(r => r.start != null && (r.est ? r.end > at : r.start > at));
  return j >= 0 ? j : list.length;
}
/* An item's current place already suits its new time when no set time before it is later and none after it is earlier */
function fitsHere(list, i, time){ return list.slice(0, i).every(x => !x.time || x.time <= time) && list.slice(i + 1).every(x => !x.time || x.time >= time); }
/* Put a day's timed items in time order. Untimed stops travel with the timed item before them, so "Lunch 13:00, then the
   museum" stays together; untimed stops at the top of the day stay at the top. */
async function sortByTime(t, day){
  const list = itemsOf(t, day), lead = [], groups = [];
  for(const it of list){ if(it.time) groups.push([it]); else if(groups.length) groups[groups.length - 1].push(it); else lead.push(it); }
  groups.sort((a, b) => a[0].time < b[0].time ? -1 : a[0].time > b[0].time ? 1 : 0);
  await writeOrder(t.id, day, [...lead, ...groups.flat()]).then(() => toast('Put in time order')).catch(() => toast('Couldn’t reorder'));
}
async function saveItem(t, iid, fields){
  const it = (t.items || {})[iid]; if(!it) return;
  const keys = dayKeys(t), day = keys.includes(it.day) ? it.day : '', patch = {};
  const all = itemsOf(t, day), here = all.findIndex(x => x.iid === iid);
  if('time' in fields && fields.time !== (it.time || '') && fields.time && !fitsHere(all, here, fields.time)){
    const list = all.filter(x => x.iid !== iid); list.splice(slotFor(t, day, iid, fields.time), 0, { iid });
    list.forEach((x, i) => { patch[x.iid] = { day, order: i }; }); }
  if('time' in fields && fields.time !== (it.time || '')) fields.auto = false;   /* a time you set yourself stays put when Claude re-plans */
  patch[iid] = { ...(patch[iid] || {}), ...fields };
  await bdoc('trips/' + t.id).update({ items: patch });
}
/* Notes can say their own time: "Flight 9:40", "Dinner 8pm", "Ferry 10:15-11:30" */
const TIME_RE = /(\d{1,2})(?::|h)(\d{2})\s*(am|pm|a\.m\.|p\.m\.)?|(\d{1,2})\s*(am|pm|a\.m\.|p\.m\.)/gi;
function timesIn(s){
  const hits = []; let m; TIME_RE.lastIndex = 0;
  while((m = TIME_RE.exec(s)) && hits.length < 2){
    let h = +(m[1] || m[4]); const mi = +(m[2] || 0), ap = (m[3] || m[5] || '').toLowerCase()[0];
    if(ap === 'p' && h < 12) h += 12; if(ap === 'a' && h === 12) h = 0;
    if(h <= 23 && mi <= 59) hits.push({ v: hhmm(h * 60 + mi), at: m.index, len: m[0].length }); }
  if(!hits.length) return {};
  const out = { time: hits[0].v };
  if(hits[1] && /^\s*(?:-|–|—|to|until|till)\s*$/i.test(s.slice(hits[0].at + hits[0].len, hits[1].at))) out.end = hits[1].v;
  return out;
}
const NOTE_ICONS = ['📝', '✈️', '🚆', '⛴️', '🚗', '🏨', '🍽️', '🎟️'];
const ICON_WORDS = [['✈️', /\b(flights?|fly|flying|airport|plane|boarding|lands?|landing)\b/i], ['🚆', /\b(trains?|rail|metro|subway|tram|station)\b/i], ['⛴️', /\b(ferry|boat|cruise)\b/i],
  ['🏨', /\b(check[- ]?in|check[- ]?out|hotel|airbnb|hostel)\b/i], ['🍽️', /\b(dinner|lunch|breakfast|brunch|restaurant|reservation|table for)\b/i],
  ['🚗', /\b(car|drive|driving|rental|taxi|uber|bus|transfer|pick ?up)\b/i], ['🎟️', /\b(tickets?|show|concert|tour|game|match)\b/i]];
const guessIcon = s => (ICON_WORDS.find(([, re]) => re.test(s)) || ['📝'])[0];
async function addNote(t, day, text){
  const tt = timesIn(text), list = itemsOf(t, day), iid = newId('i');
  list.splice(slotFor(t, day, iid, tt.time || ''), 0, { iid });
  const patch = {}; list.forEach((x, i) => { patch[x.iid] = { day, order: i }; });
  Object.assign(patch[iid], { placeId: '', text, icon: guessIcon(text), time: tt.time || '', ...(tt.end ? { end: tt.end } : {}) });
  await bdoc('trips/' + t.id).update({ items: patch });
}
function editItem(t, iid){
  const it = (t.items || {})[iid]; if(!it || !canWrite()) return;
  const p = it.placeId ? byId(it.placeId) : null, usual = p ? durMins(p.duration) : null;
  let icon = it.icon || '📝';
  const m = document.createElement('div'); m.className = 'modal';
  m.innerHTML = `<form class="panel" role="dialog" aria-modal="true" aria-label="Time and booking" novalidate>
    <h3>${esc(p ? p.title : it.text || 'Note')}</h3>
    ${p ? '' : `<label class="f"><span>What</span><input class="inp" id="eiT" maxlength="160" value="${esc(it.text || '')}"></label>
      <div class="icons" aria-label="Icon">${NOTE_ICONS.map(c => `<button type="button" class="ico" data-ico="${c}" aria-pressed="${icon === c}">${c}</button>`).join('')}</div>`}
    <div class="formgrid"><label class="f"><span>Starts</span><input class="inp" type="time" id="eiS" value="${esc(it.time || '')}"></label>
      <label class="f"><span>Ends</span><input class="inp" type="time" id="eiE" value="${esc(it.end || '')}"></label></div>
    <p class="muted small" id="eiHint" style="margin:-4px 0 0"></p>
    <label class="row small" style="gap:8px"><input type="checkbox" id="eiB" ${it.booked ? 'checked' : ''}> Booked</label>
    <div class="formgrid"><label class="f"><span>Confirmation number</span><input class="inp" id="eiC" maxlength="60" autocomplete="off" value="${esc(it.conf || '')}"></label>
      <label class="f"><span>Booking or ticket link</span><input class="inp" id="eiL" type="url" maxlength="500" placeholder="https://…" value="${esc(it.link || '')}"></label></div>
    <p class="muted small" style="margin:0">Booking details are only for people in your trip book. A shared trip link never shows them.</p>
    <div class="row"><button class="btn primary" type="submit">Save</button><button class="btn" type="button" data-n>Cancel</button>${it.time ? '<button class="btn ghost" type="button" id="eiClr" style="margin-left:auto">Clear time</button>' : ''}</div></form>`;
  document.body.append(m);
  const $m = s => m.querySelector(s), close = () => { m.remove(); document.removeEventListener('keydown', key); };
  const key = e => { if(e.key === 'Escape') close(); }; document.addEventListener('keydown', key);
  m.onclick = e => { if(e.target === m || e.target.closest('[data-n]')) close();
    const b = e.target.closest('[data-ico]'); if(b){ icon = b.dataset.ico; m.querySelectorAll('[data-ico]').forEach(x => x.setAttribute('aria-pressed', x === b)); } };
  const hint = () => { const s = hm($m('#eiS').value), e = hm($m('#eiE').value);
    $m('#eiHint').textContent = s != null && e != null ? 'Takes ' + fmtM(e > s ? e - s : e - s + 1440) + '.'
      : s != null && usual ? `No end time: it’s planned to end about ${hhmm(s + usual)}, from the usual ${fmtM(usual)} here.`
      : s == null ? 'No start time: the day planner fits it in after the stop before.' : ''; };
  $m('#eiS').oninput = $m('#eiE').oninput = hint; hint();
  const clr = $m('#eiClr'); if(clr) clr.onclick = async () => { close(); await saveItem(t, iid, { time: '', end: '' }).catch(() => toast('Couldn’t save')); };
  $m('form').onsubmit = async e => { e.preventDefault();
    const s = $m('#eiS').value, en = $m('#eiE').value, conf = $m('#eiC').value.trim().slice(0, 60), raw = $m('#eiL').value.trim(), link = raw ? safeUrl(raw) : '';
    if(en && !s){ toast('Add a start time too'); $m('#eiS').focus(); return; }
    if(raw && !link){ toast('That link doesn’t look right'); $m('#eiL').focus(); return; }
    const fields = { time: s || '', end: s && en && en !== s ? en : '', booked: $m('#eiB').checked || !!conf, conf, link };
    if(!p){ const txt = $m('#eiT').value.trim(); if(!txt){ toast('Write what it is'); $m('#eiT').focus(); return; } fields.text = txt.slice(0, 160); fields.icon = icon; }
    close(); await saveItem(t, iid, fields).then(() => toast('Saved')).catch(() => toast('Couldn’t save'));
  };
  ($m('#eiT') || $m('#eiS')).focus();
}
/* ---------- Plan this day with Claude ----------
   Claude orders the day's flexible places and gives them times, around what's fixed: notes ("Flight lands 9:40"), bookings,
   and times you set yourself. Times Claude suggested stay flexible, so planning the day again can move them.
   You see the plan as the day's timeline first; nothing changes until you say so. */
const fixedItem = it => !it.placeId || it.booked || (it.time && !it.auto);
const canPlanDay = (t, k) => { const ps = itemsOf(t, k).filter(it => it.placeId && byId(it.placeId)); return ps.length >= 2 && ps.some(it => !fixedItem(it)); };
async function planDay(t, day, btn){
  if(!state.sample){ toast('Claude isn’t available right now'); return; }
  const list = itemsOf(t, day), keys = dayKeys(t), n = keys.indexOf(day);
  const flex = list.filter(it => it.placeId && byId(it.placeId) && !fixedItem(it)), fixed = list.filter(fixedItem);
  if(!flex.length){ toast('Everything on this day already has a time you set'); return; }
  const old = btn.innerHTML; btn.disabled = true; btn.innerHTML = '<span class="spin"></span> Planning…';
  const done = () => { btn.disabled = false; btn.innerHTML = old; };
  await Promise.race([ensureCoords(flex.map(it => byId(it.placeId))), sleep(15000)]).catch(() => {});
  const xy = p => hasXY(p) ? ' @ ' + (+p.lat).toFixed(4) + ',' + (+p.lng).toFixed(4) : '';
  const morning = startOf(t, day), tonight = stayOf(t, day);
  const fixedLine = it => { const p = it.placeId && byId(it.placeId);
    return `${it.time ? it.time + (it.end ? '–' + it.end : '') : 'no set time'} ${p ? p.title + (it.booked ? ' (booked)' : ' (time set by the traveller)') + xy(p) + (p.duration && !it.end ? ', takes ' + p.duration : '') : it.text + ' (their note)'}`; };
  const prompt = `Plan one day of a trip in a travel app as a realistic schedule.
Trip: ${t.name || ''}${t.destination ? ', ' + t.destination : ''}.
Day ${n + 1}${fromIso(day) ? ', ' + fmt(day, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) : ''}.
The day starts from: ${morning ? morning.title + xy(morning) : tonight ? tonight.title + xy(tonight) + ' (assume they start here)' : 'not set'}.
They sleep tonight at: ${tonight ? tonight.title + xy(tonight) : 'not set'}.
${wxForPrompt(t, day)}${fixed.length ? 'Fixed plans (keep exactly as they are, plan around them, never overlap them):\n' + fixed.map(fixedLine).join('\n') + '\n' : ''}Places to schedule (key: name | latitude,longitude | kind | time needed | best time | opening hours):
${flex.map(it => { const p = byId(it.placeId); return `${it.iid}: ${p.title} | ${hasXY(p) ? (+p.lat).toFixed(4) + ',' + (+p.lng).toFixed(4) : '?'} | ${kindOf(p)} | ${p.duration || '?'} | ${p.bestTime || '?'} | ${p.hours || '?'}`; }).join('\n')}
Rules: start around 9:00 (not before 8:30 unless a place is best at sunrise), and after an arrival such as a flight landing leave about an hour before the first stop. Order the stops along an efficient route with no zig-zagging and allow realistic travel time between them (walk under 2 km, otherwise drive or transit). Give each stop a realistic length from its time needed. Put food places at meal times, respect opening hours and the day of the week, put sunset spots at sunset, and end the day near tonight's place. If everything can't fit comfortably, leave out the least important places rather than rushing.
If no food place or note covers lunch (12:00–14:30), suggest one lunch break. Suggest a dinner break only if the day runs past 18:30 and nothing covers dinner. A break is a short note like "Lunch near Belém".
Return ONLY JSON: {"stops": [{"key": place key, "time": "HH:MM", "end": "HH:MM"}], "leftOut": [place keys], "breaks": [{"time": "HH:MM", "end": "HH:MM", "text": "Lunch near …"}], "note": "one or two plain sentences on how the day flows and why anything was left out"}`;
  let out; try{ out = await state.sample.json(prompt, {}); }catch(e){ done(); toast(claudeErr(e)); return; }
  done();
  const T = /^([01]\d|2[0-3]):[0-5]\d$/, ok = new Set(flex.map(it => it.iid)), seen = new Set();
  const stops = (Array.isArray(out && out.stops) ? out.stops : []).filter(x => x && ok.has(x.key) && T.test(x.time || '') && !seen.has(x.key) && seen.add(x.key))
    .map(x => ({ iid: x.key, time: x.time, end: T.test(x.end || '') && x.end > x.time ? x.end : '' }));
  if(!stops.length){ toast('Claude’s plan couldn’t be used. Try again.'); return; }
  const breaks = (Array.isArray(out.breaks) ? out.breaks : []).filter(x => x && T.test(x.time || '') && String(x.text || '').trim()).slice(0, 2)
    .map(x => ({ iid: newId('i'), time: x.time, end: T.test(x.end || '') && x.end > x.time ? x.end : '', text: String(x.text).trim().slice(0, 60) }));
  const left = flex.filter(it => !seen.has(it.iid));
  /* the day's new order: untimed notes first, then everything with a time, in time order */
  const build = withBreaks => {
    const timed = [...fixed.filter(it => it.time).map(it => ({ iid: it.iid, time: it.time })), ...stops, ...(withBreaks ? breaks.map(b => ({ ...b, brk: true })) : [])]
      .sort((a, b) => a.time < b.time ? -1 : a.time > b.time ? 1 : 0);
    const order = [...fixed.filter(it => !it.time), ...timed], patch = {};
    order.forEach((x, i) => { patch[x.iid] = x.brk ? { day, order: i, placeId: '', text: x.text, icon: '🍽️', time: x.time, end: x.end, auto: true }
      : stops.includes(x) ? { day, order: i, time: x.time, end: x.end, auto: true } : { day, order: i }; });
    const un = itemsOf(t, ''); let o = un.length ? (un[un.length - 1].order || 0) + 1 : 0;
    left.forEach(it => { patch[it.iid] = { day: '', order: o++, time: '', end: '', auto: false }; });
    return patch; };
  const previewOf = patch => { const items = { ...(t.items || {}) }; for(const [k, v] of Object.entries(patch)) items[k] = { ...(items[k] || {}), ...v }; return timelineHTML({ ...t, items }, day, -1, true); };
  const title = id => (byId((t.items[id] || {}).placeId) || {}).title || '';
  const ans = await confirmPanel(`Plan for ${dayLabel(t, day)}`, `${out.note ? `<p style="margin:0">${esc(String(out.note).slice(0, 400))}</p>` : ''}
    <div id="pdPrev">${previewOf(build(true))}</div>
    ${breaks.length ? `<label class="row small" style="gap:8px"><input type="checkbox" id="pdBreaks" checked> Add ${breaks.length === 1 ? 'the 🍽️ break' : 'the 🍽️ breaks'} as ${breaks.length === 1 ? 'a note' : 'notes'}</label>` : ''}
    ${left.length ? `<p class="muted small" style="margin:0">Doesn’t fit: ${left.map(it => esc(title(it.iid))).join(', ')}. ${left.length === 1 ? 'It moves' : 'They move'} to <b>Not scheduled yet</b>, so you can put ${left.length === 1 ? 'it' : 'them'} on another day.</p>` : ''}
    <p class="muted small" style="margin:0">${fixed.length ? 'Your notes, bookings and the times you set stay as they are. ' : ''}You can change any time after with ✎.</p>`, 'Use this plan',
    m => { const cb = m.querySelector('#pdBreaks'); if(cb) cb.onchange = () => { m.querySelector('#pdPrev').innerHTML = previewOf(build(cb.checked)); }; },
    m => ({ breaks: !!(m.querySelector('#pdBreaks') || {}).checked }));
  if(!ans) return;
  try{ await bdoc('trips/' + t.id).update({ items: build(ans.breaks) }); toast(dayLabel(t, day) + ' planned'); }catch{ toast('Couldn’t save the plan'); }
}
/* Calendar file (.ics): timed stops become events at local time; untimed places become one all-day reminder per day */
function icsFor(t, days){
  const enc = new TextEncoder(), x = s => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  const fold = l => { const out = []; let cur = '', n = 0; for(const c of Array.from(l)){ const b = enc.encode(c).length; if(n + b > (out.length ? 74 : 75)){ out.push(cur); cur = ''; n = 0; } cur += c; n += b; } out.push(cur); return out.join('\r\n '); };
  const pad = n => String(n).padStart(2, '0'), at = (k, mins) => { const d = new Date(k + 'T00:00:00'); d.setMinutes(mins); return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`; };
  const date = (k, add) => { const d = new Date(k + 'T00:00:00'); d.setDate(d.getDate() + (add || 0)); return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`; };
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const ev = [];
  for(const k of days){ if(!fromIso(k)) continue;
    const d = dayPlan(t, k), loose = [];
    for(const r of d.rows){
      if(!r.it.time){ if(r.p) loose.push(r.p.title); continue; }
      const end = r.mins ? r.start + r.mins : r.start + 30, link = safeUrl(r.it.link || '') || (r.p && safeTourUrl(r.p.bookUrl)) || '';
      const desc = [r.p && r.p.summary, r.it.booked ? 'Booked' + (r.it.conf ? ': ' + r.it.conf : '') : '', link, `${t.name || 'Trip'}, planned in Next Stop`].filter(Boolean).join('\n');
      ev.push(['BEGIN:VEVENT', `UID:${r.it.iid}-${k}@nextstop`, `DTSTAMP:${stamp}`, `DTSTART:${at(k, r.start)}`, `DTEND:${at(k, end)}`,
        `SUMMARY:${x((r.p ? '' : (r.it.icon && r.it.icon !== '📝' ? r.it.icon + ' ' : '')) + itemTitle(r))}`,
        r.p ? `LOCATION:${x(r.p.address || [r.p.title, r.p.city, r.p.country].filter(Boolean).join(', '))}` : '', `DESCRIPTION:${x(desc)}`, link ? `URL:${x(link)}` : '', 'END:VEVENT'].filter(Boolean)); }
    if(loose.length) ev.push(['BEGIN:VEVENT', `UID:day-${t.id}-${k}@nextstop`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${date(k)}`, `DTEND;VALUE=DATE:${date(k, 1)}`,
      `SUMMARY:${x(`${dayLabel(t, k)}: ${loose.join(', ')}`)}`, `DESCRIPTION:${x(`${t.name || 'Trip'}, planned in Next Stop`)}`, 'TRANSP:TRANSPARENT', 'END:VEVENT']);
  }
  if(!ev.length) return '';
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Next Stop//Trip planner//EN', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${x(t.name || 'Trip')}`, ...ev.flat(), 'END:VCALENDAR'].map(fold).join('\r\n') + '\r\n';
}
function downloadIcs(t, days, label){
  if(isMaybe(t)){ toast('Make the trip official to add it to your calendar'); return; }
  const txt = icsFor(t, days); if(!txt){ toast('Nothing on these days yet'); return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([txt], { type: 'text/calendar;charset=utf-8' }));
  a.download = (String(t.name || 'trip').replace(/[^\w -]+/g, '').trim() || 'trip') + (label ? ' ' + label : '') + '.ics';
  document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  toast('Calendar file ready: open it to add the events');
}
/* ---------- weather ----------
   A forecast for each dated trip day, from Open-Meteo (free, no account or key): about 16 days ahead, and what it was
   for recent past days. Looked up where you sleep that night, or else at that day's first place. Kept on the device,
   so it shows offline, and refreshed every few hours. */
const WX_CODES = { 0: ['☀️', 'Clear'], 1: ['🌤️', 'Mostly clear'], 2: ['⛅', 'Partly cloudy'], 3: ['☁️', 'Cloudy'], 45: ['🌫️', 'Fog'], 48: ['🌫️', 'Fog'],
  51: ['🌦️', 'Light drizzle'], 53: ['🌦️', 'Drizzle'], 55: ['🌧️', 'Heavy drizzle'], 56: ['🌧️', 'Freezing drizzle'], 57: ['🌧️', 'Freezing drizzle'],
  61: ['🌦️', 'Light rain'], 63: ['🌧️', 'Rain'], 65: ['🌧️', 'Heavy rain'], 66: ['🌧️', 'Freezing rain'], 67: ['🌧️', 'Freezing rain'],
  71: ['🌨️', 'Light snow'], 73: ['🌨️', 'Snow'], 75: ['❄️', 'Heavy snow'], 77: ['🌨️', 'Snow'], 80: ['🌦️', 'Showers'], 81: ['🌧️', 'Showers'], 82: ['⛈️', 'Heavy showers'],
  85: ['🌨️', 'Snow showers'], 86: ['❄️', 'Snow showers'], 95: ['⛈️', 'Thunderstorms'], 96: ['⛈️', 'Thunderstorms'], 99: ['⛈️', 'Thunderstorms'] };
const useF = (() => { try{ const r = new Intl.Locale(navigator.language || 'en').maximize().region; return ['US', 'LR', 'MM', 'BS', 'BZ', 'KY', 'PW', 'FM', 'MH'].includes(r); }catch{ return /-US$/i.test(navigator.language || ''); } })();
const deg = c => Math.round(useF ? c * 9 / 5 + 32 : c) + '°';
const WX_STORE = 'ns:wx', WX_OUTDOOR = ['Outdoors', 'Beach'];
const wxCache = (() => { try{ return JSON.parse(localStorage.getItem(WX_STORE) || '{}') || {}; }catch{ return {}; } })();
const wxSave = () => { const cut = iso(new Date(Date.now() - 45 * 864e5)); for(const k of Object.keys(wxCache)) if(k.split('|')[1] < cut) delete wxCache[k]; try{ localStorage.setItem(WX_STORE, JSON.stringify(wxCache)); }catch{} };
const wxSpot = (t, day) => { const keys = dayKeys(t), pick = [stayOf(t, day), ...itemsOf(t, day).map(it => it.placeId && byId(it.placeId)), startOf(t, day), ...keys.map(k => stayOf(t, k)), ...Object.values(t.items || {}).map(it => it && it.placeId && byId(it.placeId))].find(hasXY);
  return pick ? (+pick.lat).toFixed(1) + ',' + (+pick.lng).toFixed(1) : ''; };
const wxBusy = new Map();
/* a day's weather, if known; asks for it (once, in the background) when it's missing or old */
function dayWx(t, day){
  if(!fromIso(day)) return null;
  const spot = wxSpot(t, day); if(!spot) return null;
  const w = wxCache[spot + '|' + day], today = todayIso();
  const stale = !w || (day >= today && Date.now() - w.at > 3 * 36e5) || (day < today && w.at < fromIso(day).getTime() + 864e5);
  if(stale) wxLoad(t);
  return w || null;
}
function wxLoad(t){
  const today = fromIso(todayIso()), lo = iso(new Date(today.getTime() - 60 * 864e5)), hi = iso(new Date(today.getTime() + 15 * 864e5));
  const want = new Map();
  for(const k of dayKeys(t)){ if(!fromIso(k) || k < lo || k > hi) continue; const s = wxSpot(t, k); if(!s) continue; (want.get(s) || want.set(s, []).get(s)).push(k); }
  for(const [spot, days] of want){
    const job = spot + '|' + days[0] + '|' + days[days.length - 1], last = wxBusy.get(job);
    if(last && Date.now() - last < 10 * 60000) continue;   /* asked in the last 10 minutes (or failed): don't ask again yet */
    wxBusy.set(job, Date.now());
    const [lat, lng] = spot.split(',');
    fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum&hourly=precipitation_probability&timezone=auto&start_date=${days[0]}&end_date=${days[days.length - 1]}`)
      .then(r => r.ok ? r.json() : Promise.reject(r.status)).then(j => {
        const d = j.daily || {}, h = j.hourly || {}, at = Date.now();
        (d.time || []).forEach((day, i) => {
          const rain = (h.time || []).flatMap((x, n) => x.startsWith(day) ? [(h.precipitation_probability || [])[n]] : []);
          wxCache[spot + '|' + day] = { code: d.weather_code[i], max: d.temperature_2m_max[i], min: d.temperature_2m_min[i], pop: d.precipitation_probability_max[i], mm: d.precipitation_sum[i], rain: rain.length === 24 && rain.every(x => x != null) ? rain : null, at };
        });
        wxSave(); schedule(); syncAlerts();
      }).catch(() => {});
  }
}
const wxIcon = w => (WX_CODES[w.code] || ['🌡️', ''])[0], wxName = w => (WX_CODES[w.code] || ['', 'Weather'])[1];
const wxRainy = w => !!w && (w.pop != null ? w.pop >= 60 : w.mm >= 2);
/* the hour rain becomes likely (60% or more), from `from` on */
const rainFrom = (w, from) => { if(!w || !w.rain) return null; for(let h = Math.max(0, from); h < 24; h++) if(w.rain[h] >= 60) return h; return null; };
function wxChip(w){
  if(!w || w.max == null) return '';
  const wet = w.pop != null ? (w.pop >= 30 ? ` · 💧${w.pop}%` : '') : (w.mm >= 1 ? ` · 💧${Math.round(w.mm)} mm` : '');
  return `<span class="wx${wxRainy(w) ? ' wet' : ''}" title="${esc(wxName(w) + (w.pop != null ? ' · ' + w.pop + '% chance of rain' : ''))}">${wxIcon(w)} ${deg(w.max)}<small>/${deg(w.min)}</small>${wet}</span>`;
}
/* one line for On the day: the forecast, and when rain is likely to start today */
function wxLine(t, day){
  const w = dayWx(t, day); if(!w || w.max == null) return '';
  const today = day === todayIso(), from = rainFrom(w, today ? new Date().getHours() : 7);
  const bits = [`${wxIcon(w)} <b>${esc(wxName(w))}</b>`, `${deg(w.max)} / ${deg(w.min)}`];
  if(w.pop != null) bits.push(`${w.pop}% chance of rain`); else if(w.mm >= 1) bits.push(`${Math.round(w.mm)} mm of rain`);
  if(from != null && w.rain && w.rain[from] >= 60 && (!today || from > new Date().getHours())) bits.push(`<span class="warn">rain likely from about ${hhmm(from * 60)}</span>`);
  else if(today && from != null) bits.push('<span class="warn">rain likely now</span>');
  return `<p class="wxline">${bits.join(' · ')} <a class="wxsrc" href="https://open-meteo.com/" target="_blank" rel="noopener">Weather: Open-Meteo</a></p>`;
}
/* rain on a day with outdoor stops, and a drier day in the trip: offer to move them */
function rainHint(t, k){
  if(!canWrite() || !k || k < todayIso()) return '';
  const w = dayWx(t, k); if(!wxRainy(w)) return '';
  const out = itemsOf(t, k).filter(it => it.placeId && !it.time && !it.booked && WX_OUTDOOR.includes(kindOf(byId(it.placeId) || {})));
  if(!out.length) return '';
  const dry = dayKeys(t).filter(x => x !== k && x >= todayIso()).map(x => [x, dayWx(t, x)]).filter(([, v]) => v && v.pop != null && v.pop <= 30)
    .sort((a, b) => Math.abs(daysBetween(k, a[0])) - Math.abs(daysBetween(k, b[0])))[0];
  const names = out.map(it => byId(it.placeId).title), list = names.length > 2 ? names.slice(0, 2).join(', ') + ' and ' + (names.length - 2) + ' more' : names.join(' and ');
  return `<div class="wxhint"><span>🌧️ ${w.pop != null ? w.pop + '% chance of rain' : 'Rain likely'}, and ${esc(list)} ${names.length === 1 ? 'is' : 'are'} outdoors.${dry ? ` ${esc(dayLabel(t, dry[0]).split(' · ')[0])} looks drier (${dry[1].pop}%).` : ' No drier day in the forecast yet.'}</span>${dry ? `<button class="btn small" type="button" data-wxmove="${esc(out.map(it => it.iid).join(','))}" data-to="${esc(dry[0])}">Move ${names.length === 1 ? 'it' : 'them'} to ${esc(dayLabel(t, dry[0]).split(' · ')[0])}</button>` : ''}</div>`;
}
/* for Claude's Plan day */
function wxForPrompt(t, day){
  const w = dayWx(t, day); if(!w || w.max == null || day < todayIso()) return '';
  const wet = w.rain ? w.rain.map((p, h) => p >= 60 ? h : -1).filter(h => h >= 7 && h <= 21) : [];
  return `Weather forecast: ${wxName(w)}, ${Math.round(w.max)}°C / ${Math.round(w.min)}°C${w.pop != null ? ', ' + w.pop + '% chance of rain' : ''}${wet.length ? `, rain likely ${hhmm(wet[0] * 60)}–${hhmm((wet[wet.length - 1] + 1) * 60)}` : ''}. Put outdoor places (beaches, viewpoints, parks, walks) in the drier hours if you can.\n`;
}

/* ---------- the live day ----------
   On a trip's day, On the day follows the clock: what you're at now, what's next, when to leave for it, and a warning
   when you're running late for something with a set time. Ticking Done moves it on. Times come from the day planner,
   so a stop without a set time is "about"; travel is the same rough guess as the timeline, from the stop you're at,
   or from where you are when you've turned that on. */
const nowMins = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60; };
const LIVE_LOC = 'ns:liveLoc';
const liveLocOn = () => { try{ return localStorage.getItem(LIVE_LOC) === '1'; }catch{ return false; } };
function wantHere(){
  if(!liveLocOn() || !navigator.geolocation || wantHere.busy) return;
  if(state.here && Date.now() - state.here.at < 120000) return;
  wantHere.busy = true;
  navigator.geolocation.getCurrentPosition(pos => { wantHere.busy = false; state.here = { lat: pos.coords.latitude, lng: pos.coords.longitude, at: Date.now() }; state.hereErr = ''; schedule(); },
    err => { wantHere.busy = false; state.here = null; state.hereErr = err && err.code === 1 ? 'denied' : 'unavailable'; if(err && err.code === 1){ try{ localStorage.removeItem(LIVE_LOC); }catch{} } schedule(); },
    { enableHighAccuracy: false, maximumAge: 60000, timeout: 15000 });
}
function liveDay(t, day){
  if(isMaybe(t) || !day || day !== todayIso()) return null;
  const d = dayPlan(t, day), now = nowMins(), rows = d.rows.filter(r => r.start != null), open = rows.filter(r => !r.it.done);
  const cur = open.find(r => r.mins && r.start <= now && now < r.end) || null;
  const later = open.filter(r => r.n > (cur ? cur.n : -1) && r.start > now);
  const next = later[0] || null, fixed = later.find(r => !r.est) || null;
  const out = { cur, next, fixed: fixed && fixed !== next ? fixed : null, tonight: d.tonight, first: !!next && !cur && !rows.some(r => r.start <= now), focus: (cur || next || {}).n ?? null };
  if(next && next.p){
    const before = [...d.rows].reverse().find(r => r.n < next.n && r.p && hasXY(r.p));
    let from = cur && hasXY(cur.p) ? cur.p : before ? before.p : hasXY(d.morning) ? d.morning : null;
    if(liveLocOn() && state.here && !cur){ const tr = travel(state.here, next.p); if(tr && tr.km < 150){ from = { ...state.here, title: 'where you are' }; out.fromHere = true; } else if(tr) out.far = true; }
    const tr = from && from.id !== next.p.id ? travel(from, next.p) : null;
    out.tr = tr && tr.mode !== 'here' ? tr : null;
  }
  if(next){ out.leaveBy = next.start - (out.tr ? out.tr.mins : 0); out.leaveIn = Math.round(out.leaveBy - now); }
  return out;
}
function liveHTML(t, day, L){
  const at = r => `${r.est ? 'about ' : ''}${hhmm(r.start)}`, name = r => esc(itemTitle(r)), w = canWrite();
  const now = new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  let pill = '', lead = '', body = '', acts = '';
  if(L.cur) lead = `<p class="lv-now"><span class="lv-dot" aria-hidden="true"></span>Now at <b>${name(L.cur)}</b>, until ${at({ ...L.cur, start: L.cur.end })}</p>`;
  if(L.next){
    const n = L.next, late = n.est ? 0 : -L.leaveIn, tr = L.tr;
    if(!n.est){ pill = late > 0 ? `<span class="lv-pill late">Running ${esc(fmtM(late))} late</span>` : L.leaveIn <= 20 ? `<span class="lv-pill soon">${L.leaveIn <= 0 ? 'Leave now' : 'Leave in ' + esc(fmtM(L.leaveIn))}</span>` : '<span class="lv-pill ok">On time</span>'; }
    body = `<p class="lv-next"><small>${L.first ? 'First' : L.cur ? 'After this' : 'Next'}</small><b>${name(n)}</b> at ${at(n)}${n.it.booked ? ' · ✓ Booked' : ''}</p>
      ${tr ? `<p class="lv-go">${esc(travelText({ ...tr, from: L.fromHere ? 'where you are' : '' }))} · <b>leave ${late > 0 ? 'now' : 'by ' + hhmm(L.leaveBy)}</b></p>` : ''}
      ${late > 0 ? `<p class="lv-warn">To make ${hhmm(n.start)} you’d have needed to leave at ${hhmm(L.leaveBy)}.${n.it.booked ? ' It’s booked: if you can’t make it, check the booking for what to do.' : ''}</p>` : ''}
      ${L.fixed ? `<p class="muted small" style="margin:0">Then <b>${name(L.fixed)}</b> at ${hhmm(L.fixed.start)}${L.fixed.it.booked ? ' (booked)' : ''}.</p>` : ''}`;
    acts = `${n.p ? `<a class="btn ${late > 0 || (!n.est && L.leaveIn <= 20) ? 'primary' : 'sea'} small" href="${esc(dirUrl(n.p))}" target="_blank" rel="noopener">Directions ↗</a>` : ''}${L.cur && w ? `<button class="btn small" type="button" data-livedone="${esc(L.cur.it.iid)}">✓ Done here</button>` : ''}`;
  } else if(L.cur){
    body = `<p class="lv-next"><small>After this</small>Nothing else with a time today.</p>`;
    acts = w ? `<button class="btn small" type="button" data-livedone="${esc(L.cur.it.iid)}">✓ Done here</button>` : '';
  } else {
    body = `<p class="lv-next"><small>That’s the plan for today</small>${L.tonight ? `Tonight: <b>${esc(L.tonight.title)}</b>` : 'Nothing else is planned.'}</p>`;
    acts = L.tonight ? `<a class="btn sea small" href="${esc(dirUrl(L.tonight))}" target="_blank" rel="noopener">Directions to ${esc(L.tonight.title)} ↗</a>` : '';
    if(w && !isMaybe(t)) acts += `<button class="btn small" type="button" data-jnew="${esc(day)}">📔 Add to journal</button>`;
  }
  const loc = !navigator.geolocation ? '' : liveLocOn()
    ? `<button class="linkbtn small" type="button" id="liveLoc">${L.fromHere ? '📍 Using where you are' : L.far ? '📍 You’re far from today’s places, so times are from the last stop' : state.hereErr ? '📍 Couldn’t find where you are' : '📍 Finding where you are…'} · Turn off</button>`
    : state.hereErr === 'denied' ? '<span class="muted small">📍 Location is blocked for this site in your browser settings.</span>'
    : (L.next && L.next.p && !L.cur ? '<button class="linkbtn small" type="button" id="liveLoc">📍 Time it from where I am</button>' : '');
  return `<section class="live${L.next && !L.next.est && L.leaveIn < 0 ? ' is-late' : ''}" aria-live="polite"><div class="lv-head"><span class="lv-clock">Today · ${esc(now)}</span>${pill}</div>${lead}${body}
    ${acts ? `<div class="row">${acts}</div>` : ''}${loc ? `<div class="lv-loc">${loc}</div>` : ''}</section>`;
}
/* the one-line version on the trip's other tabs while the trip is on */
function liveStrip(t){
  const day = todayIso(); if(!dayKeys(t).includes(day)) return '';
  const L = liveDay(t, day); if(!L) return '';
  const txt = L.next ? `Next: <b>${esc(itemTitle(L.next))}</b> ${L.next.est ? '~' : ''}${hhmm(L.next.start)}${L.tr ? ` · leave ${L.leaveIn <= 0 && !L.next.est ? 'now' : hhmm(L.leaveBy)}` : ''}`
    : L.cur ? `Now: <b>${esc(itemTitle(L.cur))}</b>` : itemsOf(t, day).length ? 'That’s today’s plan done' : '';
  if(!txt) return '';
  return `<a class="livestrip${L.next && !L.next.est && L.leaveIn < 0 ? ' is-late' : ''}" href="#/t/${esc(t.id)}/go/${esc(day)}"><span class="lv-dot" aria-hidden="true"></span><span>${txt}</span><span class="lv-more" aria-hidden="true">›</span></a>`;
}

/* ---------- leave-time alerts ----------
   A notification a set number of minutes before you need to leave for a stop with a set time (a booking, or a time you
   set yourself), on each phone that turned alerts on, even with the app closed. The app works the alerts out from the
   plan, the same way the live day does, and hands the server the next two weeks' worth whenever the plan changes. */
const PUSH_LEAD = 'ns:pushLead', LEADS = [5, 10, 15, 20, 30, 45];
const pushLead = () => { try{ const n = +localStorage.getItem(PUSH_LEAD); return LEADS.includes(n) ? n : 15; }catch{ return 15; } };
/* when to leave for a stop with a set time: travel from the place before it (or where you slept) */
function leaveFor(plan, r){
  const before = [...plan.rows].reverse().find(x => x.n < r.n && x.p && hasXY(x.p));
  const from = before ? before.p : hasXY(plan.morning) ? plan.morning : null;
  const tr = from && r.p && from.id !== r.p.id ? travel(from, r.p) : null, go = tr && tr.mode !== 'here' ? tr : null;
  return { from, go, leaveBy: r.start - (go ? go.mins : 0) };
}
function tripAlerts(t, lead, until){
  const out = [], now = Date.now();
  if(isMaybe(t) || isCancelled(t)) return out;
  for(const day of dayKeys(t)){
    const d0 = fromIso(day); if(!d0 || day < todayIso() || d0.getTime() > until) continue;
    const plan = dayPlan(t, day);
    for(const r of plan.rows){
      if(r.est || r.start == null || r.it.done || !r.p) continue;
      const { from, go, leaveBy } = leaveFor(plan, r), at = new Date(d0.getTime() + (leaveBy - lead) * 60000);
      if(at.getTime() < now - 60000) continue;
      const what = `${r.p.title} at ${hhmm(r.start)}${r.it.booked ? ' (booked)' : ''}`;
      out.push({ at: at.toISOString(), tag: (t.id + '-' + r.it.iid).slice(0, 80), url: `#/t/${t.id}/go/${day}`,
        title: go ? `Leave in ${lead} min for ${r.p.title}` : `${r.p.title} in ${lead} min`,
        body: go ? `${what}. About ${fmtM(go.mins)} ${go.mode === 'walk' ? 'on foot' : 'by car'} from ${from.title}: leave by ${hhmm(leaveBy)}.` : `${what}.` });
    }
  }
  return out;
}
/* ---------- the morning brief ----------
   One notification each trip day, at a time you choose (8:00 unless you change it), with the day at a glance: the
   weather, the stops, when to leave for the first booking, and a reminder when you change hotels. It's sent earlier
   when the day starts early. The weather is looked up again by the server when it's sent, so it's that morning's. */
const BRIEF = 'ns:brief', BRIEFS = ['off', '06:30', '07:00', '07:30', '08:00', '08:30', '09:00'];
const briefAt = () => { try{ const v = localStorage.getItem(BRIEF); return BRIEFS.includes(v) ? v : '08:00'; }catch{ return '08:00'; } };
/* the area most of the day is in */
const dayWhere = (t, day) => { const n = new Map();
  for(const it of itemsOf(t, day)){ const p = it.placeId && byId(it.placeId), w = p && (p.area || p.city); if(w) n.set(w, (n.get(w) || 0) + 1); }
  const top = [...n].sort((a, b) => b[1] - a[1])[0], st = stayOf(t, day); return top ? top[0] : (st && (st.area || st.city)) || ''; };
/* the weather in a few words (ns-push words it the same way when it looks it up again) */
const wxWords = (w, fromH) => { if(!w || w.max == null) return ''; const h = rainFrom(w, fromH);
  return `${wxIcon(w)} ${wxName(w)}, ${deg(w.max)}/${deg(w.min)}${w.pop != null && w.pop >= 30 ? `, ${w.pop}% chance of rain` : ''}${h != null ? `, rain likely from ${hhmm(h * 60)}` : ''}`; };
function tripBriefs(t, until){
  const out = [], set = briefAt(); if(set === 'off' || isMaybe(t) || isCancelled(t)) return out;
  const keys = dayKeys(t), now = Date.now();
  keys.forEach((day, i) => {
    const d0 = fromIso(day); if(!d0 || day < todayIso() || d0.getTime() > until) return;
    const plan = dayPlan(t, day), rows = plan.rows.filter(r => r.p && !r.it.done), tonight = stayOf(t, day), morning = startOf(t, day);
    const moving = tonight && morning && tonight.id !== morning.id;
    if(!rows.length && !moving) return;   /* nothing planned: no brief */
    const first = rows.find(r => !r.est && r.start != null), lv = first ? leaveFor(plan, first) : null;
    let at = hm(set); if(lv) at = Math.max(Math.min(at, lv.leaveBy - 45), 5 * 60);
    const when = new Date(d0.getTime() + at * 60000); if(when.getTime() < now - 60000) return;
    const where = dayWhere(t, day), last = i === keys.length - 1 && keys.length > 1;
    const names = rows.map(r => r.p.title + (!r.est && r.start != null ? ' ' + hhmm(r.start) + (r.it.booked ? ' (booked)' : '') : ''));
    let list = names.join(', '); if(list.length > 150){ const k = names.findIndex((_, j) => names.slice(0, j + 1).join(', ').length > 130); list = names.slice(0, Math.max(1, k)).join(', ') + ` and ${names.length - Math.max(1, k)} more`; }
    const lines = ['{wx}', rows.length ? `${rows.length} ${rows.length === 1 ? 'stop' : 'stops'}: ${list}.` : 'No stops planned.'];
    if(lv && lv.go) lines.push(`Leave by ${hhmm(lv.leaveBy)} for ${first.p.title}.`);
    if(moving) lines.push(`Moving on today: tonight you’re at ${tonight.title}.`);
    else if(last) lines.push('Last day: check out before you head off.');
    const spot = wxSpot(t, day).split(','), w = dayWx(t, day);
    out.push({ at: when.toISOString(), tag: (t.id + '-brief-' + day).slice(0, 80), url: `#/t/${t.id}/go/${day}`,
      title: `${last ? 'Last day' : 'Day ' + (i + 1)}${where ? ' in ' + where : ''}: today’s plan`, body: lines.join('\n'),
      ...(spot.length === 2 ? { wx: { lat: +spot[0], lng: +spot[1], day, f: useF, text: wxWords(w, Math.floor(at / 60)) } } : {}) });
  });
  return out;
}
let pushTimer = null;
/* hands the server the latest alerts (only when they changed); called whenever the trips change */
function syncAlerts(soon){
  if(state.push !== 'on' || !state.loadedT) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(async () => {
    const lead = pushLead(), until = Date.now() + 14 * 864e5;
    const list = state.trips.flatMap(t => [...tripAlerts(t, lead, until), ...tripBriefs(t, until), ...moneyAlerts(t, until)]).sort((a, b) => a.at.localeCompare(b.at)).slice(0, 150);
    const api = window.NextStopWeb.push, key = 'ns:pushSent:' + api.book(), sig = JSON.stringify(list);
    try{ if(localStorage.getItem(key) === sig) return; }catch{}
    try{ await api.schedule(list); try{ localStorage.setItem(key, sig); }catch{} }catch{ /* offline: the next change, or the next time the app opens, tries again */ }
  }, soon ? 50 : 2500);
}
async function checkPush(){ try{ state.push = await window.NextStopWeb.push.state(); }catch{ state.push = 'unsupported'; } schedule(); syncAlerts(true); }
window.addEventListener('ns:push', () => { try{ localStorage.removeItem('ns:pushSent:' + window.NextStopWeb.push.book()); }catch{} checkPush(); });   /* turned on or off from Account */
const ALERT_HIDE = 'ns:alertsHide';
/* the switch, on On the day: only for trips still to come or happening, and only where a phone can show notifications */
function alertsBox(t){
  const st = state.push;
  if(!st || st === 'unsupported' || isMaybe(t) || isCancelled(t) || !t.end || t.end < todayIso() || !dayKeys(t).some(fromIso)) return '';
  const n = tripAlerts(t, pushLead(), Infinity).length, b = briefAt(), nb = tripBriefs(t, Infinity).length;
  const bt = x => x === 'off' ? 'Off' : x.replace(/^0/, '');
  if(st === 'on') return `<details class="alertbox on"${state.alertsOpen ? ' open' : ''}><summary>🔔 Alerts are on · ${pushLead()} min before you leave${b !== 'off' ? ` · morning brief ${bt(b)}` : ''}</summary>
    <div class="row" style="margin-top:10px"><label class="row small" style="gap:6px">Leave-time alerts <select class="inp small" id="alLead">${LEADS.map(m => `<option value="${m}" ${m === pushLead() ? 'selected' : ''}>${m} min</option>`).join('')}</select> before I need to leave</label></div>
    <p class="muted small" style="margin:6px 0 10px">For every stop with a set time, like a booking. Travel is worked out from the stop before, as on the timeline. ${n ? `${n} coming up on this trip.` : 'Nothing on this trip has a set time yet: tap ✎ on a stop to give it one.'}</p>
    <div class="row"><label class="row small" style="gap:6px">☀️ Morning brief <select class="inp small" id="alBrief">${BRIEFS.map(x => `<option value="${x}" ${x === b ? 'selected' : ''}>${bt(x)}</option>`).join('')}</select></label></div>
    <p class="muted small" style="margin:6px 0 10px">${b === 'off' ? 'Turned off.' : `Each trip day with something planned: the weather, the stops, when to leave for the first booking, and a reminder when you change hotels. Earlier when the day starts early.${nb ? ` ${nb} coming up on this trip.` : ''}`}</p>
    <div class="row"><button class="btn small" type="button" id="alTest">Send a test</button><button class="btn small ghost danger" type="button" id="alOff">Turn off on this phone</button></div></details>`;
  try{ if(localStorage.getItem(ALERT_HIDE)) return st === 'off' ? '<p class="alertsoff"><button class="linkbtn" type="button" id="alShow">🔔 Turn on trip alerts</button></p>' : ''; }catch{}
  const head = '<b>🔔 Trip alerts</b>';
  if(st === 'install') return `<div class="alertbox"><p>${head}: get a notification when it’s time to leave for a booking, and a morning brief of each day. On iPhone, add Next Stop to your Home Screen first (tap <b>Share</b>, then <b>Add to Home Screen</b>), then open it from there and turn them on here.</p><button class="x" type="button" id="alHide" aria-label="Hide">×</button></div>`;
  if(st === 'denied') return `<div class="alertbox"><p>${head}: notifications are blocked for Next Stop. To get them, allow notifications for this site in your browser or phone settings, then come back here.</p><button class="x" type="button" id="alHide" aria-label="Hide">×</button></div>`;
  return `<div class="alertbox"><p>${head}: get a notification on this phone when it’s time to leave for anything with a set time, like a booking, and a ☀️ morning brief of each day with the weather. Works with the app closed.</p><div class="row"><button class="btn small primary" type="button" id="alOn">Turn on</button><button class="btn small ghost" type="button" id="alHide">Not now</button></div></div>`;
}
function wireAlerts(t){
  const api = window.NextStopWeb.push;
  const on = $('#alOn'); if(on) on.onclick = async () => { on.disabled = true; on.textContent = 'Turning on…';
    try{ await api.enable(); state.push = 'on'; try{ localStorage.removeItem('ns:pushSent:' + api.book()); }catch{} syncAlerts(true); toast('Alerts are on for this phone'); }
    catch(e){ state.push = await api.state().catch(() => 'off'); toast(e && e.code === 'denied' ? 'Notifications weren’t allowed. You can allow them in your settings.' : 'Couldn’t turn them on: ' + ((e && e.message) || 'try again')); }
    render(); };
  const off = $('#alOff'); if(off) off.onclick = async () => { off.disabled = true; await api.disable().catch(() => {}); state.push = 'off'; try{ localStorage.removeItem('ns:pushSent:' + api.book()); }catch{} toast('Alerts are off on this phone'); render(); };
  const test = $('#alTest'); if(test) test.onclick = async () => { test.disabled = true; test.textContent = 'Sending…';
    try{ await api.test(location.hash); toast('Sent. It should show on this phone in a few seconds.'); }catch(e){ toast('The test didn’t go through: ' + ((e && e.message) || 'try again')); }
    test.disabled = false; test.textContent = 'Send a test'; };
  const box = $('details.alertbox'); if(box) box.ontoggle = () => { state.alertsOpen = box.open; };
  const bf = $('#alBrief'); if(bf) bf.onchange = () => { try{ localStorage.setItem(BRIEF, bf.value); }catch{} syncAlerts(true); render(); };
  const ld = $('#alLead'); if(ld) ld.onchange = () => { try{ localStorage.setItem(PUSH_LEAD, ld.value); }catch{} syncAlerts(true); render(); };
  const hide = $('#alHide'); if(hide) hide.onclick = () => { try{ localStorage.setItem(ALERT_HIDE, '1'); }catch{} render(); toast('Hidden on every trip. Turn them on any time at the bottom of On the day.'); };
  const show = $('#alShow'); if(show) show.onclick = () => { try{ localStorage.removeItem(ALERT_HIDE); }catch{} render(); };
}

function renderGo(id, dayArg){
  const t = tripById(id); if(!t) return notFoundTrip();
  if(noDays(t)){ view.innerHTML = tripHead(t, 'go') + `<div class="empty"><h2>No days yet</h2><p>On the day follows a trip day by day. <a href="#/t/${esc(id)}">Split the trip into days</a> on the Plan tab first.</p></div>`; return; }
  const keys = dayKeys(t), today = todayIso();
  const day = keys.includes(dayArg) ? dayArg : keys.includes(today) ? today : (keys.find(k => itemsOf(t, k).length) || keys[0]);
  const stops = itemsOf(t, day); const key = id + '|' + day, L = liveDay(t, day);
  if(L) wantHere();
  /* on the day itself the stop shown follows the clock, until you pick one */
  const i = Math.min(state.stop[key] ?? (L && L.focus != null ? L.focus : 0), Math.max(0, stops.length - 1));
  const it = stops[i], p = it && it.placeId ? byId(it.placeId) : null, w = canWrite();
  const placesOfDay = stops.map(s => s.placeId && byId(s.placeId)).filter(Boolean);
  const morning = startOf(t, day), tonight = stayOf(t, day);
  const routePlaces = [...(morning ? [morning] : []), ...placesOfDay, ...(tonight && (!morning || tonight.id !== morning.id || placesOfDay.length) ? [tonight] : [])];
  view.innerHTML = tripHead(t, 'go') + `<div class="goday">
    <nav class="daypick" aria-label="Days">${keys.map((k, n) => { const w = dayWx(t, k); return `<a href="#/t/${esc(id)}/go/${esc(k)}" ${k === day ? 'aria-current="page"' : ''}>Day ${n + 1}${fromIso(k) ? `<small>${esc(fmt(k, { weekday: 'short', day: 'numeric' }))}${w ? ' ' + wxIcon(w) : ''}</small>` : ''}</a>`; }).join('')}</nav>
    ${wxLine(t, day)}${docsToday(t, day)}
    ${L && stops.length ? liveHTML(t, day, L) : ''}
    ${!stops.length ? `<div class="empty"><h2>Nothing planned for ${esc(dayLabel(t, day))}</h2><p>${w ? `Add places on the <a href="#/t/${esc(id)}">Plan</a> tab.` : 'Nothing here yet.'}</p>${w && !isMaybe(t) ? `<button class="btn" type="button" data-jnew="${esc(day)}">📔 Add to journal</button>` : ''}</div>` : `
    <article class="stop">
      ${p && p.photoId ? thumbHTML(p, true) : ''}
      <div class="sb">
        <div class="row" style="justify-content:space-between"><span class="muted small">Stop ${i + 1} of ${stops.length}</span>${it.time ? `<span class="when">${esc(it.time)}${it.end ? '–' + esc(it.end) : ''}</span>` : ''}</div>
        <div class="stophd">${p && !p.photoId ? `<span class="mini">${miniHTML(p)}</span>` : ''}<h2>${p ? '' : esc((it.icon || '📝') + ' ')}${esc(p ? p.title : it.text || 'Note')}</h2></div>
        ${bookingBits(it, p) || w ? `<div class="row tl-book">${bookingBits(it, p)}${w ? `<button class="btn small ghost" type="button" data-edit="${esc(it.iid)}">✎ Time &amp; booking</button>` : ''}</div>` : ''}
        ${p ? `<div class="where">${esc(whereOf(p))}</div>${p.summary ? `<p style="margin:0">${esc(p.summary)}</p>` : ''}
          <div class="facts" style="margin:0">${[['Time needed', p.duration], ['Hours', p.hours], ['Cost', [p.cost, p.costNote].filter(Boolean).join(' · ')]].filter(x => x[1]).map(([k, v]) => `<span class="fact"><b>${k}</b>${esc(v)}</span>`).join('')}${p.bookAhead && !it.booked ? `<span class="fact warn"><b>Booking</b>${esc(p.bookingNote || 'Book ahead')}</span>` : ''}</div>
          ${(p.tips || []).length ? `<ul style="margin:0;padding-left:1.1em">${p.tips.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
          ${p.myNotes ? `<p class="note" style="margin:0">${esc(p.myNotes)}</p>` : ''}
          <div class="row"><a class="btn primary" href="${esc(dirUrl(p))}" target="_blank" rel="noopener">Directions ↗</a><a class="btn" href="#/p/${esc(p.id)}">Details</a>${w ? `<label class="row small" style="gap:6px;margin-left:auto"><input type="checkbox" id="doneCk" ${it.done ? 'checked' : ''}> Done</label>` : ''}</div>` : ''}
        <div class="stopnav"><button class="btn" type="button" id="prev" ${i === 0 ? 'disabled' : ''}>← Previous</button><button class="btn sea" type="button" id="next" ${i >= stops.length - 1 ? 'disabled' : ''}>Next stop →</button></div>
      </div>
    </article>
    <section><div class="sechead"><h2 style="font-size:1.2rem">The whole day</h2><div class="row" style="flex-wrap:nowrap">${routePlaces.length > 1 ? `<a class="btn small" href="${esc(routeUrl(routePlaces))}" target="_blank" rel="noopener">Route in Maps ↗</a>` : ''}${w && !isMaybe(t) ? `<button class="btn small" type="button" data-jnew="${esc(day)}">📔 Journal</button>` : ''}${(() => { const m = [w && state.sample && canPlanDay(t, day) ? `<button type="button" role="menuitem" data-planday="${esc(day)}">✨ Plan day with Claude</button>` : '', fromIso(day) && !isMaybe(t) ? `<button type="button" role="menuitem" id="calDay">📅 Add day to calendar</button>` : ''].filter(Boolean);
        return m.length ? `<div class="menuwrap"><button class="more" type="button" data-menu aria-haspopup="menu" aria-expanded="false" aria-label="More for this day">⋯</button><div class="popmenu" role="menu" hidden>${m.join('')}</div></div>` : ''; })()}</div></div>${routeHint(t, day)}
      ${timelineHTML(t, day, i)}</section>`}
    ${alertsBox(t)}
  </div>`;
  keepAwake();
  const go = n => { state.stop[key] = n; render(); window.scrollTo(0, 0); };
  const pv = $('#prev'), nx = $('#next'); if(pv) pv.onclick = () => go(i - 1); if(nx) nx.onclick = () => go(i + 1);
  view.querySelectorAll('[data-goto]').forEach(a => a.onclick = e => { e.preventDefault(); go(+a.dataset.goto); });
  view.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => editItem(t, b.dataset.edit));
  view.querySelectorAll('[data-sorttime]').forEach(b => b.onclick = () => sortByTime(t, b.dataset.sorttime));
  view.querySelectorAll('[data-planday]').forEach(b => b.onclick = () => planDay(t, b.dataset.planday, b));
  const cd = $('#calDay'); if(cd) cd.onclick = () => downloadIcs(t, [day], dayLabel(t, day));
  wireAlerts(t);
  view.querySelectorAll('[data-livedone]').forEach(b => b.onclick = () => { b.disabled = true; delete state.stop[key];
    bdoc('trips/' + id).update({ items: { [b.dataset.livedone]: { done: true } } }).catch(() => toast('Couldn’t save')); });
  const ll = $('#liveLoc'); if(ll) ll.onclick = () => { try{ if(liveLocOn()){ localStorage.removeItem(LIVE_LOC); state.here = null; } else { localStorage.setItem(LIVE_LOC, '1'); state.hereErr = ''; } }catch{} if(liveLocOn()) wantHere(); render(); };
  const dc = $('#doneCk'); if(dc) dc.onchange = async () => { await bdoc('trips/' + id).update({ items: { [it.iid]: { done: dc.checked } } }).catch(() => toast('Couldn’t save')); if(dc.checked && i < stops.length - 1) go(i + 1); };
}

/* As things get booked, a plan moves to Booked by itself (once: Undo, or "Still planning" on Edit, keeps it in Planning) */
const autoMoved = new Set();
function autoBook(){
  if(!canWrite()) return;
  for(const t of state.trips){ if(!isMaybe(t) || t.keepPlanning || isCancelled(t) || autoMoved.has(t.id) || !hasBooking(t)) continue;
    autoMoved.add(t.id);
    bdoc('trips/' + t.id).update({ maybe: false, bookedAt: Date.now() })
      .then(() => toast(`Your first booking is in: ${t.name || 'this plan'} moved to Booked`, { label: 'Undo', fn: () => bdoc('trips/' + t.id).update({ maybe: true, keepPlanning: true }).catch(() => {}) }))
      .catch(() => autoMoved.delete(t.id)); }
}
/* ---------- start ---------- */
async function start(){
  try{
    state.db = await window.claude.use('db'); state.user = await window.claude.use('user'); state.assets = await window.claude.use('assets');
  }catch{ view.innerHTML = '<p class="status">Couldn’t open Next Stop. Refresh to try again.</p>'; return; }
  const bk = window.NextStopWeb.books(); state.book = bk.active; const mine = bk.list.find(b => b.id === bk.active) || {};
  state.role = mine.role || 'viewer'; state.bookName = mine.name || ''; state.me = await state.user.id();
  $('#bookName').textContent = bk.list.length > 1 ? state.bookName : '';
  const err = () => { view.innerHTML = '<p class="status">Couldn’t load your trip book. Check your connection and refresh.</p>'; };
  state.db.collection('books/' + state.book + '/places').onSnapshot(s => { state.places = s.docs.map(d => ({ id: d.id, ...d.data() })).filter(p => p && p.createdAt); state.loadedP = true; schedule(); }, err);
  state.db.collection('books/' + state.book + '/imports').onSnapshot(s => { state.imports = s.docs.map(d => ({ id: d.id, ...d.data() })).filter(m => m && m.createdAt); schedule(); }, () => {});
  state.db.collection('books/' + state.book + '/trips').onSnapshot(s => { state.trips = s.docs.map(d => ({ id: d.id, ...d.data() })).filter(t => t && t.createdAt); state.loadedT = true; autoBook(); schedule(); syncAlerts(); }, err);
  state.db.doc('users/' + state.me + '/money/' + state.book).onSnapshot(s => { state.money = (s && s.exists && s.data()) || {}; schedule(); syncAlerts(); }, () => {});
  checkPush();
  state.sampleReady = window.claude.use('sample').then(s => { state.sample = s || null; state.claude = s ? 'on' : 'off'; schedule(); }).catch(() => { state.claude = 'off'; });
  /* Offline: everything saved on this device still opens and can be changed (it syncs when the connection is back),
     but Claude needs the internet, so its buttons go away until then */
  state.offline = !!(window.NextStopWeb.isOffline && window.NextStopWeb.isOffline());
  window.addEventListener('ns-offline', () => { state.offline = true; if(state.sample){ state.offSample = state.sample; state.sample = null; } schedule(); });
  window.addEventListener('ns-online', async () => { state.offline = false; syncAlerts(); const s = state.offSample || await window.NextStopWeb.recheckClaude().catch(() => null); state.offSample = null; state.sample = s || null; state.claude = s ? 'on' : 'off'; schedule(); });
  $('#acctBtn').onclick = $('#bnAcct').onclick = () => window.NextStopWeb.openAccount();
  $('#shareBtn').onclick = () => window.NextStopWeb.openShare();
  /* the live day moves on with the clock: redraw a trip that's happening today once a minute */
  setInterval(() => { const r = route(), t = r[0] === 't' && tripById(r[1]);
    if(t && !isMaybe(t) && ['go', 'journal', 'pack', 'costs', undefined].includes(r[2]) && dayKeys(t).includes(todayIso()) && !document.hidden && !document.querySelector('.modal')) schedule(); }, 60000);
  /* ⋯ menus: a button with data-menu opens the .popmenu next to it; choosing something, tapping elsewhere or Escape closes it */
  const closeMenus = except => { document.querySelectorAll('.popmenu:not([hidden])').forEach(m => { if(m === except) return; m.hidden = true; const b = m.previousElementSibling; if(b) b.setAttribute('aria-expanded', 'false'); });
    if(!except) setTimeout(() => { if(dirty && !editing()){ dirty = false; render(); } }, 0); };
  document.addEventListener('click', e => { const b = e.target.closest('[data-menu]');
    if(b){ const m = b.nextElementSibling; closeMenus(m); m.hidden = !m.hidden; b.setAttribute('aria-expanded', String(!m.hidden));
      if(!m.hidden){ const r = m.getBoundingClientRect(); m.classList.toggle('up', r.bottom > innerHeight - 70 && r.top > r.height + 80); const f = m.querySelector('button:not([disabled]), a'); if(f) f.focus({ preventScroll: true }); } return; }
    if(e.target.closest('.popmenu [role=menuitem]') || !e.target.closest('.popmenu')) closeMenus(); });
  document.addEventListener('keydown', e => { if(e.key !== 'Escape') return; const m = document.querySelector('.popmenu:not([hidden])'); if(!m) return; closeMenus(); const b = m.previousElementSibling; if(b) b.focus(); });
  window.addEventListener('hashchange', () => closeMenus());
  view.addEventListener('click', e => { const b = e.target.closest('[data-resort]'); if(!b) return; const t = tripById(b.dataset.resort); if(!t) return;
    const busy = document.createElement('button'); toast('✨ Claude is sorting your places into days…'); sortIntoDays(t, busy); });
  view.addEventListener('click', async e => { const b = e.target.closest('[data-canceltrip]'); if(!b) return; const t = tripById(b.dataset.canceltrip); if(!t) return;
    const ok = await confirmPanel('Cancel this trip?', `<p style="margin:0">${esc(t.name || 'This trip')} moves to <b>Travel history</b>, marked cancelled. Its places, bookings, costs and notes are kept, and its alerts stop.</p><p class="muted small" style="margin:0">Changed your mind? Restore it from its ⋯ menu.</p>`, 'Cancel the trip');
    if(ok) bdoc('trips/' + t.id).update({ cancelled: true, cancelledAt: Date.now() }).then(() => toast('Cancelled. It’s in your travel history.', { label: 'Undo', fn: () => bdoc('trips/' + t.id).update({ cancelled: false }).catch(() => {}) })).catch(() => toast('Couldn’t save')); });
  view.addEventListener('click', e => { const b = e.target.closest('[data-deltrip]'); if(!b) return; const t = tripById(b.dataset.deltrip); if(t) deleteTrip(t); });
  view.addEventListener('click', e => { const b = e.target.closest('[data-restoretrip]'); if(!b) return; const t = tripById(b.dataset.restoretrip); if(!t) return;
    bdoc('trips/' + t.id).update({ cancelled: false }).then(() => toast('Restored. It’s back in Booked.')).catch(() => toast('Couldn’t save')); });
  view.addEventListener('click', e => { const b = e.target.closest('[data-sharetrip]'); if(b){ const t = tripById(b.dataset.sharetrip); if(t) shareTrip(t); } });
  view.addEventListener('click', async e => { const b = e.target.closest('[data-official]'); if(!b) return; const t = tripById(b.dataset.official); if(!t) return;
    if(!t.start){ location.hash = '#/t/' + t.id + '/edit?official=1' + (/^\d{4}-\d{2}-\d{2}$/.test(b.dataset.go || '') ? '&go=' + b.dataset.go : ''); return; }
    const ok = await confirmPanel('Booked it?', `<p style="margin:0">${esc(t.name || 'This plan')} moves from Planning to <b>Booked</b>, with its countdown, and you can add it to your calendar.</p><p class="muted small" style="margin:0">${esc(tripDates(t))}. Booked different dates? Change them on Edit trip.</p>`, '✈️ Move to Booked');
    if(ok) bdoc('trips/' + t.id).update({ maybe: false, bookedAt: Date.now(), keepPlanning: false }).then(() => toast('Moved to Booked. Enjoy the countdown!')).catch(() => toast('Couldn’t save')); });
  view.addEventListener('click', async e => { const b = e.target.closest('[data-wxmove]'); if(!b) return; const t = tripById(route()[1]); if(!t) return; b.disabled = true;
    const from = (t.items[b.dataset.wxmove.split(',')[0]] || {}).day, ids = b.dataset.wxmove.split(','), to = b.dataset.to;
    for(const iid of ids){ const cur = tripById(t.id); await moveItem(cur, iid, to); }
    toast(`Moved to ${dayLabel(t, to).split(' · ')[0]}`, { label: 'Undo', fn: async () => { for(const iid of ids){ const cur = tripById(t.id); await moveItem(cur, iid, from); } } }); });
  view.addEventListener('click', e => { const b = e.target.closest('[data-shortest]'); if(!b) return; const t = tripById(route()[1]); if(t){ b.disabled = true; reorderShortest(t, b.dataset.shortest); } });
  view.addEventListener('click', e => { const b = e.target.closest('[data-importbk]'); if(b){ const t = tripById(b.dataset.importbk); if(t) bookingsDialog(t); } });
  view.addEventListener('click', e => { const t = tripById(route()[1]); if(!t || route()[0] !== 't') return;
    const n = e.target.closest('[data-jnew]'); if(n){ journalEditor(t, n.dataset.jnew); return; }
    const ed = e.target.closest('[data-jedit]'); if(ed){ journalEditor(t, '', ed.dataset.jedit); return; }
    const ph = e.target.closest('[data-jphoto]'); if(ph) photoViewer([...ph.parentNode.querySelectorAll('[data-jphoto]')].map(b => b.dataset.jphoto), ph.dataset.jphoto); });
  view.addEventListener('click', e => { const b = e.target.closest('[data-docs]'); if(b){ const t = tripById(b.dataset.docs); if(t) docsPanel(t); return; }
    const d = e.target.closest('[data-doc]'); if(d){ const t = tripById(route()[1]); if(t) openDoc(t, d.dataset.doc); } });
  view.addEventListener('click', e => { const b = e.target.closest('[data-caltrip]'); if(b){ const t = tripById(b.dataset.caltrip); if(t) downloadIcs(t, dayKeys(t), ''); } });
  render();
}
start();
})();
