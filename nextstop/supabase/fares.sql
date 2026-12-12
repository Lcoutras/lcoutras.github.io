-- Flight price alerts. A person watches the round-trip price for one trip (its dates, or a month), from their city.
-- Once a day ns-fares looks each watch up again (Travelpayouts) and, when the price has dropped by at least 5% below the
-- lowest price they've been told about, queues a phone alert through ns_push_alerts (sent by ns-push within a minute).
-- One watch per person per trip; it ends by itself once the trip's departure has passed.

create table if not exists public.ns_fare_watch (
  user_id     uuid not null,
  book_id     text not null references public.ns_books(id) on delete cascade,
  trip_id     text not null,
  o           text not null check (o ~ '^[A-Z]{3}$'),
  d           text not null check (d ~ '^[A-Z]{3}$'),
  o_name      text not null default '',
  d_name      text not null default '',
  depart      date,                       -- with ret: exact dates
  ret         date,
  month       text check (month is null or month ~ '^\d{4}-\d{2}$'),   -- or: the cheapest in a month
  nights      int not null default 7 check (nights between 1 and 30),
  cur         text not null default 'USD' check (cur ~ '^[A-Z]{3}$'),
  first_price numeric,                    -- when they started watching
  low_price   numeric,                    -- the lowest price they've been told about
  last_price  numeric,
  last_url    text,
  last_checked timestamptz,
  created_at  timestamptz not null default now(),
  primary key (user_id, book_id, trip_id),
  check ((depart is not null and ret is not null and month is null) or (depart is null and ret is null and month is not null))
);
alter table public.ns_fare_watch enable row level security;   -- no policies: reached only through the functions below
revoke all on public.ns_fare_watch from anon, authenticated;

-- start (or change) watching; price is what the person sees now
create or replace function public.ns_fare_watch_set(book text, trip text, w jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare u uuid := ns_uid(); p numeric := nullif(w->>'price', '')::numeric; n int;
begin
  if ns_role(book) is null then raise exception 'forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from ns_docs where path = 'books/' || book || '/trips/' || trip and not deleted) then raise exception 'not_found' using errcode = 'P0002'; end if;
  select count(*) into n from ns_fare_watch where user_id = u;
  if n >= 20 and not exists (select 1 from ns_fare_watch where user_id = u and book_id = book and trip_id = trip) then raise exception 'too_many'; end if;
  insert into ns_fare_watch as f (user_id, book_id, trip_id, o, d, o_name, d_name, depart, ret, month, nights, cur, first_price, low_price, last_price, last_url, last_checked)
  values (u, book, trip, upper(w->>'o'), upper(w->>'d'), left(coalesce(w->>'o_name', ''), 60), left(coalesce(w->>'d_name', ''), 60),
    nullif(w->>'depart', '')::date, nullif(w->>'ret', '')::date, nullif(w->>'month', ''), greatest(1, least(30, coalesce((w->>'nights')::int, 7))),
    upper(coalesce(nullif(w->>'cur', ''), 'USD')), p, p, p, case when w->>'url' ~ '^https://www\.aviasales\.com/' then left(w->>'url', 500) end, case when p is not null then now() end)
  on conflict (user_id, book_id, trip_id) do update set o = excluded.o, d = excluded.d, o_name = excluded.o_name, d_name = excluded.d_name,
    depart = excluded.depart, ret = excluded.ret, month = excluded.month, nights = excluded.nights, cur = excluded.cur,
    first_price = excluded.first_price, low_price = excluded.low_price, last_price = excluded.last_price, last_url = excluded.last_url, last_checked = excluded.last_checked, created_at = now();
  return ns_fare_watch_get(book, trip);
end $$;

create or replace function public.ns_fare_watch_get(book text, trip text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare u uuid := ns_uid();
begin
  if ns_role(book) is null then raise exception 'forbidden' using errcode = '42501'; end if;
  return (select jsonb_strip_nulls(jsonb_build_object('o', o, 'd', d, 'o_name', o_name, 'd_name', d_name, 'depart', depart, 'ret', ret, 'month', month, 'nights', nights,
      'cur', cur, 'first', first_price, 'low', low_price, 'last', last_price, 'url', last_url, 'checked', last_checked, 'since', created_at))
    from ns_fare_watch where user_id = u and book_id = book and trip_id = trip);
end $$;

create or replace function public.ns_fare_watch_off(book text, trip text) returns void
language plpgsql security definer set search_path = public as $$
begin delete from ns_fare_watch where user_id = ns_uid() and book_id = book and trip_id = trip; end $$;

-- for ns-fares (service role only): watches not looked at for 20 hours, claimed so two runs don't both take them;
-- watches whose trip is gone, or whose departure has passed, end here
create or replace function public.ns_fare_due(lim int default 40) returns jsonb
language plpgsql security definer set search_path = public as $$
declare out jsonb;
begin
  delete from ns_fare_watch f where (f.depart is not null and f.depart < current_date) or (f.month is not null and f.month < to_char(current_date, 'YYYY-MM'))
    or not exists (select 1 from ns_docs x where x.path = 'books/' || f.book_id || '/trips/' || f.trip_id and not x.deleted)
    or not exists (select 1 from ns_members m where m.book_id = f.book_id and m.user_id = f.user_id);
  with c as (select user_id, book_id, trip_id from ns_fare_watch where last_checked is null or last_checked < now() - interval '20 hours'
             order by last_checked nulls first limit least(greatest(coalesce(lim, 40), 1), 200) for update skip locked),
       u as (update ns_fare_watch f set last_checked = now() from c where f.user_id = c.user_id and f.book_id = c.book_id and f.trip_id = c.trip_id
             returning f.user_id, f.book_id, f.trip_id, f.o, f.d, f.depart, f.ret, f.month, f.nights, f.cur)
  select coalesce(jsonb_agg(to_jsonb(u)), '[]') into out from u;
  return out;
end $$;

-- for ns-fares: today's price; a drop of 5% or more below the lowest price they've heard about queues a phone alert
create or replace function public.ns_fare_result(u uuid, book text, trip text, price numeric, url text) returns boolean
language plpgsql security definer set search_path = public as $$
declare f ns_fare_watch; tname text; drop_ boolean;
begin
  select * into f from ns_fare_watch where user_id = u and book_id = book and trip_id = trip;
  if not found or price is null or price <= 0 then return false; end if;
  drop_ := f.low_price is not null and price <= f.low_price * 0.95;
  update ns_fare_watch set last_price = price, last_url = case when url ~ '^https://www\.aviasales\.com/' then left(url, 500) else last_url end,
    first_price = coalesce(first_price, price), low_price = case when low_price is null or drop_ then price else low_price end
  where user_id = u and book_id = book and trip_id = trip;
  if drop_ then
    select data->>'name' into tname from ns_docs where path = 'books/' || book || '/trips/' || trip;
    insert into ns_push_alerts (user_id, book_id, fire_at, title, body, url, tag)
    values (u, book, now(), left('✈️ Flights to ' || coalesce(nullif(f.d_name, ''), f.d) || ' dropped to ' || f.cur || ' ' || round(price)::text, 120),
      left('Round trip from ' || coalesce(nullif(f.o_name, ''), f.o) || case when f.depart is not null then ' for your dates' else ' in ' || to_char(to_date(f.month || '-01', 'YYYY-MM-DD'), 'FMMonth') end
        || ', down from ' || round(f.low_price)::text || '. Prices change fast. (' || coalesce(tname, 'your trip') || ')', 400),
      '#/t/' || trip || '/costs', 'fare:' || trip);
  end if;
  return drop_;
end $$;

grant execute on function public.ns_fare_watch_set(text, text, jsonb), public.ns_fare_watch_get(text, text), public.ns_fare_watch_off(text, text) to authenticated;
revoke execute on function public.ns_fare_watch_set(text, text, jsonb), public.ns_fare_watch_get(text, text), public.ns_fare_watch_off(text, text) from public, anon;
revoke execute on function public.ns_fare_due(int), public.ns_fare_result(uuid, text, text, numeric, text) from public, anon, authenticated;

-- once a day, at a quiet time: ns-fares checks the watches that are due (40 at a time, until none are left or a minute is nearly up)
select cron.schedule('ns-fares-daily', '23 13 * * *', $$
  select net.http_post(url := 'https://uneedrxbwlbtcgjoeupn.supabase.co/functions/v1/ns-fares', body := '{"op":"tick"}'::jsonb,
    headers := '{"Content-Type":"application/json"}'::jsonb, timeout_milliseconds := 60000)
  where exists (select 1 from public.ns_fare_watch)
$$);
