// Next Stop: asks Claude for the travel app (reading posts about places, filling in the details,
// sorting a trip into days, packing lists, picking a cover photo). Only signed-in people get through,
// and the Anthropic API key stays here as a secret (shared with Savor's function), never in the website.
import Anthropic from "npm:@anthropic-ai/sdk@1.8.0";
import { gmapsText, isGmaps } from "./gmaps.ts";
import { isViator, tourText, viatorCode, viatorOn, viatorProduct, viatorSearch, type Tour, type ViatorState } from "./viator.ts";
import { faresOn, firstPlace, findPlace, monthFares, dateFare, searchUrl, someDates, type FareState } from "./fares.ts";

const MODEL = "claude-sonnet-5-5";
const PICK_MODEL = "claude-haiku-5-5"; // choosing a cover photo is a quick visual judgment
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

// Accounts edition: the page sends the signed-in person's own token. Check it, and charge their daily allowance.
async function userOk(token: string): Promise<boolean> {
  const url = Deno.env.get("SUPABASE_URL"), anon = Deno.env.get("SUPABASE_ANON_KEY");
  if (!url || !anon || !token) return false;
  try { const res = await fetch(`${url}/auth/v1/user`, { headers: { apikey: anon, Authorization: `Bearer ${token}` } }); return res.ok; } catch { return false; }
}
// Charges what this call costs. A place import (one place added with Claude) counts once, however many
// calls it takes; small extras count against a generous daily guard. Returns what the page should show.
type Charge = { importsLeft?: number | null; unlimited?: boolean; err?: { code: string; message: string; status: number } };
async function rpcAs(token: string, fn: string, args: Record<string, unknown>): Promise<{ ok: boolean; json?: Record<string, unknown>; text: string }> {
  const url = Deno.env.get("SUPABASE_URL"), anon = Deno.env.get("SUPABASE_ANON_KEY");
  const res = await fetch(`${url}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: anon!, Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(args) });
  const text = await res.text(); let json: Record<string, unknown> | undefined; try { json = JSON.parse(text); } catch { /* not json */ }
  return { ok: res.ok, json, text };
}
async function chargeCall(token: string, importId: string, needsImport: boolean): Promise<Charge> {
  if (importId) {
    const r = await rpcAs(token, "ns_import_use", { import_id: importId });
    if (r.ok) return { importsLeft: typeof r.json?.left === "number" ? (r.json.left as number) : null, unlimited: !!r.json?.unlimited };
    if (/weekly_limit/.test(r.text)) return { err: { status: 429, code: "weekly_limit", message: "You have used this week's place imports. They reset on Monday." } };
    if (/import_calls/.test(r.text)) return { err: { status: 429, code: "import_calls", message: "That import used too many steps. Start it again." } };
    return { err: { status: 400, code: "invalid_argument", message: "Couldn't check your imports." } };
  }
  if (needsImport) return { err: { status: 400, code: "refresh_needed", message: "Please refresh Next Stop to update it, then try again." } };
  const r = await rpcAs(token, "ns_use", { cost: 1 });
  if (r.ok) return {};
  if (/daily_limit/.test(r.text)) return { err: { status: 429, code: "daily_limit", message: "You have used today's extra Claude requests. They reset overnight." } };
  return {};
}

// ---------- photos: the main picture from the pages Claude used ----------
const safePage = (u: string) => {
  try {
    const x = new URL(u);
    if (!/^https?:$/.test(x.protocol)) return null;
    const h = x.hostname.toLowerCase();
    if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") || /^[\d.]+$/.test(h) || h.includes(":")) return null;
    return x;
  } catch { return null; }
};
async function fetchLimited(u: URL, maxBytes: number, accept: string) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 7000);
  try {
    const res = await fetch(u, { signal: ctl.signal, redirect: "follow", headers: { "User-Agent": "NextStop/1.0 (travel planner; +https://lcoutras.github.io/nextstop/)", Accept: accept } });
    if (!res.ok || !res.body) return null;
    const reader = res.body.getReader(); const chunks: Uint8Array[] = []; let n = 0;
    while (true) { const { done, value } = await reader.read(); if (done) break; n += value.length; if (n > maxBytes) { ctl.abort(); return null; } chunks.push(value); }
    const out = new Uint8Array(n); let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; }
    return { bytes: out, type: (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase(), url: res.url };
  } catch { return null; } finally { clearTimeout(t); }
}
function imagesFromHtml(html: string, base: string): string[] {
  const out: string[] = [];
  const add = (u: string | null | undefined) => {
    if (!u) return; try { const x = new URL(u.replace(/&amp;/g, "&").replace(/\\\//g, "/"), base).toString(); if (!out.includes(x)) out.push(x); } catch { /* skip */ } };
  for (const attr of ["og:image", "og:image:url", "og:image:secure_url", "twitter:image", "twitter:image:src"]) {
    const re = new RegExp(`<meta[^>]+(?:property|name)=["']${attr}["'][^>]*>`, "gi");
    for (const m of html.match(re) || []) { const c = m.match(/content=["']([^"']+)["']/i); add(c && c[1]); }
  }
  // Pages list their main photo in structured data, often in several shapes (1:1, 4:3, 16:9).
  for (const block of html.match(/"image"\s*:\s*(\[[^\]]*\]|\{[^}]*\}|"[^"]+")/gi) || []) {
    for (const m of block.match(/https?:[^"\s]+?\.(?:jpe?g|png|webp)(?:\?[^"\s]*)?(?=")/gi) || []) add(m);
  }
  return out.slice(0, 6);
}
// Width and height straight from the file header (JPEG, PNG, GIF, WebP).
function imageSize(b: Uint8Array): { w: number; h: number } | null {
  const u16 = (i: number) => (b[i] << 8) | b[i + 1], le16 = (i: number) => b[i] | (b[i + 1] << 8);
  if (b[0] === 0x89 && b[1] === 0x50) return { w: (b[16] << 24 | b[17] << 16 | b[18] << 8 | b[19]) >>> 0, h: (b[20] << 24 | b[21] << 16 | b[22] << 8 | b[23]) >>> 0 };
  if (b[0] === 0x47 && b[1] === 0x49) return { w: le16(6), h: le16(8) };
  if (b[0] === 0x52 && b[8] === 0x57) { const t = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (t === "VP8X") return { w: 1 + (b[24] | b[25] << 8 | b[26] << 16), h: 1 + (b[27] | b[28] << 8 | b[29] << 16) };
    if (t === "VP8 ") return { w: le16(26) & 0x3fff, h: le16(28) & 0x3fff };
    if (t === "VP8L") { const v = b[21] | b[22] << 8 | b[23] << 16 | b[24] << 24; return { w: 1 + (v & 0x3fff), h: 1 + ((v >> 14) & 0x3fff) }; } }
  if (b[0] === 0xff && b[1] === 0xd8) { let i = 2;
    while (i + 9 < b.length) { if (b[i] !== 0xff) { i++; continue; } const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: u16(i + 5), w: u16(i + 7) };
      i += 2 + u16(i + 2); } }
  return null;
}
const b64 = (bytes: Uint8Array) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
type Photo = { page: string; site: string; media_type: string; data: string; w: number; h: number; fit: "fill" | "whole"; chosenBy?: string; credit?: string };
// Without Claude: prefer pictures close to the card's 4:3 shape and large enough to look sharp.
const shapeScore = (p: Photo) => -Math.abs(Math.log((p.w / p.h) / (4 / 3))) + Math.min(p.w, 1600) / 4000;
// YouTube pages can't be read, but every video's own thumbnail sits at a fixed address.
const ytId = (u: URL): string | null => {
  const h = u.hostname.toLowerCase().replace(/^(www|m|music)\./, "");
  let id: string | null = null;
  if (h === "youtu.be") id = u.pathname.slice(1).split("/")[0];
  else if (h === "youtube.com") { if (u.pathname === "/watch") id = u.searchParams.get("v"); else { const m = u.pathname.match(/^\/(shorts|embed|live)\/([\w-]+)/); if (m) id = m[2]; } }
  return id && /^[\w-]{6,15}$/.test(id) ? id : null;
};
// Real photos of the place itself: Wikipedia's main image for the place's article, and matching files on
// Wikimedia Commons. Both are free to reuse with credit, so the photographer and license are kept.
type Found = { url: string; page: string; site: string; credit: string };
const stripTags = (t: string) => decodeEntities(String(t || "").replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
// Wikimedia's API sometimes answers "too many requests" when many places are looked up at once (a big import):
// wait as it asks (a few seconds at most) and try again, rather than give up on the photo.
async function getJson(u: string): Promise<any> {
  for (let i = 0; i < 3; i++) {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 7000);
    try {
      const res = await fetch(u, { signal: ctl.signal, headers: { "User-Agent": "NextStop/1.0 (travel planner; +https://lcoutras.github.io/nextstop/)", Accept: "application/json" } });
      if (res.status === 429 || res.status === 503) {
        try { await res.body?.cancel(); } catch { /* fine */ }
        const wait = Math.min(Math.max(Number(res.headers.get("retry-after")) || 0, 1.5 * (i + 1)), 5);
        console.log(JSON.stringify({ wikimedia: res.status, wait })); clearTimeout(t);
        await new Promise((r) => setTimeout(r, wait * 1000)); continue;
      }
      if (!res.ok) { try { await res.body?.cancel(); } catch { /* fine */ } return null; }
      const txt = await res.text(); if (txt.length > 1_000_000) return null;
      return JSON.parse(txt);
    } catch { return null; } finally { clearTimeout(t); }
  }
  return null;
}
/* Map coordinates for saved places. First OpenStreetMap's place search (Nominatim), one request a second as its rules ask;
   each place tries its full name, then just the town. Nominatim often refuses requests from cloud servers, so when it
   refuses (or time runs short) the rest go to Claude in one quick call: these are mostly well-known places.
   "tried" lists every place actually looked up, so the app marks only those as not found. */
type GeoAsk = { id: string; q: string[] };
type GeoHit = { id: string; lat: number; lng: number; exact: boolean; src: "osm" | "claude" };
async function osmSearch(q: string): Promise<{ status: number; hit: { lat: number; lng: number } | null }> {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 6000);
  try {
    const res = await fetch("https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=" + encodeURIComponent(q), { signal: ctl.signal, headers: { "User-Agent": "NextStop/1.0 (travel planner; +https://lcoutras.github.io/nextstop/)", Accept: "application/json", Referer: "https://lcoutras.github.io/nextstop/" } });
    if (!res.ok) { try { await res.body?.cancel(); } catch { /* fine */ } return { status: res.status, hit: null }; }
    const j = await res.json().catch(() => null); const r = Array.isArray(j) && j[0]; const lat = r ? Number(r.lat) : NaN, lng = r ? Number(r.lon) : NaN;
    return { status: 200, hit: isFinite(lat) && isFinite(lng) ? { lat, lng } : null };
  } catch { return { status: 0, hit: null }; } finally { clearTimeout(t); }
}
async function claudeCoords(asks: GeoAsk[], apiKey: string): Promise<GeoHit[]> {
  const client = new Anthropic({ apiKey });
  const list = asks.map((a) => `${a.id}: ${a.q[0]}`).join("\n");
  const res = await client.messages.create({ model: PICK_MODEL, max_tokens: 3000, messages: [{ role: "user", content: `Give the map position (latitude and longitude, WGS84, 4 decimals) of each place below, for pins on a travel map. For a hike, park, coast or region, use its best-known spot (the main viewpoint, trailhead or visitor centre). Use "exact": true when you know where the place itself is, false when you only know its town (then give the town centre). Leave out any place you can't place at all.
${list}
Return ONLY JSON: {"places":[{"id":"…","lat":0,"lng":0,"exact":true}]}` }] });
  const text = res.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("");
  const m = text.match(/\{[\s\S]*\}/); if (!m) return [];
  let parsed: { places?: { id?: string; lat?: number; lng?: number; exact?: boolean }[] }; try { parsed = JSON.parse(m[0]); } catch { return []; }
  const ids = new Set(asks.map((a) => a.id));
  return (parsed.places || []).filter((p) => p && ids.has(String(p.id)) && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng)) && Math.abs(Number(p.lat)) <= 90 && Math.abs(Number(p.lng)) <= 180 && !(Number(p.lat) === 0 && Number(p.lng) === 0))
    .map((p) => ({ id: String(p.id), lat: Number(p.lat), lng: Number(p.lng), exact: !!p.exact, src: "claude" as const }));
}
async function geocode(asks: GeoAsk[], apiKey?: string): Promise<{ places: GeoHit[]; tried: string[] }> {
  const out: GeoHit[] = [], tried: string[] = [];
  let last = 0, osmOk = true;
  const started = Date.now();
  for (const a of asks) {
    if (!osmOk || Date.now() - started > 20000) break;     // leave time for Claude to place the rest
    for (const [i, q] of a.q.entries()) {
      const wait = 1100 - (Date.now() - last); if (wait > 0) await new Promise((r) => setTimeout(r, wait)); last = Date.now();
      const r = await osmSearch(q);
      if (r.status !== 200) { osmOk = false; console.log(JSON.stringify({ nominatim: r.status })); break; }
      if (r.hit) { out.push({ id: a.id, ...r.hit, exact: i === 0, src: "osm" }); break; }
    }
    if (osmOk) tried.push(a.id);
  }
  const rest = asks.filter((a) => !out.some((h) => h.id === a.id));
  if (rest.length && apiKey) {
    try { const got = await claudeCoords(rest, apiKey); out.push(...got); tried.push(...rest.map((a) => a.id).filter((id) => !tried.includes(id))); }
    catch (e) { console.log("claude coords failed", String(e).slice(0, 200)); }
  }
  console.log(JSON.stringify({ geocode: asks.length, osm: out.filter((h) => h.src === "osm").length, claude: out.filter((h) => h.src === "claude").length, osmOk }));
  return { places: out, tried };
}
async function wikiImages(place: string): Promise<Found[]> {
  const q = place.replace(/[^\p{L}\p{N} ,'&.-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 120); if (!q) return [];
  const name = q.split(",")[0].trim();
  const [wp, cm] = await Promise.all([
    getJson(`https://en.wikipedia.org/w/api.php?action=query&format=json&generator=search&gsrlimit=3&gsrsearch=${encodeURIComponent(q)}&prop=pageimages&piprop=name`),
    getJson(`https://commons.wikimedia.org/w/api.php?action=query&format=json&list=search&srnamespace=6&srlimit=6&srsearch=${encodeURIComponent(name + " " + (q.split(",")[1] || "").trim())}`),
  ]);
  const files: string[] = [];
  const pages = Object.values((wp?.query?.pages || {}) as Record<string, { index?: number; pageimage?: string; title?: string }>).sort((a, b) => (a.index || 0) - (b.index || 0));
  for (const pg of pages) if (pg.pageimage && !/\.svg$/i.test(pg.pageimage)) files.push("File:" + pg.pageimage);
  for (const r of (cm?.query?.search || []) as { title: string }[]) if (/\.(jpe?g|png|webp)$/i.test(r.title) && !files.includes(r.title)) files.push(r.title);
  if (!files.length) return [];
  const info = await getJson(`https://commons.wikimedia.org/w/api.php?action=query&format=json&prop=imageinfo&iiprop=url|size|mime|extmetadata&iiurlwidth=1280&titles=${encodeURIComponent(files.slice(0, 7).join("|"))}`);
  const byTitle = new Map<string, Found>();
  for (const pg of Object.values((info?.query?.pages || {}) as Record<string, { title: string; imageinfo?: { thumburl?: string; url: string; descriptionurl: string; width: number; height: number; mime: string; extmetadata?: Record<string, { value: string }> }[] }>)) {
    const ii = pg.imageinfo?.[0]; if (!ii || !/^image\/(jpeg|png|webp)$/.test(ii.mime) || ii.width < 500) continue;
    const m = ii.extmetadata || {};
    const who = stripTags(m.Artist?.value || "").slice(0, 60), lic = stripTags(m.LicenseShortName?.value || "").slice(0, 30);
    byTitle.set(pg.title.replace(/_/g, " "), { url: ii.thumburl || ii.url, page: ii.descriptionurl, site: "Wikimedia Commons",
      credit: [who, lic, "Wikimedia Commons"].filter(Boolean).join(" · ") });
  }
  return files.map((f) => byTitle.get(f.replace(/_/g, " "))).filter((x): x is Found => !!x).slice(0, 5);
}
async function findPhotos(urls: string[], apiKey?: string, dish?: string, place?: string): Promise<Photo[]> {
  const wikiP = place ? wikiImages(place).catch(() => [] as Found[]) : Promise.resolve([] as Found[]); // runs alongside the page reads
  const pages = [...new Set(urls)].map(safePage).filter((x): x is URL => !!x).slice(0, 5);
  const perPage = await Promise.all(pages.map(async (page) => {
    const yt = ytId(page);
    let imgs: URL[];
    if (yt) imgs = ["maxresdefault", "hq720", "sddefault"].map((n) => safePage(`https://i.ytimg.com/vi/${yt}/${n}.jpg`)).filter((x): x is URL => !!x);
    else {
      const html = await fetchLimited(page, 2_000_000, "text/html");
      if (!html || !/html/.test(html.type)) return [];
      imgs = imagesFromHtml(new TextDecoder().decode(html.bytes), html.url || page.toString()).map(safePage).filter((x): x is URL => !!x).slice(0, 3);
    }
    const got = await Promise.all(imgs.map(async (iu) => {
      const img = await fetchLimited(iu, 3_500_000, "image/*");
      if (!img || !/^image\/(jpeg|png|webp|gif)$/.test(img.type) || img.bytes.length < 5000) return null;
      const sz = imageSize(img.bytes); if (!sz || sz.w < 300 || sz.h < 200) return null;
      const ratio = sz.w / sz.h;
      return { page: page.toString(), site: yt ? "youtube.com" : page.hostname.replace(/^www\./, ""), media_type: img.type, data: b64(img.bytes), w: sz.w, h: sz.h,
        fit: (ratio < 1.05 || ratio > 2.1 ? "whole" : "fill") as "fill" | "whole" };
    }));
    return got.filter((x): x is Photo => !!x);
  }));
  const wiki = await wikiP;
  const fromWiki = (await Promise.all(wiki.map(async (f) => {
    const u = safePage(f.url); if (!u) return null;
    let img = await fetchLimited(u, 3_500_000, "image/*");
    if (!img) { await new Promise((r) => setTimeout(r, 1500)); img = await fetchLimited(u, 3_500_000, "image/*"); }   // a busy moment at Wikimedia: once more
    if (!img || !/^image\/(jpeg|png|webp)$/.test(img.type)) return null;
    const sz = imageSize(img.bytes); if (!sz || sz.w < 400 || sz.h < 250) return null;
    const ratio = sz.w / sz.h;
    return { page: f.page, site: f.site, credit: f.credit, media_type: img.type, data: b64(img.bytes), w: sz.w, h: sz.h, fit: (ratio < 1.05 || ratio > 2.1 ? "whole" : "fill") as "fill" | "whole" };
  }))).filter((x): x is Photo => !!x);
  const seen = new Set<string>();
  let photos = [...fromWiki.slice(0, 4), ...perPage.flat()].filter((f) => !seen.has(f.data.slice(0, 300)) && seen.add(f.data.slice(0, 300)));
  photos.sort((a, b) => shapeScore(b) - shapeScore(a));
  photos = photos.slice(0, 7);
  if (!apiKey) photos = photos.map((p) => ({ ...p, chosenBy: "shape: no key" }));
  else if (photos.length > 1) {
    try { photos = await claudePick(photos, apiKey, dish); } catch (e) { console.log("pick failed", String(e).slice(0, 300)); photos = photos.map((p) => ({ ...p, chosenBy: "shape: " + String(e).slice(0, 160) })); }
  }
  return photos.slice(0, 4);
}
// What a link says about itself, read here before Claude starts: TikTok and YouTube share a post's caption or
// title through their public oEmbed endpoints; other pages often carry it in their og: and description tags.
// Facebook and Instagram often return a login page, but public posts sometimes still carry their caption in these tags.
const decodeEntities = (t: string) => t.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
async function linkText(link: string): Promise<string> {
  const page = safePage(link); if (!page) return "";
  if (isGmaps(page)) return (await gmapsText(page).catch(() => "")).slice(0, 12000); // a place, route or shared list, with exact positions
  if (isViator(link) && viatorOn() && viatorCode(link)) { const t = await viatorProduct(viatorCode(link)).catch(() => null); if (t) return tourText(t); } // a Viator tour, from Viator itself
  const h = page.hostname.toLowerCase();
  const oembed = /(^|\.)tiktok\.com$/.test(h) ? `https://www.tiktok.com/oembed?url=${encodeURIComponent(page.toString())}`
    : ytId(page) ? `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(page.toString())}` : "";
  if (oembed) {
    const r = await fetchLimited(new URL(oembed), 300_000, "application/json");
    if (r) { try { const j = JSON.parse(new TextDecoder().decode(r.bytes)); const t = [j.title && `Caption/title: ${j.title}`, j.author_name && `By: ${j.author_name}`].filter(Boolean).join("\n"); if (t) return t.slice(0, 4000); } catch { /* not json */ } }
  }
  const html = await fetchLimited(page, 1_500_000, "text/html");
  if (!html || !/html/.test(html.type)) return "";
  const doc = new TextDecoder().decode(html.bytes);
  const tag = (re: RegExp) => { const m = doc.match(re); return m ? decodeEntities(m[1]).trim() : ""; };
  const title = tag(/<meta[^>]+property=["']og:title["'][^>]*content=["']([^"']+)/i) || tag(/<title[^>]*>([^<]+)/i);
  const desc = tag(/<meta[^>]+property=["']og:description["'][^>]*content=["']([^"']+)/i) || tag(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']+)/i);
  if (/^(log ?in|sign ?up|facebook|instagram)\b/i.test(title) && !desc) return ""; // a login page, not the post
  return [title && `Title: ${title}`, desc && `Description: ${desc}`].filter(Boolean).join("\n").slice(0, 4000);
}
// Claude looks at the candidates and puts the most inviting, best-framed picture of the place first.
async function claudePick(photos: Photo[], apiKey: string, dish?: string): Promise<Photo[]> {
  const client = new Anthropic({ apiKey });
  const content: Anthropic.ContentBlockParam[] = [];
  photos.forEach((p, i) => {
    content.push({ type: "text", text: `Photo ${i + 1} (${p.w}×${p.h}, from ${p.site}):` });
    content.push({ type: "image", source: { type: "base64", media_type: p.media_type as "image/jpeg", data: p.data } });
  });
  content.push({ type: "text", text: `These photos come from web pages and Wikimedia Commons${dish ? `, found for "${dish}"` : ""}. Pick the ones to use as this place's cover photo on a 4:3 card in a travel app, best first.
A good cover makes you want to go: it clearly shows the place itself (the view, the landmark, the trail, the beach, the room, the dining room or a signature dish for a restaurant), well lit, in focus, with no big text overlays, logos, maps, collages, screenshots or a person's face filling the frame. Leave out photos that don't show this place at all.
For each photo you keep, say "fill" if cropping it to 4:3 from the center keeps the subject in frame, or "whole" if a crop would cut it off (then the full photo is shown with soft edges).
Return ONLY JSON: {"order":[{"photo": number, "fit": "fill" | "whole"}]}` });
  const res = await client.messages.create({ model: PICK_MODEL, max_tokens: 4000, messages: [{ role: "user", content }] });
  const text = res.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("");
  const fallback = (why: string) => photos.map((p) => ({ ...p, chosenBy: "shape: " + why }));
  const m = text.match(/\{[\s\S]*\}/); if (!m) return fallback("no json (" + res.stop_reason + "): " + text.slice(0, 120));
  let parsed: unknown; try { parsed = JSON.parse(m[0]); } catch { return fallback("bad json: " + m[0].slice(0, 120)); }
  const raw = ((parsed as { order?: unknown[] }).order || []) as unknown[];
  // Accept [{"photo":2,"fit":"fill"}, ...] or a plain list of numbers [2, 1, ...]
  const order = raw.map((o) => typeof o === "number" || typeof o === "string" ? { photo: Number(o) } : (o as { photo?: number; fit?: string }));
  const picked: Photo[] = [];
  const used = new Set<number>();
  for (const o of order) { const i = Number(o.photo) - 1, p = photos[i]; if (p && !used.has(i)) { used.add(i); picked.push({ ...p, fit: o.fit === "whole" ? "whole" : o.fit === "fill" ? "fill" : p.fit, chosenBy: "claude" }); } }
  if (!picked.length) return fallback("empty order: " + m[0].slice(0, 120));
  console.log(JSON.stringify({ pick: order, of: photos.length }));
  return [...picked, ...photos.filter((p) => !picked.some((q) => q.data === p.data))];
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return reply(405, { code: "invalid_argument", message: "POST only" });

  let body: { prompt?: string; images?: { media_type: string; data: string }[]; ping?: boolean; web?: boolean; photos?: string[]; dish?: string; place?: string; effort?: string; maxSearch?: number; maxFetch?: number; nudge?: boolean; fast?: boolean; import_id?: string; link?: string; geocode?: { id?: string; q?: string[] }[]; tours?: { q?: string; url?: string }; fares?: { from?: string; to?: string[]; nights?: number; cur?: string; depart?: string; ret?: string } };
  try { body = await req.json(); } catch { return reply(400, { code: "invalid_argument", message: "Bad JSON" }); }

  // Only a signed-in person's own token gets in.
  const bearer = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  const isUser = !!bearer && bearer !== req.headers.get("apikey") && bearer !== Deno.env.get("SUPABASE_ANON_KEY");
  if (!isUser || !(await userOk(bearer))) return reply(401, { code: "not_granted", message: "Please sign in again." });
  const importId = String(body.import_id || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40);
  let importsLeft: number | null | undefined, isUnlimited = false;
  const ok200 = (o: Record<string, unknown>) => reply(200, importsLeft === undefined && !isUnlimited ? o : { ...o, imports_left: importsLeft ?? null, unlimited: isUnlimited });
  // One import = the draft, the researched details and the photo search for one place (they share an import id).
  const charge = async (): Promise<Response | null> => {
    if (!isUser || body.ping) return null;
    const needsImport = !!(body.web || body.fast);
    const c = await chargeCall(bearer, importId, needsImport);
    if (c.err) return reply(c.err.status, { code: c.err.code, message: c.err.message });
    if (c.importsLeft !== undefined) importsLeft = c.importsLeft;
    if (c.unlimited) isUnlimited = true;
    return null;
  };

  if (Array.isArray(body.geocode)) {
    const asks = body.geocode.slice(0, 25).map((a) => ({ id: String(a && a.id || "").slice(0, 60), q: (Array.isArray(a && a.q) ? a.q : []).map((x) => String(x).replace(/[\r\n]/g, " ").slice(0, 200)).filter(Boolean).slice(0, 3) })).filter((a) => a.id && a.q.length);
    const over = await charge(); if (over) return over;   // counts against the daily guard, not imports
    return ok200(await geocode(asks, Deno.env.get("ANTHROPIC_API_KEY")));
  }
  // Tours and tickets (Viator): a search, or one tour from its link. Off, and free, until the Viator key is added.
  if (body.tours && typeof body.tours === "object") {
    if (!viatorOn()) return ok200({ on: false, tours: [] });
    const over = await charge(); if (over) return over;   // counts against the daily guard, not imports
    const code = body.tours.url && isViator(String(body.tours.url)) ? viatorCode(String(body.tours.url)) : "";
    const st: ViatorState = {};
    const tours = code ? [await viatorProduct(code, st).catch(() => null)].filter((t): t is Tour => !!t) : await viatorSearch(String(body.tours.q || ""), 6, st).catch(() => [] as Tour[]);
    // A rejected key reads as "off", so the app hides tours rather than showing empty lists. A Viator failure is an error, so nothing empty is remembered.
    if (!tours.length && st.fail === "auth") return ok200({ on: false, tours: [] });
    if (!tours.length && st.fail) return reply(503, { code: "unavailable", message: "Viator didn't answer. Try again in a minute." });
    return ok200({ on: true, tours });
  }
  // Flight prices (Travelpayouts): the cheapest round trip each month, and for the trip's dates. Off, and free, until the token is added.
  if (body.fares && typeof body.fares === "object") {
    if (!faresOn()) return ok200({ on: false });
    if (!body.fares.from) return ok200({ on: true });   // the app asking whether prices are available: free
    const over = await charge(); if (over) return over;   // counts against the daily guard, not imports
    const f = body.fares, st: FareState = {};
    const cur = /^[A-Za-z]{3}$/.test(String(f.cur || "")) ? String(f.cur).toUpperCase() : "USD";
    const day = (x: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(x || "")) ? String(x) : "";
    const from = await findPlace(String(f.from || "").slice(0, 60));
    if (!from) return ok200({ on: true, error: "from" });
    const to = await firstPlace((Array.isArray(f.to) ? f.to : []).map((x) => String(x).slice(0, 80)).filter(Boolean));
    if (!to) return ok200({ on: true, error: "to", from });
    if (to.code === from.code) return ok200({ on: true, error: "same", from, to });
    const nights = Math.max(1, Math.min(30, Math.round(Number(f.nights)) || 7)), depart = day(f.depart), ret = day(f.ret);
    const [months, dates] = await Promise.all([monthFares(from.code, to.code, nights, cur, st), depart && ret ? dateFare(from.code, to.code, depart, ret, cur, st) : Promise.resolve(null)]);
    // A rejected token reads as "off", so the app hides prices rather than showing none.
    if (!months.length && !dates && st.fail === "auth") return ok200({ on: false });
    if (!months.length && !dates && st.fail) return reply(503, { code: "unavailable", message: "Flight prices didn't load. Try again in a minute." });
    const sd = depart && ret ? { depart, ret } : someDates(nights);
    const search = searchUrl(from.code, to.code, sd.depart, sd.ret);   // a live search, for routes Aviasales has no saved prices for
    return ok200({ on: true, from, to, cur, nights, months, dates, search });
  }
  if (Array.isArray(body.photos)) { const over = await charge(); if (over) return over; }
  if (Array.isArray(body.photos)) return ok200({ photos: await findPhotos(body.photos.map(String), Deno.env.get("ANTHROPIC_API_KEY"), String(body.dish || "").slice(0, 120), String(body.place || "").slice(0, 200)) });

  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) return reply(503, { code: "not_configured", message: "Claude isn't switched on yet: the Anthropic API key hasn't been added." });
  if (body.ping) return ok200({ ok: true, model: MODEL });

  let prompt = String(body.prompt || "").slice(0, 60000);
  if (!prompt) return reply(400, { code: "invalid_argument", message: "Empty prompt" });
  const images = (Array.isArray(body.images) ? body.images : []).slice(0, 10)   // up to 4 screenshots and 6 sheets of video frames
    .filter((i) => i && /^image\/(jpeg|png|gif|webp)$/.test(i.media_type) && typeof i.data === "string" && i.data.length < 4_000_000);

  { const over = await charge(); if (over) return over; }
  if (body.link) { const said = await linkText(String(body.link)).catch(() => ""); if (said) prompt += `\n\nWhat the link says (read by the app):\n"""\n${said}\n"""`; }
  const content: Anthropic.Beta.BetaContentBlockParam[] = [
    ...images.map((i) => ({ type: "image" as const, source: { type: "base64" as const, media_type: i.media_type as "image/jpeg", data: i.data } })),
    { type: "text" as const, text: prompt },
  ];

  // Place lookups get web search (find the real place and current details) and web fetch (read the
  // linked page or a search result). Facebook, TikTok and Instagram block outside readers.
  const t0 = Date.now();
  const lim = (v: unknown, d: number) => { const n = Number(v); return Number.isFinite(n) ? Math.min(d, Math.max(1, Math.round(n))) : d; };
  const fast = !!body.fast; // a quick draft: the small model, no web search
  const tools = body.web && !fast
    ? [{ type: "web_search_20260209", name: "web_search", max_uses: lim(body.maxSearch, 8) }, { type: "web_fetch_20260209", name: "web_fetch", max_uses: lim(body.maxFetch, 6) }]
    : undefined;
  // For lookups, research is the job: without this, Claude sometimes answers from memory.
  const system = tools
    ? "You are the travel researcher for a shared trip-planning app. Before you describe any place you always use web_search to confirm it is real and find current details (exact name, location, prices, hours, booking needs, best time to go), and web_fetch to read the best one or two pages, such as the official site or a reputable guide. Never answer from memory alone. When a link covers many places, read the link first, list every place it recommends, and search to confirm the ones whose name or location is unclear. List the pages you used in basedOn."
    : undefined;
  const client = new Anthropic({ apiKey });
  try {
    const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content }];
    let response;
    let searched = 0, fetched = 0, nudged = false;
    for (let round = 0; round < 6; round++) {
      response = await client.beta.messages.create({
        ...(fast
          ? { model: PICK_MODEL, max_tokens: 3000 }
          : { model: MODEL, max_tokens: 16000, output_config: { effort: body.effort === "low" ? "low" : "medium" }, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" }),
        ...(system ? { system } : {}),
        ...(tools ? { tools } : {}),
        messages,
      } as Anthropic.Beta.MessageCreateParamsNonStreaming);
      const use = (response.usage as { server_tool_use?: { web_search_requests?: number; web_fetch_requests?: number } })?.server_tool_use;
      searched += use?.web_search_requests || 0; fetched += use?.web_fetch_requests || 0;
      // The server-side search loop can pause; resend the turn so it resumes.
      if (response.stop_reason === "pause_turn") {
        if (messages[messages.length - 1].role === "assistant") messages.pop();
        messages.push({ role: "assistant", content: response.content as Anthropic.Beta.BetaContentBlockParam[] });
        continue;
      }
      // Answered without researching: send it back once to search before we accept the answer.
      if (tools && body.nudge !== false && !searched && !fetched && !nudged && response.stop_reason === "end_turn") {   // reading a page counts as research too
        nudged = true;
        messages.push({ role: "assistant", content: response.content as Anthropic.Beta.BetaContentBlockParam[] });
        messages.push({ role: "user", content: "You answered without searching. Use web_search now to confirm the place or places and find their current details (official site first, then a reputable guide), read the best page with web_fetch, then send the complete JSON again based on what you found, with basedOn listing those pages." });
        continue;
      }
      break;
    }
    console.log(JSON.stringify({ fast, web: !!tools, searched, fetched, nudged, stop: response?.stop_reason, ms: Date.now() - t0 }));
    if (!response) return reply(500, { code: "unavailable", message: "No answer" });
    if (response.stop_reason === "refusal") {
      return reply(422, { code: "refused", message: "Claude declined this request." });
    }
    // Keep only the answer written after the last search or fetch, not the commentary in between.
    const blocks = response.content as { type: string; text?: string }[];
    let last = -1;
    blocks.forEach((b, i) => { if (b.type === "server_tool_use" || b.type.endsWith("_tool_result")) last = i; });
    const text = blocks.slice(last + 1).filter((b) => b.type === "text").map((b) => b.text || "").join("");
    return ok200({ text, truncated: response.stop_reason === "max_tokens", searches: searched, fetches: fetched });
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) return reply(429, { code: "rate_limited", message: "Claude is busy. Try again in a minute." });
    if (err instanceof Anthropic.AuthenticationError) return reply(503, { code: "not_configured", message: "The Anthropic API key was not accepted." });
    if (err instanceof Anthropic.APIConnectionError) return reply(503, { code: "unavailable", message: "Couldn't reach Claude." });
    if (err instanceof Anthropic.APIError) {
      const status = err.status ?? 500;
      const msg = String(err.message || "");
      const code = status === 402 || /credit|balance|billing/i.test(msg) ? "no_credit" : status >= 500 ? "unavailable" : "invalid_argument";
      return reply(code === "invalid_argument" ? 400 : 503, { code, message: msg.slice(0, 300) });
    }
    return reply(500, { code: "unavailable", message: String((err as Error)?.message || err).slice(0, 300) });
  }
});
