-- Next Stop: travel documents (passport, insurance, tickets) kept with a trip.
-- The file itself lives here; the trip doc only lists it (name, kind, size, day), so the list syncs and works
-- offline like the rest of the trip. Only people in the book can read a file, contributors and up can add or
-- delete one, and nothing here is reachable from a shared trip link or copied with a trip.

create table if not exists public.ns_files (
  id text primary key check (id ~ '^f[a-z0-9]{6,40}$'),
  book_id text not null,
  trip_id text not null,
  data text not null,
  created_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists ns_files_trip on public.ns_files (book_id, trip_id);
alter table public.ns_files enable row level security;   -- no policies: only the functions below touch it
revoke all on public.ns_files from public, anon, authenticated;

-- a data URL (a PDF, or a photo of a document), up to about 5 MB as a file
create or replace function public.ns_file_put(book text, trip text, fid text, fdata text) returns void
language plpgsql security definer set search_path = public as $$
declare r text := ns_role(ns_file_put.book);
begin
  if r is null or r = 'viewer' then raise exception 'forbidden' using errcode = '42501'; end if;
  if ns_file_put.fid !~ '^f[a-z0-9]{6,40}$' or ns_file_put.trip !~ '^[A-Za-z0-9_-]{1,60}$' then raise exception 'bad_id'; end if;
  if ns_file_put.fdata !~ '^data:(application/pdf|image/(jpeg|png|webp|heic|heif|gif));base64,' then raise exception 'bad_type'; end if;
  if length(ns_file_put.fdata) > 7200000 then raise exception 'too_big'; end if;
  if (select count(*) from ns_files f where f.book_id = ns_file_put.book and f.trip_id = ns_file_put.trip) >= 40 then raise exception 'too_many'; end if;
  insert into ns_files as f (id, book_id, trip_id, data, created_by)
    values (ns_file_put.fid, ns_file_put.book, ns_file_put.trip, ns_file_put.fdata, ns_uid())
    on conflict on constraint ns_files_pkey do nothing;
end $$;

create or replace function public.ns_file_get(fid text) returns text
language plpgsql security definer set search_path = public as $$
begin
  perform ns_uid();
  return (select f.data from ns_files f where f.id = ns_file_get.fid
    and exists (select 1 from ns_members m where m.book_id = f.book_id and m.user_id = auth.uid()));
end $$;

create or replace function public.ns_file_delete(fid text) returns void
language plpgsql security definer set search_path = public as $$
declare b text;
begin
  select f.book_id into b from ns_files f where f.id = ns_file_delete.fid;
  if b is null then return; end if;
  if coalesce(ns_role(b), 'viewer') = 'viewer' then raise exception 'forbidden' using errcode = '42501'; end if;
  delete from ns_files f where f.id = ns_file_delete.fid;
end $$;

-- when a trip is deleted: every file that was kept with it
create or replace function public.ns_file_delete_trip(book text, trip text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(ns_role(ns_file_delete_trip.book), 'viewer') = 'viewer' then raise exception 'forbidden' using errcode = '42501'; end if;
  delete from ns_files f where f.book_id = ns_file_delete_trip.book and f.trip_id = ns_file_delete_trip.trip;
end $$;

revoke execute on function public.ns_file_put(text, text, text, text) from public, anon;
revoke execute on function public.ns_file_get(text) from public, anon;
revoke execute on function public.ns_file_delete(text) from public, anon;
revoke execute on function public.ns_file_delete_trip(text, text) from public, anon;
grant execute on function public.ns_file_put(text, text, text, text) to authenticated;
grant execute on function public.ns_file_get(text) to authenticated;
grant execute on function public.ns_file_delete(text) to authenticated;
grant execute on function public.ns_file_delete_trip(text, text) to authenticated;
