"""Merge wd.jsonl (Wikidata: English name, Commons image, coordinates, sitelinks) into rows_<kind>.jsonl.
Writes rows_<kind>_wd.jsonl holding only the rows that changed."""
import json, math, re, unicodedata
W = {}
for l in open('wd.jsonl', encoding='utf-8'):
    x = json.loads(l); W[x['id']] = x
fold = lambda t: re.sub(r'[^a-z0-9]', '', unicodedata.normalize('NFKD', (t or '').lower()).encode('ascii', 'ignore').decode())
stats = {'label': 0, 'img': 0, 'located': 0, 'rows': 0}
for k in ['see', 'do', 'eat', 'drink']:
    out = open('rows_' + k + '_wd.jsonl', 'w', encoding='utf-8')
    for l in open('rows_' + k + '.jsonl', encoding='utf-8'):
        r = json.loads(l); w = W.get(r['wd'])
        if not w: continue
        ch = False
        lab = (w['label'] or '').strip()
        if lab and fold(lab) not in fold(r['name'] + ' ' + r['alt']) and len(lab) <= 120:
            r['alt'] = (r['alt'] + ' · ' + lab).strip(' ·')[:200]; stats['label'] += 1; ch = True
        if w['img'] and len(w['img']) < 240:
            r['img'] = w['img']; stats['img'] += 1; ch = True
        if w['lat'] is not None and -90 <= w['lat'] <= 90 and -180 <= w['lng'] <= 180:
            near = math.hypot(w['lat'] - r['lat'], (w['lng'] - r['lng']) * math.cos(math.radians(r['lat']))) < 0.5   # same area (~50 km): not a different place with the same id
            if r['approx'] and near:
                r['lat'], r['lng'], r['approx'] = round(w['lat'], 5), round(w['lng'], 5), False; r['rank'] += 10; stats['located'] += 1; ch = True
        bonus = min(60, round(10 * math.log(1 + (w['links'] or 0))))
        if bonus: r['rank'] = min(250, r['rank'] + bonus); ch = True
        if ch:
            out.write(json.dumps(r, ensure_ascii=False) + '\n'); stats['rows'] += 1
print(stats)
