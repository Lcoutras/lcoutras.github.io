"""Parse the English Wikivoyage dump into destinations and listings (JSON lines).
destinations.jsonl: {title, type, lat, lng, parent}
listings.jsonl:     {dest, kind, name, alt, lat, lng, wikidata, url, content, address, hours, price}
"""
import bz2, json, re, sys, html
import xml.etree.ElementTree as ET

SRC = sys.argv[1]; OUT = sys.argv[2]
KINDS = {'see', 'do', 'eat', 'drink', 'buy', 'sleep', 'go', 'listing'}
STATUS = re.compile(r'\{\{\s*(stub|outline|usable|guide|star)(city|region|country|district|park|airport|continent|ruralarea|diveguide|itinerary|topic|travel ?topic|phrasebook|event)\b', re.I)
GEO = re.compile(r'\{\{\s*geo\s*\|\s*(-?[\d.]+)\s*\|\s*(-?[\d.]+)', re.I)
PART = re.compile(r'\{\{\s*IsPartOf\s*\|\s*([^}|]+)', re.I)

def templates(text):
    """yield the body of each top-level {{...}} template"""
    i, n = 0, len(text)
    while True:
        i = text.find('{{', i)
        if i < 0: return
        depth, j = 0, i
        while j < n - 1:
            if text[j:j+2] == '{{': depth += 1; j += 2; continue
            if text[j:j+2] == '}}':
                depth -= 1; j += 2
                if depth == 0: break
                continue
            j += 1
        yield text[i+2:j-2]
        i = j

def split_params(body):
    parts, depth, cur, k = [], 0, [], 0
    while k < len(body):
        two = body[k:k+2]
        if two in ('{{', '[[') : depth += 1; cur.append(two); k += 2; continue
        if two in ('}}', ']]') : depth -= 1; cur.append(two); k += 2; continue
        c = body[k]
        if c == '|' and depth == 0: parts.append(''.join(cur)); cur = []
        else: cur.append(c)
        k += 1
    parts.append(''.join(cur))
    name = parts[0].strip().lower()
    params = {}
    for p in parts[1:]:
        if '=' in p:
            a, b = p.split('=', 1); params[a.strip().lower()] = b.strip()
    return name, params

def clean(s, cap=400):
    s = re.sub(r'<ref[^>]*>.*?</ref>|<ref[^>]*/>', '', s, flags=re.S)
    s = re.sub(r'\{\{[^{}]*\}\}', '', s)
    s = re.sub(r'\[\[(?:[^|\]]*\|)?([^\]]*)\]\]', r'\1', s)
    s = re.sub(r'\[https?://\S+ ([^\]]*)\]', r'\1', s)
    s = re.sub(r"'''?|<[^>]+>", '', s)
    s = html.unescape(re.sub(r'\s+', ' ', s)).strip()
    return s[:cap].rsplit(' ', 1)[0] + '…' if len(s) > cap else s

def num(x):
    try:
        v = float(x)
        return v if -180 <= v <= 180 else None
    except Exception: return None

dests = open(OUT + '/destinations.jsonl', 'w'); lists = open(OUT + '/listings.jsonl', 'w')
nd = nl = 0
ctx = ET.iterparse(bz2.open(SRC), events=('end',))
ns = ''
for ev, el in ctx:
    tag = el.tag.rsplit('}', 1)[-1]
    if tag != 'page': continue
    title = el.findtext('{*}title') or ''
    nsv = el.findtext('{*}ns'); red = el.find('{*}redirect')
    text = el.findtext('{*}revision/{*}text') or ''
    el.clear()
    if nsv != '0' or red is not None or not text: continue
    st = STATUS.search(text); g = GEO.search(text); pp = PART.search(text)
    typ = st.group(2).lower().replace(' ', '') if st else ''
    d = {'title': title, 'type': typ, 'lat': num(g.group(1)) if g else None, 'lng': num(g.group(2)) if g else None, 'parent': pp.group(1).strip() if pp else ''}
    dests.write(json.dumps(d, ensure_ascii=False) + '\n'); nd += 1
    for body in templates(text):
        if '|' not in body and '=' not in body: continue
        name, p = split_params(body)
        if name not in KINDS: continue
        kind = p.get('type', 'listing').lower() if name == 'listing' else name
        nm = clean(p.get('name', ''), 120)
        if not nm: continue
        lists.write(json.dumps({'dest': title, 'kind': kind, 'name': nm, 'alt': clean(p.get('alt', ''), 120),
            'lat': num(p.get('lat', '')), 'lng': num(p.get('long', '') or p.get('lon', '')), 'wikidata': p.get('wikidata', '').strip(),
            'url': p.get('url', '').strip()[:300], 'content': clean(p.get('content', '') or p.get('description', '')),
            'address': clean(p.get('address', ''), 160), 'hours': clean(p.get('hours', ''), 160), 'price': clean(p.get('price', ''), 160)}, ensure_ascii=False) + '\n'); nl += 1
print('destinations', nd, 'listings', nl)
