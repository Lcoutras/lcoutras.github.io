-- Next Stop: a places database for instant search.
-- Countries, regions and towns over 5,000 people come from GeoNames (CC BY 4.0); sights, things to do, places to
-- eat and drink from Wikivoyage listings (CC BY-SA 4.0, credited in the app with a link to the article in `src`).
-- Read-only for the app: search goes through ns_geo_search; rows are loaded by the ns-geo-load function
-- (see geo/README.md). Applied as migrations ns_geo_places_search, ns_geo_search_v2 and ns_geo_within.

create extension if not exists pg_trgm with schema extensions;
create extension if not exists unaccent with schema extensions;

-- lower case, no accents: "Musée" finds "musee"
create or replace function public.ns_fold(t text) returns text
language sql immutable parallel safe set search_path = public, extensions as $$
  select lower(extensions.unaccent('extensions.unaccent'::regdictionary, coalesce(t, ''))) $$;

create table if not exists public.ns_geo (
  id text primary key,
  kind text not null check (kind in ('country', 'region', 'city', 'see', 'do', 'eat', 'drink')),
  name text not null,
  alt text not null default '',
  city text not null default '',
  region text not null default '',
  cc text not null default '',
  country text not null default '',
  lat real not null,
  lng real not null,
  approx boolean not null default false,   -- only the town's or district's location is known
  wd text not null default '',             -- Wikidata id
  url text not null default '',
  about text not null default '',
  address text not null default '',
  hours text not null default '',
  price text not null default '',
  src text not null default '',            -- the Wikivoyage article it came from
  img text not null default '',            -- a Wikimedia Commons file name
  rank smallint not null default 0,
  within text[] not null default '{}',     -- every area it's inside, folded: district, town, region, state, country
  key text generated always as (btrim(public.ns_fold(name || ' ' || alt))) stored,
  place text generated always as (public.ns_fold(city || ' ' || region || ' ' || country)) stored
);
create index if not exists ns_geo_key on public.ns_geo using gin (key extensions.gin_trgm_ops);
create index if not exists ns_geo_within on public.ns_geo using gin (within);
create index if not exists ns_geo_city on public.ns_geo (public.ns_fold(city), kind);
create index if not exists ns_geo_region on public.ns_geo (public.ns_fold(region), kind);
create index if not exists ns_geo_cc on public.ns_geo (cc, kind, rank desc);
alter table public.ns_geo enable row level security;   -- read through ns_geo_search only
revoke all on public.ns_geo from public, anon, authenticated;

-- Search as you type: "sagrada", "louvre", "lisbon", or "museums in porto" / "food in rome" / "castles in scotland".
-- near_lat/near_lng (optional) favour what's close.
create or replace function public.ns_geo_search(q text, near_lat real default null, near_lng real default null, lim int default 12)
returns jsonb language plpgsql stable security definer set search_path = public, extensions as $$
declare
  t text := btrim(regexp_replace(ns_fold(q), '\s+', ' ', 'g'));
  what text; wher text; m text[]; area ns_geo; inside boolean := false; kinds text[]; word text; n int := least(greatest(coalesce(lim, 12), 1), 30);
  out jsonb;
begin
  if length(t) < 2 then return jsonb_build_object('results', '[]'::jsonb); end if;
  m := regexp_match(t, '^(.*?)\s+(?:in|near|around)\s+(.+)$');
  if m is null then m := regexp_match(t, '^(things to do|what to do|sights|places to eat|where to eat|food|restaurants|bars|museums?|beaches?|parks?)\s+(.+)$'); end if;
  if m is not null then what := btrim(m[1]); wher := btrim(regexp_replace(m[2], '^the\s+', '')); end if;
  if wher is not null then
    inside := exists (select 1 from ns_geo g where g.within @> array[wher]);
    if not inside then   -- the closest spelling of a town, region or country
      select g.* into area from ns_geo g where g.kind in ('city', 'region', 'country') and (g.key % wher or g.key like wher || '%')
        order by (g.key = wher) desc, similarity(g.key, wher) desc, g.rank desc limit 1;
      if area.id is not null then wher := area.key; inside := exists (select 1 from ns_geo g where g.within @> array[wher]); end if;
    end if;
    if inside and area.id is null then
      select g.* into area from ns_geo g where g.kind in ('city', 'region', 'country') and g.key = wher order by g.rank desc limit 1;
      if area.id is null then select g.* into area from ns_geo g where g.within @> array[wher] order by g.approx, g.rank desc limit 1; area.name := initcap(wher); area.kind := 'area'; end if;
    end if;
  end if;
  if inside or area.kind = 'country' then
    kinds := case when what ~ '(eat|food|restaurant|lunch|dinner|breakfast)' then array['eat']
                  when what ~ '(drink|bar|pub|wine|beer|cocktail|cafe|coffee)' then array['drink', 'eat']
                  when what ~ '(to do|activit|tour)' then array['do', 'see'] else array['see', 'do'] end;
    word := nullif(regexp_replace(regexp_replace(what, '^(things to do|what to do|sights|places to eat|where to eat|food|restaurants?|bars?|top|best|the)\s*', ''), '(es|s)$', ''), '');
    select coalesce(jsonb_agg(r), '[]'::jsonb) into out from (
      select g.id, g.kind, g.name, g.city, g.region, g.country, g.cc, g.lat, g.lng, g.approx, left(g.about, 200) about, g.url, g.hours, g.price, g.address, g.wd, g.img, g.src
      from ns_geo g
      where g.kind = any(kinds)
        and (case when inside then g.within @> array[wher] else g.cc = area.cc end)
        and (word is null or length(word) < 3 or g.key like '%' || word || '%' or ns_fold(g.about) like '%' || word || '%')
      order by (word is not null and length(word) >= 3 and g.key like '%' || word || '%') desc, g.rank desc, g.name limit n) r;
    return jsonb_build_object('area', jsonb_build_object('name', area.name, 'kind', area.kind, 'region', area.region, 'country', area.country, 'cc', area.cc, 'lat', area.lat, 'lng', area.lng), 'results', out);
  end if;
  -- a name: places, towns and countries that match it
  select coalesce(jsonb_agg(r), '[]'::jsonb) into out from (
    select g.id, g.kind, g.name, g.city, g.region, g.country, g.cc, g.lat, g.lng, g.approx, left(g.about, 200) about, g.url, g.hours, g.price, g.address, g.wd, g.img, g.src
    from ns_geo g
    where g.key like '%' || t || '%' or t <% g.key
    order by word_similarity(t, g.key) + g.rank / 100.0
               + case when g.key = t then case when g.kind in ('city', 'region', 'country') then 0.4 + g.rank / 100.0 else 0.3 end else 0 end   -- big towns beat a famous sight of the same name; small ones don't
               + case when g.key like t || '%' then 0.05 else 0 end
               - case when near_lat is null then 0 else least(sqrt(power(g.lat - near_lat, 2) + power((g.lng - near_lng) * cos(radians(near_lat)), 2)) / 40.0, 0.4) end desc
    limit n) r;
  return jsonb_build_object('results', out);
end $$;
revoke execute on function public.ns_geo_search(text, real, real, int) from public, anon;
grant execute on function public.ns_geo_search(text, real, real, int) to authenticated;

-- loading: rows as JSON, from the ns-geo-load function only. Region names go through ns_region_label (regions.sql).
create or replace function public.ns_geo_load(rows jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  insert into ns_geo (id, kind, name, alt, city, region, cc, country, lat, lng, approx, wd, url, about, address, hours, price, src, img, rank, within)
  select r.id, r.kind, case when r.kind = 'region' then ns_region_label(r.cc, r.name) else r.name end, coalesce(r.alt, ''), coalesce(r.city, ''), ns_region_label(coalesce(r.cc, ''), r.region), coalesce(r.cc, ''), coalesce(r.country, ''), r.lat, r.lng,
         coalesce(r.approx, false), coalesce(r.wd, ''), coalesce(r.url, ''), coalesce(r.about, ''), coalesce(r.address, ''), coalesce(r.hours, ''), coalesce(r.price, ''),
         coalesce(r.src, ''), coalesce(r.img, ''), coalesce(r.rank, 0), coalesce(r.within, '{}')
  from jsonb_to_recordset(rows) as r(id text, kind text, name text, alt text, city text, region text, cc text, country text, lat real, lng real, approx boolean,
       wd text, url text, about text, address text, hours text, price text, src text, img text, rank smallint, within text[])
  on conflict (id) do update set kind = excluded.kind, name = excluded.name, alt = excluded.alt, city = excluded.city, region = excluded.region, cc = excluded.cc,
    country = excluded.country, lat = excluded.lat, lng = excluded.lng, approx = excluded.approx, wd = excluded.wd, url = excluded.url, about = excluded.about,
    address = excluded.address, hours = excluded.hours, price = excluded.price, src = excluded.src,
    img = case when excluded.img <> '' then excluded.img else ns_geo.img end, rank = excluded.rank, within = excluded.within;
  get diagnostics n = row_count; return n;
end $$;
revoke execute on function public.ns_geo_load(jsonb) from public, anon, authenticated;
grant execute on function public.ns_geo_load(jsonb) to service_role;
-- Ranking: how well it matches, plus fame (rank: Wikivoyage detail, Wikidata, and how many Wikipedias cover it);
-- a town, region or country spelled exactly wins outright, so "lisbon" is the city, "louvre" the museum in Paris.
