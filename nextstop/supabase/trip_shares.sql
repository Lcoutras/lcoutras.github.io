-- Share one trip as a read-only link, and copy a shared trip into your own book.
-- A link shows only that trip: its days, places, hotels, notes and map. Never the packing list, who added what,
-- personal notes on a place, or anything else in the book. Turning the link off stops it at once.

create table if not exists public.ns_trip_shares (
  code       text primary key,
  book_id    text not null references public.ns_books(id) on delete cascade,
  trip_id    text not null,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
create unique index if not exists ns_trip_shares_live on public.ns_trip_shares (book_id, trip_id) where revoked_at is null;
alter table public.ns_trip_shares enable row level security;   -- no policies: reached only through the functions below
revoke all on public.ns_trip_shares from anon, authenticated;

-- The fields of a place a link may show (a whitelist, so a new private field never leaks by default)
create or replace function public.ns_share_place(d jsonb) returns jsonb
language sql immutable set search_path = public as $$
  select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) from jsonb_each(coalesce(d, '{}'::jsonb)) e(k, v)
  where k = any(array['title', 'kind', 'city', 'area', 'country', 'address', 'lat', 'lng', 'geo', 'summary', 'why', 'tips',
    'hours', 'cost', 'costNote', 'duration', 'bestTime', 'bookAhead', 'bookingNote', 'website', 'sourceUrl', 'platform',
    'photoId', 'photoFit', 'photoCredit'])
$$;

-- What a link shows, plus the book it came from (kept private: ns_shared_trip drops it)
create or replace function public.ns_share_snapshot(c text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare sh public.ns_trip_shares; t jsonb; tit jsonb; tst jsonb; ids text[]; places jsonb; items jsonb := '{}'; stays jsonb := '{}'; journal jsonb := '{}'; k text; v jsonb;
begin
  if c is null or c !~ '^[a-z0-9]{16,40}$' then return null; end if;
  select * into sh from ns_trip_shares where code = c and revoked_at is null;
  if not found then return null; end if;
  select d.data into t from ns_docs d where d.path = 'books/' || sh.book_id || '/trips/' || sh.trip_id and not d.deleted;
  if t is null then return null; end if;
  tit := case when jsonb_typeof(t->'items') = 'object' then t->'items' else '{}' end;
  tst := case when jsonb_typeof(t->'stays') = 'object' then t->'stays' else '{}' end;
  ids := array(select x from (select v2->>'placeId' x from jsonb_each(tit) e(k2, v2) where jsonb_typeof(v2) = 'object'
                              union select v3 from jsonb_each_text(tst) e(k3, v3)) q where coalesce(x, '') <> '');
  select coalesce(jsonb_object_agg(split_part(d.path, '/', 4), ns_share_place(d.data)), '{}') into places
    from ns_docs d where d.path = any(array(select 'books/' || sh.book_id || '/places/' || i from unnest(ids) i)) and not d.deleted;
  for k, v in select * from jsonb_each(tit) loop
    continue when jsonb_typeof(v) <> 'object';
    continue when coalesce(v->>'placeId', '') <> '' and not places ? (v->>'placeId');
    continue when coalesce(v->>'placeId', '') = '' and coalesce(v->>'text', '') = '';
    items := items || jsonb_build_object(k, jsonb_strip_nulls(jsonb_build_object('day', v->'day', 'order', v->'order',
      'placeId', v->'placeId', 'time', v->'time', 'text', v->'text',
      -- end time and note icon are part of the plan; booking details (booked, conf, link) never leave the book
      'end', case when v->>'end' ~ '^\d{2}:\d{2}$' then v->'end' end, 'icon', case when length(v->>'icon') <= 8 then v->'icon' end)));
  end loop;
  for k, v in select * from jsonb_each(tst) loop
    if places ? (v#>>'{}') then stays := stays || jsonb_build_object(k, v); end if;
  end loop;
  -- the journal only when someone in the book turned it on; never who wrote what
  if t->>'journalShared' = 'true' and jsonb_typeof(t->'journal') = 'object' then
    for k, v in select * from jsonb_each(t->'journal') loop
      continue when jsonb_typeof(v) <> 'object';
      journal := journal || jsonb_build_object(k, jsonb_strip_nulls(jsonb_build_object('day', v->'day', 'at', v->'at',
        'text', case when jsonb_typeof(v->'text') = 'string' then to_jsonb(left(v->>'text', 4000)) end,
        'photos', case when jsonb_typeof(v->'photos') = 'array' then (select jsonb_agg(x) from (select x from jsonb_array_elements(v->'photos') x where jsonb_typeof(x) = 'string' limit 8) q) end,
        'placeId', case when places ? (v->>'placeId') then v->'placeId' end)));
    end loop;
  end if;
  return jsonb_build_object('book', sh.book_id, 'places', places,
    'trip', jsonb_strip_nulls(jsonb_build_object('name', t->'name', 'destination', t->'destination', 'start', t->'start', 'end', t->'end',
      'nDays', t->'nDays', 'notes', t->'notes', 'items', items, 'stays', stays,
      'journal', case when journal <> '{}'::jsonb then journal end,
      'maybe', case when t->>'maybe' = 'true' then true end)));
end $$;

-- Anyone with the link (signed in or not)
create or replace function public.ns_shared_trip(c text) returns jsonb
language sql stable security definer set search_path = public as $$
  select s - 'book' from (select ns_share_snapshot(c) s) x where s is not null
$$;

-- A photo, only if it belongs to a place in that shared trip, or to its journal when the journal is shown
create or replace function public.ns_shared_photo(c text, pid text) returns text
language plpgsql stable security definer set search_path = public as $$
declare s jsonb := ns_share_snapshot(c);
begin
  if s is null or pid is null then return null; end if;
  if not exists (select 1 from jsonb_each(s->'places') e(k, v) where v->>'photoId' = pid)
     and not exists (select 1 from jsonb_each(coalesce(s->'trip'->'journal', '{}')) e(k, v), jsonb_array_elements_text(coalesce(v->'photos', '[]')) ph(x) where ph.x = pid)
    then return null; end if;
  return (select ph.data from ns_photos ph where ph.id = pid and ph.book_id = s->>'book');
end $$;

-- People who can change the book can see, make and turn off its trips' links
create or replace function public.ns_trip_share_get(book text, trip text) returns text
language plpgsql stable security definer set search_path = public as $$
declare r text;
begin
  perform ns_uid(); r := ns_role(book);
  if r is null or r = 'viewer' then raise exception 'forbidden' using errcode = '42501'; end if;
  return (select code from ns_trip_shares where book_id = book and trip_id = trip and revoked_at is null);
end $$;

create or replace function public.ns_share_trip(book text, trip text) returns text
language plpgsql security definer set search_path = public as $$
declare u uuid := ns_uid(); r text := ns_role(book); c text;
begin
  if r is null or r = 'viewer' then raise exception 'forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from ns_docs where path = 'books/' || book || '/trips/' || trip and not deleted) then raise exception 'not_found' using errcode = 'P0002'; end if;
  select code into c from ns_trip_shares where book_id = book and trip_id = trip and revoked_at is null;
  if c is not null then return c; end if;
  c := ns_new_id() || ns_new_id();
  insert into ns_trip_shares (code, book_id, trip_id, created_by) values (c, book, trip, u);
  return c;
end $$;

create or replace function public.ns_unshare_trip(book text, trip text) returns void
language plpgsql security definer set search_path = public as $$
declare r text;
begin
  perform ns_uid(); r := ns_role(book);
  if r is null or r = 'viewer' then raise exception 'forbidden' using errcode = '42501'; end if;
  update ns_trip_shares set revoked_at = now() where book_id = book and trip_id = trip and revoked_at is null;
end $$;

-- Copy a shared trip into one of your books: the places too (a place the book already has is reused), with photos,
-- days, hotels and notes. The packing list starts empty. Returns the new trip's id.
create or replace function public.ns_copy_trip(c text, book text) returns text
language plpgsql security definer set search_path = public as $$
declare u uuid := ns_uid(); r text := ns_role(book); s jsonb; same boolean; pid text; pd jsonb; nid text; ph text;
  idmap jsonb := '{}'; items jsonb := '{}'; stays jsonb := '{}'; k text; v jsonb; tid text := 't' || ns_new_id(); doc jsonb;
  ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
begin
  if r is null or r = 'viewer' then raise exception 'forbidden' using errcode = '42501'; end if;
  s := ns_share_snapshot(c);
  if s is null then raise exception 'not_found' using errcode = 'P0002'; end if;
  same := s->>'book' = book;
  for pid, pd in select * from jsonb_each(s->'places') loop
    nid := null;
    if same then nid := pid;
    else
      select split_part(d.path, '/', 4) into nid from ns_docs d
        where d.parent = 'books/' || book || '/places' and not d.deleted
          and lower(trim(d.data->>'title')) = lower(trim(pd->>'title'))
          and lower(trim(coalesce(d.data->>'country', ''))) = lower(trim(coalesce(pd->>'country', ''))) limit 1;
      if nid is null then
        nid := 'p' || ns_new_id();
        if coalesce(pd->>'photoId', '') <> '' then
          ph := 'p' || ns_new_id();
          insert into ns_photos (id, book_id, data) select ph, book, x.data from ns_photos x where x.id = pd->>'photoId' and x.book_id = s->>'book';
          if found then pd := pd || jsonb_build_object('photoId', ph); else pd := pd - 'photoId' - 'photoFit' - 'photoCredit'; end if;
        end if;
        insert into ns_docs (path, scope, parent, data, deleted, updated_at)
          values ('books/' || book || '/places/' || nid, 'b:' || book, 'books/' || book || '/places',
                  pd || jsonb_build_object('addedBy', u::text, 'createdAt', ms), false, clock_timestamp());
      end if;
    end if;
    idmap := idmap || jsonb_build_object(pid, nid);
  end loop;
  for k, v in select * from jsonb_each(s->'trip'->'items') loop
    if coalesce(v->>'placeId', '') <> '' then v := v || jsonb_build_object('placeId', idmap->(v->>'placeId')); end if;
    items := items || jsonb_build_object(k, v);
  end loop;
  for k, v in select * from jsonb_each(s->'trip'->'stays') loop
    stays := stays || jsonb_build_object(k, idmap->(v#>>'{}'));
  end loop;
  doc := ((s->'trip') - 'journal') || jsonb_build_object('items', items, 'stays', stays, 'packing', '{}'::jsonb, 'addedBy', u::text, 'createdAt', ms,
    'name', left(coalesce(s->'trip'->>'name', 'Trip') || case when same then ' (copy)' else '' end, 120));
  if length(doc::text) > 262144 then raise exception 'too_big'; end if;
  insert into ns_docs (path, scope, parent, data, deleted, updated_at)
    values ('books/' || book || '/trips/' || tid, 'b:' || book, 'books/' || book || '/trips', doc, false, clock_timestamp());
  return tid;
end $$;

do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname in ('ns_share_place', 'ns_share_snapshot', 'ns_shared_trip', 'ns_shared_photo',
             'ns_trip_share_get', 'ns_share_trip', 'ns_unshare_trip', 'ns_copy_trip') loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;
grant execute on function public.ns_shared_trip(text), public.ns_shared_photo(text, text) to anon, authenticated;
grant execute on function public.ns_trip_share_get(text, text), public.ns_share_trip(text, text), public.ns_unshare_trip(text, text),
  public.ns_copy_trip(text, text) to authenticated;
