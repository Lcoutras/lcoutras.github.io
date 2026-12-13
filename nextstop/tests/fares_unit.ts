// The flight-price code the server runs (supabase/functions/ns-claude/fares.ts), against a fake Travelpayouts.
// Run by fares_srv.js (node's TypeScript type-stripping); no network.
const E: Record<string, string> = { TRAVELPAYOUTS_TOKEN: 'tok', TRAVELPAYOUTS_MARKER: '123456' };
(globalThis as any).Deno = { env: { get: (k: string) => E[k] } };
const seen: string[] = [];
(globalThis as any).fetch = async (url: string, init: any) => { seen.push(url + ' ' + JSON.stringify(init.headers));
  const u = new URL(url);
  if (u.host === 'autocomplete.travelpayouts.com') { const t = u.searchParams.get('term')!.toLowerCase();
    const P: any = { boston: [{ code: 'BOS', type: 'city', name: 'Boston', country_name: 'United States' }], lisbon: [{ code: 'LIS', type: 'city', name: 'Lisbon', country_name: 'Portugal' }],
      'jfk': [{ code: 'JFK', type: 'airport', name: 'John F. Kennedy', city_code: 'NYC', city_name: 'New York', country_name: 'United States' }] };
    return new Response(JSON.stringify(P[t] || []), { status: 200 }); }
  if (u.pathname === '/aviasales/v3/prices_for_dates' && u.searchParams.get('departure_at')!.length === 7) { const m = u.searchParams.get('departure_at')!;
    if (m.endsWith('-03')) return new Response(JSON.stringify({ success: true, data: [] }));
    return new Response(JSON.stringify({ success: true, currency: 'usd', data: [
      { price: 300, departure_at: m + '-02T10:00:00-05:00', return_at: m + '-28T09:00:00Z', link: '/search/long' },   // cheaper, but a 26-night stay
      { price: 400 + (+m.slice(5)) * 10, departure_at: m + '-05T10:00:00-05:00', return_at: m + '-12T09:00:00Z', link: '/search/BOS0505LIS12051?t=abc', transfers: 1 },
      { price: 900, departure_at: m + '-09', return_at: m + '-16', link: '/search/x' }] })); }
  if (u.pathname === '/aviasales/v3/prices_for_dates') return new Response(JSON.stringify({ success: true, data: [{ price: 612.4, airline: 'TP', departure_at: '2027-05-01T21:00:00Z', return_at: '2027-05-08T12:00:00Z', link: '/search/BOS0105LIS08051?x=1', transfers: 0 }, { price: 700, link: '/a' }] }));
  return new Response('nope', { status: 404 }); };
const F = await import('../supabase/functions/ns-claude/fares.ts');
const ok = (c: boolean, m: string) => { console.log(c ? 'ok  ' : 'FAIL', m); if (!c) process.exitCode = 1; };
ok(F.faresOn(), 'on with a token');
ok(JSON.stringify(await F.findPlace('Boston')) === JSON.stringify({ code: 'BOS', name: 'Boston', country: 'United States' }), 'Boston → BOS');
ok((await F.findPlace('JFK'))!.code === 'NYC', 'an airport gives its city code');
ok((await F.firstPlace(['Lisbon & the Algarve, Portugal', 'Lisbon']))!.code === 'LIS', 'falls back to the next name');
const mf = await F.monthFares('BOS', 'LIS', 6, 'usd');
ok(mf.length === 11 && mf.every(m => m.price > 300 && m.price < 900), '11 months (one had no prices), the cheapest stay of about the trip’s length · ' + mf.map(m => m.m + ':' + m.price).join(' '));
ok(mf[0].url === 'https://www.aviasales.com/search/BOS0505LIS12051?t=abc&marker=123456' && mf[0].depart.length === 10, 'booking link carries the marker · ' + mf[0].url);
const g = seen.find(s => /prices_for_dates.*departure_at=\d{4}-\d{2}&/.test(s))!;
ok(!!g && /one_way=false/.test(g) && /currency=usd/.test(g) && /"X-Access-Token":"tok"/.test(g) && !/token=tok/.test(g) && !seen.some(s => s.includes('grouped_prices')), 'months: round trips by departure month, token in the header only');
const df = await F.dateFare('BOS', 'LIS', '2027-05-01', '2027-05-08', 'USD');
ok(df!.price === 612 && df!.airline === 'TP' && df!.transfers === 0 && /marker=123456/.test(df!.url), 'dates: the cheapest, rounded');
ok(seen.some(s => /prices_for_dates.*one_way=false.*sorting=price/.test(s)), 'prices_for_dates asks for round trips, cheapest first');
E.TRAVELPAYOUTS_MARKER = '';
ok(F.buyUrl('/search/x') === 'https://www.aviasales.com/search/x' && F.buyUrl('https://evil.example/x') === '', 'no marker → plain link; only aviasales paths');
(globalThis as any).fetch = async () => new Response('{}', { status: 401 });
ok(F.searchUrl('TPA', 'ROM', '2027-02-15', '2027-02-22') .startsWith('https://www.aviasales.com/search/TPA1502ROM22021') && F.searchUrl('TPA', 'ROM', '', '') === '', 'a live search link for any route · ' + F.searchUrl('TPA', 'ROM', '2027-02-15', '2027-02-22'));
{ const sd = F.someDates(7); ok(sd.depart.endsWith('-15') && (Date.parse(sd.ret) - Date.parse(sd.depart)) / 864e5 === 7 && sd.depart > new Date().toISOString().slice(0, 10), 'without trip dates, a search two months out for the trip length · ' + sd.depart + '→' + sd.ret); }
const st: any = {}; await F.dateFare('BOS', 'LIS', '2027-05-01', '2027-05-08', 'USD', st); ok(st.fail === 'auth', 'a rejected token is reported as auth');
const fs = await import('node:fs'); const here = new URL('.', import.meta.url).pathname;
ok(fs.readFileSync(here + '../supabase/functions/ns-claude/fares.ts', 'utf8') === fs.readFileSync(here + '../supabase/functions/ns-fares/fares.ts', 'utf8'), 'ns-fares/fares.ts is the same as ns-claude/fares.ts');
