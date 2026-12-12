/* A shared trip, read-only, for anyone with the link (no account needed).
   It shows that one trip: its days, places, hotels, notes and map. Never the packing list or who added what.
   "Copy to my trips" sends a signed-in person to the app, which copies the trip and its places into their book. */
(() => {
'use strict';
const CFG = window.NEXTSTOP_CONFIG || {};
const API = String(CFG.supabaseUrl || '').replace(/\/+$/, '') + '/rest/v1/rpc/';
const $ = (s, r = document) => r.querySelector(s);
const view = $('#view');
/* idea.html: a published trip idea (no dates, notes or journal), open to search engines; it refuses a private link */
const PUB = document.body.classList.contains('public');
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const code = String(new URLSearchParams(location.search).get('c') || location.hash.replace(/^#/, '')).replace(/[^a-z0-9]/g, '').slice(0, 40);

const KINDS = ['Sight', 'Arts & museums', 'Outdoors', 'Beach', 'Food & drink', 'Nightlife', 'Stay', 'Activity', 'Shopping', 'Day trip', 'Other'];
const KIND_ICON = { 'Sight': '🏛️', 'Arts & museums': '🎨', 'Outdoors': '🥾', 'Beach': '🏖️', 'Food & drink': '🍽️', 'Nightlife': '🍸', 'Stay': '🛏️', 'Activity': '🎟️', 'Shopping': '🛍️', 'Day trip': '🚗', 'Other': '📍' };
const DAY_HUES = [8, 210, 140, 280, 40, 180, 330, 95, 250, 20];
const kindOf = p => KINDS.includes(p && p.kind) ? p.kind : 'Other';
const hue = s => { let h = 0; for(const c of String(s || 'x')) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
const safeUrl = u => { try{ const x = new URL(String(u || '')); return /^https?:$/.test(x.protocol) ? x.toString() : ''; }catch{ return ''; } };
const hostOf = u => { try{ return new URL(u).hostname.replace(/^www\./, ''); }catch{ return ''; } };
const hasXY = p => p && isFinite(p.lat) && isFinite(p.lng) && p.lat !== null && p.lng !== null && p.lat !== '' && p.lng !== '';
const mapsQuery = p => p.address ? (p.title ? p.title + ', ' : '') + p.address : [p.title, p.city || p.area, p.country].filter(Boolean).join(', ');
const mapsUrl = p => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(mapsQuery(p));
const toast = t => { const x = $('#toast'); x.textContent = t; x.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => x.classList.remove('show'), 2600); };

const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const fromIso = s => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
const fmt = (s, o) => { const d = fromIso(s); return d ? d.toLocaleDateString(undefined, o || { weekday: 'short', month: 'short', day: 'numeric' }) : ''; };
const daysBetween = (a, b) => Math.round((fromIso(b) - fromIso(a)) / 86400000);
function dayKeys(t){
  if(t.start && t.end && fromIso(t.start) && fromIso(t.end) && t.end >= t.start){
    const out = [], d = fromIso(t.start); while(iso(d) <= t.end && out.length < 45){ out.push(iso(d)); d.setDate(d.getDate() + 1); } return out; }
  if(t.nDays === 0 || t.nDays === '0') return [];   /* no days yet: one list of things to do */
  const n = Math.max(1, Math.min(30, Number(t.nDays) || 3)); return Array.from({ length: n }, (_, i) => 'd' + (i + 1));
}
function tripDates(t){
  if(t.start && t.end) return fmt(t.start, { month: 'short', day: 'numeric' }) + ' – ' + fmt(t.end, { month: 'short', day: 'numeric', year: 'numeric' }) + ' · ' + (t.end === t.start ? '1 day' : (daysBetween(t.start, t.end) + 1) + ' days');
  if(t.start) return 'From ' + fmt(t.start, { month: 'short', day: 'numeric', year: 'numeric' });
  return dayKeys(t).length ? dayKeys(t).length + (dayKeys(t).length === 1 ? ' day' : ' days') : 'No dates or days yet';
}

async function rpc(fn, args){
  const res = await fetch(API + fn, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: CFG.supabaseKey }, body: JSON.stringify(args || {}) });
  if(!res.ok) throw new Error('HTTP ' + res.status);
  const t = await res.text(); return t ? JSON.parse(t) : null;
}

/* photos: fetched a few at a time, only for places in this trip */
const photoQ = []; let photoBusy = 0;
function loadPhotos(){
  while(photoBusy < 4 && photoQ.length){
    const img = photoQ.shift(); photoBusy++;
    rpc('ns_shared_photo', { c: code, pid: img.dataset.photo }).then(d => { if(d && /^data:image\//.test(d)){ img.src = d; img.hidden = false; const c = img.nextElementSibling; if(c && c.classList.contains('cover')) c.remove(); } })
      .catch(() => {}).finally(() => { photoBusy--; loadPhotos(); });
  }
}
const coverHTML = p => `<div class="cover" style="--h:${hue(p.title)}" role="img" aria-label="${esc(p.title || 'Place')}"><div><i aria-hidden="true">${KIND_ICON[kindOf(p)]}</i><span>${esc(p.title || '')}</span></div></div>`;
const pic = p => p.photoId ? `<img data-photo="${esc(p.photoId)}" alt="" hidden>${coverHTML(p)}` : coverHTML(p);

function details(p){
  const facts = [['Time needed', p.duration], ['Best time', p.bestTime], ['Hours', p.hours], ['Cost', [p.cost, p.costNote].filter(Boolean).join(' · ')]].filter(x => x[1]);
  const list = (h, a) => Array.isArray(a) && a.length ? `<h4>${h}</h4><ul>${a.slice(0, 8).map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '';
  const web = safeUrl(p.website), src = safeUrl(p.sourceUrl);
  return `<div class="pdetail">
    ${p.summary ? `<p>${esc(p.summary)}</p>` : ''}
    ${facts.length || p.bookAhead ? `<div class="facts">${facts.map(([k, v]) => `<span class="fact"><b>${k}</b>${esc(v)}</span>`).join('')}${p.bookAhead ? `<span class="fact warn"><b>Book ahead</b>${esc(p.bookingNote || 'Reserve before you go')}</span>` : ''}</div>` : ''}
    ${list('Why go', p.why)}${list('Tips', p.tips)}
    ${p.address ? `<p class="muted small">📍 ${esc(p.address)}</p>` : ''}
    <div class="row"><a class="btn small" href="${esc(mapsUrl(p))}" target="_blank" rel="noopener">Google Maps</a>${web ? `<a class="btn small" href="${esc(web)}" target="_blank" rel="noopener">Website</a>` : ''}${src ? `<a class="btn small ghost" href="${esc(src)}" target="_blank" rel="noopener">Seen on ${esc(p.platform || hostOf(src))}</a>` : ''}</div>
  </div>`;
}

function render(data){
  const t = data.trip || {}, P = data.places || {}, keys = dayKeys(t), stays = t.stays || {};
  document.title = (t.name || 'A trip') + (PUB ? ' · Trip idea' : '') + ' · Next Stop';
  if(PUB){ const md = document.querySelector('meta[name="description"]'), np = Object.keys(P).length;
    if(md) md.content = `${t.name || 'A trip'}: a ${keys.length ? keys.length + '-day ' : ''}trip plan${t.destination ? ' for ' + t.destination : ''} with ${np} places, hotels and a map. Copy it to start your own trip on Next Stop.`; }
  const items = Object.entries(t.items || {}).map(([iid, it]) => ({ iid, ...it })).filter(it => !it.placeId || P[it.placeId]);
  const byDay = k => items.filter(it => k === '' ? !keys.includes(it.day) : it.day === k).sort((a, b) => (a.order || 0) - (b.order || 0));
  /* same time column as the app: start, with the end under it when there is one */
  const tm = it => `<span class="tm">${esc(it.time || '')}${it.time && it.end ? `<small>${esc(it.end)}</small>` : ''}</span>`;
  const itemHTML = it => {
    if(!it.placeId) return `<li class="item note-item">${tm(it)}<div class="it"><b>${it.icon && it.icon !== '📝' ? esc(it.icon) + ' ' : ''}${esc(it.text)}</b><small>Note</small></div></li>`;
    const p = P[it.placeId];
    return `<li class="sitem"><details><summary class="item">${tm(it)}<span class="mini">${pic(p)}</span>
      <span class="it"><b>${esc(p.title || 'A place')}</b><small>${esc([KIND_ICON[kindOf(p)] + ' ' + kindOf(p), p.city || p.area, p.duration].filter(Boolean).join(' · '))}</small></span><span class="chev" aria-hidden="true">▾</span></summary>
      ${details(p)}</details></li>`;
  };
  const stayBar = (k, i) => { const st = P[stays[k]], prev = i > 0 ? P[stays[keys[i - 1]]] : null;
    if(!st) return '';
    return `<div class="staybar set">${prev && prev !== st ? `<span class="muted small">From ${esc(prev.title)} →</span>` : ''}<span>🛏️ <b>${esc(st.title)}</b>${st.city ? ` <small class="muted">${esc(st.city)}</small>` : ''}</span></div>`; };
  const dayBox = (k, i) => { const list = byDay(k);
    if(!list.length && !P[stays[k]]) return `<section class="day"><div class="dayhead"><h3>Day ${i + 1}${fromIso(k) ? ` <small>${esc(fmt(k))}</small>` : ''}</h3></div><p class="hint">A free day.</p></section>`;
    return `<section class="day"><div class="dayhead"><h3>Day ${i + 1}${fromIso(k) ? ` <small>${esc(fmt(k))}</small>` : ''}</h3></div>${stayBar(k, i)}${list.length ? `<ul class="items">${list.map(itemHTML).join('')}</ul>` : ''}</section>`; };
  const loose = byDay('');
  const nPlaces = new Set(items.map(it => it.placeId).filter(Boolean)).size;
  /* the journal, when the people who shared the trip chose to show it: day by day, photos first */
  const jl = Object.values(t.journal || {}).filter(e => e && (e.text || (e.photos || []).length)).sort((a, b) => (a.at || 0) - (b.at || 0));
  const jDay = e => keys.includes(e.day) ? e.day : (keys[0] || '');
  /* once the trip is over, the journal opens with a short recap: how many days, places, towns and photos */
  const over = keys.length && fromIso(keys[keys.length - 1]) && iso(new Date()) > keys[keys.length - 1], hotelIds = new Set(Object.values(stays));
  const rPlaces = [...new Set(items.filter(it => it.placeId && keys.includes(it.day) && !hotelIds.has(it.placeId)).map(it => it.placeId))].map(id => P[id]);
  const rTowns = new Set(rPlaces.map(p => p.city || p.area).filter(Boolean)), rPhotos = jl.reduce((a, e) => a + (e.photos || []).length, 0);
  const recapBox = over ? `<section class="recap" aria-label="Trip recap"><div class="rctop"><h2><span class="rctag">🎞️ Trip recap</span></h2></div><div class="rcstats">${[[keys.length, keys.length === 1 ? 'day' : 'days'], [rPlaces.length, rPlaces.length === 1 ? 'place' : 'places'], rTowns.size > 1 ? [rTowns.size, 'towns & cities'] : null, [rPhotos, rPhotos === 1 ? 'photo' : 'photos']]
    .filter(x => x && x[0]).map(([n, l]) => `<div><b>${n}</b><span>${l}</span></div>`).join('')}</div></section>` : '';
  const jPhotos = ids => { const l = (ids || []).slice(0, 8); return l.length ? `<div class="jphotos n${Math.min(l.length, 4)}">${l.map(id => `<button class="jph" type="button" data-big="${esc(id)}" aria-label="See the photo larger"><img data-photo="${esc(id)}" alt="" hidden></button>`).join('')}</div>` : ''; };
  const jEntry = e => { const p = e.placeId && P[e.placeId];
    return `<article class="jentry">${jPhotos(e.photos)}${e.text ? `<div class="jtext">${esc(e.text).split(/\n{2,}/).map(x => `<p>${x.replace(/\n/g, '<br>')}</p>`).join('')}</div>` : ''}${p ? `<div class="jmeta"><span class="jplace">📍 ${esc(p.title)}</span></div>` : ''}</article>`; };
  const journalHTML = jl.length ? `<div class="jwrap" id="journalView" hidden>${recapBox}${(keys.length ? keys : ['']).map((k, i) => { const l = jl.filter(e => keys.length ? jDay(e) === k : true);
      return l.length ? `<section class="jday"><div class="sechead"><h2>${k ? `Day ${i + 1}${fromIso(k) ? ` <small class="muted">${esc(fmt(k))}</small>` : ''}` : 'The trip'}</h2></div>${l.map(jEntry).join('')}</section>` : ''; }).join('')}</div>` : '';
  view.innerHTML = `
    <div class="triphead"><div><p class="muted small sharedtag">${PUB ? 'A trip idea on Next Stop' : t.maybe ? 'A trip idea shared with you · not decided yet' : 'A trip shared with you'}</p><h1>${esc(t.name || 'A trip')}</h1>
      <div class="muted">${esc([t.destination, tripDates(t), nPlaces ? nPlaces + ' place' + (nPlaces === 1 ? '' : 's') : ''].filter(Boolean).join(' · '))}</div></div>
      <div class="row"><button class="btn primary" type="button" id="copyTrip">${PUB ? '＋ Use this trip' : '＋ Copy to my trips'}</button></div></div>
    ${jl.length ? `<nav class="subtabs" aria-label="Trip sections"><a href="#plan" aria-current="page" data-tab="plan">Plan</a><a href="#journal" data-tab="journal">${over ? '🎞️ Recap &amp; journal' : `📔 Journal · ${jl.length}`}</a></nav>` : ''}
    ${journalHTML}<div id="planView">
    ${t.notes ? `<p class="note">${esc(t.notes)}</p>` : ''}
    <div class="maplegend" id="legend" role="list"></div>
    <div class="mapbox sharedmap" id="map"></div>
    <div class="days">${keys.map(dayBox).join('')}
      ${loose.length ? `<section class="day ${keys.length ? 'unsched' : 'wish'}"><div class="dayhead"><h3>${keys.length ? 'Also on the list' : 'Things to do'}</h3></div><ul class="items">${loose.map(itemHTML).join('')}</ul></section>` : ''}</div></div>
    ${PUB ? `<div class="box sharedfoot"><h3>Make it your trip</h3><p>Copy it to Next Stop, then set your dates, swap places in and out, and add what you find on TikTok, Instagram or Google Maps. It’s free.</p>
      <div class="row"><button class="btn primary" type="button" id="copyTrip2">＋ Use this trip as a template</button><a class="btn" href="explore.html">More trip ideas</a><a class="btn ghost" href="../">What is Next Stop?</a></div></div>`
    : `<div class="box sharedfoot"><h3>Plan your own with Next Stop</h3><p>Save places from TikTok, Instagram, Google Maps or a friend’s message, then turn them into a trip like this one.</p>
      <div class="row"><button class="btn primary" type="button" id="copyTrip2">＋ Copy this trip to my trips</button><a class="btn" href="../">What is Next Stop?</a></div></div>`}`;
  photoQ.push(...view.querySelectorAll('#planView img[data-photo]')); loadPhotos();
  let jLoaded = false;
  const tab = which => { const j = which === 'journal' && jl.length; $('#planView').hidden = !!j; const jv = $('#journalView'); if(jv) jv.hidden = !j;
    view.querySelectorAll('[data-tab]').forEach(a => a.dataset.tab === (j ? 'journal' : 'plan') ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
    if(j && !jLoaded){ jLoaded = true; photoQ.unshift(...jv.querySelectorAll('img[data-photo]')); loadPhotos(); }
    if(!j && window.tripMap) setTimeout(() => window.tripMap.invalidateSize(), 30); };
  view.querySelectorAll('[data-tab]').forEach(a => a.onclick = e => { e.preventDefault(); history.replaceState(null, '', '#' + a.dataset.tab); tab(a.dataset.tab); });
  view.addEventListener('click', e => { const b = e.target.closest('[data-big]'); if(!b) return; const img = b.querySelector('img'); if(!img || !img.src) return;
    const m = document.createElement('div'); m.className = 'modal jview'; m.innerHTML = `<div class="jvbox" role="dialog" aria-modal="true" aria-label="Photo"><img src="${img.src}" alt=""><div class="row jvnav"><button class="btn small" type="button">Close</button></div></div>`;
    const close = () => { m.remove(); document.removeEventListener('keydown', k); }; const k = ev => { if(ev.key === 'Escape') close(); };
    document.addEventListener('keydown', k); m.onclick = ev => { if(ev.target === m || ev.target.closest('button')) close(); }; document.body.append(m); });
  const copy = () => { location.href = './?copy=' + encodeURIComponent(code); };
  $('#copyTrip').onclick = copy; $('#copyTrip2').onclick = copy;
  drawMap(t, P, keys, byDay);
  if(location.hash === '#journal') tab('journal');
}

function drawMap(t, P, keys, byDay){
  const L = window.L, host = $('#map');
  const days = [...keys.map((k, i) => ({ k, label: 'Day ' + (i + 1), hue: DAY_HUES[i % DAY_HUES.length] })), { k: '', label: keys.length ? 'Also on the list' : 'Things to do', hue: null }]
    .map(d => ({ ...d, places: byDay(d.k).map(it => it.placeId && P[it.placeId]).filter(Boolean) })).filter(d => d.places.length);
  const hotels = [...new Set(keys.map(k => (t.stays || {})[k]).filter(id => id && P[id]))].map(id => P[id]);
  const all = [...days.flatMap(d => d.places), ...hotels].filter(hasXY);
  if(!L || !all.length){ host.remove(); $('#legend').remove(); return; }
  $('#legend').innerHTML = days.map(d => `<span role="listitem"><i style="--h:${d.hue ?? 0}"${d.hue == null ? ' class="grey"' : ''}></i>${esc(d.label)}</span>`).join('') + (hotels.length ? '<span role="listitem">🛏️ Where they stay</span>' : '');
  const map = window.tripMap = L.map(host, { zoomControl: true, worldCopyJump: true, scrollWheelZoom: false });
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors' }).addTo(map);
  const pin = (h, text, big) => L.divIcon({ className: '', html: `<span class="pin${big ? ' big' : ''}" style="--h:${h}"><b>${text}</b></span>`, iconSize: [30, 30], iconAnchor: [15, 30], popupAnchor: [0, -28] });
  const pop = p => `<b>${esc(p.title || '')}</b><br><small>${esc([kindOf(p), p.city || p.area].filter(Boolean).join(' · '))}</small><br><a href="${esc(mapsUrl(p))}" target="_blank" rel="noopener">Google Maps</a>`;
  const pts = [];
  for(const d of days){ const xy = d.places.filter(hasXY), color = d.hue == null ? '#8a96a0' : `hsl(${d.hue} 70% 42%)`;
    if(d.k && xy.length > 1) L.polyline(xy.map(p => [p.lat, p.lng]), { color, weight: 3, opacity: .75, dashArray: '6 6' }).addTo(map);
    xy.filter(p => !hotels.includes(p)).forEach(p => { const n = d.places.indexOf(p) + 1; L.marker([p.lat, p.lng], { icon: pin(d.hue ?? 210, d.k ? n : '•', !!d.k), title: p.title }).bindPopup(`<small>${esc(d.label)}${d.k ? ' · stop ' + n : ''}</small><br>` + pop(p)).addTo(map); pts.push([p.lat, p.lng]); }); }
  hotels.filter(hasXY).forEach(h => { L.marker([h.lat, h.lng], { icon: L.divIcon({ className: '', html: '<span class="hotelpin">🛏️</span>', iconSize: [32, 32], iconAnchor: [16, 16], popupAnchor: [0, -14] }), title: h.title, zIndexOffset: 500 }).bindPopup(pop(h)).addTo(map); pts.push([h.lat, h.lng]); });
  const fit = () => { if(pts.length === 1) map.setView(pts[0], 13); else map.fitBounds(L.latLngBounds(pts).pad(0.15), { maxZoom: 14 }); };
  fit(); setTimeout(() => { map.invalidateSize(); fit(); }, 150);
}

const gone = () => { view.innerHTML = PUB
    ? `<div class="box sharedfoot" style="margin-top:24px"><h2>This trip idea isn’t available</h2><p>The person who published it may have taken it down.</p><div class="row"><a class="btn primary" href="explore.html">See other trip ideas</a><a class="btn" href="../">What is Next Stop?</a></div></div>`
    : `<div class="box sharedfoot" style="margin-top:24px"><h2>This trip link isn’t working</h2><p>The person who shared it may have turned the link off, or the trip was deleted. Ask them for a new link.</p><div class="row"><a class="btn primary" href="./">Open Next Stop</a><a class="btn" href="../">What is Next Stop?</a></div></div>`;
  document.title = 'Trip not found · Next Stop'; const r = document.createElement('meta'); r.name = 'robots'; r.content = 'noindex'; document.head.append(r); };
if(!code) gone();
else rpc('ns_shared_trip', { c: code }).then(d => d && d.trip && (!PUB || d.pub) ? render(d) : gone())
  .catch(() => { view.innerHTML = '<p class="status">Couldn’t load the trip. Check your connection and refresh.</p>'; });
})();
