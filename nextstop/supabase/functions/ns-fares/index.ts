// Next Stop flight price alerts: once a day (pg_cron), looks up the price of every watched trip again and records it.
//   {op:"tick"}  checks the watches that are due (each at most once every 20 hours), 40 at a time, for up to ~50 seconds.
//                ns_fare_result queues a phone alert when a price drops 5% or more below the lowest one the person
//                has been told about; ns-push sends it. Harmless to call more often: watches already checked are skipped.
// Off until the TRAVELPAYOUTS_TOKEN secret is set. fares.ts is a copy of ns-claude/fares.ts.
import { dateFare, faresOn, monthCheapest, type FareState } from "./fares.ts";

const URL_ = Deno.env.get("SUPABASE_URL")!, SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
async function rpc(fn: string, args: Record<string, unknown> = {}) {
  const h: Record<string, string> = { apikey: SERVICE, "Content-Type": "application/json" };
  if (SERVICE.startsWith("eyJ")) h.Authorization = `Bearer ${SERVICE}`;
  const r = await fetch(`${URL_}/rest/v1/rpc/${fn}`, { method: "POST", headers: h, body: JSON.stringify(args) });
  const t = await r.text(); if (!r.ok) throw new Error(`${fn}: ${r.status} ${t.slice(0, 200)}`); return t ? JSON.parse(t) : null;
}
type Watch = { user_id: string; book_id: string; trip_id: string; o: string; d: string; depart: string | null; ret: string | null; month: string | null; nights: number; cur: string };

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  let body: { op?: string } = {}; try { body = await req.json(); } catch { /* empty */ }
  if (body.op !== "tick") return json({ error: "unknown op" }, 400);
  if (!faresOn()) return json({ on: false });
  const until = Date.now() + 50_000, st: FareState = {};
  let checked = 0, priced = 0, dropped = 0;
  while (Date.now() < until && st.fail !== "auth") {
    const due: Watch[] = await rpc("ns_fare_due", { lim: 40 }) || [];
    if (!due.length) break;
    for (let i = 0; i < due.length && Date.now() < until; i += 4) {   // four at a time
      await Promise.all(due.slice(i, i + 4).map(async (w) => {
        checked++;
        const f = w.depart && w.ret ? await dateFare(w.o, w.d, w.depart, w.ret, w.cur, st) : w.month ? await monthCheapest(w.o, w.d, w.month, w.nights, w.cur, st) : null;
        if (!f) return;
        priced++;
        try { if (await rpc("ns_fare_result", { u: w.user_id, book: w.book_id, trip: w.trip_id, price: f.price, url: f.url })) dropped++; }
        catch (e) { console.log(JSON.stringify({ fares: "result", message: String(e).slice(0, 160) })); }
      }));
    }
  }
  console.log(JSON.stringify({ fares: "tick", checked, priced, dropped, fail: st.fail || null }));
  return json({ on: true, checked, priced, dropped });
});
