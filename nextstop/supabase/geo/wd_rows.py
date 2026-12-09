"""Turn wdn.json (well-known Wikidata sights missing from Wikivoyage) into rows_wdn.jsonl for ns_geo.
City, region and country come from the nearest GeoNames town."""
import json, math, re, collections, unicodedata
R = 'raw/'
countries = {}
for l in open(R + 'countryInfo.txt', encoding='utf-8'):
    if l.startswith('#'): continue
    f = l.rstrip('\n').split('\t')
    if len(f) > 16: countries[f[0]] = f[4]
admin1 = {}
for l in open(R + 'admin1CodesASCII.txt', encoding='utf-8'):
    k, name = l.rstrip('\n').split('\t')[:2]; admin1[k] = name
grid = collections.defaultdict(list)
for l in open(R + 'cities5000.txt', encoding='utf-8'):
    f = l.rstrip('\n').split('\t')
    if f[6] != 'P' or f[7] in ('PPLX', 'PPLH', 'PPLW', 'PPLQ'): continue
    c = {'name': f[1], 'lat': float(f[4]), 'lng': float(f[5]), 'cc': f[8], 'region': admin1.get(f[8] + '.' + f[10], ''), 'pop': int(f[14] or 0)}
    grid[(int(c['lat']), int(c['lng']))].append(c)
def nearest(lat, lng):
    # nearest town, but let a much bigger town a little further away win (the Alhambra belongs to Granada, not a suburb)
    best, bs = None, 1e9
    for i in (-1, 0, 1):
        for j in (-1, 0, 1):
            for c in grid.get((int(lat) + i, int(lng) + j), ()):
                d = math.sqrt((c['lat'] - lat) ** 2 + ((c['lng'] - lng) * math.cos(math.radians(lat))) ** 2)
                if d > 0.4: continue
                s = d / (1 + math.log10(max(c['pop'], 10)) - 3.7)
                if s < bs: best, bs = c, s
    return best
DO = {'amusement park', 'zoo', 'aquarium', 'beach', 'stadium', 'theatre', 'opera house', 'national park', 'cave', 'mountain', 'lake', 'canyon', 'waterfall'}
fold = lambda t: unicodedata.normalize('NFKD', t.lower()).encode('ascii', 'ignore').decode().strip()
out, skip = [], collections.Counter()
for x in json.load(open('wdn.json', encoding='utf-8')):
    lab = (x['label'] or '').strip()
    if not lab or re.fullmatch(r'Q\d+', lab) or len(lab) > 120: skip['label'] += 1; continue
    if not (-90 <= x['lat'] <= 90 and -180 <= x['lng'] <= 180): skip['coord'] += 1; continue
    c = nearest(x['lat'], x['lng'])
    cc = c['cc'] if c else x['cc']
    if not cc: skip['place'] += 1; continue
    city, region = (c['name'], c['region']) if c else ('', '')
    country = countries.get(cc, '')
    desc = (x['desc'] or '').strip()
    about = (desc[0].upper() + desc[1:] + '.') if desc and not re.search(r'wikimedia|disambiguation', desc, re.I) else ''
    r = {'id': 'w' + x['id'], 'kind': 'do' if x['type'] in DO else 'see', 'name': lab, 'alt': '', 'city': city, 'region': region, 'cc': cc, 'country': country,
         'lat': round(x['lat'], 5), 'lng': round(x['lng'], 5), 'approx': False, 'wd': x['id'], 'url': x['site'] if x['site'].startswith('http') and len(x['site']) < 300 else '',
         'about': about[:280], 'address': '', 'hours': '', 'price': '', 'src': '', 'img': x['img'] if len(x['img']) < 240 else '',
         'rank': min(250, 70 + min(60, round(10 * math.log(1 + x['links']))))}
    w = []
    for v in (city, region, country):
        f = fold(v)
        if f and f not in w: w.append(f)
    r['within'] = w
    out.append(r)
with open('rows_wdn.jsonl', 'w', encoding='utf-8') as f:
    for r in out: f.write(json.dumps(r, ensure_ascii=False) + '\n')
print('rows', len(out), 'skipped', dict(skip), collections.Counter(r['kind'] for r in out))
for r in out:
    if r['name'] in ('Alhambra', 'Neuschwanstein Castle', 'Machu Picchu', 'Petra', 'Angkor Wat', 'Taj Mahal'):
        print({k: r[k] for k in ('id', 'kind', 'name', 'city', 'region', 'country', 'rank')}, r['about'][:60], bool(r['img']))
