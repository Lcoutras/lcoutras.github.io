# Places database (ns_geo)

Instant search in the app's quick box reads `ns_geo` through `ns_geo_search` (see `../geo.sql`).

Sources:
- **GeoNames** (CC BY 4.0): countries, regions, and towns over 5,000 people (`cities5000.zip`, `admin1CodesASCII.txt`, `countryInfo.txt` from download.geonames.org/export/dump/).
- **Wikivoyage** (CC BY-SA 4.0): see / do / eat / drink listings from the English dump (dumps.wikimedia.org/enwikivoyage/latest/enwikivoyage-latest-pages-articles.xml.bz2). The app credits it, with a link to the article each place came from.

Refresh (about 10 minutes; the dump is updated monthly):
```
mkdir raw && cd raw   # download the files above here
cd .. && python3 -I wv_parse.py raw/enwikivoyage-latest-pages-articles.xml.bz2 .
python3 -I build.py
python3 -I load.py areas see do eat drink     # needs load.token: the key whose SHA-256 is in functions/ns-geo-load
```
Then `vacuum full analyze public.ns_geo;` to reclaim the space the upsert leaves behind. Rows are upserted by id, so a
refresh updates places in place; places that left Wikivoyage stay until removed.
