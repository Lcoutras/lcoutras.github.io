// Next Stop leave-time alerts: sends Web Push notifications (RFC 8030/8291/8292) with nothing but WebCrypto.
//   {op:"key"}   the public key the app subscribes with (made on first use; the private key stays in the database)
//   {op:"tick"}  sends whatever is due; run once a minute by pg_cron, harmless to call more often.
//                A morning brief carries {wx}: its weather is looked up again (Open-Meteo, no key) just before it's sent.
//   {op:"test"}  with the person's sign-in token: a test notification to each of their phones
const URL_ = Deno.env.get("SUPABASE_URL")!, SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const CONTACT = "https://lcoutras.github.io/nextstop/";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const enc = new TextEncoder();
const b64u = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s: string) => { const t = s.replace(/-/g, "+").replace(/_/g, "/"); const bin = atob(t + "===".slice((t.length + 3) % 4)); return Uint8Array.from(bin, c => c.charCodeAt(0)); };
const cat = (...a: Uint8Array[]) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };

async function rpc(fn: string, args: Record<string, unknown> = {}) {
  const h: Record<string, string> = { apikey: SERVICE, "Content-Type": "application/json" };
  if (SERVICE.startsWith("eyJ")) h.Authorization = `Bearer ${SERVICE}`;
  const r = await fetch(`${URL_}/rest/v1/rpc/${fn}`, { method: "POST", headers: h, body: JSON.stringify(args) });
  const t = await r.text(); if (!r.ok) throw new Error(`${fn}: ${r.status} ${t.slice(0, 200)}`); return t ? JSON.parse(t) : null;
}

/* the VAPID key pair: made once, kept in ns_push_keys */
let keys: { pub: string; priv: CryptoKey } | null = null;
async function vapid() {
  if (keys) return keys;
  let k = await rpc("ns_push_key");
  if (!k) {
    const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const pub = b64u(await crypto.subtle.exportKey("raw", kp.publicKey)), jwk = await crypto.subtle.exportKey("jwk", kp.privateKey);
    k = await rpc("ns_push_key_set", { pub, jwk });
  }
  keys = { pub: k.public_key, priv: await crypto.subtle.importKey("jwk", k.private_jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]) };
  return keys;
}
async function vapidAuth(endpoint: string) {
  const { pub, priv } = await vapid();
  const head = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: CONTACT })));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, priv, enc.encode(head + "." + claims));
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${pub}`;
}
const hkdf = async (salt: Uint8Array, ikm: Uint8Array | ArrayBuffer, info: Uint8Array, bits: number) =>
  new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]), bits));
/* RFC 8291: the payload encrypted for one browser (aes128gcm, one record) */
async function encrypt(payload: Uint8Array, p256dh: string, auth: string) {
  const ua = unb64u(p256dh), secret = unb64u(auth);
  const eph = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPub = new Uint8Array(await crypto.subtle.exportKey("raw", eph.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", ua, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, eph.privateKey, 256);
  const ikm = await hkdf(secret, shared, cat(enc.encode("WebPush: info\0"), ua, asPub), 256);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 128), nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 96);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, cat(payload, new Uint8Array([2]))));
  const rs = new Uint8Array(4); new DataView(rs.buffer).setUint32(0, 4096);
  return cat(salt, rs, new Uint8Array([asPub.length]), asPub, ct);
}
type Sub = { endpoint: string; p256dh: string; auth: string };
async function send(sub: Sub, msg: Record<string, unknown>) {
  try {
    const body = await encrypt(enc.encode(JSON.stringify(msg)), sub.p256dh, sub.auth);
    const r = await fetch(sub.endpoint, { method: "POST", body, headers: { "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "1800", Urgency: "high", Topic: String(msg.tag || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) || "nextstop", Authorization: await vapidAuth(sub.endpoint) } });
    await r.body?.cancel();
    if (r.status === 404 || r.status === 410) { await rpc("ns_push_result", { endpoint: sub.endpoint, ok: false }); return "gone"; }
    if (r.ok) { await rpc("ns_push_result", { endpoint: sub.endpoint, ok: true }); return "ok"; }
    return "error " + r.status;
  } catch (e) { return "error " + (e instanceof Error ? e.message : String(e)); }
}

/* ---------- the morning brief's weather, worded as the app words it ---------- */
const WX: Record<number, [string, string]> = { 0: ["☀️", "Clear"], 1: ["🌤️", "Mostly clear"], 2: ["⛅", "Partly cloudy"], 3: ["☁️", "Cloudy"], 45: ["🌫️", "Fog"], 48: ["🌫️", "Fog"],
  51: ["🌦️", "Light drizzle"], 53: ["🌦️", "Drizzle"], 55: ["🌧️", "Heavy drizzle"], 56: ["🌧️", "Freezing drizzle"], 57: ["🌧️", "Freezing drizzle"],
  61: ["🌦️", "Light rain"], 63: ["🌧️", "Rain"], 65: ["🌧️", "Heavy rain"], 66: ["🌧️", "Freezing rain"], 67: ["🌧️", "Freezing rain"],
  71: ["🌨️", "Light snow"], 73: ["🌨️", "Snow"], 75: ["❄️", "Heavy snow"], 77: ["🌨️", "Snow"], 80: ["🌦️", "Showers"], 81: ["🌧️", "Showers"], 82: ["⛈️", "Heavy showers"],
  85: ["🌨️", "Snow showers"], 86: ["❄️", "Snow showers"], 95: ["⛈️", "Thunderstorms"], 96: ["⛈️", "Thunderstorms"], 99: ["⛈️", "Thunderstorms"] };
type Wx = { lat: number; lng: number; day: string; f: boolean; text: string };
async function wxWords(w: Wx, now = Date.now()): Promise<string> {
  const q = `latitude=${w.lat}&longitude=${w.lng}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&hourly=precipitation_probability&timezone=auto&start_date=${w.day}&end_date=${w.day}${w.f ? "&temperature_unit=fahrenheit" : ""}`;
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 5000);
  try {
    const r = await fetch("https://api.open-meteo.com/v1/forecast?" + q, { signal: ctl.signal }); if (!r.ok) return w.text;
    const j = await r.json(), d = j.daily || {}, max = d.temperature_2m_max?.[0], min = d.temperature_2m_min?.[0], pop = d.precipitation_probability_max?.[0];
    if (max == null || min == null) return w.text;
    const [icon, name] = WX[d.weather_code?.[0]] || ["🌡️", "Weather"];
    const hourNow = new Date(now + (j.utc_offset_seconds || 0) * 1000).getUTCHours(), rain: number[] = j.hourly?.precipitation_probability || [];
    let from = -1; if (rain.length === 24) for (let h = hourNow; h < 24; h++) if (rain[h] >= 60) { from = h; break; }
    return `${icon} ${name}, ${Math.round(max)}°/${Math.round(min)}°${pop != null && pop >= 30 ? `, ${pop}% chance of rain` : ""}${from >= 0 ? `, rain likely from ${String(from).padStart(2, "0")}:00` : ""}`;
  } catch { return w.text; } finally { clearTimeout(timer); }
}
const fill = (s: string, words: string) => s.replace(/\{wx\}\n?/g, words ? words + "\n" : "").trim();

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  let body: Record<string, unknown> = {}; try { body = await req.json(); } catch { /* empty */ }
  try {
    if (body.op === "key") return json({ key: (await vapid()).pub });
    if (body.op === "tick") {
      const due: { title: string; body: string; url: string; tag: string; wx?: Wx | null; subs: Sub[] }[] = await rpc("ns_push_due");
      await Promise.all(due.map(async a => { if (a.wx || a.body.includes("{wx}")) { const words = a.wx ? await wxWords(a.wx) : ""; a.title = fill(a.title, words); a.body = fill(a.body, words); } }));
      const out = await Promise.all(due.flatMap(a => a.subs.map(s => send(s, { title: a.title, body: a.body, url: a.url, tag: a.tag }))));
      return json({ alerts: due.length, sent: out.filter(x => x === "ok").length, results: out.filter(x => x !== "ok") });
    }
    if (body.op === "test") {
      const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
      const u = await fetch(`${URL_}/auth/v1/user`, { headers: { apikey: ANON, Authorization: `Bearer ${token}` } });
      if (!u.ok) return json({ error: "not_signed_in" }, 401);
      const uid = (await u.json()).id;
      const subs: Sub[] = (await rpc("ns_push_subs_of", { u: uid })).filter((s: Sub) => !body.endpoint || s.endpoint === body.endpoint);
      const out = await Promise.all(subs.map(s => send(s, { title: "🔔 Alerts are on", body: "This is how Next Stop will tell you it’s time to head to your next stop, and send your morning brief.", url: String(body.url || "").replace(/[^A-Za-z0-9#/_-]/g, ""), tag: "ns-test" })));
      return json({ phones: subs.length, sent: out.filter(x => x === "ok").length, results: out.filter(x => x !== "ok") });
    }
    return json({ error: "unknown op" }, 400);
  } catch (e) { return json({ error: e instanceof Error ? e.message : String(e) }, 500); }
});
