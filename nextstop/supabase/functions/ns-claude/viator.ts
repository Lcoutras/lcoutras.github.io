// Tours and tickets from Viator (Partner API v2, basic affiliate access).
// Off until the VIATOR_API_KEY secret is set. Bookings happen on viator.com through each tour's productUrl,
// which carries the affiliate tracking, so the key never leaves the server.

export type Tour = {
  code: string; title: string; summary: string; image: string; rating: number | null; reviews: number;
  minutes: number | null; maxMinutes: number | null; price: number | null; currency: string; url: string; freeCancel: boolean;
};

const base = () => (Deno.env.get("VIATOR_API_BASE") || "https://api.viator.com/partner").replace(/\/+$/, "");
export const viatorOn = () => !!Deno.env.get("VIATOR_API_KEY");

export const isViator = (u: string) => { try { return /(^|\.)viator\.com$/i.test(new URL(u).hostname); } catch { return false; } };
// https://www.viator.com/tours/Lisbon/Sintra-Small-Group-Tour/d538-5050P12 → 5050P12 (codes can also be like 3731COLOSSEUM)
export function viatorCode(u: string): string {
  try {
    const x = new URL(u); const q = x.searchParams.get("productCode") || x.searchParams.get("code");
    if (q && /^[A-Za-z0-9]{3,20}$/.test(q)) return q;
    const m = /\/tours\//i.test(x.pathname) ? x.pathname.match(/\/d\d+-([A-Za-z0-9]{3,20})\/?$/) : null;   // only tour pages, not destination or attraction pages
    return m ? m[1] : "";
  } catch { return ""; }
}

// Why a call came back empty: "auth" when Viator rejects the key, "error" when Viator failed or was slow.
export type ViatorState = { fail?: "auth" | "error" };
async function call(path: string, init: RequestInit = {}, st?: ViatorState): Promise<Record<string, unknown> | null> {
  const key = Deno.env.get("VIATOR_API_KEY"); if (!key) return null;
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 9000);
  try {
    const res = await fetch(base() + path, { ...init, signal: ctl.signal, headers: {
      "exp-api-key": key, "Accept": "application/json;version=2.0", "Accept-Language": "en-US", "Content-Type": "application/json" } });
    if (!res.ok) {
      console.log(JSON.stringify({ viator: res.status, path: path.split("?")[0] }));
      if (st && res.status !== 404) st.fail = res.status === 401 || res.status === 403 ? "auth" : (st.fail || "error");
      try { await res.body?.cancel(); } catch { /* fine */ }
      return null;
    }
    return await res.json();
  } catch (e) { console.log(JSON.stringify({ viator: "error", message: String(e).slice(0, 120) })); if (st && !st.fail) st.fail = "error"; return null; }
  finally { clearTimeout(t); }
}

// deno-lint-ignore no-explicit-any
const num = (v: any) => (typeof v === "number" && isFinite(v) ? v : null);
// deno-lint-ignore no-explicit-any
function pickImage(images: any): string {
  const list = Array.isArray(images) ? images : []; const img = list.find((i) => i && i.isCover) || list[0];
  const vs = (img && Array.isArray(img.variants) ? img.variants : []).filter((v: { url?: string }) => v && typeof v.url === "string" && /^https:\/\//.test(v.url));
  if (!vs.length) return "";
  // the smallest picture at least 480 wide, or the largest there is
  vs.sort((a: { width?: number }, b: { width?: number }) => (a.width || 0) - (b.width || 0));
  return (vs.find((v: { width?: number }) => (v.width || 0) >= 480) || vs[vs.length - 1]).url;
}
// Viator's descriptions run long: keep whole sentences, or whole words with an ellipsis
export function clip(t: string, max: number): string {
  if (t.length <= max) return t;
  const cut = t.slice(0, max), end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  if (end > max * 0.4) return cut.slice(0, end + 1);
  const sp = cut.lastIndexOf(" ");
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:–-]+$/, "") + "…";
}
// deno-lint-ignore no-explicit-any
function toTour(p: any): Tour | null {
  if (!p || typeof p.productCode !== "string" || typeof p.title !== "string") return null;
  const d = p.duration || (p.itinerary && p.itinerary.duration) || {};
  const url = typeof p.productUrl === "string" && /^https:\/\/([a-z0-9-]+\.)*viator\.com\//i.test(p.productUrl) ? p.productUrl : "";
  const flags: string[] = Array.isArray(p.flags) ? p.flags : [];
  return {
    code: p.productCode.slice(0, 20), title: p.title.slice(0, 160),
    summary: clip(String(p.description || "").replace(/\s+/g, " ").trim(), 400), image: pickImage(p.images),
    rating: num(p.reviews && p.reviews.combinedAverageRating), reviews: num(p.reviews && p.reviews.totalReviews) || 0,
    minutes: num(d.fixedDurationInMinutes) ?? num(d.variableDurationFromMinutes), maxMinutes: num(d.variableDurationToMinutes),
    price: num(p.pricing && p.pricing.summary && p.pricing.summary.fromPrice), currency: String((p.pricing && p.pricing.currency) || "USD").slice(0, 3),
    url, freeCancel: flags.includes("FREE_CANCELLATION"),
  };
}

export async function viatorSearch(text: string, count = 6, st?: ViatorState): Promise<Tour[]> {
  const term = String(text || "").replace(/\s+/g, " ").trim().slice(0, 120); if (!term) return [];
  const j = await call("/search/freetext", { method: "POST", body: JSON.stringify({
    searchTerm: term, currency: "USD", productSorting: { sort: "DEFAULT" },
    searchTypes: [{ searchType: "PRODUCTS", pagination: { start: 1, count: Math.max(1, Math.min(10, count)) } }] }) }, st);
  // deno-lint-ignore no-explicit-any
  const results = (j && (j as any).products && Array.isArray((j as any).products.results)) ? (j as any).products.results : [];
  return results.map(toTour).filter((t: Tour | null): t is Tour => !!t && !!t.url);
}

// One tour from its code: the product's details, with the price and booking link from search when the details lack them
export async function viatorProduct(code: string, st?: ViatorState): Promise<Tour | null> {
  if (!/^[A-Za-z0-9]{3,20}$/.test(code)) return null;
  // Basic access may not include this endpoint, so its refusal doesn't count as a bad key; the search below decides.
  const t = toTour(await call("/products/" + encodeURIComponent(code)));
  const hits = await viatorSearch(t ? t.title : code, 10, st);
  const hit = hits.find((h) => h.code === code);
  if (!t) return hit || null;
  return { ...t, price: t.price ?? hit?.price ?? null, currency: hit?.currency || t.currency, url: t.url || hit?.url || "",
    rating: t.rating ?? hit?.rating ?? null, reviews: t.reviews || hit?.reviews || 0, freeCancel: t.freeCancel || !!hit?.freeCancel };
}

const hours = (m: number | null) => (m == null ? "" : m < 60 ? `${m} minutes` : `${Math.round(m / 6) / 10} hours`);
export function tourText(t: Tour): string {
  return [`Viator tour: ${t.title}`, t.summary && `About: ${t.summary}`, t.minutes != null && `Duration: ${hours(t.minutes)}${t.maxMinutes ? " to " + hours(t.maxMinutes) : ""}`,
    t.price != null && `From ${t.price} ${t.currency}`, t.rating != null && `Rated ${t.rating} from ${t.reviews} reviews`, t.freeCancel && "Free cancellation"].filter(Boolean).join("\n");
}
