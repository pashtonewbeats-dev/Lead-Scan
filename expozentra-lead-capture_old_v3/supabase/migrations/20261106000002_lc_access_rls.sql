-- =====================================================================
-- Expozentra Lead Capture — 002 Who can do what (roles from the portal),
-- triggers, Row Level Security.
--
-- Roles are read from the portal's existing tables:
--   platform_admins                      → full access (audited)
--   team_members (+ team_member_events)  → event organizer for events of their instance
--   company_users                        → exhibitor user of that company (matched by
--                                          user_id, or by verified sign-in email)
--   lc_staff                             → extra staff added with a booth QR
-- Edit lc_map_company_role() if your company_users.role values differ.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Small helpers
-- ---------------------------------------------------------------------
create or replace function public.lc_jwt_email()
returns text language sql stable as $$
  select nullif(lower(coalesce(auth.jwt() ->> 'email', '')), '');
$$;

/** Map the portal's company_users.role text to a lead-capture role. */
create or replace function public.lc_map_company_role(p_role text)
returns text language sql immutable as $$
  -- "Company Admin", "company-admin" and "company_admin" all count the same
  select case
    when r in ('admin','owner','primary','primary_contact','main','manager','company_admin','exhibitor_admin','super','super_admin')
      then 'exhibitor_admin'
    when r in ('sales','sales_manager')
      then 'sales_manager'
    else 'booth_staff'
  end
  from (select regexp_replace(lower(trim(coalesce(p_role,''))), '[\s-]+', '_', 'g') as r) x;
$$;

create or replace function public.lc_role_rank(p_role text)
returns int language sql immutable as $$
  select case p_role when 'exhibitor_admin' then 3 when 'sales_manager' then 2 when 'booth_staff' then 1 else 0 end;
$$;

/** Is this event open for lead capture? */
create or replace function public.lc_event_open(p_event bigint)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((
    select lower(coalesce(e.status,'')) not in ('archived','cancelled','canceled','deleted')
       and coalesce((s.settings ->> 'enabled')::boolean, true)
    from public.events e left join public.lc_event_settings s on s.event_id = e.id
    where e.id = p_event), false);
$$;

/** The events.id of a company row (companies.event_id is text: event_key, slug or id). */
create or replace function public.lc_company_event(p_company bigint)
returns bigint language sql stable security definer set search_path = public as $$
  select e.id
  from public.companies c
  join public.events e
    on e.instance_id is not distinct from c.instance_id
   and (e.event_key = c.event_id or e.slug = c.event_id or e.id::text = c.event_id)
  where c.id = p_company
  order by (e.event_key = c.event_id) desc, (e.id::text = c.event_id) desc
  limit 1;
$$;

/** Text keys a portal table may use for this event in its event_id column. */
create or replace function public.lc_event_keys(p_event bigint)
returns text[] language sql stable security definer set search_path = public as $$
  select array_remove(array[e.event_key, e.slug, e.id::text], null) from public.events e where e.id = p_event;
$$;

create or replace function public.lc_is_platform_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.platform_admins where user_id = auth.uid());
$$;

-- ---------------------------------------------------------------------
-- Company role of any user (used for the caller and for assignees)
-- ---------------------------------------------------------------------
create or replace function public.lc_role_for(p_user uuid, p_email text, p_company bigint)
returns text language sql stable security definer set search_path = public as $$
  with staff as (
    select role, status from public.lc_staff where company_id = p_company and user_id = p_user
  ), portal as (
    select public.lc_map_company_role(cu.role) as role
    from public.companies c
    join public.company_users cu
      on cu.instance_id is not distinct from c.instance_id
     and cu.event_id = c.event_id
     and lower(trim(cu.company)) = lower(trim(c.name))
    where c.id = p_company
      and (cu.user_id = p_user or (p_email is not null and lower(cu.email) = lower(p_email)))
  )
  select case
    when exists (select 1 from staff where status = 'suspended') then null
    else (select r from (
            select role as r from staff where status = 'active'
            union all select role from portal) x
          order by public.lc_role_rank(r) desc limit 1)
  end;
$$;
revoke all on function public.lc_role_for(uuid, text, bigint) from public, anon, authenticated;
grant execute on function public.lc_role_for(uuid, text, bigint) to service_role;

create or replace function public.lc_company_role(p_company bigint)
returns text language sql stable security definer set search_path = public as $$
  select public.lc_role_for(auth.uid(), public.lc_jwt_email(), p_company);
$$;

create or replace function public.lc_is_company_manager(p_company bigint)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.lc_company_role(p_company) in ('exhibitor_admin','sales_manager'), false);
$$;

create or replace function public.lc_is_company_admin(p_company bigint)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.lc_company_role(p_company) = 'exhibitor_admin', false);
$$;

/** Organizer = platform admin, or an active team member of the event's instance
    who is instance admin, works on all events, or is linked to this event. */
create or replace function public.lc_is_organizer(p_event bigint)
returns boolean language sql stable security definer set search_path = public as $$
  select public.lc_is_platform_admin() or exists (
    select 1
    from public.events e
    join public.team_members tm on tm.instance_id = e.instance_id
    where e.id = p_event
      and not tm.blocked
      and (tm.user_id = auth.uid() or (public.lc_jwt_email() is not null and lower(tm.email) = public.lc_jwt_email()))
      and (tm.is_instance_admin or tm.all_events
           or exists (select 1 from public.team_member_events tme where tme.team_member_id = tm.id and tme.event_id = e.id))
  );
$$;

create or replace function public.lc_is_instance_admin(p_event bigint)
returns boolean language sql stable security definer set search_path = public as $$
  select public.lc_is_platform_admin() or exists (
    select 1 from public.events e join public.team_members tm on tm.instance_id = e.instance_id
    where e.id = p_event and not tm.blocked and tm.is_instance_admin
      and (tm.user_id = auth.uid() or (public.lc_jwt_email() is not null and lower(tm.email) = public.lc_jwt_email()))
  );
$$;

create or replace function public.lc_organizer_sees_details(p_event bigint)
returns boolean language sql stable security definer set search_path = public as $$
  select public.lc_is_platform_admin()
      or exists (select 1 from public.lc_organizer_lead_access where event_id = p_event and user_id = auth.uid());
$$;

/** Lead access for company users. Staff see all company leads unless the company
    turns on {"staff_see_own_only": true}; everyone sees leads they created or were assigned. */
create or replace function public.lc_can_access_lead(p_company bigint, p_assigned uuid, p_created_by uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select case public.lc_company_role(p_company)
    when 'exhibitor_admin' then true
    when 'sales_manager'   then true
    when 'booth_staff'     then
      not coalesce((select (settings ->> 'staff_see_own_only')::boolean from public.lc_company_settings where company_id = p_company), false)
      or p_assigned = auth.uid() or p_created_by = auth.uid()
    else p_created_by = auth.uid() or p_assigned = auth.uid()   -- e.g. an organizer who captured on a company's behalf
  end;
$$;

create or replace function public.lc_can_access_lead_id(p_lead uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select public.lc_can_access_lead(l.company_id, l.assigned_user_id, l.created_by)
                   from public.lc_leads l where l.id = p_lead), false);
$$;

-- ---------------------------------------------------------------------
-- Audit
-- ---------------------------------------------------------------------
create or replace function public.lc_write_audit(
  p_action text, p_entity_type text, p_entity_id text,
  p_event bigint default null, p_company bigint default null, p_metadata jsonb default '{}'::jsonb)
returns void language sql security definer set search_path = public as $$
  insert into public.lc_audit_log (instance_id, event_id, company_id, actor_user_id, actor_email, action, entity_type, entity_id, metadata)
  values ((select instance_id from public.events where id = p_event), p_event, p_company,
          auth.uid(), public.lc_jwt_email(), p_action, p_entity_type, p_entity_id, coalesce(p_metadata, '{}'::jsonb));
$$;
revoke all on function public.lc_write_audit(text,text,text,bigint,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.lc_write_audit(text,text,text,bigint,bigint,jsonb) to service_role;

create or replace function public.lc_log_lead_access(p_action text, p_lead_ids uuid[], p_metadata jsonb default '{}'::jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare n int := 0; r record;
begin
  if p_action not in ('view_lead','export_leads','download_attachment') then raise exception 'invalid audit action'; end if;
  for r in select id, event_id, company_id from public.lc_leads
           where id = any(p_lead_ids) and public.lc_can_access_lead(company_id, assigned_user_id, created_by)
  loop
    perform public.lc_write_audit(p_action, 'lead', r.id::text, r.event_id, r.company_id, p_metadata);
    n := n + 1;
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------------
-- Phone normalisation (mirrors normalizePhone() in lead-core.js)
-- ---------------------------------------------------------------------
create or replace function public.lc_normalize_phone(p_phone text, p_cc text default '')
returns text language plpgsql immutable as $$
declare d text; plus boolean;
begin
  if p_phone is null or btrim(p_phone) = '' then return null; end if;
  plus := btrim(p_phone) like '+%';
  d := regexp_replace(replace(p_phone, '(0)', ''), '\D', '', 'g');
  if d = '' then return null; end if;
  if not plus then
    if d like '00%' then d := substr(d, 3);
    elsif d like '0%' and coalesce(p_cc,'') <> '' then d := p_cc || substr(d, 2);
    elsif d like '0%' then return null;   -- local number, country unknown
    elsif coalesce(p_cc,'') <> '' and length(d) <= 10 then d := p_cc || d;
    end if;
  end if;
  if length(d) < 8 or length(d) > 15 then return null; end if;
  return '+' || d;
end $$;

create or replace function public.lc_event_cc(p_event bigint)
returns text language sql stable security definer set search_path = public as $$
  select regexp_replace(coalesce((select settings ->> 'default_country_code' from public.lc_event_settings where event_id = p_event), ''), '\D', '', 'g');
$$;

-- ---------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------
-- booths must belong to the company's own event
create or replace function public.lc_booths_check()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if public.lc_company_event(new.company_id) is distinct from new.event_id then
    raise exception 'Booth event does not match the company''s event';
  end if;
  new.instance_id := (select instance_id from public.events where id = new.event_id);
  return new;
end $$;
drop trigger if exists lc_booths_check on public.lc_booths;
create trigger lc_booths_check before insert or update of event_id, company_id on public.lc_booths
for each row execute function public.lc_booths_check();

create or replace function public.lc_leads_before_insert()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.instance_id := (select instance_id from public.events where id = new.event_id);
  new.normalized_email := nullif(lower(trim(new.email)), '');
  if new.normalized_phone is null and new.phone is not null then
    new.normalized_phone := public.lc_normalize_phone(new.phone, public.lc_event_cc(new.event_id));
  end if;
  if new.status = 'archived' then new.archived_at := coalesce(new.archived_at, now()); end if;
  return new;
end $$;
drop trigger if exists lc_leads_before_insert on public.lc_leads;
create trigger lc_leads_before_insert before insert on public.lc_leads
for each row execute function public.lc_leads_before_insert();

create or replace function public.lc_leads_before_update()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    if new.event_id is distinct from old.event_id or new.company_id is distinct from old.company_id
    or new.instance_id is distinct from old.instance_id or new.visitor_id is distinct from old.visitor_id
    or new.submission_id is distinct from old.submission_id or new.created_by is distinct from old.created_by
    or new.lead_code is distinct from old.lead_code then
      raise exception 'These lead fields cannot be changed from the app';
    end if;
    if new.booth_id is distinct from old.booth_id and not public.lc_is_company_manager(new.company_id) then
      raise exception 'Only company admins or sales managers can move a lead to another booth';
    end if;
    if new.assigned_user_id is distinct from old.assigned_user_id and not public.lc_is_company_manager(new.company_id) then
      raise exception 'Only company admins or sales managers can assign leads';
    end if;
    if new.assigned_user_id is not null and new.assigned_user_id is distinct from old.assigned_user_id
       and public.lc_role_for(new.assigned_user_id, (select email from auth.users where id = new.assigned_user_id), new.company_id) is null then
      raise exception 'Assignee is not a member of this company';
    end if;
  end if;

  if new.status = 'archived' and old.status <> 'archived' then new.archived_at := now();
  elsif new.status <> 'archived' and old.status = 'archived' then new.archived_at := null;
  end if;
  new.normalized_email := nullif(lower(trim(new.email)), '');
  if new.phone is distinct from old.phone then
    new.normalized_phone := public.lc_normalize_phone(new.phone, public.lc_event_cc(new.event_id));
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists lc_leads_before_update on public.lc_leads;
create trigger lc_leads_before_update before update on public.lc_leads
for each row execute function public.lc_leads_before_update();

create or replace function public.lc_leads_after_write()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_changed jsonb;
begin
  if tg_op = 'INSERT' then
    perform public.lc_write_audit('create_lead','lead',new.id::text,new.event_id,new.company_id,
      jsonb_build_object('source',new.source,'booth_id',new.booth_id));
    return new;
  end if;
  if new.status is distinct from old.status then
    insert into public.lc_lead_activities (lead_id, activity_type, description, metadata, performed_by)
    values (new.id, 'status_change', old.status || ' → ' || new.status, jsonb_build_object('from',old.status,'to',new.status), auth.uid());
  end if;
  if new.assigned_user_id is distinct from old.assigned_user_id then
    insert into public.lc_lead_assignments (lead_id, assigned_user_id, assigned_by) values (new.id, new.assigned_user_id, auth.uid());
    insert into public.lc_lead_activities (lead_id, activity_type, description, metadata, performed_by)
    values (new.id, 'assignment', 'Lead assigned', jsonb_build_object('from',old.assigned_user_id,'to',new.assigned_user_id), auth.uid());
  end if;
  select coalesce(jsonb_agg(k), '[]'::jsonb) into v_changed
  from jsonb_each(to_jsonb(new)) n(k, v)
  where v is distinct from (to_jsonb(old) -> k)
    and k not in ('updated_at','last_activity_at','normalized_email','normalized_phone','next_follow_up_at');
  if jsonb_array_length(v_changed) > 0 then
    perform public.lc_write_audit(
      case when new.archived_at is not null and old.archived_at is null then 'archive_lead' else 'update_lead' end,
      'lead', new.id::text, new.event_id, new.company_id, jsonb_build_object('changed', v_changed));
  end if;
  return new;
end $$;
drop trigger if exists lc_leads_after_write on public.lc_leads;
create trigger lc_leads_after_write after insert or update on public.lc_leads
for each row execute function public.lc_leads_after_write();

create or replace function public.lc_touch_lead()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.lc_leads set last_activity_at = now() where id = new.lead_id;
  return new;
end $$;
drop trigger if exists lc_notes_touch on public.lc_lead_notes;
create trigger lc_notes_touch after insert on public.lc_lead_notes for each row execute function public.lc_touch_lead();
drop trigger if exists lc_activities_touch on public.lc_lead_activities;
create trigger lc_activities_touch after insert on public.lc_lead_activities for each row execute function public.lc_touch_lead();

create or replace function public.lc_sync_follow_up()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_lead uuid := coalesce(new.lead_id, old.lead_id);
begin
  update public.lc_leads set next_follow_up_at =
    (select min(due_date) from public.lc_lead_tasks where lead_id = v_lead and status = 'open') where id = v_lead;
  return null;
end $$;
drop trigger if exists lc_tasks_follow_up on public.lc_lead_tasks;
create trigger lc_tasks_follow_up after insert or update or delete on public.lc_lead_tasks
for each row execute function public.lc_sync_follow_up();

-- ---------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------
do $$ declare t text; begin
  foreach t in array array['lc_event_settings','lc_company_settings','lc_booths','lc_staff','lc_organizer_lead_access',
    'lc_event_visitors','lc_qr_formats','lc_devices','lc_join_codes','lc_leads','lc_lead_scans','lc_lead_notes',
    'lc_lead_activities','lc_lead_assignments','lc_lead_tasks','lc_lead_consents','lc_lead_attachments',
    'lc_questions','lc_sync_submissions','lc_audit_log'] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

-- settings
drop policy if exists lc_event_settings_org on public.lc_event_settings;
create policy lc_event_settings_org on public.lc_event_settings for all to authenticated
  using (public.lc_is_organizer(event_id)) with check (public.lc_is_organizer(event_id));

drop policy if exists lc_company_settings_select on public.lc_company_settings;
create policy lc_company_settings_select on public.lc_company_settings for select to authenticated
  using (public.lc_company_role(company_id) is not null or public.lc_is_organizer(public.lc_company_event(company_id)));
drop policy if exists lc_company_settings_write on public.lc_company_settings;
create policy lc_company_settings_write on public.lc_company_settings for all to authenticated
  using (public.lc_is_company_admin(company_id)) with check (public.lc_is_company_admin(company_id));

-- booths
drop policy if exists lc_booths_select on public.lc_booths;
create policy lc_booths_select on public.lc_booths for select to authenticated
  using (public.lc_company_role(company_id) is not null or public.lc_is_organizer(event_id));
drop policy if exists lc_booths_write on public.lc_booths;
create policy lc_booths_write on public.lc_booths for all to authenticated
  using (public.lc_is_company_admin(company_id) or public.lc_is_organizer(event_id))
  with check (public.lc_is_company_admin(company_id) or public.lc_is_organizer(event_id));

-- extra staff
drop policy if exists lc_staff_select on public.lc_staff;
create policy lc_staff_select on public.lc_staff for select to authenticated
  using (user_id = auth.uid() or public.lc_is_company_manager(company_id));
drop policy if exists lc_staff_admin on public.lc_staff;
create policy lc_staff_admin on public.lc_staff for all to authenticated
  using (public.lc_is_company_admin(company_id) and user_id <> auth.uid())
  with check (public.lc_is_company_admin(company_id) and user_id <> auth.uid());

drop policy if exists lc_org_access_select on public.lc_organizer_lead_access;
create policy lc_org_access_select on public.lc_organizer_lead_access for select to authenticated
  using (user_id = auth.uid() or public.lc_is_instance_admin(event_id));

-- visitors + badge formats: organizers only (exhibitors use resolve-badge)
drop policy if exists lc_visitors_org on public.lc_event_visitors;
create policy lc_visitors_org on public.lc_event_visitors for all to authenticated
  using (public.lc_is_organizer(event_id)) with check (public.lc_is_organizer(event_id));
drop policy if exists lc_qr_formats_org on public.lc_qr_formats;
create policy lc_qr_formats_org on public.lc_qr_formats for all to authenticated
  using (public.lc_is_organizer(event_id)) with check (public.lc_is_organizer(event_id));

-- devices
drop policy if exists lc_devices_select on public.lc_devices;
create policy lc_devices_select on public.lc_devices for select to authenticated
  using (user_id = auth.uid() or (company_id is not null and public.lc_is_company_admin(company_id))
         or (event_id is not null and public.lc_is_instance_admin(event_id)));

drop policy if exists lc_join_codes_select on public.lc_join_codes;
create policy lc_join_codes_select on public.lc_join_codes for select to authenticated
  using (exists (select 1 from public.lc_booths b where b.id = lc_join_codes.booth_id and public.lc_is_company_admin(b.company_id)));
drop policy if exists lc_join_codes_update on public.lc_join_codes;
create policy lc_join_codes_update on public.lc_join_codes for update to authenticated
  using (exists (select 1 from public.lc_booths b where b.id = lc_join_codes.booth_id and public.lc_is_company_admin(b.company_id)))
  with check (exists (select 1 from public.lc_booths b where b.id = lc_join_codes.booth_id and public.lc_is_company_admin(b.company_id)));

-- leads (inserts only through the submit-lead Edge Function; no organizer policy on purpose)
drop policy if exists lc_leads_select on public.lc_leads;
create policy lc_leads_select on public.lc_leads for select to authenticated
  using (public.lc_can_access_lead(company_id, assigned_user_id, created_by));
drop policy if exists lc_leads_update on public.lc_leads;
create policy lc_leads_update on public.lc_leads for update to authenticated
  using (public.lc_can_access_lead(company_id, assigned_user_id, created_by))
  with check (public.lc_can_access_lead(company_id, assigned_user_id, created_by));

drop policy if exists lc_scans_select on public.lc_lead_scans;
create policy lc_scans_select on public.lc_lead_scans for select to authenticated
  using (public.lc_is_company_manager(company_id) or scanner_user_id = auth.uid());

drop policy if exists lc_notes_select on public.lc_lead_notes;
create policy lc_notes_select on public.lc_lead_notes for select to authenticated using (public.lc_can_access_lead_id(lead_id));
drop policy if exists lc_notes_insert on public.lc_lead_notes;
create policy lc_notes_insert on public.lc_lead_notes for insert to authenticated
  with check (public.lc_can_access_lead_id(lead_id) and author_user_id = auth.uid());

drop policy if exists lc_activities_select on public.lc_lead_activities;
create policy lc_activities_select on public.lc_lead_activities for select to authenticated using (public.lc_can_access_lead_id(lead_id));
drop policy if exists lc_activities_insert on public.lc_lead_activities;
create policy lc_activities_insert on public.lc_lead_activities for insert to authenticated
  with check (public.lc_can_access_lead_id(lead_id) and performed_by = auth.uid()
              and activity_type in ('call','email','whatsapp','meeting','quotation','other'));

drop policy if exists lc_assignments_select on public.lc_lead_assignments;
create policy lc_assignments_select on public.lc_lead_assignments for select to authenticated using (public.lc_can_access_lead_id(lead_id));

drop policy if exists lc_tasks_select on public.lc_lead_tasks;
create policy lc_tasks_select on public.lc_lead_tasks for select to authenticated
  using (public.lc_can_access_lead_id(lead_id) or assigned_user_id = auth.uid());
drop policy if exists lc_tasks_insert on public.lc_lead_tasks;
create policy lc_tasks_insert on public.lc_lead_tasks for insert to authenticated
  with check (public.lc_can_access_lead_id(lead_id) and created_by = auth.uid());
drop policy if exists lc_tasks_update on public.lc_lead_tasks;
create policy lc_tasks_update on public.lc_lead_tasks for update to authenticated
  using (public.lc_can_access_lead_id(lead_id) or assigned_user_id = auth.uid())
  with check (public.lc_can_access_lead_id(lead_id) or assigned_user_id = auth.uid());

drop policy if exists lc_consents_select on public.lc_lead_consents;
create policy lc_consents_select on public.lc_lead_consents for select to authenticated using (public.lc_can_access_lead_id(lead_id));
drop policy if exists lc_consents_insert on public.lc_lead_consents;
create policy lc_consents_insert on public.lc_lead_consents for insert to authenticated
  with check (public.lc_can_access_lead_id(lead_id) and recorded_by = auth.uid());

drop policy if exists lc_attachments_select on public.lc_lead_attachments;
create policy lc_attachments_select on public.lc_lead_attachments for select to authenticated using (public.lc_can_access_lead_id(lead_id));

drop policy if exists lc_questions_select on public.lc_questions;
create policy lc_questions_select on public.lc_questions for select to authenticated
  using (public.lc_company_role(company_id) is not null or public.lc_is_organizer(public.lc_company_event(company_id)));
drop policy if exists lc_questions_admin on public.lc_questions;
create policy lc_questions_admin on public.lc_questions for all to authenticated
  using (public.lc_is_company_admin(company_id)) with check (public.lc_is_company_admin(company_id));

drop policy if exists lc_sync_select on public.lc_sync_submissions;
create policy lc_sync_select on public.lc_sync_submissions for select to authenticated using (user_id = auth.uid());

drop policy if exists lc_audit_select on public.lc_audit_log;
create policy lc_audit_select on public.lc_audit_log for select to authenticated using (
  public.lc_is_platform_admin()
  or (company_id is not null and public.lc_is_company_admin(company_id))
  or (event_id is not null and public.lc_is_instance_admin(event_id))
);
