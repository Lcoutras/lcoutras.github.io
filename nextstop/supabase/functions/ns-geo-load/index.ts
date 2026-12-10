// Next Stop: loads rows into the places database (ns_geo) for the refresh script.
// Only a request carrying the load key gets through (its SHA-256 is below; the key itself is never stored here),
// and all it can do is call ns_geo_load with a batch of rows.
const KEY_SHA256 = "43901d7534b1cb57666eae1aa3672118535cc41d87c9a968c0fb817fcc7ccff8";
const URL_ = Deno.env.get("SUPABASE_URL")!, SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

async function sha256(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d)).map(b => b.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return new Response("method", { status: 405 });
  if (await sha256(req.headers.get("x-load-key") || "") !== KEY_SHA256) return new Response("forbidden", { status: 403 });
  let rows: unknown;
  try { rows = await req.json(); } catch { return new Response("bad json", { status: 400 }); }
  if (!Array.isArray(rows) || rows.length > 5000) return new Response("rows: an array of up to 5000", { status: 400 });
  const r = await fetch(URL_ + "/rest/v1/rpc/ns_geo_load", {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: SERVICE, Authorization: "Bearer " + SERVICE },
    body: JSON.stringify({ rows }),
  });
  return new Response(await r.text(), { status: r.status, headers: { "Content-Type": "application/json" } });
});
