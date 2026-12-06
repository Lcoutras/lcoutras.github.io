// Google Maps links: one place, directions with several stops, a search, or a shared list.
// Short links (maps.app.goo.gl) are followed one hop at a time; the final google.com/maps address is read
// from the address itself (no page load, so no cookie-consent page). Shared lists come from the same
// endpoint Google Maps' own list page uses, which returns each place's name, address and exact position.
// That endpoint isn't a published API and can change; if it fails, Claude is told and the app asks for names.

export type GmPlace = { name: string; address?: string; lat?: number; lng?: number; note?: string };
export type GmRead = { kind: "place" | "directions" | "search" | "spot" | "list" | "unknown"; places: GmPlace[]; query?: string; listId?: string; token?: string; title?: string; total?: number; failed?: boolean };
type Fetch = (u: string, init?: RequestInit) => Promise<Response>;

const SHORT_UA = "Mozilla/5.0"; // a full browser user agent gets a script page instead of a plain redirect
const LIST_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const MAX_LIST = 40; // the most places one import reads from a list

const googleHost = (h: string) => /(^|\.)google\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/.test(h);
export function isGmaps(u: URL): boolean {
  const h = u.hostname.toLowerCase();
  return h === "maps.app.goo.gl" || (h === "goo.gl" && u.pathname.startsWith("/maps")) || (googleHost(h) && (h.startsWith("maps.") || u.pathname.startsWith("/maps")));
}

async function timed<T>(ms: number, f: (s: AbortSignal) => Promise<T>): Promise<T | null> {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try { return await f(ctl.signal); } catch { return null; } finally { clearTimeout(t); }
}

// Follow short-link redirects until we reach a google.com/maps address
export async function resolveGmaps(u: URL, get: Fetch = fetch): Promise<URL> {
  let cur = u;
  for (let i = 0; i < 6; i++) {
    const h = cur.hostname.toLowerCase();
    if (h === "consent.google.com") { const c = cur.searchParams.get("continue"); if (!c) break; try { cur = new URL(c); } catch { break; } continue; }
    if (googleHost(h)) return cur;
    if (!(h === "maps.app.goo.gl" || h === "goo.gl")) break;
    const loc = await timed(7000, async (signal) => {
      const res = await get(cur.toString(), { redirect: "manual", signal, headers: { "User-Agent": SHORT_UA } });
      const l = res.headers.get("location"); try { await res.body?.cancel(); } catch { /* fine */ }
      return l;
    });
    if (!loc) break;
    try { cur = new URL(loc, cur); } catch { break; }
  }
  return cur;
}

const words = (s: string) => { try { return decodeURIComponent(s.replace(/\+/g, " ")).trim(); } catch { return s.replace(/\+/g, " ").trim(); } };
const LATLNG = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/;
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

// What the google.com/maps address itself says
export function parseGmapsUrl(u: URL): GmRead {
  const href = u.toString(), path = u.pathname;
  const tokenM = href.match(/token%3D([\w-]+)/) || href.match(/[?&]token=([\w-]+)/);
  const listM = path.match(/\/placelists\/list\/(-?[\w-]+)/) || href.match(/!11m\d+!2s(-?[\w-]{8,})/) || (!/\/maps\/(place|dir|search)\//.test(path) ? href.match(/!2s(-?[\w-]{12,})!/) : null);
  if (listM) return { kind: "list", places: [], listId: listM[1], token: tokenM ? tokenM[1] : undefined };
  const exact = href.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/), at = path.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
  const pos = exact ? { lat: +exact[1], lng: +exact[2] } : at ? { lat: +at[1], lng: +at[2] } : {};
  const place = path.match(/\/maps\/place\/([^/]+)/);
  if (place) { const n = words(place[1]); const ll = n.match(LATLNG); return ll ? { kind: "spot", places: [{ name: "", lat: +ll[1], lng: +ll[2] }] } : { kind: "place", places: [{ name: n, ...pos }] }; }
  const dir = path.match(/\/maps\/dir\/(.+)/);
  if (dir) {
    const stops = dir[1].split("/").filter((s) => s && !s.startsWith("@") && !s.startsWith("data=") && !s.startsWith("am=")).map(words).filter(Boolean);
    return { kind: "directions", places: stops.map((s) => { const ll = s.match(LATLNG); return ll ? { name: "", lat: +ll[1], lng: +ll[2] } : { name: s }; }) };
  }
  const search = path.match(/\/maps\/search\/([^/]+)/);
  if (search) return { kind: "search", places: [], query: words(search[1]) };
  const q = u.searchParams.get("q") || u.searchParams.get("query") || u.searchParams.get("daddr") || u.searchParams.get("destination") || "";
  if (q) { const ll = q.match(LATLNG); if (ll) return { kind: "spot", places: [{ name: "", lat: +ll[1], lng: +ll[2] }] };
    return u.searchParams.get("ftid") || u.searchParams.get("cid") || u.searchParams.get("query_place_id") ? { kind: "place", places: [{ name: q.trim(), ...pos }] } : { kind: "search", places: [], query: q.trim() }; }
  if (isNum((pos as { lat?: number }).lat)) return { kind: "spot", places: [{ name: "", ...pos }] };
  return { kind: "unknown", places: [] };
}

// The list endpoint's answer: ")]}'" then a nested array. data[0][4] is the title, data[0][8] the places;
// each place p has p[2] = name, p[1][4] = address, p[1][5][2..3] = lat/lng, and sometimes p[3] = the owner's note.
export function parseList(text: string): { title?: string; places: GmPlace[]; total?: number } | null {
  let data: unknown;
  try { data = JSON.parse(text.replace(/^\)\]\}'\s*/, "")); } catch { return null; }
  const top = Array.isArray(data) && Array.isArray(data[0]) ? data[0] as unknown[] : null; if (!top) return null;
  const rows = Array.isArray(top[8]) ? top[8] as unknown[] : null; if (!rows) return null;
  const places: GmPlace[] = [];
  for (const r of rows) {
    if (!Array.isArray(r)) continue;
    const info = Array.isArray(r[1]) ? r[1] as unknown[] : [];
    const name = typeof r[2] === "string" ? r[2].trim() : typeof info[2] === "string" ? String(info[2]).split(",")[0].trim() : "";
    if (!name) continue;
    const ll = Array.isArray(info[5]) ? info[5] as unknown[] : [];
    const p: GmPlace = { name: name.slice(0, 160) };
    if (typeof info[4] === "string" && info[4].trim()) p.address = info[4].trim().slice(0, 200);
    if (isNum(ll[2]) && isNum(ll[3]) && Math.abs(ll[2]) <= 90 && Math.abs(ll[3]) <= 180) { p.lat = ll[2]; p.lng = ll[3]; }
    if (typeof r[3] === "string" && r[3].trim()) p.note = r[3].trim().slice(0, 300);
    places.push(p);
  }
  return { title: typeof top[4] === "string" ? top[4].trim() : undefined, places, total: isNum(top[12]) ? top[12] : undefined };
}

export async function readList(listId: string, token: string | undefined, get: Fetch = fetch): Promise<{ title?: string; places: GmPlace[]; total?: number } | null> {
  const page = `https://www.google.com/maps/placelists/list/${listId}` + (token ? `?token=${token}` : "");
  const session = crypto.randomUUID().replace(/-/g, "").slice(0, 22);
  const tail = `!2e2!3e2!4i500!6m3!1s${session}!15i204459!28e2!13s${encodeURIComponent(page)}!16b1`;
  const tries = [`!1m4!1s${listId}!2e1!3m1!1e1${tail}`, tail, `!1m4!1s${listId}!2e1!3m1!1e1!2e2!3e2!4i500!16b1`];
  for (const pb of tries) {
    const text = await timed(9000, async (signal) => {
      const res = await get(`https://www.google.com/maps/preview/entitylist/getlist?authuser=0&hl=en&gl=us&pb=${pb}`, { signal, headers: { "User-Agent": LIST_UA, Accept: "*/*" } });
      if (!res.ok) { try { await res.body?.cancel(); } catch { /* fine */ } return null; }
      return (await res.text()).slice(0, 3_000_000);
    });
    const out = text ? parseList(text) : null;
    if (out && out.places.length) return out;
  }
  return null;
}

const pos = (p: GmPlace) => isNum(p.lat) && isNum(p.lng) ? `${p.lat.toFixed(6)},${p.lng.toFixed(6)}` : "";
const line = (p: GmPlace, i: number) => `${i + 1}. ${p.name || "(a dropped pin)"}${p.address ? " — " + p.address : ""}${pos(p) ? " — lat,lng " + pos(p) : ""}${p.note ? " — their note: " + p.note : ""}`;

// The text Claude gets under "What the link says"
export async function gmapsText(link: URL, get: Fetch = fetch): Promise<string> {
  const final = await resolveGmaps(link, get);
  if (!googleHost(final.hostname.toLowerCase())) return "This is a Google Maps link, but it didn't lead anywhere the app could read.";
  const r = parseGmapsUrl(final);
  if (r.kind === "list" && r.listId) {
    const l = await readList(r.listId, r.token, get);
    if (!l) return `This is a shared Google Maps list, but Google didn't show its places to the app. If nothing else names the places, return {"error": "Google didn't share the places in this Google Maps list. Open the list, then share its places one at a time, or copy their names into a message."}`;
    const n = l.total && l.total > l.places.length ? l.total : l.places.length, some = l.places.slice(0, MAX_LIST);
    return `A shared Google Maps list${l.title ? ` called “${l.title}”` : ""} with ${n} place${n === 1 ? "" : "s"}${n > some.length ? `; the app reads the first ${some.length}` : ""}. These are exactly the places in the list, in its order. Describe every one of them and no others; use each name as written, and use the lat,lng given as the place's lat and lng. If a name is unclear, search for it near its position.\n${some.map(line).join("\n")}`;
  }
  if (r.kind === "place" || r.kind === "directions") return `A Google Maps ${r.kind === "place" ? "place" : "route with these stops"}. Use exactly ${r.places.length === 1 ? "this place" : "these places"}, and use the lat,lng given as the place's lat and lng:\n${r.places.map(line).join("\n")}`;
  if (r.kind === "spot") return `A dropped pin on Google Maps at lat,lng ${pos(r.places[0])}. Find the named place at or right next to this spot (a beach, viewpoint, restaurant, trailhead…) and use this lat,lng.`;
  if (r.kind === "search") return `A Google Maps search for “${r.query}”. Treat it like someone typing that: find the place it names, or the best places matching it.`;
  return "";
}
