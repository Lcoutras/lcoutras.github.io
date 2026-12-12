-- Public trip ideas: a trip someone chose to publish, on the Trip ideas page for anyone to find and use as a template.
-- A published trip is its own link (pub = true), separate from the private trip link, and shows less than it:
-- no dates (days are Day 1, Day 2…), no trip notes, no journal, no bookings, no who-added-what. It has its own title,
-- so a trip called "Luke & Mary's honeymoon" can be published as "Five slow days on the Amalfi Coast".
-- Run after trip_shares.sql.

alter table public.ns_trip_shares add column if not exists pub boolean not null default false;
alter table public.ns_trip_shares add column if not exists pub_title text;
alter table public.ns_trip_shares add column if not exists hidden boolean not null default false;   -- taken down by the site
drop index if exists public.ns_trip_shares_live;
create unique index if not exists ns_trip_shares_live2 on public.ns_trip_shares (book_id, trip_id, pub) where revoked_at is null;

-- the private link's functions only ever touch the private link
create or replace function public.ns_share_trip(book text, trip text) returns text
language plpgsql security definer set search_path = public as $$
declare u uuid := ns_uid(); r text := ns_role(book); c text;
begin
  if r is null or r = 'viewer' then raise exception 'forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from ns_docs where path = 'books/' || book || '/trips/' || trip and not deleted) then raise exception 'not_found' using errcode = 'P0002'; end if;
  select code into c from ns_trip_shares where book_id = book and trip_id = trip and revoked_at is null and not pub;
  if c is not null then return c; end if;
  c := ns_new_id() || ns_new_id();
  insert into ns_trip_shares (code, book_id, trip_id, created_by) values (c, book, trip, u);
  return c;
end $$;

create or replace function public.ns_trip_share_get(book text, trip text) returns text
language plpgsql stable security definer set search_path = public as $$
declare r text;
begin
  perform ns_uid(); r := ns_role(book);
  if r is null or r = 'viewer' then raise exception 'forbidden' using errcode = '42501'; end if;
  return (select code from ns_trip_shares where book_id = book and trip_id = trip and revoked_at is null and not pub);
end $$;

create or replace function public.ns_unshare_trip(book text, trip text) returns void
language plpgsql security definer set search_path = public as $$
declare r text;
begin
  perform ns_uid(); r := ns_role(book);
  if r is null or r = 'viewer' then raise exception 'forbidden' using errcode = '42501'; end if;
  update ns_trip_shares set revoked_at = now() where book_id = book and trip_id = trip and revoked_at is null and not pub;
end $$;

-- the snapshot as before, renamed; ns_share_snapshot below trims it for a published trip
do $$ begin
  if to_regprocedure('public.ns_share_snapshot_full(text)') is null then alter function public.ns_share_snapshot(text) rename to ns_share_snapshot_full; end if;
end $$;
revoke all on function public.ns_share_snapshot_full(text) from public, anon, authenticated;

create or replace function public.ns_share_snapshot(c text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s jsonb := ns_share_snapshot_full(c); sh ns_trip_shares; t jsonb; dmap jsonb := '{}'; n int := 0; d date; k text; v jsonb;
  items jsonb := '{}'; stays jsonb := '{}';
begin
  if s is null then return null; end if;
  select * into sh from ns_trip_shares where code = c;
  if not sh.pub then return s; end if;
  if sh.hidden then return null; end if;
  t := s->'trip';
  -- dated days become Day 1, Day 2…
  if coalesce(t->>'start', '') ~ '^\d{4}-\d{2}-\d{2}$' and coalesce(t->>'end', '') ~ '^\d{4}-\d{2}-\d{2}$' and t->>'end' >= t->>'start' then
    for d in select generate_series((t->>'start')::date, (t->>'end')::date, interval '1 day')::date limit 45 loop
      n := n + 1; dmap := dmap || jsonb_build_object(to_char(d, 'YYYY-MM-DD'), 'd' || n);
    end loop;
    for k, v in select * from jsonb_each(t->'items') loop
      items := items || jsonb_build_object(k, case when dmap ? (v->>'day') then v || jsonb_build_object('day', dmap->(v->>'day')) else v end);
    end loop;
    for k, v in select * from jsonb_each(t->'stays') loop
      if dmap ? k then stays := stays || jsonb_build_object(dmap->>k, v); end if;
    end loop;
    t := t || jsonb_build_object('items', items, 'stays', stays, 'nDays', n);
  end if;
  t := (t - 'start' - 'end' - 'journal' - 'notes' - 'maybe') || jsonb_build_object('name', coalesce(nullif(sh.pub_title, ''), t->>'name', 'A trip'));
  return jsonb_build_object('book', s->'book', 'places', s->'places', 'trip', t, 'pub', true);
end $$;
revoke all on function public.ns_share_snapshot(text) from public, anon, authenticated;

-- publish (or retitle) a trip; at least three places planned, so the page isn't empty
create or replace function public.ns_publish_trip(book text, trip text, title text) returns text
language plpgsql security definer set search_path = public as $$
declare u uuid := ns_uid(); r text := ns_role(book); c text; t jsonb; nm text := left(btrim(regexp_replace(coalesce(title, ''), '\s+', ' ', 'g')), 80);
begin
  if r is null or r = 'viewer' then raise exception 'forbidden' using errcode = '42501'; end if;
  select data into t from ns_docs where path = 'books/' || book || '/trips/' || trip and not deleted;
  if t is null then raise exception 'not_found' using errcode = 'P0002'; end if;
  if (select count(distinct v->>'placeId') from jsonb_each(coalesce(t->'items', '{}')) e(k, v) where jsonb_typeof(v) = 'object' and coalesce(v->>'placeId', '') <> '') < 3
    then raise exception 'too_small'; end if;
  if length(nm) < 3 then raise exception 'needs_title'; end if;
  select code into c from ns_trip_shares where book_id = book and trip_id = trip and revoked_at is null and pub;
  if c is not null then update ns_trip_shares set pub_title = nm where code = c; return c; end if;
  if (select count(*) from ns_trip_shares where created_by = u and pub and revoked_at is null) >= 25 then raise exception 'too_many'; end if;
  c := ns_new_id() || ns_new_id();
  insert into ns_trip_shares (code, book_id, trip_id, created_by, pub, pub_title) values (c, book, trip, u, true, nm);
  return c;
end $$;

create or replace function public.ns_unpublish_trip(book text, trip text) returns void
language plpgsql security definer set search_path = public as $$
declare r text := ns_role(book);
begin
  perform ns_uid();
  if r is null or r = 'viewer' then raise exception 'forbidden' using errcode = '42501'; end if;
  update ns_trip_shares set revoked_at = now() where book_id = book and trip_id = trip and revoked_at is null and pub;
end $$;

create or replace function public.ns_trip_public_get(book text, trip text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r text := ns_role(book);
begin
  perform ns_uid();
  if r is null then raise exception 'forbidden' using errcode = '42501'; end if;
  return (select jsonb_build_object('code', code, 'title', pub_title, 'hidden', hidden) from ns_trip_shares where book_id = book and trip_id = trip and revoked_at is null and pub);
end $$;

-- the Trip ideas page: every published trip, newest first, with what a card needs
create or replace function public.ns_public_trips(q text default '', lim int default 60) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare sh record; s jsonb; out jsonb := '[]'; w text := lower(btrim(coalesce(q, ''))); cover text; ctry text[]; npl int; n int := 0;
begin
  for sh in select code, created_at from ns_trip_shares where pub and revoked_at is null and not hidden order by created_at desc loop
    exit when n >= least(greatest(coalesce(lim, 60), 1), 120);
    s := ns_share_snapshot(sh.code);
    continue when s is null;
    npl := (select count(distinct v->>'placeId') from jsonb_each(s->'trip'->'items') e(k, v) where coalesce(v->>'placeId', '') <> '');   -- as the page counts: planned stops, not hotels
    continue when npl < 3;
    ctry := array(select distinct v->>'country' from jsonb_each(s->'places') e(k, v) where coalesce(v->>'country', '') <> '');
    continue when w <> '' and position(w in lower(concat_ws(' ', s->'trip'->>'name', s->'trip'->>'destination', array_to_string(ctry, ' '),
      (select string_agg(concat_ws(' ', v->>'city', v->>'area'), ' ') from jsonb_each(s->'places') e(k, v))))) = 0;
    cover := (select v->>'photoId' from jsonb_each(s->'places') e(k, v) where coalesce(v->>'photoId', '') <> '' and coalesce(v->>'kind', '') <> 'Stay' limit 1);
    out := out || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('code', sh.code, 'name', s->'trip'->>'name', 'destination', s->'trip'->>'destination',
      'days', (s->'trip'->>'nDays')::int, 'places', npl, 'countries', to_jsonb(ctry), 'cover', cover, 'at', sh.created_at)));
    n := n + 1;
  end loop;
  return out;
end $$;

grant execute on function public.ns_publish_trip(text, text, text), public.ns_unpublish_trip(text, text), public.ns_trip_public_get(text, text) to authenticated;
revoke execute on function public.ns_publish_trip(text, text, text), public.ns_unpublish_trip(text, text), public.ns_trip_public_get(text, text) from public, anon;
grant execute on function public.ns_public_trips(text, int) to anon, authenticated;
-- ns_shared_trip passes "pub" through, so the public page can refuse a private link
