-- Next Stop: small copies of photos for cards and lists.
-- Photos are stored once at up to 1280 px (ns_photos.data). Cards show them at about 280 px wide, so each one also
-- gets a thumbnail of about 640 px (ns_photos.thumb), made on the device. New photos get theirs when they're saved;
-- older photos get theirs the next time someone who can edit the book opens Next Stop (ns_photo_nothumb lists them).
-- The place page and the photo viewer still show the full photo. Run after schema.sql.

alter table public.ns_photos add column if not exists thumb text;

-- the thumbnail, or null when it hasn't been made yet (the app then shows the full photo)
create or replace function public.ns_photo_thumb(pid text) returns text
language plpgsql security definer set search_path = public as $$
begin
  perform ns_uid();
  return (select ph.thumb from ns_photos ph where ph.id = pid and exists (select 1 from ns_members m where m.book_id = ph.book_id and m.user_id = auth.uid()));
end $$;

-- save a photo's thumbnail: anyone who can edit the book, only once, and only small ones
create or replace function public.ns_photo_thumb_put(pid text, pthumb text) returns void
language plpgsql security definer set search_path = public as $$
declare b text := (select book_id from ns_photos where id = pid); r text;
begin
  if b is null then return; end if;
  r := ns_role(b);
  if r is null or r = 'viewer' then raise exception 'forbidden' using errcode = '42501'; end if;
  if pthumb !~ '^data:image/(jpeg|webp);base64,' or length(pthumb) > 400000 then raise exception 'bad_thumb'; end if;
  update ns_photos set thumb = pthumb where id = pid and thumb is null;
end $$;

-- photos in a book that still need a thumbnail (for someone who can edit it)
create or replace function public.ns_photo_nothumb(book text) returns setof text
language plpgsql security definer set search_path = public as $$
declare r text := ns_role(book);
begin
  if r is null or r = 'viewer' then return; end if;
  return query select ph.id from ns_photos ph where ph.book_id = book and ph.thumb is null order by ph.created_at desc limit 500;
end $$;

revoke execute on function public.ns_photo_thumb(text), public.ns_photo_thumb_put(text, text), public.ns_photo_nothumb(text) from public, anon;
grant execute on function public.ns_photo_thumb(text), public.ns_photo_thumb_put(text, text), public.ns_photo_nothumb(text) to authenticated;
