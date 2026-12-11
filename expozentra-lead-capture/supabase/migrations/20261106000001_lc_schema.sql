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
