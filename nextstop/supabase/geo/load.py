"""Upload rows_<name>.jsonl files to ns_geo through the ns-geo-load function, in batches."""
import json, sys, time, urllib.request
URL = 'https://uneedrxbwlbtcgjoeupn.supabase.co/functions/v1/ns-geo-load'
KEY = open('load.token').read().strip()
B = 2000
def send(rows):
    for i in range(5):
        try:
            req = urllib.request.Request(URL, data=json.dumps(rows, ensure_ascii=False).encode(), method='POST', headers={'Content-Type': 'application/json', 'x-load-key': KEY})
            with urllib.request.urlopen(req, timeout=120) as r: return int(r.read() or 0)
        except Exception as e:
            print('  retry', i, str(e)[:120]); time.sleep(3 * (i + 1))
    raise SystemExit('failed')
for name in sys.argv[1:]:
    rows = [json.loads(l) for l in open('rows_' + name + '.jsonl')]
    n = 0; t = time.time()
    for i in range(0, len(rows), B):
        n += send(rows[i:i + B])
    print(name, n, 'rows in', round(time.time() - t), 's', flush=True)
