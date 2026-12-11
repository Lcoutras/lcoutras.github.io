"""Build rows for ns_geo from GeoNames (countries, regions, towns over 5,000 people) and Wikivoyage listings.
Writes rows_areas.jsonl and rows_<kind>.jsonl."""
import json, hashlib, math, re, collections, unicodedata
R = 'raw/'
# ---- GeoNames ----
countries = {}   # cc -> name
for l in open(R + 'countryInfo.txt', encoding='utf-8'):
    if l.startswith('#'): continue
    f = l.rstrip('\n').split('\t')
    if len(f) > 16: countries[f[0]] = {'name': f[4], 'capital': f[5], 'pop': int(f[7] or 0), 'gid': f[16]}
admin1 = {}
for l in open(R + 'admin1CodesASCII.txt', encoding='utf-8'):
    k, name, ascii_, gid = l.rstrip('\n').split('\t'); admin1[k] = {'name': name, 'gid': gid}
areas = []
cityrows = []
for l in open(R + 'cities5000.txt', encoding='utf-8'):
    f = l.rstrip('\n').split('\t')
    gid, name, asciin, alts, lat, lng, fcl, fcode, cc, _, a1 = f[:11]; pop = int(f[14] or 0)
    if fcl != 'P' or fcode in ('PPLX', 'PPLH', 'PPLW', 'PPLQ'): continue   # skip city sections, historical, destroyed
    reg = admin1.get(cc + '.' + a1, {}).get('name', '')
    cityrows.append({'id': 'g' + gid, 'kind': 'city', 'name': name, 'alt': asciin if asciin != name else '', 'city': name, 'region': reg, 'cc': cc,
                     'country': countries.get(cc, {}).get('name', ''), 'lat': round(float(lat), 5), 'lng': round(float(lng), 5), 'rank': round(10 * math.log10(max(pop, 10)))})
areas += cityrows
# a point for each region and country: its biggest town
big = {}
for c in cityrows:
    k = (c['cc'], c['region'])
    if c['region'] and (k not in big or c['rank'] > big[k]['rank']): big[k] = c
for (cc, reg), c in big.items():
    areas.append({'id': 'r' + hashlib.sha1((cc + '|' + reg).encode()).hexdigest()[:12], 'kind': 'region', 'name': reg, 'alt': '', 'city': '', 'region': reg, 'cc': cc,
                  'country': countries.get(cc, {}).get('name', ''), 'lat': c['lat'], 'lng': c['lng'], 'rank': 52})
capital = {}
for c in cityrows:
    ci = countries.get(c['cc'])
    if ci and c['name'] == ci['capital'] and (c['cc'] not in capital or c['rank'] > capital[c['cc']]['rank']): capital[c['cc']] = c
for cc, ci in countries.items():
    c = capital.get(cc)
    if not c: continue
    areas.append({'id': 'c' + cc.lower(), 'kind': 'country', 'name': ci['name'], 'alt': '', 'city': '', 'region': '', 'cc': cc, 'country': ci['name'], 'lat': c['lat'], 'lng': c['lng'], 'rank': 100})

# ---- Wikivoyage ----
norm = lambda t: t.replace('_', ' ').strip()
D = {}
for l in open('destinations.jsonl', encoding='utf-8'):
    d = json.loads(l); D[norm(d['title'])] = d
name2cc = {v['name'].lower(): k for k, v in countries.items()}
name2cc.update({'united states of america': 'US', 'united kingdom': 'GB', 'czech republic': 'CZ', 'czechia': 'CZ', 'ivory coast': 'CI', "cote d'ivoire": 'CI', 'south korea': 'KR', 'north korea': 'KP',
    'democratic republic of the congo': 'CD', 'republic of the congo': 'CG', 'east timor': 'TL', 'myanmar': 'MM', 'burma': 'MM', 'vatican city': 'VA', 'macau': 'MO', 'hong kong': 'HK',
    'palestinian territories': 'PS', 'eswatini': 'SZ', 'swaziland': 'SZ', 'north macedonia': 'MK', 'russia': 'RU', 'vietnam': 'VN', 'laos': 'LA', 'syria': 'SY', 'iran': 'IR', 'bolivia': 'BO',
    'venezuela': 'VE', 'tanzania': 'TZ', 'moldova': 'MD', 'brunei': 'BN', 'cape verde': 'CV', 'micronesia': 'FM', 'the gambia': 'GM', 'gambia': 'GM', 'the bahamas': 'BS', 'bahamas': 'BS',
    'taiwan': 'TW', 'mainland china': 'CN', 'china': 'CN', 'turkey': 'TR', 'türkiye': 'TR', 'kosovo': 'XK', 'netherlands': 'NL', 'the netherlands': 'NL', 'falkland islands': 'FK',
    'curaçao': 'CW', 'sint maarten': 'SX', 'saint martin': 'MF', 'us virgin islands': 'VI', 'british virgin islands': 'VG', 'st. lucia': 'LC', 'saint lucia': 'LC', 'st. kitts and nevis': 'KN',
    'saint kitts and nevis': 'KN', 'st. vincent and the grenadines': 'VC', 'saint vincent and the grenadines': 'VC', 'são tomé and príncipe': 'ST', 'sao tome and principe': 'ST'})
def chain(t):
    out, seen = [], set()
    while t and t in D and t not in seen:
        seen.add(t); out.append(D[t]); t = norm(D[t]['parent'])
    return out
info = {}
def place_of(t):
    if t in info: return info[t]
    ch = chain(t)
    cc = ''; country = ''; region = ''; city = ''
    for d in ch:
        if not city and d['type'] in ('city', 'park', 'ruralarea', 'airport'): city = re.sub(r'\s*\(.*\)$', '', d['title'].split('/')[0])
        if d['type'] == 'country' or d['title'].lower() in name2cc:
            country = d['title']; cc = name2cc.get(d['title'].lower(), ''); break
    for d in ch:
        if d['type'] == 'region' and d['title'] != country: region = re.sub(r'\s*\(.*\)$', '', d['title']); break
    if not city:
        base = t.split('/')[0]
        if base in D and D[base]['type'] in ('city', 'district'): city = re.sub(r'\s*\(.*\)$', '', base)
    ll = next(((d['lat'], d['lng']) for d in ch if d['lat'] is not None and d['type'] != 'country'), (None, None))
    within = [re.sub(r'\s*\(.*\)$', '', d['title'].split('/')[-1]) for d in ch]
    info[t] = (cc, countries.get(cc, {}).get('name', country), region, city, ll, within); return info[t]

best = {}
noplace = collections.Counter()
for l in open('listings.jsonl', encoding='utf-8'):
    x = json.loads(l)
    if x['kind'] not in ('see', 'do', 'eat', 'drink'): continue
    dt = D.get(norm(x['dest']), {}).get('type', '')
    if dt in ('topic', 'itinerary', 'phrasebook', 'diveguide', 'continent', ''): continue
    cc, country, region, city, ll, within = place_of(norm(x['dest']))
    lat, lng, approx = x['lat'], x['lng'], False
    if lat is None or lng is None or (abs(lat) < 0.01 and abs(lng) < 0.01):
        if ll[0] is None: noplace[x['kind']] += 1; continue
        lat, lng, approx = ll[0], ll[1], True
    q = x['wikidata'] if re.fullmatch(r'Q\d+', x['wikidata'] or '') else ''
    rid = 'w' + q if q else 'v' + hashlib.sha1((x['dest'] + '|' + x['name']).encode()).hexdigest()[:14]
    r = {'id': rid, 'kind': x['kind'], 'name': x['name'], 'alt': x['alt'], 'city': city, 'region': region, 'cc': cc, 'country': country,
         'lat': round(lat, 5), 'lng': round(lng, 5), 'approx': approx, 'wd': q, 'url': x['url'] if x['url'].startswith('http') else '',
         'about': x['content'][:280], 'address': x['address'], 'hours': x['hours'], 'price': x['price'], 'src': x['dest'], 'within': within,
         'rank': 40 + (25 if q else 0) + min(len(x['content']) // 25, 15) + (0 if approx else 10)}
    o = best.get(rid)
    if not o or r['rank'] > o['rank']: best[rid] = r
grid = collections.defaultdict(list)
for c in cityrows: grid[(int(c['lat']), int(c['lng']))].append(c)
def nearest(lat, lng):
    bestc, bd = None, 1e9
    for i in (-1, 0, 1):
        for j in (-1, 0, 1):
            for c in grid.get((int(lat) + i, int(lng) + j), ()):
                d = (c['lat'] - lat) ** 2 + ((c['lng'] - lng) * math.cos(math.radians(lat))) ** 2
                if d < bd: bestc, bd = c, d
    return bestc if bd < 0.5 ** 2 else None
for r in best.values():
    # the region is always the GeoNames first-level division of the nearest town (Lazio, not "Metropolitan Rome");
    # Wikivoyage's travel regions stay searchable through 'within'
    c = nearest(r['lat'], r['lng'])
    if c and (not r['cc'] or c['cc'] == r['cc']): r['region'] = c['region']
    elif r['cc']: r['region'] = ''
    if c:
        if not r['cc']: r['cc'], r['country'] = c['cc'], c['country']
        if not r['city']: r['city'] = c['name']
def finish(r):
    w = []
    for v in r.pop('within', []) + [r['city'], r['region'], r['country']]:
        f = unicodedata.normalize('NFKD', v.lower()).encode('ascii', 'ignore').decode().strip()
        if f and f not in w: w.append(f)
    r['within'] = w
for r in best.values(): finish(r)
fold = lambda t: re.sub(r'[^a-z0-9]', '', unicodedata.normalize('NFKD', t.lower()).encode('ascii', 'ignore').decode())
seen = {}
for r in sorted(best.values(), key=lambda r: -r['rank']):
    k = (fold(r['name']), round(r['lat'] * 50), round(r['lng'] * 50))
    if k in seen: r['dup'] = True
    else: seen[k] = r
best = {k: r for k, r in best.items() if not r.get('dup')}
by = collections.defaultdict(list)
for r in best.values(): by[r['kind']].append(r)
with open('rows_areas.jsonl', 'w') as f:
    for r in areas: f.write(json.dumps(r, ensure_ascii=False) + '\n')
for k, rows in by.items():
    with open('rows_' + k + '.jsonl', 'w') as f:
        for r in rows: f.write(json.dumps(r, ensure_ascii=False) + '\n')
print('areas', len(areas), {k: len(v) for k, v in by.items()}, 'dropped (no location)', dict(noplace))
print('no country:', sum(1 for r in best.values() if not r['cc']), 'approx:', sum(1 for r in best.values() if r['approx']))
for n in ['Belém Tower', 'Jerónimos Monastery', 'Pastéis de Belém', 'Sagrada Família', 'Louvre']:
    m = [r for r in best.values() if r['name'].startswith(n)][:2]
    for r in m: print({k: r[k] for k in ('id', 'kind', 'name', 'city', 'region', 'cc', 'lat', 'lng', 'approx', 'rank')}, r['about'][:80])
