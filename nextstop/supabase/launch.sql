-- Next Stop: launch hardening.

-- 1. The daily Claude allowance only ever goes up, by a small amount. (A negative cost would have reset it.)
create or replace function public.ns_use(cost integer) returns jsonb
language plpgsql security definer set search_path = public as $$
declare u uuid := ns_uid(); lim int; used int; pl text;
begin
  if cost is null or cost < 1 or cost > 10 then raise exception 'bad_cost'; end if;
  insert into ns_profiles (user_id) values (u) on conflict do nothing;
  select daily_units, plan into lim, pl from ns_profiles where user_id = u;
  if pl = 'owner' then return jsonb_build_object('left', 9999, 'limit', 9999); end if;
  insert into ns_usage (user_id, day, units) values (u, current_date, 0) on conflict do nothing;
  select units into used from ns_usage where user_id = u and day = current_date for update;
  if used + cost > lim then raise exception 'daily_limit' using errcode = 'P0001', detail = lim::text; end if;
  update ns_usage set units = units + cost where user_id = u and day = current_date;
  return jsonb_build_object('left', lim - used - cost, 'limit', lim);
end $$;

-- 2. Fixed search paths (Supabase advisor), and an index for invites by book.
alter function public.ns_parent(text) set search_path = public;
alter function public.ns_merge(jsonb, jsonb) set search_path = public;
alter function public.ns_new_id() set search_path = public;
create index if not exists ns_invites_book on public.ns_invites (book_id);

-- 3. A member's entry in the book: removed when they leave. (It checked the profile lookup instead of the
--    membership, so someone removed stayed listed with no role.)
create or replace function public.ns_member_doc(b text, u uuid) returns void
language plpgsql security definer set search_path = public as $$
declare m ns_members; n text;
begin
  select * into m from ns_members where book_id = b and user_id = u;
  if m.user_id is null then
    update ns_docs set deleted = true, data = '{}'::jsonb, updated_at = clock_timestamp() where path = 'books/' || b || '/members/' || u::text;
  else
    select name into n from ns_profiles where user_id = u;
    insert into ns_docs (path, scope, parent, data, updated_at) values ('books/' || b || '/members/' || u::text, 'b:' || b, 'books/' || b || '/members',
      jsonb_build_object('role', m.role, 'name', coalesce(n, ''), 'joinedAt', (extract(epoch from m.joined_at) * 1000)::bigint), clock_timestamp())
    on conflict (path) do update set data = excluded.data, deleted = false, updated_at = clock_timestamp();
  end if;
end $$;
-- tidy entries left behind by that bug
update ns_docs d set deleted = true, data = '{}'::jsonb, updated_at = clock_timestamp()
  where d.path like 'books/%/members/%' and not d.deleted
    and not exists (select 1 from ns_members m where 'books/' || m.book_id || '/members/' || m.user_id::text = d.path);

-- 4. Delete my account. Books only I am in are deleted with everything in them (trips, places, photos,
--    documents, links). In books shared with others I leave; what I added there stays with the book, and if I
--    owned it, the next person in it becomes the owner. Then my profile, alerts, usage and sign-in go.
create or replace function public.ns_delete_me(confirm text) returns void
language plpgsql security definer set search_path = public as $$
declare u uuid := ns_uid(); b record; heir uuid;
begin
  if confirm is distinct from 'delete my account' then raise exception 'confirm'; end if;
  for b in select m.book_id, m.role from ns_members m where m.user_id = u loop
    if exists (select 1 from ns_members o where o.book_id = b.book_id and o.user_id <> u) then
      if b.role = 'owner' then
        select o.user_id into heir from ns_members o where o.book_id = b.book_id and o.user_id <> u
          order by case o.role when 'admin' then 0 when 'viewer' then 2 else 1 end, o.joined_at limit 1;
        update ns_members set role = 'owner' where book_id = b.book_id and user_id = heir;
        update ns_books set owner = heir where id = b.book_id;
        perform ns_member_doc(b.book_id, heir);
      end if;
      delete from ns_members where book_id = b.book_id and user_id = u;
      perform ns_member_doc(b.book_id, u);
    else
      delete from ns_docs where scope = 'b:' || b.book_id;
      delete from ns_photos where book_id = b.book_id;
      delete from ns_files where book_id = b.book_id;
      delete from ns_push_alerts where book_id = b.book_id;
      delete from ns_books where id = b.book_id;   -- members, invites and trip links go with it
    end if;
  end loop;
  delete from ns_docs where scope = 'u:' || u::text;
  delete from ns_push_alerts where user_id = u;
  delete from ns_push_subs where user_id = u;
  delete from ns_usage where user_id = u;
  delete from ns_imports where user_id = u;
  delete from ns_profiles where user_id = u;
  delete from auth.users where id = u;
end $$;
revoke execute on function public.ns_delete_me(text) from public, anon;
grant execute on function public.ns_delete_me(text) to authenticated;
