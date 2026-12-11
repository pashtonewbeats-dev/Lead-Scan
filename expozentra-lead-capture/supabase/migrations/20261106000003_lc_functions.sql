-- =====================================================================
-- Expozentra Lead Capture — 003 App functions, dashboards, reports
-- =====================================================================

-- ---------------------------------------------------------------------
-- What can the signed-in user capture for?
-- ---------------------------------------------------------------------

/** Companies the user belongs to (portal company_users or lc_staff), at open events. */
create or replace function public.lc_my_companies()
returns table (event_id bigint, event_name text, event_status text, start_date date, end_date date,
               company_id bigint, company_name text, role text)
language sql stable security definer set search_path = public as $$
  with mine as (
    select c.id as company_id
    from public.company_users cu
    join public.companies c
      on c.instance_id is not distinct from cu.instance_id
     and c.event_id = cu.event_id
     and lower(trim(c.name)) = lower(trim(cu.company))
    where cu.user_id = auth.uid() or (public.lc_jwt_email() is not null and lower(cu.email) = public.lc_jwt_email())
    union
    select s.company_id from public.lc_staff s where s.user_id = auth.uid() and s.status = 'active'
  )
  select e.id, e.name, e.status, e.start_date, e.end_date, c.id, c.name, public.lc_company_role(c.id)
  from mine m
  join public.companies c on c.id = m.company_id
  join public.events e on e.id = public.lc_company_event(c.id)
  where public.lc_event_open(e.id) and public.lc_company_role(c.id) is not null
  order by e.start_date desc nulls last, c.name;
$$;

/** Events the user organizes (platform admin, instance admin, or assigned team member). */
create or replace function public.lc_my_organizer_events()
returns table (event_id bigint, event_name text, event_status text, start_date date, end_date date, instance_name text)
language sql stable security definer set search_path = public as $$
  select e.id, e.name, e.status, e.start_date, e.end_date, i.name
  from public.events e
  left join public.instances i on i.id = e.instance_id
  where public.lc_event_open(e.id) and public.lc_is_organizer(e.id)
  order by e.start_date desc nulls last, e.name
  limit 500;
$$;

/** Companies of an event, for organizers (help desk capture, dashboards). */
create or replace function public.lc_event_companies(p_event bigint, p_search text default null, p_limit int default 200)
returns table (company_id bigint, company_name text, booth_number text, leads bigint)
language plpgsql stable security definer set search_path = public as $$
declare v_keys text[]; v_instance bigint;
begin
  if not public.lc_is_organizer(p_event) then raise exception 'Not allowed'; end if;
  select instance_id into v_instance from public.events where id = p_event;
  v_keys := public.lc_event_keys(p_event);
  return query
    select c.id, c.name,
      coalesce((select b.booth_number from public.lc_booths b where b.company_id = c.id and b.status = 'active' order by b.created_at limit 1),
               (select sr.booth_id from public.signup_registrations sr
                 where sr.instance_id is not distinct from c.instance_id and sr.event_id = c.event_id
                   and lower(trim(sr.company)) = lower(trim(c.name)) and sr.booth_id is not null
                 order by sr.completed_at desc nulls last limit 1)),
      (select count(*) from public.lc_leads l where l.company_id = c.id and l.archived_at is null)
    from public.companies c
    where c.instance_id is not distinct from v_instance and c.event_id = any(v_keys)
      and (p_search is null or c.name ilike '%' || p_search || '%')
    order by c.name
    limit least(p_limit, 1000);
end $$;

/** Default booth number from the portal's registration (signup_registrations.booth_id). */
create or replace function public.lc_portal_booth_number(p_company bigint)
returns text language sql stable security definer set search_path = public as $$
  select sr.booth_id
  from public.companies c
  join public.signup_registrations sr
    on sr.instance_id is not distinct from c.instance_id and sr.event_id = c.event_id
   and lower(trim(sr.company)) = lower(trim(c.name))
  where c.id = p_company and sr.booth_id is not null and sr.booth_id <> ''
  order by sr.completed_at desc nulls last
  limit 1;
$$;

/** Get (or create on first use) the lead-capture booth for a company. */
create or replace function public.lc_ensure_booth(p_company bigint)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_event bigint; v_booth uuid;
begin
  v_event := public.lc_company_event(p_company);
  if v_event is null then raise exception 'Company is not linked to an event'; end if;
  if public.lc_company_role(p_company) is null and not public.lc_is_organizer(v_event) then
    raise exception 'Not allowed';
  end if;
  if not public.lc_event_open(v_event) then raise exception 'Lead capture is closed for this event'; end if;

  select id into v_booth from public.lc_booths where company_id = p_company and status = 'active' order by created_at limit 1;
  if v_booth is null then
    insert into public.lc_booths (event_id, company_id, booth_number)
    values (v_event, p_company, coalesce(public.lc_portal_booth_number(p_company), 'Main'))
    on conflict (company_id, booth_number) do update set status = 'active'
    returning id into v_booth;
    perform public.lc_write_audit('create_booth','booth',v_booth::text,v_event,p_company,'{}'::jsonb);
  end if;
  return v_booth;
end $$;

/** Everything the app needs to know about a booth, after checking access. */
create or replace function public.lc_booth_context(p_booth uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare b record; v_role text;
begin
  select bo.*, e.name as event_name, e.status as event_status, c.name as company_name
    into b
  from public.lc_booths bo
  join public.events e on e.id = bo.event_id
  join public.companies c on c.id = bo.company_id
  where bo.id = p_booth;
  if not found or b.status <> 'active' then raise exception 'booth_not_active'; end if;
  if not public.lc_event_open(b.event_id) then raise exception 'event_not_open'; end if;

  v_role := public.lc_company_role(b.company_id);
  if v_role is null and public.lc_is_organizer(b.event_id) then v_role := 'organizer'; end if;
  if v_role is null then raise exception 'not_allowed'; end if;

  return jsonb_build_object(
    'booth_id', b.id, 'booth_number', b.booth_number, 'booth_name', b.booth_name,
    'event_id', b.event_id, 'event_name', b.event_name, 'event_status', b.event_status,
    'instance_id', b.instance_id,
    'company_id', b.company_id, 'exhibitor_id', b.company_id, 'company_name', b.company_name,
    'role', v_role,
    'event_settings', coalesce((select settings from public.lc_event_settings where event_id = b.event_id), '{}'::jsonb),
    'company_settings', coalesce((select settings from public.lc_company_settings where company_id = b.company_id), '{}'::jsonb)
  );
end $$;

/** People of a company who can be assigned leads (need a sign-in account). */
create or replace function public.lc_company_team(p_company bigint)
returns table (user_id uuid, display_name text, email text, role text)
language plpgsql stable security definer set search_path = public as $$
begin
  if public.lc_company_role(p_company) is null then raise exception 'Not allowed'; end if;
  return query
    select distinct on (u.id) u.id,
      coalesce(nullif(trim(coalesce(cu.first_name,'') || ' ' || coalesce(cu.last_name,'')), ''), s.display_name, u.email::text),
      u.email::text,
      public.lc_role_for(u.id, u.email::text, p_company)
    from public.companies c
    left join public.company_users cu
      on cu.instance_id is not distinct from c.instance_id and cu.event_id = c.event_id
     and lower(trim(cu.company)) = lower(trim(c.name))
    left join public.lc_staff s on s.company_id = c.id and s.status = 'active'
    join auth.users u on u.id = cu.user_id or lower(u.email) = lower(cu.email) or u.id = s.user_id
    where c.id = p_company
    order by u.id;
end $$;

-- ---------------------------------------------------------------------
-- Booth QR for extra staff, remote device sign-out, organizer grants
-- ---------------------------------------------------------------------
create or replace function public.lc_create_join_code(p_booth uuid, p_valid_hours int default 72, p_max_uses int default 50)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare b record; v_code text; v_exp timestamptz;
begin
  select * into b from public.lc_booths where id = p_booth;
  if not found or not (public.lc_is_company_admin(b.company_id) or public.lc_is_organizer(b.event_id)) then
    raise exception 'Not allowed';
  end if;
  if p_valid_hours not between 1 and 720 or p_max_uses not between 1 and 500 then raise exception 'Invalid limits'; end if;
  v_code := upper(encode(gen_random_bytes(9), 'hex'));
  v_exp := now() + make_interval(hours => p_valid_hours);
  insert into public.lc_join_codes (booth_id, code_hash, expires_at, max_uses, created_by)
  values (p_booth, encode(digest(v_code, 'sha256'), 'hex'), v_exp, p_max_uses, auth.uid());
  perform public.lc_write_audit('create_join_code','booth',p_booth::text,b.event_id,b.company_id,
            jsonb_build_object('expires_at',v_exp,'max_uses',p_max_uses));
  return jsonb_build_object('code', v_code, 'qr_payload', 'EXPOZENTRA-JOIN:' || v_code, 'expires_at', v_exp);
end $$;

create or replace function public.lc_revoke_device(p_device uuid)
returns void language plpgsql security definer set search_path = public as $$
declare d record;
begin
  select * into d from public.lc_devices where id = p_device;
  if not found or not ((d.company_id is not null and public.lc_is_company_admin(d.company_id))
                       or (d.event_id is not null and public.lc_is_instance_admin(d.event_id))) then
    raise exception 'Not allowed';
  end if;
  update public.lc_devices set status = 'revoked', revoked_at = now(), revoked_by = auth.uid() where id = p_device;
  perform public.lc_write_audit('revoke_device','device',p_device::text,d.event_id,d.company_id,'{}'::jsonb);
end $$;

/** Instance admins grant an organizer team member access to individual lead records. */
create or replace function public.lc_grant_lead_access(p_event bigint, p_email text, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v_user uuid;
begin
  if not public.lc_is_instance_admin(p_event) then raise exception 'Only instance admins can grant this'; end if;
  select id into v_user from auth.users where lower(email) = lower(p_email);
  if v_user is null then raise exception 'No sign-in account for %', p_email; end if;
  insert into public.lc_organizer_lead_access (event_id, user_id, granted_by, reason)
  values (p_event, v_user, auth.uid(), p_reason) on conflict (event_id, user_id) do nothing;
  perform public.lc_write_audit('grant_lead_access','event',p_event::text,p_event,null,jsonb_build_object('user',p_email,'reason',p_reason));
end $$;

-- ---------------------------------------------------------------------
-- Duplicates (service role only — used by submit-lead)
-- ---------------------------------------------------------------------
create or replace function public.lc_find_duplicates(
  p_event bigint, p_company bigint, p_visitor uuid, p_email text, p_phone text, p_name text, p_org text)
returns table (lead_id uuid, match_type text, similarity real)
language sql stable security definer set search_path = public, extensions as $$
  with base as (
    select * from public.lc_leads where event_id = p_event and company_id = p_company and archived_at is null
  )
  (select id, 'visitor'::text, 1::real from base where p_visitor is not null and visitor_id = p_visitor limit 1)
  union all
  (select id, 'email', 1 from base where p_email is not null and normalized_email = p_email limit 1)
  union all
  (select id, 'phone', 1 from base where p_phone is not null and normalized_phone = p_phone limit 1)
  union all
  (select id, 'similar_name',
     (similarity(coalesce(full_name,''), coalesce(p_name,'')) * 0.7
      + similarity(coalesce(company_name,''), coalesce(p_org,'')) * 0.3)::real as s
   from base
   where p_name is not null and length(p_name) >= 3 and full_name % p_name
     and (p_org is null or company_name is null or similarity(company_name, p_org) > 0.3)
   order by s desc limit 3);
$$;
revoke all on function public.lc_find_duplicates(bigint,bigint,uuid,text,text,text,text) from public, anon, authenticated;
grant execute on function public.lc_find_duplicates(bigint,bigint,uuid,text,text,text,text) to service_role;

-- ---------------------------------------------------------------------
-- Company dashboard (only counts leads the caller can see)
-- ---------------------------------------------------------------------
create or replace function public.lc_company_dashboard(p_company bigint)
returns jsonb language sql stable security invoker set search_path = public as $$
  with l as (select * from public.lc_leads where company_id = p_company and archived_at is null)
  select jsonb_build_object(
    'total', (select count(*) from l),
    'new', (select count(*) from l where status = 'new'),
    'hot', (select count(*) from l where priority = 'hot'),
    'warm', (select count(*) from l where priority = 'warm'),
    'cold', (select count(*) from l where priority = 'cold'),
    'contacted', (select count(*) from l where status not in ('new','lost')),
    'converted', (select count(*) from l where status = 'converted'),
    'follow_ups_due', (select count(*) from l where next_follow_up_at <= now() + interval '1 day'),
    'by_source', (select coalesce(jsonb_object_agg(source, c), '{}') from (select source, count(*) c from l group by 1) s),
    'by_day', (select coalesce(jsonb_agg(jsonb_build_object('day', d, 'count', c) order by d), '[]')
               from (select date_trunc('day', first_captured_at)::date d, count(*) c from l group by 1) s)
  );
$$;

-- ---------------------------------------------------------------------
-- Organizer analytics — counts only, no contact details
-- ---------------------------------------------------------------------
create or replace function public.lc_event_summary(p_event bigint)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v jsonb; v_keys text[]; v_instance bigint;
begin
  if not public.lc_is_organizer(p_event) then raise exception 'Not allowed'; end if;
  select instance_id into v_instance from events where id = p_event;
  v_keys := public.lc_event_keys(p_event);
  select jsonb_build_object(
    'companies', (select count(*) from companies where instance_id is not distinct from v_instance and event_id = any(v_keys)),
    'companies_capturing', (select count(distinct company_id) from lc_lead_scans where event_id = p_event),
    'booths', (select count(*) from lc_booths where event_id = p_event),
    'leads', (select count(*) from lc_leads where event_id = p_event and archived_at is null),
    'unique_visitors', (select count(distinct visitor_id) from lc_leads where event_id = p_event and visitor_id is not null),
    'duplicate_scans', (select count(*) from lc_lead_scans where event_id = p_event and scan_status = 'repeat'),
    'qualified', (select count(*) from lc_leads where event_id = p_event
                    and status in ('qualified','meeting_scheduled','quotation_sent','negotiation','converted')),
    'converted', (select count(*) from lc_leads where event_id = p_event and status = 'converted'),
    'hot', (select count(*) from lc_leads where event_id = p_event and priority = 'hot'),
    'by_method', (select coalesce(jsonb_object_agg(scan_method, c), '{}') from
                   (select scan_method, count(*) c from lc_lead_scans where event_id = p_event group by 1) s),
    'by_platform', (select coalesce(jsonb_object_agg(coalesce(platform,'unknown'), c), '{}') from
                   (select platform, count(*) c from lc_lead_scans where event_id = p_event group by 1) s),
    'by_country', (select coalesce(jsonb_object_agg(coalesce(country,'Unknown'), c), '{}') from
                   (select country, count(*) c from lc_leads where event_id = p_event group by 1 order by 2 desc limit 30) s),
    'by_hour', (select coalesce(jsonb_agg(jsonb_build_object('hour', h, 'count', c) order by h), '[]') from
                   (select date_trunc('hour', captured_at) h, count(*) c from lc_lead_scans where event_id = p_event group by 1) s)
  ) into v;
  perform public.lc_write_audit('view_event_summary','event',p_event::text,p_event,null,'{}'::jsonb);
  return v;
end $$;

create or replace function public.lc_leads_by_company(p_event bigint)
returns table (company_id bigint, company_name text, leads bigint, hot bigint, scans bigint, last_scan timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.lc_is_organizer(p_event) then raise exception 'Not allowed'; end if;
  return query
    select c.id, c.name,
      (select count(*) from lc_leads l where l.company_id = c.id and l.archived_at is null),
      (select count(*) from lc_leads l where l.company_id = c.id and l.priority = 'hot' and l.archived_at is null),
      (select count(*) from lc_lead_scans s where s.company_id = c.id),
      (select max(s.captured_at) from lc_lead_scans s where s.company_id = c.id)
    from companies c
    where c.instance_id is not distinct from (select instance_id from events where id = p_event)
      and c.event_id = any(public.lc_event_keys(p_event))
    order by 3 desc, 2;
end $$;

/** Individual lead rows for organizers: only with an explicit grant; always audited. */
create or replace function public.lc_organizer_list_leads(p_event bigint, p_company bigint default null, p_limit int default 50, p_offset int default 0)
returns setof public.lc_leads language plpgsql security definer set search_path = public as $$
begin
  if not public.lc_organizer_sees_details(p_event) then
    raise exception 'Organizer is not authorized to view individual lead records';
  end if;
  perform public.lc_write_audit('organizer_view_leads','event',p_event::text,p_event,p_company,
            jsonb_build_object('limit',p_limit,'offset',p_offset));
  return query select * from lc_leads where event_id = p_event and (p_company is null or company_id = p_company)
    order by created_at desc limit least(p_limit, 500) offset p_offset;
end $$;

-- ---------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------
grant execute on function public.lc_my_companies()                              to authenticated;
grant execute on function public.lc_my_organizer_events()                       to authenticated;
grant execute on function public.lc_event_companies(bigint,text,int)            to authenticated;
grant execute on function public.lc_ensure_booth(bigint)                        to authenticated;
grant execute on function public.lc_booth_context(uuid)                         to authenticated;
grant execute on function public.lc_company_team(bigint)                        to authenticated;
grant execute on function public.lc_create_join_code(uuid,int,int)              to authenticated;
grant execute on function public.lc_revoke_device(uuid)                         to authenticated;
grant execute on function public.lc_grant_lead_access(bigint,text,text)         to authenticated;
grant execute on function public.lc_company_dashboard(bigint)                   to authenticated;
grant execute on function public.lc_event_summary(bigint)                       to authenticated;
grant execute on function public.lc_leads_by_company(bigint)                    to authenticated;
grant execute on function public.lc_organizer_list_leads(bigint,bigint,int,int) to authenticated;
grant execute on function public.lc_log_lead_access(text,uuid[],jsonb)          to authenticated;

-- ---------------------------------------------------------------------
-- Private storage: <company_id>/<submission_id>/<file>
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('lead-files', 'lead-files', false, 15728640,
        array['image/jpeg','image/png','image/webp','image/heic','audio/mp4','audio/aac','audio/webm','audio/mpeg','application/pdf'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists lc_files_insert on storage.objects;
create policy lc_files_insert on storage.objects for insert to authenticated
with check (
  bucket_id = 'lead-files'
  and (storage.foldername(name))[1] ~ '^[0-9]{1,18}$'
  and (public.lc_company_role(((storage.foldername(name))[1])::bigint) is not null
       or public.lc_is_organizer(public.lc_company_event(((storage.foldername(name))[1])::bigint)))
);

drop policy if exists lc_files_select on storage.objects;
create policy lc_files_select on storage.objects for select to authenticated
using (
  bucket_id = 'lead-files'
  and (storage.foldername(name))[1] ~ '^[0-9]{1,18}$'
  and (public.lc_is_company_manager(((storage.foldername(name))[1])::bigint) or owner = auth.uid())
);
