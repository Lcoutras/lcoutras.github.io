"""Fetch English label, image, coordinates and sitelink count for each Wikidata id; writes wd.jsonl.
Sequential, with a pause, as the Wikidata query service asks of bulk users."""
import json, time, urllib.request, urllib.parse, os, sys
ids = json.load(open('wd_ids.json'))
done = set()
if os.path.exists('wd.jsonl'):
    for l in open('wd.jsonl'): done.add(json.loads(l)['id'])
todo = [i for i in ids if i not in done]
out = open('wd.jsonl', 'a')
UA = 'NextStopDataLoader/1.0 (trip planner; batch enrichment)'
B = 400
for k in range(0, len(todo), B):
    batch = todo[k:k + B]
    q = ('SELECT ?item (SAMPLE(?l) AS ?label) (SAMPLE(?i) AS ?img) (SAMPLE(?c) AS ?coord) (SAMPLE(?n) AS ?links) WHERE { VALUES ?item { '
         + ' '.join('wd:' + i for i in batch) + ' } OPTIONAL { ?item rdfs:label ?l FILTER(LANG(?l)="en") } OPTIONAL { ?item wdt:P18 ?i } '
         'OPTIONAL { ?item wdt:P625 ?c } OPTIONAL { ?item wikibase:sitelinks ?n } } GROUP BY ?item')
    for attempt in range(5):
        try:
            req = urllib.request.Request('https://query.wikidata.org/sparql', data=urllib.parse.urlencode({'query': q}).encode(),
                                         headers={'User-Agent': UA, 'Accept': 'application/sparql-results+json', 'Content-Type': 'application/x-www-form-urlencoded'})
            with urllib.request.urlopen(req, timeout=90) as r: res = json.load(r)
            break
        except Exception as e:
            print('retry', attempt, str(e)[:100], flush=True); time.sleep(10 * (attempt + 1))
    else:
        sys.exit('failed at ' + str(k))
    got = set()
    for b in res['results']['bindings']:
        i = b['item']['value'].rsplit('/', 1)[1]; got.add(i)
        img = urllib.parse.unquote(b['img']['value'].rsplit('/Special:FilePath/', 1)[1]) if 'img' in b else ''
        lat = lng = None
        if 'coord' in b and b['coord']['value'].startswith('Point('):
            try: lng, lat = map(float, b['coord']['value'][6:-1].split())
            except Exception: pass
        out.write(json.dumps({'id': i, 'label': b.get('label', {}).get('value', ''), 'img': img, 'lat': lat, 'lng': lng, 'links': int(b.get('links', {}).get('value', 0) or 0)}, ensure_ascii=False) + '\n')
    for i in batch:
        if i not in got: out.write(json.dumps({'id': i, 'label': '', 'img': '', 'lat': None, 'lng': None, 'links': 0}) + '\n')
    out.flush()
    if (k // B) % 10 == 0: print(k + len(batch), 'of', len(todo), flush=True)
    time.sleep(1)
print('done')
