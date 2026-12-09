"""Well-known sights from Wikidata that Wikivoyage doesn't list: items of common sight types (and World Heritage
Sites) with coordinates and at least MIN Wikipedia sitelinks, not already in the rows. Writes rows_wdn.jsonl."""
import json, time, math, re, hashlib, urllib.request, urllib.parse, unicodedata, collections
MIN = 15
UA = 'NextStopDataLoader/1.0 (trip planner; batch enrichment)'
TYPES = {  # Wikidata class -> (kind, Next Stop kind word for the about line)
 'Q33506': 'museum', 'Q207694': 'art museum', 'Q23413': 'castle', 'Q16560': 'palace', 'Q2977': 'cathedral', 'Q163687': 'basilica',
 'Q16970': 'church', 'Q32815': 'mosque', 'Q44539': 'temple', 'Q5393308': 'Buddhist temple', 'Q842402': 'Hindu temple', 'Q845945': 'Shinto shrine',
 'Q4989906': 'monument', 'Q57821': 'fortress', 'Q839954': 'archaeological site', 'Q12518': 'tower', 'Q12280': 'bridge', 'Q174782': 'square',
 'Q22698': 'park', 'Q46169': 'national park', 'Q34038': 'waterfall', 'Q40080': 'beach', 'Q43501': 'zoo', 'Q2281788': 'aquarium',
 'Q194195': 'amusement park', 'Q167346': 'botanical garden', 'Q570116': 'tourist attraction', 'Q2319498': 'landmark', 'Q24398318': 'religious building',
 'Q1107656': 'garden', 'Q483110': 'stadium', 'Q24354': 'theatre', 'Q153562': 'opera house', 'Q1030034': 'square', 'Q44613': 'monastery', 'Q160742': 'abbey',
 'Q575759': 'war memorial', 'Q179700': 'statue', 'Q1081138': 'historic site', 'Q751876': 'château', 'Q53060': 'gate', 'Q12570': 'lighthouse', 'Q1785071': 'fort',
 'Q35509': 'cave', 'Q8502': 'mountain', 'Q23397': 'lake', 'Q150784': 'canyon', 'Q39816': 'valley', 'Q11303': 'skyscraper', 'Q1329623': 'cultural centre',
}
def sparql(q):
    for a in range(5):
        try:
            req = urllib.request.Request('https://query.wikidata.org/sparql', data=urllib.parse.urlencode({'query': q}).encode(),
                headers={'User-Agent': UA, 'Accept': 'application/sparql-results+json', 'Content-Type': 'application/x-www-form-urlencoded'})
            with urllib.request.urlopen(req, timeout=120) as r: return json.load(r)['results']['bindings']
        except Exception as e:
            print('retry', a, str(e)[:100], flush=True); time.sleep(10 * (a + 1))
    raise SystemExit('failed')
have = set()
for k in ['see', 'do', 'eat', 'drink']:
    for l in open('rows_' + k + '.jsonl', encoding='utf-8'):
        q = json.loads(l)['wd']
        if q: have.add(q)
found = {}
for t, word in TYPES.items():
    b = sparql('SELECT ?item ?links WHERE { ?item wdt:P31 wd:%s ; wikibase:sitelinks ?links . FILTER(?links >= %d) ?item wdt:P625 [] }' % (t, MIN))
    n = 0
    for x in b:
        i = x['item']['value'].rsplit('/', 1)[1]
        if i not in have and i not in found: found[i] = word; n += 1
    print(word, len(b), 'new', n, flush=True); time.sleep(1)
b = sparql('SELECT ?item WHERE { ?item wdt:P1435 wd:Q9259 ; wdt:P625 [] }')
n = 0
for x in b:
    i = x['item']['value'].rsplit('/', 1)[1]
    if i not in have and i not in found: found[i] = 'World Heritage Site'; n += 1
print('World Heritage Sites', len(b), 'new', n, flush=True)
ids = sorted(found)
print('fetching details for', len(ids), flush=True)
det = []
for k in range(0, len(ids), 300):
    batch = ids[k:k + 300]
    b = sparql('SELECT ?item (SAMPLE(?l) AS ?label) (SAMPLE(?d) AS ?desc) (SAMPLE(?i) AS ?img) (SAMPLE(?c) AS ?coord) (SAMPLE(?n) AS ?links) (SAMPLE(?cc) AS ?iso) (SAMPLE(?w) AS ?site) WHERE { VALUES ?item { '
        + ' '.join('wd:' + i for i in batch) + ' } OPTIONAL { ?item rdfs:label ?l FILTER(LANG(?l)="en") } OPTIONAL { ?item schema:description ?d FILTER(LANG(?d)="en") } '
        'OPTIONAL { ?item wdt:P18 ?i } OPTIONAL { ?item wdt:P625 ?c } OPTIONAL { ?item wikibase:sitelinks ?n } OPTIONAL { ?item wdt:P17/wdt:P297 ?cc } OPTIONAL { ?item wdt:P856 ?w } } GROUP BY ?item')
    for x in b:
        i = x['item']['value'].rsplit('/', 1)[1]
        c = x.get('coord', {}).get('value', '')
        if not c.startswith('Point('): continue
        try: lng, lat = map(float, c[6:-1].split())
        except Exception: continue
        det.append({'id': i, 'label': x.get('label', {}).get('value', ''), 'desc': x.get('desc', {}).get('value', ''), 'img': urllib.parse.unquote(x['img']['value'].rsplit('/Special:FilePath/', 1)[1]) if 'img' in x else '',
                    'lat': lat, 'lng': lng, 'links': int(x.get('links', {}).get('value', 0) or 0), 'cc': x.get('iso', {}).get('value', ''), 'site': x.get('site', {}).get('value', ''), 'type': found[i]})
    time.sleep(1)
json.dump(det, open('wdn.json', 'w'), ensure_ascii=False)
print('details', len(det))
