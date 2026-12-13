// Flight prices from Travelpayouts (Aviasales Data API). Off until the TRAVELPAYOUTS_TOKEN secret is set.
// Prices come from Aviasales' cache of searches people made in the last couple of days, so they're a guide,
// not a quote: the booking link opens a live search on aviasales.com, carrying the TRAVELPAYOUTS_MARKER
// (the partner id) so bookings earn commission. The token never leaves the server.
// ns-fares/fares.ts is a copy of this file (each function is deployed on its own); keep them the same.

export type Place = { code: string; name: string; country: string };
export type MonthFare = { m: string; price: number; depart: string; ret: string; url: string; transfers: number | null };
export type Fare = { price: number; depart: string; ret: string; url: string; airline: string; transfers: number | null };
// Why a call came back empty: "auth" when the token is rejected, "error" when Travelpayouts failed or was slow.
export type FareState = { fail?: "auth" | "error" };

const API = "https://api.travelpayouts.com";
const PLACES = "https://autocomplete.travelpayouts.com/places2";
const BUY = "https://www.aviasales.com";
const env = (k: string) => (globalThis as unknown as { Deno: { env: { get(k: string): string | undefined } } }).Deno.env.get(k) || "";
export const faresOn = () => !!env("TRAVELPAYOUTS_TOKEN");

async function getJson(url: string, headers: Record<string, string>, st?: FareState): Promise<unknown> {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 9000);
  try {
    const res = await fetch(url, { headers: { Accept: "application/json", ...headers }, signal: ctl.signal });
    if (!res.ok) {
      console.log(JSON.stringify({ fares: res.status, path: new URL(url).pathname }));
      if (st) st.fail = res.status === 401 || res.status === 403 ? "auth" : (st.fail || "error");
      try { await res.body?.cancel(); } catch { /* fine */ }
      return null;
    }
    return await res.json();
  } catch (e) { console.log(JSON.stringify({ fares: "error", message: String(e).slice(0, 120) })); if (st && !st.fail) st.fail = "error"; return null; }
  finally { clearTimeout(t); }
}
async function data(path: string, q: Record<string, string | number | boolean>, st?: FareState): Promise<unknown> {
  const u = new URL(path, API);
  for (const [k, v] of Object.entries(q)) u.searchParams.set(k, String(v));
  const body = await getJson(u.href, { "X-Access-Token": env("TRAVELPAYOUTS_TOKEN") }, st) as { success?: boolean; data?: unknown; error?: string } | null;
  if (!body || body.success === false) { if (body && st && !st.fail) st.fail = "error"; return null; }
  return body.data ?? null;
}

// "Boston", "Lisbon & the Algarve, Portugal", "BOS" → the city's code. Cities first, then airports.
const placeCache = new Map<string, Place | null>();
export async function findPlace(term: string): Promise<Place | null> {
  const q = term.replace(/\s+/g, " ").trim().slice(0, 60); if (q.length < 2) return null;
  const key = q.toLowerCase(); if (placeCache.has(key)) return placeCache.get(key)!;
  const u = new URL(PLACES); u.searchParams.set("term", q); u.searchParams.set("locale", "en");
  u.searchParams.append("types[]", "city"); u.searchParams.append("types[]", "airport");
  const got = await getJson(u.href, {});
  const list = Array.isArray(got) ? got as { code?: string; type?: string; name?: string; city_code?: string; city_name?: string; country_name?: string }[] : [];
  const hit = list.find(p => p && p.type === "city" && /^[A-Z]{3}$/.test(p.code || "")) || list.find(p => p && /^[A-Z]{3}$/.test(p.code || ""));
  const out = hit ? { code: hit.type === "airport" && /^[A-Z]{3}$/.test(hit.city_code || "") ? hit.city_code! : hit.code!, name: (hit.type === "airport" ? hit.city_name : hit.name) || hit.name || q, country: hit.country_name || "" } : null;
  placeCache.set(key, out); return out;
}
// The first of several names that is a place with an airport: the trip's destination, then its towns, then its country.
export async function firstPlace(terms: string[]): Promise<Place | null> {
  for (const t of terms.slice(0, 5)) { const p = await findPlace(t); if (p) return p; }
  return null;
}

export function buyUrl(link: unknown): string {
  if (typeof link !== "string" || !link.startsWith("/")) return "";
  const u = new URL(link, BUY); const m = env("TRAVELPAYOUTS_MARKER"); if (/^\d{3,12}$/.test(m)) u.searchParams.set("marker", m);
  return u.href;
}
// A live search on aviasales.com for these dates (YYYY-MM-DD), one adult: works for any route, even one with no saved prices.
// /search/TPA1502ROM22021 = from TPA on 15 Feb, to ROM, back 22 Feb, 1 passenger.
export function searchUrl(o: string, d: string, depart: string, ret: string): string {
  const dm = (x: string) => x.slice(8, 10) + x.slice(5, 7);
  if (!/^[A-Z]{3}$/.test(o) || !/^[A-Z]{3}$/.test(d) || !/^\d{4}-\d{2}-\d{2}$/.test(depart) || !/^\d{4}-\d{2}-\d{2}$/.test(ret)) return "";
  return buyUrl(`/search/${o}${dm(depart)}${d}${dm(ret)}1`);
}
// Dates for a search when the trip has none: the 15th, two months from now, for this many nights.
export function someDates(nights: number): { depart: string; ret: string } {
  const now = new Date(), a = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 15)), b = new Date(a.getTime() + Math.max(1, nights) * 864e5);
  return { depart: a.toISOString().slice(0, 10), ret: b.toISOString().slice(0, 10) };
}
type Raw = { price?: number; departure_at?: string; return_at?: string; link?: string; airline?: string; transfers?: number };
const asFare = (r: Raw): Fare | null => r && typeof r.price === "number" && r.price > 0
  ? { price: Math.round(r.price), depart: String(r.departure_at || "").slice(0, 10), ret: String(r.return_at || "").slice(0, 10), url: buyUrl(r.link), airline: String(r.airline || ""), transfers: typeof r.transfers === "number" ? r.transfers : null } : null;
const rows = (d: unknown): Raw[] => Array.isArray(d) ? d as Raw[] : d && typeof d === "object" ? Object.values(d as Record<string, Raw>) : [];
const cheapest = (l: (Fare | null)[]) => l.filter((f): f is Fare => !!f).sort((a, b) => a.price - b.price)[0] || null;

const ym = (d: Date) => d.toISOString().slice(0, 7);
// The cheapest round trip in each of the next 12 months, for a stay of about this many nights (one person).
export async function monthFares(o: string, d: string, nights: number, cur: string, st?: FareState): Promise<MonthFare[]> {
  const n = Math.max(1, Math.min(30, Math.round(nights) || 7));
  const now = new Date(), months = [...Array(12)].map((_, i) => ym(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 1))));
  const out: MonthFare[] = [];
  for (let i = 0; i < months.length; i += 4) {   // four at a time
    const got = await Promise.all(months.slice(i, i + 4).map(m => monthCheapest(o, d, m, n, cur, st)));
    got.forEach((f, j) => { if (f) out.push({ m: months[i + j], price: f.price, depart: f.depart, ret: f.ret, url: f.url, transfers: f.transfers }); });
  }
  return out;
}
// The cheapest round trip leaving in month m (YYYY-MM): among the round trips Aviasales has seen that month, the cheapest
// that stays within 3 nights of the trip's length, or else the cheapest of all. (grouped_prices with a trip-length filter
// returns nothing for most routes, so this asks for round trips by departure month and picks here.)
const stay = (f: Fare) => { const a = Date.parse(f.depart), b = Date.parse(f.ret); return isFinite(a) && isFinite(b) ? Math.round((b - a) / 864e5) : null; };
export async function monthCheapest(o: string, d: string, m: string, nights: number, cur: string, st?: FareState): Promise<Fare | null> {
  const got = await data("/aviasales/v3/prices_for_dates", { origin: o, destination: d, departure_at: m,
    one_way: false, sorting: "price", limit: 30, currency: cur.toLowerCase() }, st);
  const all = rows(got).map(asFare).filter((f): f is Fare => !!f && f.depart.startsWith(m) && !!f.ret);
  const near = all.filter(f => { const n = stay(f); return n != null && n > 0 && Math.abs(n - nights) <= 3; });
  return cheapest(near.length ? near : all);
}
// The cheapest round trip for these dates (or months).
export async function dateFare(o: string, d: string, depart: string, ret: string, cur: string, st?: FareState): Promise<Fare | null> {
  const got = await data("/aviasales/v3/prices_for_dates", { origin: o, destination: d, departure_at: depart, return_at: ret,
    one_way: false, sorting: "price", limit: 5, currency: cur.toLowerCase() }, st);
  return cheapest(rows(got).map(asFare));
}
