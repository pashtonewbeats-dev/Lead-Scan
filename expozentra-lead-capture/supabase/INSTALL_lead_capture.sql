-- =====================================================================
-- EXPOZENTRA LEAD CAPTURE — ONE-STEP INSTALL (includes the December 2026 dashboard)
-- Paste this whole file into Supabase → SQL Editor → Run.
-- Safe to run again. Only creates lc_ tables/functions; your portal tables are not changed.
-- =====================================================================

-- >>>>> 20261106000001_lc_schema.sql
-- =====================================================================
-- Expozentra Lead Capture — 001 Schema (fits the existing portal)
--
-- Uses the portal's own tables and does NOT change them:
--   public.instances        organizer accounts
--   public.events           (id bigint, instance_id, event_key, slug, status)
--   public.companies        exhibitors, one row per company per event (id bigint)
--   public.company_users    exhibitor logins (event_id text, company text, email, role, user_id)
--   public.team_members     organizer staff (instance admins, all_events, blocked)
--   public.team_member_events  which events a team member works on
--   public.platform_admins  Expozentra super admins
--   public.signup_registrations  booth_id per company (used as default booth number)
--
-- Every new object starts with lc_ (lead capture) so nothing clashes.
-- =====================================================================

create extension if not exists pgcrypto;
create extension if not exists pg_trgm;

-- ---------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------
create table if not exists public.lc_event_settings (
  event_id    bigint primary key references public.events(id) on delete cascade,
  settings    jsonb not null default '{}'::jsonb,
  -- {"enabled":true,"default_country_code":"92","consent_text_version":"2026-11-v1",
  --  "require_capture_consent":true,"retention_days_card_images":180,"ocr_language_hints":["en","ar","ur"]}
  updated_at  timestamptz not null default now()
);

create table if not exists public.lc_company_settings (
  company_id  bigint primary key references public.companies(id) on delete cascade,
  settings    jsonb not null default '{}'::jsonb,
  -- {"products":["Solar panels","Inverters"],"scoring":{"hot_min":80,"warm_min":50}}
  updated_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Booths (lead-capture points). One is created automatically per
-- company the first time someone opens the scanner for it.
-- ---------------------------------------------------------------------
create table if not exists public.lc_booths (
  id            uuid primary key default gen_random_uuid(),
  instance_id   bigint references public.instances(id) on delete cascade,
  event_id      bigint not null references public.events(id) on delete cascade,
  company_id    bigint not null references public.companies(id) on delete cascade,
  booth_number  text not null default 'Main',
  booth_name    text,
  status        text not null default 'active' check (status in ('active','inactive')),
  created_at    timestamptz not null default now(),
  unique (company_id, booth_number),
  unique (id, event_id, company_id)
);
create index if not exists lc_booths_event_idx on public.lc_booths (event_id);

-- Extra people allowed to capture for a company (temporary staff who joined
-- with a booth QR, or a company user given a different role).
create table if not exists public.lc_staff (
  company_id  bigint not null references public.companies(id) on delete cascade,
  user_id     uuid not null references auth.users(id) on delete cascade,
  role        text not null default 'booth_staff'
              check (role in ('exhibitor_admin','sales_manager','booth_staff')),
  status      text not null default 'active' check (status in ('active','suspended')),
  display_name text,
  added_by    uuid references auth.users(id),
  created_at  timestamptz not null default now(),
  primary key (company_id, user_id)
);

-- Organizer team members explicitly allowed to open individual lead records
create table if not exists public.lc_organizer_lead_access (
  event_id    bigint not null references public.events(id) on delete cascade,
  user_id     uuid not null references auth.users(id) on delete cascade,
  granted_by  uuid references auth.users(id),
  granted_at  timestamptz not null default now(),
  reason      text,
  primary key (event_id, user_id)
);

-- ---------------------------------------------------------------------
-- Visitors and badge formats (organizer-owned)
-- ---------------------------------------------------------------------
create table if not exists public.lc_event_visitors (
  id                     uuid primary key default gen_random_uuid(),
  event_id               bigint not null references public.events(id) on delete cascade,
  registration_reference text,
  qr_reference           text,
  full_name              text,
  company_name           text,
  job_title              text,
  email                  text,
  phone                  text,
  country                text,
  consent_status         text not null default 'unknown' check (consent_status in ('granted','denied','unknown')),
  created_at             timestamptz not null default now(),
  unique (event_id, registration_reference),
  unique (event_id, qr_reference)
);

create table if not exists public.lc_qr_formats (
  id           uuid primary key default gen_random_uuid(),
  event_id     bigint not null references public.events(id) on delete cascade,
  name         text not null,
  format_type  text not null check (format_type in ('plain_id','prefix_id','url_param','json_field','regex','signed_hmac')),
  config       jsonb not null default '{}'::jsonb,
  match_on     text not null default 'qr_reference' check (match_on in ('qr_reference','registration_reference')),
  priority     int not null default 100,
  active       boolean not null default true,
  created_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Devices and booth join codes
-- ---------------------------------------------------------------------
create table if not exists public.lc_devices (
  id            uuid primary key default gen_random_uuid(),
  company_id    bigint references public.companies(id) on delete cascade,   -- null for organizer devices
  event_id      bigint references public.events(id) on delete cascade,
  user_id       uuid not null references auth.users(id) on delete cascade,
  platform      text not null check (platform in ('web','android','ios')),
  device_name   text,
  app_version   text,
  push_token    text,
  status        text not null default 'active' check (status in ('active','revoked')),
  last_sync_at  timestamptz,
  created_at    timestamptz not null default now(),
  revoked_at    timestamptz,
  revoked_by    uuid references auth.users(id)
);

create table if not exists public.lc_join_codes (
  id          uuid primary key default gen_random_uuid(),
  booth_id    uuid not null references public.lc_booths(id) on delete cascade,
  code_hash   text not null unique,
  expires_at  timestamptz not null,
  max_uses    int not null default 50,
  uses        int not null default 0,
  revoked     boolean not null default false,
  created_by  uuid references auth.users(id),
  created_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Leads
-- ---------------------------------------------------------------------
create sequence if not exists public.lc_lead_code_seq;

create table if not exists public.lc_leads (
  id                 uuid primary key default gen_random_uuid(),
  instance_id        bigint,
  event_id           bigint not null,
  company_id         bigint not null,
  booth_id           uuid not null,
  visitor_id         uuid references public.lc_event_visitors(id) on delete set null,
  lead_code          text not null unique default ('L-' || lpad(nextval('public.lc_lead_code_seq')::text, 7, '0')),
  full_name          text,
  company_name       text,
  job_title          text,
  email              text,
  phone              text,
  website            text,
  country            text,
  address            text,
  normalized_email   text,
  normalized_phone   text,
  source             text not null check (source in ('qr','card','nfc','manual','import','kiosk')),
  priority           text not null default 'cold' check (priority in ('hot','warm','cold')),
  status             text not null default 'new'
                     check (status in ('new','contacted','qualified','meeting_scheduled','quotation_sent',
                                       'negotiation','converted','lost','archived')),
  lead_score         int not null default 0 check (lead_score between 0 and 100),
  qualification      jsonb not null default '{}'::jsonb,
  assigned_user_id   uuid references auth.users(id),
  next_follow_up_at  timestamptz,
  first_captured_at  timestamptz not null default now(),
  last_activity_at   timestamptz not null default now(),
  submission_id      uuid unique,
  capture_device_id  uuid references public.lc_devices(id) on delete set null,
  captured_offline   boolean not null default false,
  client_captured_at timestamptz,
  created_by         uuid references auth.users(id),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  archived_at        timestamptz,
  constraint lc_leads_booth_consistency
    foreign key (booth_id, event_id, company_id) references public.lc_booths (id, event_id, company_id)
);
create unique index if not exists lc_leads_unique_visitor on public.lc_leads (event_id, company_id, visitor_id)
  where visitor_id is not null and archived_at is null;
create index if not exists lc_leads_company_idx  on public.lc_leads (company_id, event_id, created_at desc);
create index if not exists lc_leads_event_idx    on public.lc_leads (event_id);
create index if not exists lc_leads_booth_idx    on public.lc_leads (booth_id);
create index if not exists lc_leads_status_idx   on public.lc_leads (company_id, status);
create index if not exists lc_leads_assigned_idx on public.lc_leads (assigned_user_id);
create index if not exists lc_leads_email_idx    on public.lc_leads (company_id, event_id, normalized_email);
create index if not exists lc_leads_phone_idx    on public.lc_leads (company_id, event_id, normalized_phone);
create index if not exists lc_leads_name_trgm    on public.lc_leads using gin (full_name gin_trgm_ops);
create index if not exists lc_leads_company_trgm on public.lc_leads using gin (company_name gin_trgm_ops);

create table if not exists public.lc_lead_scans (
  id                uuid primary key default gen_random_uuid(),
  event_id          bigint not null references public.events(id) on delete cascade,
  company_id        bigint not null references public.companies(id) on delete cascade,
  booth_id          uuid not null references public.lc_booths(id) on delete cascade,
  lead_id           uuid references public.lc_leads(id) on delete cascade,
  scan_method       text not null check (scan_method in ('qr','card','nfc','manual','import','kiosk')),
  scanner_user_id   uuid references auth.users(id),
  device_id         uuid references public.lc_devices(id) on delete set null,
  platform          text check (platform in ('web','android','ios')),
  scan_status       text not null check (scan_status in ('new_lead','repeat','linked','rejected','needs_review')),
  source_reference  text,
  raw_payload_hash  text,
  captured_at       timestamptz not null default now(),
  processing_status text not null default 'done' check (processing_status in ('pending','done','failed')),
  error_code        text
);
create index if not exists lc_scans_event_idx   on public.lc_lead_scans (event_id, captured_at);
create index if not exists lc_scans_company_idx on public.lc_lead_scans (company_id, captured_at);
create index if not exists lc_scans_lead_idx    on public.lc_lead_scans (lead_id);

create table if not exists public.lc_lead_notes (
  id              uuid primary key default gen_random_uuid(),
  lead_id         uuid not null references public.lc_leads(id) on delete cascade,
  author_user_id  uuid not null default auth.uid() references auth.users(id),
  note            text not null check (length(note) between 1 and 5000),
  created_at      timestamptz not null default now()
);
create index if not exists lc_notes_lead_idx on public.lc_lead_notes (lead_id, created_at desc);

create table if not exists public.lc_lead_activities (
  id             uuid primary key default gen_random_uuid(),
  lead_id        uuid not null references public.lc_leads(id) on delete cascade,
  activity_type  text not null check (activity_type in ('capture','rescan','call','email','whatsapp','meeting',
                                                        'quotation','status_change','assignment','note','other')),
  description    text,
  metadata       jsonb not null default '{}'::jsonb,
  performed_by   uuid default auth.uid() references auth.users(id),
  activity_date  timestamptz not null default now(),
  created_at     timestamptz not null default now()
);
create index if not exists lc_activities_lead_idx on public.lc_lead_activities (lead_id, activity_date desc);

create table if not exists public.lc_lead_assignments (
  id                uuid primary key default gen_random_uuid(),
  lead_id           uuid not null references public.lc_leads(id) on delete cascade,
  assigned_user_id  uuid references auth.users(id),
  assigned_by       uuid default auth.uid() references auth.users(id),
  assigned_at       timestamptz not null default now()
);

create table if not exists public.lc_lead_tasks (
  id                uuid primary key default gen_random_uuid(),
  lead_id           uuid not null references public.lc_leads(id) on delete cascade,
  assigned_user_id  uuid references auth.users(id),
  task_title        text not null,
  due_date          timestamptz,
  status            text not null default 'open' check (status in ('open','done','cancelled')),
  completed_at      timestamptz,
  created_by        uuid default auth.uid() references auth.users(id),
  created_at        timestamptz not null default now()
);
create index if not exists lc_tasks_user_idx on public.lc_lead_tasks (assigned_user_id, status, due_date);

create table if not exists public.lc_lead_consents (
  id                   uuid primary key default gen_random_uuid(),
  lead_id              uuid not null references public.lc_leads(id) on delete cascade,
  consent_type         text not null check (consent_type in ('data_collection','email_marketing','promotional','data_sharing','whatsapp')),
  consent_status       text not null check (consent_status in ('granted','denied','withdrawn')),
  collection_method    text not null,
  consent_text_version text,
  recorded_by          uuid references auth.users(id),
  recorded_at          timestamptz not null default now(),
  evidence_reference   text
);
create index if not exists lc_consents_lead_idx on public.lc_lead_consents (lead_id, consent_type, recorded_at desc);

create table if not exists public.lc_lead_attachments (
  id               uuid primary key default gen_random_uuid(),
  lead_id          uuid not null references public.lc_leads(id) on delete cascade,
  attachment_type  text not null default 'document' check (attachment_type in ('card_front','card_back','voice_note','document')),
  storage_path     text not null,
  file_type        text,
  file_size        int check (file_size is null or file_size <= 15728640),
  upload_status    text not null default 'uploaded' check (upload_status in ('pending','uploaded','failed')),
  uploaded_by      uuid references auth.users(id),
  created_at       timestamptz not null default now(),
  delete_after     timestamptz
);
create index if not exists lc_attachments_lead_idx on public.lc_lead_attachments (lead_id);

create table if not exists public.lc_questions (
  id           uuid primary key default gen_random_uuid(),
  company_id   bigint not null references public.companies(id) on delete cascade,
  question     text not null,
  type         text not null check (type in ('single_choice','multi_choice','rating','boolean','text')),
  options      jsonb not null default '[]'::jsonb,
  score_rules  jsonb not null default '{}'::jsonb,
  sort_order   int not null default 0,
  active       boolean not null default true,
  created_at   timestamptz not null default now()
);

create table if not exists public.lc_sync_submissions (
  id             uuid primary key default gen_random_uuid(),
  submission_id  uuid not null unique,
  device_id      uuid references public.lc_devices(id) on delete set null,
  user_id        uuid not null references auth.users(id),
  booth_id       uuid references public.lc_booths(id) on delete set null,
  payload_type   text not null default 'lead',
  status         text not null default 'received' check (status in ('received','processed','needs_review','rejected','failed')),
  error_code     text,
  result         jsonb,
  received_at    timestamptz not null default now(),
  processed_at   timestamptz,
  lead_id        uuid references public.lc_leads(id) on delete set null
);

create table if not exists public.lc_audit_log (
  id             bigint generated always as identity primary key,
  instance_id    bigint,
  event_id       bigint,
  company_id     bigint,
  actor_user_id  uuid,
  actor_email    text,
  action         text not null,
  entity_type    text not null,
  entity_id      text,
  metadata       jsonb not null default '{}'::jsonb,
  created_at     timestamptz not null default now()
);
create index if not exists lc_audit_entity_idx  on public.lc_audit_log (entity_type, entity_id);
create index if not exists lc_audit_company_idx on public.lc_audit_log (company_id, created_at desc);
create index if not exists lc_audit_event_idx   on public.lc_audit_log (event_id, created_at desc);

-- >>>>> UPGRADE: bring tables from an older lead-capture install up to date
-- "create table if not exists" skips tables that already exist, so columns
-- added since then are added here. Does nothing on a fresh install. Keeps data.
-- ---------------------------------------------------------------------
alter table public.lc_audit_log        add column if not exists instance_id bigint;
alter table public.lc_booths           add column if not exists instance_id bigint references public.instances(id) on delete cascade;
alter table public.lc_leads            add column if not exists instance_id bigint;
alter table public.lc_devices          add column if not exists revoked_at timestamptz;
alter table public.lc_devices          add column if not exists revoked_by uuid references auth.users(id);
alter table public.lc_lead_consents    add column if not exists evidence_reference text;
alter table public.lc_lead_scans       add column if not exists processing_status text not null default 'done';
alter table public.lc_lead_scans       add column if not exists error_code text;
alter table public.lc_sync_submissions add column if not exists received_at timestamptz not null default now();

-- fill instance_id on existing rows
update public.lc_booths b set instance_id = e.instance_id from public.events e
 where e.id = b.event_id and b.instance_id is null;
update public.lc_leads l set instance_id = e.instance_id from public.events e
 where e.id = l.event_id and l.instance_id is null;
update public.lc_audit_log a set instance_id = e.instance_id from public.events e
 where e.id = a.event_id and a.instance_id is null;

-- unique keys the app's "insert ... on conflict" relies on
do $$
declare k record;
begin
  for k in select * from (values
      ('lc_booths',           'company_id,booth_number', 'lc_booths_company_booth_uq'),
      ('lc_event_settings',   'event_id',                'lc_event_settings_event_uq'),
      ('lc_company_settings', 'company_id',              'lc_company_settings_company_uq'),
      ('lc_staff',            'company_id,user_id',      'lc_staff_company_user_uq'),
      ('lc_sync_submissions', 'submission_id',           'lc_sync_submissions_submission_uq')
    ) v(tbl, cols, idx)
  loop
    if not exists (
      select 1 from pg_index i
      where i.indrelid = ('public.' || k.tbl)::regclass and i.indisunique and i.indpred is null
        and (select string_agg(a.attname, ',' order by a.attname) from pg_attribute a
             where a.attrelid = i.indrelid and a.attnum = any(i.indkey))
          = (select string_agg(c, ',' order by c) from unnest(string_to_array(k.cols, ',')) c)
    ) then
      execute format('create unique index %I on public.%I (%s)', k.idx, k.tbl, k.cols);
    end if;
  end loop;
end $$;

-- older installs kept organizer grants by email in lc_lead_access_grants
do $$
begin
  if to_regclass('public.lc_lead_access_grants') is not null then
    insert into public.lc_organizer_lead_access (event_id, user_id, reason, granted_at)
    select g.event_id, u.id, g.reason, g.created_at
    from public.lc_lead_access_grants g
    join auth.users u on lower(u.email) = lower(g.email)
    where exists (select 1 from public.events e where e.id = g.event_id)
    on conflict (event_id, user_id) do nothing;
  end if;
end $$;

-- Older versions of these functions may return different columns, which
-- "create or replace" cannot change. Drop them so they are recreated below.
-- Functions still used by an old policy or trigger are left alone and replaced in place.
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = any (array[
      'lc_booth_context','lc_booths_check','lc_can_access_lead','lc_can_access_lead_id','lc_company_dashboard',
      'lc_company_event','lc_company_home','lc_company_role','lc_company_team','lc_create_join_code',
      'lc_ensure_booth','lc_event_cc','lc_event_companies','lc_event_keys','lc_event_open','lc_event_summary',
      'lc_event_tz','lc_find_duplicates','lc_grant_lead_access','lc_is_company_admin','lc_is_company_manager',
      'lc_is_instance_admin','lc_is_organizer','lc_is_platform_admin','lc_jwt_email','lc_leads_after_write',
      'lc_leads_before_insert','lc_leads_before_update','lc_leads_by_company','lc_log_lead_access',
      'lc_map_company_role','lc_my_companies','lc_my_organizer_events','lc_normalize_phone',
      'lc_organizer_list_leads','lc_organizer_sees_details','lc_portal_booth_number','lc_revoke_device',
      'lc_role_for','lc_role_rank','lc_sync_follow_up','lc_team_names','lc_touch_lead','lc_write_audit'])
  loop
    begin
      execute format('drop function %s', f.sig);
    exception when dependent_objects_still_exist then
      null;
    end;
  end loop;
end $$;

-- >>>>> 20261106000002_lc_access_rls.sql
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

-- >>>>> 20261106000003_lc_functions.sql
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

-- >>>>> 20261210000004_lc_dashboard.sql
-- =====================================================================
-- Expozentra Lead Capture — 004 Exhibitor dashboard ("Home" screen)
-- One call returns everything the Home screen shows. It runs with the
-- caller's own permissions, so booth staff only count leads they may see.
-- Safe to run again.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Safety check: stop with a clear message if the lead tables this update
-- builds on are missing (nothing is changed when it stops here).
-- ---------------------------------------------------------------------
do $$
declare missing text[] := '{}';
begin
  if to_regprocedure('public.lc_company_event(bigint)') is null then missing := array_append(missing, 'function lc_company_event'); end if;
  if to_regprocedure('public.lc_company_role(bigint)') is null then missing := array_append(missing, 'function lc_company_role'); end if;
  if to_regprocedure('public.lc_is_organizer(bigint)') is null then missing := array_append(missing, 'function lc_is_organizer'); end if;
  if to_regclass('public.lc_leads') is null then missing := array_append(missing, 'table lc_leads'); end if;
  if to_regclass('public.lc_lead_tasks') is null then missing := array_append(missing, 'table lc_lead_tasks'); end if;
  if to_regclass('public.lc_lead_scans') is null then missing := array_append(missing, 'table lc_lead_scans'); end if;
  if to_regclass('public.lc_company_settings') is null then missing := array_append(missing, 'table lc_company_settings'); end if;
  if to_regclass('public.lc_staff') is null then missing := array_append(missing, 'table lc_staff'); end if;
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'lc_leads' and column_name = 'first_captured_at')
    then missing := array_append(missing, 'column lc_leads.first_captured_at'); end if;
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'lc_lead_tasks' and column_name = 'due_date')
    then missing := array_append(missing, 'column lc_lead_tasks.due_date'); end if;
  if array_length(missing, 1) > 0 then
    raise exception 'Lead capture is not installed the way this update expects. Missing: %. Install lead capture first, or send this message to your developer.', array_to_string(missing, ', ');
  end if;
end $$;

/** The event's time zone (events.timezone), so "today" means today at the venue. */
create or replace function public.lc_event_tz(p_event bigint)
returns text language sql stable security definer set search_path = public as $$
  select coalesce((
    select e.timezone from public.events e
    where e.id = p_event and exists (select 1 from pg_timezone_names t where t.name = e.timezone)
  ), 'UTC');
$$;

/** Display names of a company's people (for the team leaderboard). */
create or replace function public.lc_team_names(p_company bigint)
returns table (user_id uuid, display_name text)
language plpgsql stable security definer set search_path = public as $$
begin
  if public.lc_company_role(p_company) is null
     and not public.lc_is_organizer(public.lc_company_event(p_company)) then
    return;
  end if;
  return query
    select distinct on (u.id) u.id,
      coalesce(nullif(trim(coalesce(cu.first_name,'') || ' ' || coalesce(cu.last_name,'')), ''),
               s.display_name,
               nullif(trim(coalesce(tm.first_name,'') || ' ' || coalesce(tm.last_name,'')), ''),
               split_part(u.email::text, '@', 1))
    from auth.users u
    join public.companies c on c.id = p_company
    left join public.company_users cu
      on cu.instance_id is not distinct from c.instance_id and cu.event_id = c.event_id
     and lower(trim(cu.company)) = lower(trim(c.name))
     and (cu.user_id = u.id or lower(cu.email) = lower(u.email))
    left join public.lc_staff s on s.company_id = c.id and s.user_id = u.id
    left join public.team_members tm on tm.instance_id = c.instance_id and (tm.user_id = u.id or lower(tm.email) = lower(u.email))
    where u.id in (select distinct created_by from public.lc_leads where company_id = p_company and created_by is not null)
    order by u.id;
end $$;

/** Everything for the exhibitor Home screen. */
create or replace function public.lc_company_home(p_company bigint)
returns jsonb language plpgsql stable security invoker set search_path = public as $$
declare
  v_event bigint := public.lc_company_event(p_company);
  v_tz text;
  v_today timestamptz;
  v_tomorrow timestamptz;
  v_yesterday timestamptz;
  v_goal int;
  v jsonb;
begin
  v_tz := public.lc_event_tz(v_event);
  v_today := date_trunc('day', now() at time zone v_tz) at time zone v_tz;
  v_tomorrow := v_today + interval '1 day';
  v_yesterday := v_today - interval '1 day';
  v_goal := coalesce((select nullif(settings ->> 'daily_goal', '')::int from public.lc_company_settings where company_id = p_company), 0);

  with l as (
    select * from public.lc_leads where company_id = p_company and archived_at is null
  ), t as (
    select * from l where first_captured_at >= v_today and first_captured_at < v_tomorrow
  ), tasks as (
    select k.*, ld.full_name, ld.company_name, ld.phone, ld.normalized_phone, ld.email, ld.priority
    from public.lc_lead_tasks k
    join public.lc_leads ld on ld.id = k.lead_id
    where ld.company_id = p_company and ld.archived_at is null and k.status = 'open'
  )
  select jsonb_build_object(
    'time_zone', v_tz,
    'generated_at', now(),
    'daily_goal', v_goal,
    'today', jsonb_build_object(
      'leads', (select count(*) from t),
      'hot', (select count(*) from t where priority = 'hot'),
      'warm', (select count(*) from t where priority = 'warm'),
      'cold', (select count(*) from t where priority = 'cold'),
      'mine', (select count(*) from t where created_by = auth.uid()),
      'scans', (select count(*) from public.lc_lead_scans s
                where s.company_id = p_company and s.captured_at >= v_today and s.captured_at < v_tomorrow),
      'repeat_visitors', (select count(*) from public.lc_lead_scans s
                where s.company_id = p_company and s.scan_status = 'repeat' and s.captured_at >= v_today and s.captured_at < v_tomorrow)
    ),
    'yesterday', jsonb_build_object(
      'leads', (select count(*) from l where first_captured_at >= v_yesterday and first_captured_at < v_today),
      'hot', (select count(*) from l where priority = 'hot' and first_captured_at >= v_yesterday and first_captured_at < v_today)
    ),
    'totals', jsonb_build_object(
      'leads', (select count(*) from l),
      'hot', (select count(*) from l where priority = 'hot'),
      'warm', (select count(*) from l where priority = 'warm'),
      'cold', (select count(*) from l where priority = 'cold'),
      'not_contacted', (select count(*) from l where status = 'new'),
      'hot_not_contacted', (select count(*) from l where status = 'new' and priority = 'hot'),
      'converted', (select count(*) from l where status = 'converted'),
      'unassigned', (select count(*) from l where assigned_user_id is null and status not in ('converted','lost'))
    ),
    'pipeline', (select coalesce(jsonb_object_agg(status, c), '{}') from (select status, count(*) c from l group by 1) s),
    'by_source', (select coalesce(jsonb_object_agg(source, c), '{}') from (select source, count(*) c from l group by 1) s),
    'by_hour_today', (select coalesce(jsonb_agg(jsonb_build_object('hour', h, 'count', c) order by h), '[]')
                      from (select extract(hour from first_captured_at at time zone v_tz)::int h, count(*) c from t group by 1) s),
    'by_day', (select coalesce(jsonb_agg(jsonb_build_object('day', d, 'count', c, 'hot', hc) order by d), '[]')
               from (select (first_captured_at at time zone v_tz)::date d, count(*) c, count(*) filter (where priority = 'hot') hc
                     from l group by 1 order by 1 desc limit 14) s),
    'team_today', (select coalesce(jsonb_agg(jsonb_build_object(
                      'user_id', x.created_by, 'name', coalesce(n.display_name, 'Team member'),
                      'leads', x.c, 'hot', x.hc, 'is_me', x.created_by = auth.uid()) order by x.c desc), '[]')
                   from (select created_by, count(*) c, count(*) filter (where priority = 'hot') hc
                         from t where created_by is not null group by 1) x
                   left join public.lc_team_names(p_company) n on n.user_id = x.created_by),
    'hot_queue', (select coalesce(jsonb_agg(row_to_json(q)), '[]') from (
                    select id, lead_code, full_name, company_name, job_title, phone, normalized_phone, email,
                           lead_score, first_captured_at, qualification -> 'product_interest' as product_interest
                    from l where priority = 'hot' and status = 'new'
                    order by lead_score desc, first_captured_at desc limit 6) q),
    'follow_ups', jsonb_build_object(
      'overdue', (select count(*) from tasks where due_date < v_today),
      'today', (select count(*) from tasks where due_date >= v_today and due_date < v_tomorrow),
      'next_7_days', (select count(*) from tasks where due_date >= v_tomorrow and due_date < v_today + interval '8 days'),
      'items', (select coalesce(jsonb_agg(row_to_json(f)), '[]') from (
                  select id, lead_id, task_title, due_date, due_date < v_today as overdue,
                         full_name, company_name, phone, normalized_phone, email, priority
                  from tasks where due_date < v_tomorrow order by due_date limit 8) f)
    ),
    'last_capture_at', (select max(first_captured_at) from l)
  ) into v;
  return v;
end $$;

grant execute on function public.lc_company_home(bigint) to authenticated;
grant execute on function public.lc_event_tz(bigint) to authenticated;
revoke all on function public.lc_team_names(bigint) from public, anon;
grant execute on function public.lc_team_names(bigint) to authenticated;

