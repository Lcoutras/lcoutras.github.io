-- Next Stop: the travel sibling of Savor, in the same Supabase project (same sign-ins, separate data).
-- Every person signs in with their own account (Supabase Auth), and every trip book belongs to the
-- people in it. Nothing is readable directly: the website only calls the ns_* functions below,
-- and each one checks who is asking.
-- Run this once in the Supabase SQL editor (it is safe to run again).

create table if not exists public.ns_profiles (
  user_id     uuid primary key,
  name        text not null default '',
  daily_units int  not null default 60,           -- small Claude extras per day
  plan        text not null default 'free',         -- 'owner' = no limits
  weekly_imports int not null default 10,           -- places added with Claude per week
  created_at  timestamptz not null default now()
);
create table if not exists public.ns_books (
  id         text primary key,
  name       text not null,
  owner      uuid not null,
  created_at timestamptz not null default now()
);
create table if not exists public.ns_members (
  book_id   text not null references public.ns_books(id) on delete cascade,
  user_id   uuid not null,
  role      text not null check (role in ('owner','admin','contributor','viewer')),
  joined_at timestamptz not null default now(),
  primary key (book_id, user_id)
);
create index if not exists ns_members_user_idx on public.ns_members (user_id);
create table if not exists public.ns_invites (
  code       text primary key,
  book_id    text not null references public.ns_books(id) on delete cascade,
  role       text not null check (role in ('admin','contributor','viewer')),
  created_by uuid not null,
  expires_at timestamptz not null,
  max_uses   int  not null default 25,
  uses       int  not null default 0,
  created_at timestamptz not null default now()
);
create table if not exists public.ns_docs (
  path       text primary key,
  scope      text not null,                       -- 'b:<book id>' or 'u:<user id>'
  parent     text not null,
  data       jsonb not null default '{}'::jsonb,
  deleted    boolean not null default false,
  updated_at timestamptz not null default clock_timestamp()
);
create index if not exists ns_docs_parent_idx on public.ns_docs (parent) where not deleted;
create index if not exists ns_docs_scope_idx  on public.ns_docs (scope, updated_at);
create table if not exists public.ns_photos (
  id         text primary key,
  book_id    text not null,
  data       text not null,
  created_at timestamptz not null default now()
);
create table if not exists public.ns_usage (
  user_id uuid not null,
  day     date not null,
  units   int  not null default 0,
  primary key (user_id, day)
);

alter table public.ns_profiles enable row level security;
alter table public.ns_books    enable row level security;
alter table public.ns_members  enable row level security;
alter table public.ns_invites  enable row level security;
alter table public.ns_docs     enable row level security;
alter table public.ns_photos   enable row level security;
alter table public.ns_usage    enable row level security;
revoke all on public.ns_profiles, public.ns_books, public.ns_members, public.ns_invites,
              public.ns_docs, public.ns_photos, public.ns_usage from anon, authenticated;

-- ---------- who is asking ----------
create or replace function public.ns_uid() returns uuid
language plpgsql stable security definer set search_path = public as $$
declare u uuid := auth.uid();
begin if u is null then raise exception 'not_signed_in' using errcode = '28000'; end if; return u; end $$;

create or replace function public.ns_role(b text) returns text
language sql stable security definer set search_path = public as $$
  select role from ns_members where book_id = b and user_id = auth.uid() $$;

create or replace function public.ns_parent(p text) returns text
language sql immutable as $$ select regexp_replace(p, '/[^/]+$', '') $$;

-- Which space does this path live in, and may the caller read (w=false) or write (w=true) it?
create or replace function public.ns_scope(p text, w boolean) returns text
language plpgsql stable security definer set search_path = public as $$
declare u uuid := ns_uid(); m text[]; r text;
begin
  m := regexp_match(p, '^books/([a-z0-9]+)/(.*)$');
  if m is not null then
    r := ns_role(m[1]);
    if r is null then raise exception 'forbidden' using errcode = '42501'; end if;
    if w then
      if r = 'viewer' then raise exception 'read_only' using errcode = '42501'; end if;
      -- who is in a book is managed by the server only, never written by the page
      if m[2] ~ '^(members|invites)(/|$)' then raise exception 'forbidden' using errcode = '42501'; end if;
    end if;
    return 'b:' || m[1];
  end if;
  m := regexp_match(p, '^users/([0-9a-f-]{36})/(.+)$');
  if m is not null and m[1] = u::text then return 'u:' || u::text; end if;
  raise exception 'forbidden' using errcode = '42501';
end $$;

create or replace function public.ns_merge(a jsonb, b jsonb) returns jsonb
language plpgsql immutable as $$
declare k text; v jsonb; out jsonb := coalesce(a, '{}'::jsonb);
begin
  for k, v in select * from jsonb_each(coalesce(b, '{}'::jsonb)) loop
    if jsonb_typeof(v) = 'object' and v ? '__delete__' and v->>'__delete__' = 'true' then out := out - k;
    elsif jsonb_typeof(v) = 'object' and jsonb_typeof(out->k) = 'object' then out := jsonb_set(out, array[k], ns_merge(out->k, v));
    else out := jsonb_set(out, array[k], v, true);
    end if;
  end loop;
  return out;
end $$;

-- ---------- reading and writing documents ----------
create or replace function public.ns_now() returns timestamptz
language plpgsql security definer set search_path = public as $$
begin perform ns_uid(); return clock_timestamp(); end $$;

create or replace function public.ns_get(p text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s text := ns_scope(p, false);
begin return (select data from ns_docs where path = p and scope = s and not deleted); end $$;

create or replace function public.ns_list(par text)
returns table (path text, data jsonb, updated_at timestamptz)
language plpgsql security definer set search_path = public as $$
declare s text := ns_scope(par || '/_', false);
begin
  return query select d.path, d.data, d.updated_at from ns_docs d where d.parent = par and d.scope = s and not d.deleted limit 5000;
end $$;

create or replace function public.ns_set(p text, d jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare s text := ns_scope(p, true);
begin
  if length(d::text) > 262144 then raise exception 'too_big'; end if;
  insert into ns_docs (path, scope, parent, data, deleted, updated_at) values (p, s, ns_parent(p), d, false, clock_timestamp())
  on conflict (path) do update set data = excluded.data, deleted = false, updated_at = clock_timestamp() where ns_docs.scope = s;
end $$;

create or replace function public.ns_update(p text, d jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare s text := ns_scope(p, true);
begin
  update ns_docs set data = ns_merge(data, d), updated_at = clock_timestamp() where path = p and scope = s and not deleted;
  if not found then raise exception 'not_found'; end if;
end $$;

create or replace function public.ns_delete(p text) returns void
language plpgsql security definer set search_path = public as $$
declare s text := ns_scope(p, true);
begin update ns_docs set deleted = true, data = '{}'::jsonb, updated_at = clock_timestamp() where path = p and scope = s; end $$;

-- Everything that changed since a moment, in the caller's books and in their own space
create or replace function public.ns_changes(since timestamptz)
returns table (path text, parent text, data jsonb, deleted boolean, updated_at timestamptz)
language plpgsql security definer set search_path = public as $$
declare u uuid := ns_uid();
begin
  return query select d.path, d.parent, d.data, d.deleted, d.updated_at from ns_docs d
    where d.updated_at > since
      and (d.scope = 'u:' || u::text or d.scope in (select 'b:' || m.book_id from ns_members m where m.user_id = u))
    order by d.updated_at limit 2000;
end $$;

-- ---------- photos ----------
create or replace function public.ns_photo_put(book text, pid text, pdata text) returns void
language plpgsql security definer set search_path = public as $$
declare r text := ns_role(book);
begin
  if r is null or r = 'viewer' then raise exception 'forbidden' using errcode = '42501'; end if;
  if length(pdata) > 3000000 then raise exception 'too_big'; end if;
  insert into ns_photos (id, book_id, data) values (pid, book, pdata) on conflict (id) do nothing;
end $$;

create or replace function public.ns_photo_get(pid text) returns text
language plpgsql security definer set search_path = public as $$
begin
  perform ns_uid();
  return (select ph.data from ns_photos ph where ph.id = pid and exists (select 1 from ns_members m where m.book_id = ph.book_id and m.user_id = auth.uid()));
end $$;

-- ---------- people and books ----------
create or replace function public.ns_member_doc(b text, u uuid) returns void
language plpgsql security definer set search_path = public as $$
declare m ns_members; n text;
begin
  select * into m from ns_members where book_id = b and user_id = u; select name into n from ns_profiles where user_id = u;
  if not found then
    update ns_docs set deleted = true, data = '{}'::jsonb, updated_at = clock_timestamp() where path = 'books/' || b || '/members/' || u::text;
  else
    insert into ns_docs (path, scope, parent, data, updated_at) values ('books/' || b || '/members/' || u::text, 'b:' || b, 'books/' || b || '/members',
      jsonb_build_object('role', m.role, 'name', coalesce(n, ''), 'joinedAt', (extract(epoch from m.joined_at) * 1000)::bigint), clock_timestamp())
    on conflict (path) do update set data = excluded.data, deleted = false, updated_at = clock_timestamp();
  end if;
end $$;

create or replace function public.ns_new_id() returns text
language sql volatile as $$
  select string_agg(substr('abcdefghjkmnpqrstuvwxyz23456789', 1 + floor(random() * 31)::int, 1), '') from generate_series(1, 12) $$;

-- Called right after signing in: makes sure there is a profile, at least one book and a "home" book
create or replace function public.ns_bootstrap(display_name text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare u uuid := ns_uid(); nm text := left(trim(coalesce(display_name, '')), 40); bid text; home jsonb;
begin
  insert into ns_profiles (user_id, name) values (u, nm) on conflict (user_id) do update set name = case when ns_profiles.name = '' then excluded.name else ns_profiles.name end;
  select name into nm from ns_profiles where user_id = u;
  if not exists (select 1 from ns_members where user_id = u) then
    bid := ns_new_id();
    insert into ns_books (id, name, owner) values (bid, case when nm = '' then 'My trips' else nm || '’s trips' end, u);
    insert into ns_members (book_id, user_id, role) values (bid, u, 'owner');
    insert into ns_docs (path, scope, parent, data) values ('books/' || bid || '/meta/info', 'b:' || bid, 'books/' || bid || '/meta',
      jsonb_build_object('name', case when nm = '' then 'My trips' else nm || '’s trips' end, 'createdBy', u::text, 'createdAt', (extract(epoch from now()) * 1000)::bigint));
    perform ns_member_doc(bid, u);
  end if;
  select data into home from ns_docs where path = 'users/' || u::text || '/home' and not deleted;
  if home is null or not exists (select 1 from ns_members where user_id = u and book_id = home->>'bookId') then
    select book_id into bid from ns_members where user_id = u order by (role = 'owner') desc, joined_at limit 1;
    insert into ns_docs (path, scope, parent, data) values ('users/' || u::text || '/home', 'u:' || u::text, 'users/' || u::text, jsonb_build_object('bookId', bid))
    on conflict (path) do update set data = excluded.data, deleted = false, updated_at = clock_timestamp();
  end if;
  return ns_me();
end $$;

create or replace function public.ns_set_name(display_name text) returns void
language plpgsql security definer set search_path = public as $$
declare u uuid := ns_uid(); nm text := left(trim(coalesce(display_name, '')), 40); b text;
begin
  insert into ns_profiles (user_id, name) values (u, nm) on conflict (user_id) do update set name = excluded.name;
  for b in select book_id from ns_members where user_id = u loop perform ns_member_doc(b, u); end loop;
end $$;

create or replace function public.ns_set_home(book text) returns void
language plpgsql security definer set search_path = public as $$
declare u uuid := ns_uid();
begin
  if ns_role(book) is null then raise exception 'forbidden' using errcode = '42501'; end if;
  insert into ns_docs (path, scope, parent, data) values ('users/' || u::text || '/home', 'u:' || u::text, 'users/' || u::text, jsonb_build_object('bookId', book))
  on conflict (path) do update set data = excluded.data, deleted = false, updated_at = clock_timestamp();
end $$;

create or replace function public.ns_new_book(book_name text) returns text
language plpgsql security definer set search_path = public as $$
declare u uuid := ns_uid(); bid text := ns_new_id(); nm text := left(trim(coalesce(book_name, '')), 60);
begin
  if nm = '' then nm = 'New trip book'; end if;
  if (select count(*) from ns_books where owner = u) >= 10 then raise exception 'too_many_books'; end if;
  insert into ns_books (id, name, owner) values (bid, nm, u);
  insert into ns_members (book_id, user_id, role) values (bid, u, 'owner');
  insert into ns_docs (path, scope, parent, data) values ('books/' || bid || '/meta/info', 'b:' || bid, 'books/' || bid || '/meta',
    jsonb_build_object('name', nm, 'createdBy', u::text, 'createdAt', (extract(epoch from now()) * 1000)::bigint));
  perform ns_member_doc(bid, u); perform ns_set_home(bid);
  return bid;
end $$;

create or replace function public.ns_rename_book(book text, new_name text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(ns_role(book), '') not in ('owner', 'admin') then raise exception 'forbidden' using errcode = '42501'; end if;
  update ns_books set name = left(trim(new_name), 60) where id = book;
  update ns_docs set data = jsonb_set(data, '{name}', to_jsonb(left(trim(new_name), 60))), updated_at = clock_timestamp() where path = 'books/' || book || '/meta/info';
end $$;

-- names for the "added by" labels (members' profile names; anything else falls back to the book's saved names)
create or replace function public.ns_names(book text, ids text[]) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare out jsonb := '{}'::jsonb; i text; n text;
begin
  if ns_role(book) is null then raise exception 'forbidden' using errcode = '42501'; end if;
  foreach i in array ids loop
    n := null;
    if i ~ '^[0-9a-f-]{36}$' then select p.name into n from ns_profiles p where p.user_id = i::uuid; end if;
    if n is null then select d.data->>'name' into n from ns_docs d where d.path = 'books/' || book || '/people/' || i and not d.deleted; end if;
    out := out || jsonb_build_object(i, coalesce(n, ''));
  end loop;
  return out;
end $$;

-- ---------- sharing a book ----------
create or replace function public.ns_create_invite(book text, as_role text, days int default 14, uses int default 25) returns text
language plpgsql security definer set search_path = public as $$
declare u uuid := ns_uid(); c text := ns_new_id() || ns_new_id();
begin
  if coalesce(ns_role(book), '') not in ('owner', 'admin') then raise exception 'forbidden' using errcode = '42501'; end if;
  if as_role not in ('admin', 'contributor', 'viewer') then raise exception 'bad_role'; end if;
  insert into ns_invites (code, book_id, role, created_by, expires_at, max_uses)
    values (c, book, as_role, u, now() + make_interval(days => greatest(1, least(days, 90))), greatest(1, least(uses, 200)));
  return c;
end $$;

create or replace function public.ns_list_invites(book text)
returns table (code text, role text, expires_at timestamptz, uses int, max_uses int)
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(ns_role(book), '') not in ('owner', 'admin') then raise exception 'forbidden' using errcode = '42501'; end if;
  return query select i.code, i.role, i.expires_at, i.uses, i.max_uses from ns_invites i where i.book_id = book and i.expires_at > now() and i.uses < i.max_uses order by i.created_at desc;
end $$;

create or replace function public.ns_revoke_invite(c text) returns void
language plpgsql security definer set search_path = public as $$
begin delete from ns_invites i where i.code = c and ns_role(i.book_id) in ('owner', 'admin'); end $$;

-- What is this invite for? (shown before the person agrees to join)
create or replace function public.ns_invite_info(c text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare i ns_invites; b ns_books; o text;
begin
  perform ns_uid();
  select * into i from ns_invites where code = c and expires_at > now() and uses < max_uses;
  if not found then return null; end if;
  select * into b from ns_books where id = i.book_id; select name into o from ns_profiles where user_id = b.owner;
  return jsonb_build_object('book', b.name, 'role', i.role, 'owner', coalesce(o, ''), 'already', ns_role(i.book_id) is not null);
end $$;

create or replace function public.ns_join(c text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare u uuid := ns_uid(); i ns_invites; b ns_books;
begin
  select * into i from ns_invites where code = c and expires_at > now() and uses < max_uses for update;
  if not found then raise exception 'invite_invalid'; end if;
  select * into b from ns_books where id = i.book_id;
  if ns_role(i.book_id) is null then
    insert into ns_members (book_id, user_id, role) values (i.book_id, u, i.role);
    update ns_invites set uses = uses + 1 where code = c;
    perform ns_member_doc(i.book_id, u);
  end if;
  perform ns_set_home(i.book_id);
  return jsonb_build_object('id', b.id, 'name', b.name);
end $$;

create or replace function public.ns_set_role(book text, member uuid, new_role text) returns void
language plpgsql security definer set search_path = public as $$
declare mine text := coalesce(ns_role(book), ''); cur text;
begin
  if mine not in ('owner', 'admin') then raise exception 'forbidden' using errcode = '42501'; end if;
  select role into cur from ns_members where book_id = book and user_id = member;
  if cur is null or cur = 'owner' or new_role not in ('admin', 'contributor', 'viewer') then raise exception 'bad_role'; end if;
  if mine = 'admin' and (cur = 'admin' or new_role = 'admin') then raise exception 'forbidden' using errcode = '42501'; end if;
  update ns_members set role = new_role where book_id = book and user_id = member;
  perform ns_member_doc(book, member);
end $$;

-- Remove someone (owner/admin) or leave a book yourself. The owner cannot be removed.
create or replace function public.ns_remove_member(book text, member uuid) returns void
language plpgsql security definer set search_path = public as $$
declare mine text := coalesce(ns_role(book), ''); cur text; u uuid := ns_uid();
begin
  select role into cur from ns_members where book_id = book and user_id = member;
  if cur is null then return; end if;
  if cur = 'owner' then raise exception 'owner_stays'; end if;
  if member <> u and (mine not in ('owner', 'admin') or (mine = 'admin' and cur = 'admin')) then raise exception 'forbidden' using errcode = '42501'; end if;
  delete from ns_members where book_id = book and user_id = member;
  perform ns_member_doc(book, member);
  delete from ns_docs where path = 'users/' || member::text || '/home' and data->>'bookId' = book;
end $$;

-- ================= Weekly import limit (free accounts: 10 place imports a week) =================
-- One "import" = one place or adventure added with Claude, however many drafts, photo searches and retries it takes.
-- The owner plan has no limit. The count is kept here on the server, so the page cannot change it.
create table if not exists public.ns_imports (
  user_id    uuid not null,
  import_key text not null,
  week       date not null,
  calls      int  not null default 1,
  created_at timestamptz not null default now(),
  primary key (user_id, import_key)
);
create index if not exists ns_imports_week_idx on public.ns_imports (user_id, week);
alter table public.ns_imports enable row level security;
revoke all on public.ns_imports from anon, authenticated;

create or replace function public.ns_import_use(import_id text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare u uuid := ns_uid(); pl text; lim int; used int; r ns_imports;
        wk date := (date_trunc('week', now() at time zone 'utc'))::date;
begin
  if import_id is null or length(import_id) < 6 or length(import_id) > 40 then raise exception 'bad_import'; end if;
  insert into ns_profiles (user_id) values (u) on conflict do nothing;
  select plan, weekly_imports into pl, lim from ns_profiles where user_id = u;
  if pl = 'owner' then return jsonb_build_object('unlimited', true, 'left', null, 'limit', null); end if;
  perform pg_advisory_xact_lock(hashtext('imp:' || u::text));
  select * into r from ns_imports where user_id = u and import_key = import_id;
  select count(*) into used from ns_imports where user_id = u and week = wk;
  if r.import_key is not null then   -- this import already started: more steps of the same place
    if r.calls >= 40 then raise exception 'import_calls'; end if;
    update ns_imports set calls = calls + 1 where user_id = u and import_key = import_id;
    return jsonb_build_object('left', greatest(0, lim - used), 'limit', lim);
  end if;
  if used >= lim then raise exception 'weekly_limit' using detail = lim::text; end if;
  insert into ns_imports (user_id, import_key, week) values (u, import_id, wk);
  return jsonb_build_object('left', lim - used - 1, 'limit', lim);
end $$;

-- Small extra calls (sorting a trip into days, a packing list, a photo search on an existing place) use a generous daily guard, not an import.
create or replace function public.ns_use(cost int) returns jsonb
language plpgsql security definer set search_path = public as $$
declare u uuid := ns_uid(); lim int; used int; pl text;
begin
  insert into ns_profiles (user_id) values (u) on conflict do nothing;
  select daily_units, plan into lim, pl from ns_profiles where user_id = u;
  if pl = 'owner' then return jsonb_build_object('left', 9999, 'limit', 9999); end if;
  insert into ns_usage (user_id, day, units) values (u, current_date, 0) on conflict do nothing;
  select units into used from ns_usage where user_id = u and day = current_date for update;
  if used + cost > lim then raise exception 'daily_limit' using errcode = 'P0001', detail = lim::text; end if;
  update ns_usage set units = units + cost where user_id = u and day = current_date;
  return jsonb_build_object('left', lim - used - cost, 'limit', lim);
end $$;

create or replace function public.ns_me() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare u uuid := ns_uid(); wk date := (date_trunc('week', now() at time zone 'utc'))::date;
        pl text; lim int; used int;
begin
  select plan, weekly_imports into pl, lim from ns_profiles where user_id = u;
  select count(*) into used from ns_imports where user_id = u and week = wk;
  return jsonb_build_object('id', u::text,
    'name', coalesce((select name from ns_profiles where user_id = u), ''),
    'home', (select data->>'bookId' from ns_docs where path = 'users/' || u::text || '/home' and not deleted),
    'books', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'role', m.role) order by m.joined_at)
                       from ns_members m join ns_books b on b.id = m.book_id where m.user_id = u), '[]'::jsonb),
    'plan', coalesce(pl, 'free'),
    'unlimited', coalesce(pl, 'free') = 'owner',
    'weekly_limit', coalesce(lim, 10),
    'imports_left', case when coalesce(pl, 'free') = 'owner' then null else greatest(0, coalesce(lim, 10) - used) end);
end $$;

-- Lock every ns_ function first (helpers stay private), then open only the ones the website calls, to signed-in people.
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname like 'ns\_%' loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;
grant execute on function
  public.ns_now(), public.ns_get(text), public.ns_list(text), public.ns_set(text, jsonb), public.ns_update(text, jsonb),
  public.ns_delete(text), public.ns_changes(timestamptz), public.ns_photo_put(text, text, text), public.ns_photo_get(text),
  public.ns_bootstrap(text), public.ns_me(), public.ns_set_name(text), public.ns_set_home(text), public.ns_new_book(text),
  public.ns_rename_book(text, text), public.ns_names(text, text[]), public.ns_create_invite(text, text, int, int),
  public.ns_list_invites(text), public.ns_revoke_invite(text), public.ns_invite_info(text), public.ns_join(text),
  public.ns_set_role(text, uuid, text), public.ns_remove_member(text, uuid), public.ns_use(int), public.ns_import_use(text)
  to authenticated;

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

-- ns_role() is null for someone outside the book, and "null not in (...)" is null, not true,
-- so every owner/admin check above wraps it in coalesce. Backups made while fixing data stay private.
do $$ begin
  if to_regclass('public.ns_dedupe_backup') is not null then revoke all on public.ns_dedupe_backup from anon, authenticated; end if;
  if to_regclass('public.ns_places_area_backup') is not null then revoke all on public.ns_places_area_backup from anon, authenticated; end if;
end $$;
