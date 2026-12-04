-- v1.9.1: a check-out saved offline is no longer rejected when it syncs the next day.
--
-- Before, a check-out needed a check-in within 24 hours of when it reached the
-- server (now()). A check-out made at 5 PM and synced at 10 AM the next day was
-- refused, and the app then discarded it as permanently rejected.
-- Now the 24 hours are counted back from when the check-out was made
-- (captured_at), so the sync time no longer matters. The 7-day limit on old
-- records is unchanged.
--
-- The captured_at clean-up now runs first, so the check-out test uses the final value.

create or replace function public.verify_attendance()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  loc record;
  d double precision;
begin
  if auth.uid() is null then
    return new;
  end if;

  if new.captured_at is null or new.captured_at > now() + interval '5 minutes' then
    new.captured_at := now();
  end if;
  if new.captured_at < now() - interval '7 days' then
    raise exception 'This check-in is more than 7 days old and can''t be saved.';
  end if;

  select id, lat, lng, radius_meters, active into loc from public.locations where id = new.location_id;
  if loc.id is null then
    raise exception 'That site no longer exists.';
  end if;

  if new.type = 'check_in' then
    if not loc.active or not exists (
      select 1 from public.location_assignments
      where coordinator_id = new.coordinator_id and location_id = new.location_id and active
    ) then
      raise exception 'This site is not assigned to you.';
    end if;
  else
    -- a check-in at this site in the 24 hours before the check-out was made
    -- (5 minutes of slack for phone clocks that differ slightly)
    if not exists (
      select 1 from public.attendance_logs
      where coordinator_id = new.coordinator_id and location_id = new.location_id
        and type = 'check_in'
        and captured_at > new.captured_at - interval '24 hours'
        and captured_at <= new.captured_at + interval '5 minutes'
    ) then
      raise exception 'There is no check-in at this site to check out from.';
    end if;
  end if;

  if new.lat is null or new.lng is null then
    raise exception 'A GPS location is required.';
  end if;
  if new.photo_url is null or new.photo_url not like new.coordinator_id::text || '/%'
     or not exists (select 1 from storage.objects where bucket_id = 'attendance-photos' and name = new.photo_url) then
    raise exception 'A selfie is required.';
  end if;
  if new.site_photo_url is not null and (new.site_photo_url not like new.coordinator_id::text || '/%'
     or not exists (select 1 from storage.objects where bucket_id = 'attendance-photos' and name = new.site_photo_url)) then
    raise exception 'Invalid site photo.';
  end if;
  if new.type = 'check_in' and new.site_photo_url is null then
    raise exception 'A photo of the site is required.';
  end if;

  d := 2 * 6371000 * asin(sqrt(
        power(sin(radians(new.lat - loc.lat) / 2), 2) +
        cos(radians(loc.lat)) * cos(radians(new.lat)) * power(sin(radians(new.lng - loc.lng) / 2), 2)));
  new.distance_from_site_m := round(d);
  new.is_flagged := d > coalesce(loc.radius_meters, 200);
  new.synced_at := now();
  new.photos_deleted_at := null;
  return new;
end;
$function$;
