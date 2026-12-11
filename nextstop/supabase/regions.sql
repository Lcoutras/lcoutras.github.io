-- Regions: a place's region is always the first-level division of its country (Lazio, Catalonia, Attica, a US state),
-- never the city. It comes from GeoNames through ns_geo, and the database sets it on every saved place, so it is
-- right however the place was added (Claude, search, a booking, a link). A region typed by hand (areaByHand) is kept.

-- The name to show: where a division shares its name with a city, say which it is ("Community of Madrid",
-- "Cairo Governorate", "Kyoto Prefecture"). City-states (Vienna, Prague, Seoul…) keep their one name.
create or replace function public.ns_region_label(cc text, r text) returns text
language plpgsql immutable parallel safe set search_path = public as $$
declare w text; p text;
begin
  r := btrim(coalesce(r, '')); if r = '' then return ''; end if;
  -- GeoNames' English spellings, put the way the places call themselves
  r := case cc || '|' || r
    when 'IT|Basilicate' then 'Basilicata' when 'IT|The Marches' then 'Marche'
    when 'GR|West Greece' then 'Western Greece' when 'GR|West Macedonia' then 'Western Macedonia' when 'GR|East Macedonia and Thrace' then 'Eastern Macedonia and Thrace'
    when 'ES|Castille and León' then 'Castile and León' when 'ES|Castille-La Mancha' then 'Castilla–La Mancha'
    when 'DE|Baden-Wurttemberg' then 'Baden-Württemberg' when 'DE|Rheinland-Pfalz' then 'Rhineland-Palatinate' when 'DE|State of Berlin' then 'Berlin'
    when 'FR|New Aquitaine' then 'Nouvelle-Aquitaine'
    when 'KE|Murang''A County' then 'Murang''a County' when 'KE|Nyamira county' then 'Nyamira County' when 'KE|Tharaka - Nithi County' then 'Tharaka-Nithi County'
    when 'TH|Ranong province' then 'Ranong Province' when 'VN|Ho Chi Minh City (HCMC)' then 'Ho Chi Minh City'
    when 'MX|México' then 'State of Mexico' when 'MX|México State' then 'State of Mexico'
    else r end;
  -- Mexico: only states named like their capital say "State"
  if cc = 'MX' then
    r := regexp_replace(r, ' State$', '');
    if r in ('Aguascalientes', 'Campeche', 'Chihuahua', 'Colima', 'Durango', 'Oaxaca', 'Puebla', 'San Luis Potosí', 'Veracruz', 'Zacatecas', 'Querétaro', 'Tlaxcala') then return r || ' State'; end if;
    return r;
  end if;
  -- named exceptions first
  case cc || '|' || r
    when 'ES|Madrid' then return 'Community of Madrid';
    when 'ES|Murcia' then return 'Region of Murcia';
    when 'ES|Valencia' then return 'Valencian Community';
    when 'JP|Tokyo' then return 'Tokyo Metropolis';
    when 'JP|Hokkaido' then return 'Hokkaido';
    when 'CN|Beijing' then return 'Beijing Municipality';
    when 'CN|Shanghai' then return 'Shanghai Municipality';
    when 'CN|Tianjin' then return 'Tianjin Municipality';
    when 'CN|Chongqing' then return 'Chongqing Municipality';
    when 'ID|Jakarta' then return 'Jakarta Special Capital Region';
    when 'ID|Yogyakarta' then return 'Special Region of Yogyakarta';
    when 'BR|Rio de Janeiro' then return 'Rio de Janeiro State';
    when 'BR|São Paulo' then return 'São Paulo State';
    when 'AR|Buenos Aires' then return 'Buenos Aires Province';
    when 'AT|Salzburg' then return 'Salzburg State';
    when 'CH|Geneva' then return 'Canton of Geneva';
    when 'CH|Bern' then return 'Canton of Bern';
    when 'NZ|Auckland' then return 'Auckland Region';
    when 'NL|Utrecht' then return 'Utrecht Province';
    when 'NL|Groningen' then return 'Groningen Province';
    when 'LA|Vientiane' then return 'Vientiane Prefecture';
    when 'LB|Beirut' then return 'Beirut Governorate';
    when 'OM|Muscat' then return 'Muscat Governorate';
    when 'AL|Tirana' then return 'Tirana County';
    else null;
  end case;
  -- Portugal plans by its regions, not its districts
  if cc = 'PT' then
    return case r
      when 'Viana do Castelo' then 'Norte' when 'Braga' then 'Norte' when 'Porto' then 'Norte' when 'Vila Real' then 'Norte' when 'Bragança' then 'Norte'
      when 'Aveiro' then 'Centro' when 'Viseu' then 'Centro' when 'Guarda' then 'Centro' when 'Coimbra' then 'Centro' when 'Castelo Branco' then 'Centro'
      when 'Leiria' then 'Centro' when 'Santarém' then 'Centro'
      when 'Lisbon' then 'Lisbon Region' when 'Setúbal' then 'Lisbon Region'
      when 'Portalegre' then 'Alentejo' when 'Évora' then 'Alentejo' when 'Beja' then 'Alentejo'
      when 'Faro' then 'Algarve' else r end;
  end if;
  -- countries whose divisions are named after their main towns: every division gets the word, so they read alike
  w := case cc
    when 'EG' then 'Governorate' when 'IQ' then 'Governorate' when 'JO' then 'Governorate' when 'SY' then 'Governorate' when 'YE' then 'Governorate'
    when 'TN' then 'Governorate' when 'BH' then 'Governorate' when 'KW' then 'Governorate'
    when 'KE' then 'County' when 'SE' then 'County' when 'LT' then 'County' when 'EE' then 'County'
    when 'JP' then 'Prefecture'
    when 'TR' then 'Province' when 'IR' then 'Province' when 'AF' then 'Province' when 'AO' then 'Province' when 'BG' then 'Province' when 'CU' then 'Province'
    when 'DO' then 'Province' when 'DZ' then 'Province' when 'EC' then 'Province' when 'KH' then 'Province' when 'TH' then 'Province' when 'MZ' then 'Province'
    when 'CR' then 'Province'
    when 'PE' then 'Region' when 'TZ' then 'Region' when 'KZ' then 'Region' when 'UZ' then 'Region' when 'SN' then 'Region' when 'ML' then 'Region'
    when 'MM' then 'Region' when 'GN' then 'Region' when 'NE' then 'Region' when 'TG' then 'Region' when 'BY' then 'Region' when 'CL' then 'Region'
    when 'GT' then 'Department' when 'BO' then 'Department' when 'UY' then 'Department' when 'CG' then 'Department'
    when 'NG' then 'State' when 'SD' then 'State' when 'VE' then 'State'
    when 'UA' then 'Oblast' when 'IL' then 'District' when 'CY' then 'District' when 'LY' then 'District' when 'MU' then 'District' when 'XK' then 'District'
    else null end;
  if w is null then return r; end if;
  -- city-states and divisions that already say what they are
  if (cc, r) in (('TH', 'Bangkok'), ('KH', 'Phnom Penh'), ('KZ', 'Almaty'), ('KZ', 'Astana'), ('KZ', 'Shymkent'), ('UZ', 'Tashkent'),
                 ('BY', 'Minsk'), ('ML', 'Bamako'), ('SN', 'Dakar'), ('PE', 'Callao'), ('MM', 'Nay Pyi Taw')) then return r; end if;
  if r ~* ('\m(' || w || '|governorate|province|county|prefecture|region|department|state|oblast|district|city|capital|metropolis|municipality|territory)\M') then return r; end if;
  -- Japanese names sometimes end in -ken / -fu
  p := regexp_replace(r, '\s*(-ken|-fu| Ken| Fu)$', '');
  return p || ' ' || w;
end $$;

-- the country code for a country's name as people write it
create or replace function public.ns_cc_of(cname text) returns text
language sql stable parallel safe set search_path = public as $$
  select coalesce(
    (select cc from ns_geo where kind = 'country' and key = btrim(ns_fold(cname)) limit 1),
    case btrim(ns_fold(cname))
      when 'usa' then 'US' when 'us' then 'US' when 'united states of america' then 'US' when 'america' then 'US'
      when 'uk' then 'GB' when 'england' then 'GB' when 'scotland' then 'GB' when 'wales' then 'GB' when 'northern ireland' then 'GB' when 'great britain' then 'GB'
      when 'vatican city' then 'VA' when 'holy see' then 'VA' when 'czech republic' then 'CZ' when 'czechia' then 'CZ' when 'turkiye' then 'TR'
      when 'south korea' then 'KR' when 'korea' then 'KR' when 'ivory coast' then 'CI' when 'the netherlands' then 'NL' when 'holland' then 'NL'
      when 'the bahamas' then 'BS' when 'bahamas' then 'BS' when 'uae' then 'AE' when 'burma' then 'MM' when 'russia' then 'RU' when 'vietnam' then 'VN'
      when 'laos' then 'LA' when 'syria' then 'SY' when 'iran' then 'IR' when 'tanzania' then 'TZ' when 'bolivia' then 'BO' when 'venezuela' then 'VE'
      when 'saint martin' then 'MF' when 'st. martin' then 'MF' when 'st martin' then 'MF' when 'sint maarten' then 'SX' when 'curacao' then 'CW'
      when 'macau' then 'MO' when 'hong kong' then 'HK' when 'taiwan' then 'TW' when 'cape verde' then 'CV' when 'eswatini' then 'SZ'
      else null end) $$;

create index if not exists ns_geo_cc_lat on public.ns_geo (cc, kind, lat);

-- The region of a place: its town in ns_geo (same name, nearest one if there are several), else the town nearest to it
-- (within about 80 km, or 250 km when wide).
-- '' for a country with no divisions (Vatican City, Monaco, Sint Maarten…). Null when it can't tell.
drop function if exists public.ns_region_of(text, text, real, real);
create or replace function public.ns_region_of(cc text, city text, lat real, lng real, wide boolean default false) returns text
language plpgsql stable parallel safe set search_path = public as $$
declare c record; k text := btrim(ns_fold(regexp_replace(coalesce(city, ''), '\s*\(.*\)\s*$', ''))); b real := case when wide then 2.5 else 0.75 end;
begin
  if coalesce(cc, '') = '' then return null; end if;
  if k <> '' then
    select g.region, g.lat, g.lng into c from ns_geo g
      where g.kind = 'city' and g.cc = ns_region_of.cc and ns_fold(g.city) = k
        and (ns_region_of.lat is null or (abs(g.lat - ns_region_of.lat) < 0.75 and abs(g.lng - ns_region_of.lng) < 1.0))
      order by case when ns_region_of.lat is null then -g.rank else (g.lat - ns_region_of.lat) ^ 2 + ((g.lng - ns_region_of.lng) * cos(radians(ns_region_of.lat))) ^ 2 end
      limit 1;
  end if;
  if c is null and lat is not null and lng is not null then
    select g.region, g.lat, g.lng into c from ns_geo g
      where g.kind = 'city' and g.cc = ns_region_of.cc and g.lat between ns_region_of.lat - b and ns_region_of.lat + b
        and abs(g.lng - ns_region_of.lng) < b * 1.33
      order by (g.lat - ns_region_of.lat) ^ 2 + ((g.lng - ns_region_of.lng) * cos(radians(ns_region_of.lat))) ^ 2 limit 1;
  end if;
  if c is null then return null; end if;
  return coalesce(c.region, '');   -- '' for a country with no divisions
end $$;

-- The region a saved place should have, or null to leave it as it is
create or replace function public.ns_place_area(d jsonb) returns text
language plpgsql stable set search_path = public as $$
declare ccode text; r text; la real; ln real;
begin
  if d is null or jsonb_typeof(d) <> 'object' or coalesce((d->>'areaByHand')::boolean, false) then return null; end if;
  ccode := ns_cc_of(d->>'country'); if ccode is null then return null; end if;
  begin la := (d->>'lat')::real; ln := (d->>'lng')::real; exception when others then la := null; ln := null; end;
  if la is not null and (ln is null or (abs(la) < 0.01 and abs(ln) < 0.01)) then la := null; ln := null; end if;
  r := ns_region_of(ccode, d->>'city', la, ln);
  -- far from any town: look further, unless it already names one of the country's regions
  if r is null and la is not null and not exists (select 1 from ns_geo where kind = 'region' and ns_geo.cc = ccode and ns_geo.key = btrim(ns_fold(d->>'area'))) then
    r := ns_region_of(ccode, d->>'city', la, ln, true); end if;
  if r = '' then r := btrim(coalesce(d->>'country', '')); end if;   -- no divisions: the country is its own region
  if r = '' or r is not distinct from d->>'area' then return null; end if;
  return r;
end $$;
revoke execute on function public.ns_place_area(jsonb) from public, anon, authenticated;

-- Every saved place gets its region from the database, so it's right whichever way it came in
create or replace function public.ns_place_region() returns trigger
language plpgsql security definer set search_path = public as $$
declare d jsonb := new.data; r text;
begin
  if new.deleted or d is null or jsonb_typeof(d) <> 'object' then return new; end if;
  if tg_op = 'UPDATE' and old.data is not null and not old.deleted
     and old.data->'city' is not distinct from d->'city' and old.data->'country' is not distinct from d->'country'
     and old.data->'lat' is not distinct from d->'lat' and old.data->'lng' is not distinct from d->'lng'
     and old.data->'area' is not distinct from d->'area' and old.data->'areaByHand' is not distinct from d->'areaByHand' then return new; end if;
  r := ns_place_area(d);
  if r is not null then new.data := jsonb_set(d, '{area}', to_jsonb(r)); end if;
  return new;
end $$;
drop trigger if exists ns_place_region on public.ns_docs;
create trigger ns_place_region before insert or update of data, deleted on public.ns_docs
  for each row when (new.path like 'books/%/places/%') execute function public.ns_place_region();
revoke execute on function public.ns_place_region() from public, anon, authenticated;

-- One-time: correct the regions already saved (run once after the functions above)
-- update ns_docs set data = jsonb_set(data, '{area}', to_jsonb(ns_place_area(data))), updated_at = clock_timestamp()
--   where path like 'books/%/places/%' and not deleted and ns_place_area(data) is not null;
