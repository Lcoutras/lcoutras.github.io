-- Leave-time alerts: a phone notification when it's time to leave for a stop with a set time.
-- The app works out the alerts (it already knows the plan, the travel times and the phone's time zone) and hands them
-- here; the ns-push function sends whichever are due, once a minute, to every phone that person turned alerts on for.
-- The VAPID key pair that signs the notifications is made by ns-push itself and never leaves the database.

create extension if not exists pg_cron;
create extension if not exists pg_net;

create table if not exists public.ns_push_keys (
  id          int primary key default 1 check (id = 1),
  public_key  text not null,
  private_jwk jsonb not null,
  created_at  timestamptz not null default now()
);
create table if not exists public.ns_push_subs (
  endpoint   text primary key,
  user_id    uuid not null,
  p256dh     text not null,
  auth       text not null,
  created_at timestamptz not null default now(),
  last_ok    timestamptz
);
create index if not exists ns_push_subs_user on public.ns_push_subs (user_id);
create table if not exists public.ns_push_alerts (
  id       bigserial primary key,
  user_id  uuid not null,
  book_id  text not null,
  fire_at  timestamptz not null,
  title    text not null,
  body     text not null default '',
  url      text not null default '',
  tag      text not null default '',
  wx       jsonb,          -- a morning brief's weather, looked up again when it's sent: {lat, lng, day, f, text}
  sent_at  timestamptz
);
alter table public.ns_push_alerts add column if not exists wx jsonb;
create index if not exists ns_push_alerts_due on public.ns_push_alerts (fire_at) where sent_at is null;
create index if not exists ns_push_alerts_user on public.ns_push_alerts (user_id, book_id) where sent_at is null;
alter table public.ns_push_keys   enable row level security;
alter table public.ns_push_subs   enable row level security;
alter table public.ns_push_alerts enable row level security;
revoke all on public.ns_push_keys, public.ns_push_subs, public.ns_push_alerts from anon, authenticated;

-- ---------- for the app (signed in) ----------
create or replace function public.ns_push_subscribe(endpoint text, p256dh text, auth text) returns void
language plpgsql security definer set search_path = public as $$
declare u uuid := ns_uid();
begin
  /* the inputs share the column names, so they're spelled out, and the conflict names the key, not the column */
  if ns_push_subscribe.endpoint !~ '^https://' or length(ns_push_subscribe.endpoint) > 1000 or length(ns_push_subscribe.p256dh) > 200 or length(ns_push_subscribe.auth) > 100 then raise exception 'bad_subscription'; end if;
  insert into ns_push_subs as s (endpoint, user_id, p256dh, auth)
    values (ns_push_subscribe.endpoint, u, ns_push_subscribe.p256dh, ns_push_subscribe.auth)
    on conflict on constraint ns_push_subs_pkey do update set user_id = u, p256dh = excluded.p256dh, auth = excluded.auth, created_at = now();
end $$;

create or replace function public.ns_push_unsubscribe(endpoint text) returns void
language plpgsql security definer set search_path = public as $$
declare u uuid := ns_uid();
begin
  delete from ns_push_subs s where s.endpoint = ns_push_unsubscribe.endpoint and s.user_id = u;
  if not exists (select 1 from ns_push_subs where user_id = u) then delete from ns_push_alerts where user_id = u and sent_at is null; end if;
end $$;

-- Replaces this person's waiting alerts for one book with the app's latest list
create or replace function public.ns_push_schedule(book text, alerts jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare u uuid := ns_uid(); n int;
begin
  if ns_role(book) is null then raise exception 'forbidden' using errcode = '42501'; end if;
  if jsonb_typeof(alerts) <> 'array' or jsonb_array_length(alerts) > 150 then raise exception 'bad_alerts'; end if;
  delete from ns_push_alerts where user_id = u and book_id = book and sent_at is null;
  insert into ns_push_alerts (user_id, book_id, fire_at, title, body, url, tag, wx)
    select u, book, (a->>'at')::timestamptz, left(a->>'title', 120), left(coalesce(a->>'body', ''), 400),
      case when a->>'url' ~ '^#/[A-Za-z0-9/_-]*$' then a->>'url' else '' end, left(coalesce(a->>'tag', ''), 80),
      case when jsonb_typeof(a->'wx') = 'object' and jsonb_typeof(a->'wx'->'lat') = 'number' and jsonb_typeof(a->'wx'->'lng') = 'number'
             and coalesce(a->'wx'->>'day', '') ~ '^\d{4}-\d{2}-\d{2}$'
        then case when abs((a->'wx'->>'lat')::numeric) <= 90 and abs((a->'wx'->>'lng')::numeric) <= 180
          then jsonb_build_object('lat', round((a->'wx'->>'lat')::numeric, 2), 'lng', round((a->'wx'->>'lng')::numeric, 2), 'day', a->'wx'->>'day',
                 'f', coalesce(a->'wx'->>'f', '') = 'true', 'text', left(coalesce(a->'wx'->>'text', ''), 120)) end end
    from jsonb_array_elements(alerts) a
    where coalesce(a->>'title', '') <> '' and (a->>'at')::timestamptz between now() - interval '2 minutes' and now() + interval '30 days';
  get diagnostics n = row_count;
  return n;
end $$;

-- ---------- for ns-push (service role only) ----------
create or replace function public.ns_push_key() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('public_key', public_key, 'private_jwk', private_jwk) from ns_push_keys where id = 1 $$;

create or replace function public.ns_push_key_set(pub text, jwk jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  insert into ns_push_keys (id, public_key, private_jwk) values (1, pub, jwk) on conflict (id) do nothing;
  return ns_push_key();
end $$;

-- Takes the due alerts (marking them sent, so each goes once) with the phones to send them to.
-- An alert more than 20 minutes late is dropped: "leave in 15 minutes" is no use an hour later.
create or replace function public.ns_push_due() returns jsonb
language plpgsql security definer set search_path = public as $$
declare out jsonb;
begin
  with due as (
    update ns_push_alerts a set sent_at = now()
    where a.id in (select id from ns_push_alerts where sent_at is null and fire_at <= now() order by fire_at for update skip locked limit 300)
    returning a.id, a.user_id, a.fire_at, a.title, a.body, a.url, a.tag, a.wx)
  select coalesce(jsonb_agg(jsonb_build_object('title', d.title, 'body', d.body, 'url', d.url, 'tag', d.tag, 'wx', d.wx,
      'subs', (select coalesce(jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]') from ns_push_subs s where s.user_id = d.user_id))), '[]')
    into out from due d where d.fire_at > now() - interval '20 minutes';
  delete from ns_push_alerts where sent_at < now() - interval '2 days';
  return out;
end $$;

create or replace function public.ns_push_subs_of(u uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('endpoint', endpoint, 'p256dh', p256dh, 'auth', auth)), '[]') from ns_push_subs where user_id = u $$;

create or replace function public.ns_push_result(endpoint text, ok boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if ok then update ns_push_subs s set last_ok = now() where s.endpoint = ns_push_result.endpoint;
  else delete from ns_push_subs s where s.endpoint = ns_push_result.endpoint; end if;   -- the phone unsubscribed or the browser dropped it
end $$;

do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname in ('ns_push_subscribe', 'ns_push_unsubscribe', 'ns_push_schedule', 'ns_push_key',
             'ns_push_key_set', 'ns_push_due', 'ns_push_subs_of', 'ns_push_result') loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;
grant execute on function public.ns_push_subscribe(text, text, text), public.ns_push_unsubscribe(text), public.ns_push_schedule(text, jsonb) to authenticated;
grant execute on function public.ns_push_key(), public.ns_push_key_set(text, jsonb), public.ns_push_due(), public.ns_push_subs_of(uuid),
  public.ns_push_result(text, boolean) to service_role;

-- Once a minute, if anything is due, ask ns-push to send it
select cron.unschedule('ns-push-tick') where exists (select 1 from cron.job where jobname = 'ns-push-tick');
select cron.schedule('ns-push-tick', '* * * * *', $cron$
  select net.http_post(url := 'https://uneedrxbwlbtcgjoeupn.supabase.co/functions/v1/ns-push', body := '{"op":"tick"}'::jsonb,
    headers := '{"Content-Type":"application/json"}'::jsonb, timeout_milliseconds := 20000)
  where exists (select 1 from public.ns_push_alerts where sent_at is null and fire_at <= now())
$cron$);
