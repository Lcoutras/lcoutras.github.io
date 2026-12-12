/* Trip ideas: every trip someone published, for anyone to browse, search and start their own trip from.
   Each card opens the trip idea (idea.html), which has "Use this trip". No account needed to look. */
(() => {
'use strict';
const CFG = window.NEXTSTOP_CONFIG || {};
const API = String(CFG.supabaseUrl || '').replace(/\/+$/, '') + '/rest/v1/rpc/';
const $ = (s, r = document) => r.querySelector(s);
const view = $('#view');
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hue = s => { let h = 0; for(const c of String(s || 'x')) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
async function rpc(fn, args){
  const res = await fetch(API + fn, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: CFG.supabaseKey }, body: JSON.stringify(args || {}) });
  if(!res.ok) throw new Error('HTTP ' + res.status);
  const t = await res.text(); return t ? JSON.parse(t) : null;
}
/* cover photos, a few at a time, once a card is near the screen */
const q = []; let busy = 0;
const pump = () => { while(busy < 4 && q.length){ const img = q.shift(); busy++;
  rpc('ns_shared_photo', { c: img.dataset.code, pid: img.dataset.photo }).then(d => { if(d && /^data:image\//.test(d)){ img.src = d; img.hidden = false; } }).catch(() => {}).finally(() => { busy--; pump(); }); } };
/* watch the card's band, not the image: a hidden image has no size, so it never comes into view */
const io = 'IntersectionObserver' in window ? new IntersectionObserver(es => es.forEach(e => { if(e.isIntersecting){ io.unobserve(e.target); q.push(e.target.querySelector('img[data-photo]')); pump(); } }), { rootMargin: '300px' }) : null;

const card = t => `<a class="ideacard" href="idea.html?c=${encodeURIComponent(t.code)}"><div class="band" style="--h:${hue(t.destination || t.name)}"><span class="bandname">🗺️ ${esc(t.destination || (t.countries || [])[0] || '')}</span>${t.cover ? `<img data-code="${esc(t.code)}" data-photo="${esc(t.cover)}" alt="" hidden>` : ''}</div>
  <div class="tb"><b>${esc(t.name)}</b><span class="muted small">${esc([t.destination && t.destination !== t.name ? t.destination : (t.countries || []).join(', '),
    t.days ? t.days + (t.days === 1 ? ' day' : ' days') : '', t.places + ' places'].filter(Boolean).join(' · '))}</span></div></a>`;

const params = new URLSearchParams(location.search);
view.innerHTML = `<div class="ideahead"><h1>Trip ideas</h1><p class="muted">Day-by-day trips made by Next Stop travelers. Open one to see its days and map, then copy it to start your own.</p></div>
  <form class="ideasearch" id="ideaForm" role="search"><input class="inp" id="ideaQ" type="search" placeholder="Search a place: Italy, Lisbon, Kyoto…" maxlength="60" aria-label="Search trip ideas" value="${esc(params.get('q') || '')}"><button class="btn primary" type="submit">Search</button></form>
  <div id="ideaList"><p class="status">Loading trip ideas…</p></div>`;
async function load(){
  const w = $('#ideaQ').value.trim(), list = $('#ideaList');
  history.replaceState(null, '', w ? '?q=' + encodeURIComponent(w) : location.pathname);
  let got; try{ got = await rpc('ns_public_trips', { q: w, lim: 60 }); }catch{ list.innerHTML = '<p class="status">Couldn’t load trip ideas. Check your connection and refresh.</p>'; return; }
  got = Array.isArray(got) ? got : [];
  if(!got.length){ list.innerHTML = `<div class="box ideaempty"><h3>${w ? `No trip ideas for “${esc(w)}” yet` : 'No trip ideas yet'}</h3><p>Plan a trip on Next Stop, then publish it from the trip’s Share menu to put it here for others.</p><div class="row">${w ? '<button class="btn" type="button" id="ideaAll">See all trip ideas</button>' : ''}<a class="btn primary" href="./">Plan a trip</a></div></div>`;
    const a = $('#ideaAll'); if(a) a.onclick = () => { $('#ideaQ').value = ''; load(); }; return; }
  list.innerHTML = `<div class="ideagrid">${got.map(card).join('')}</div>`;
  list.querySelectorAll('img[data-photo]').forEach(img => io ? io.observe(img.parentNode) : (q.push(img), pump()));
}
$('#ideaForm').onsubmit = e => { e.preventDefault(); load(); };
load();
})();
