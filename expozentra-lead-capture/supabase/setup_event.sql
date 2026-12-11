-- =====================================================================
-- Turn on lead capture for one of your portal events.
-- Run in Supabase → SQL Editor after `npx supabase db push`.
-- Change the event id (from your events table) and the settings below.
-- =====================================================================

-- 1. Event settings
insert into public.lc_event_settings (event_id, settings) values (
  7,                                    -- ← your events.id (e.g. 7 = Expo Lahore 2026)
  jsonb_build_object(
    'enabled', true,
    'default_country_code', '92',       -- digits only: 92 Pakistan, 971 UAE, 966 Saudi Arabia
    'consent_text_version', '2026-11-v1',
    'require_capture_consent', true,
    'retention_days_card_images', 180,
    'ocr_language_hints', jsonb_build_array('en', 'ar', 'ur')
  ))
on conflict (event_id) do update set settings = excluded.settings, updated_at = now();

-- 2. (Optional) badge QR format, if your visitor badges carry a QR code.
--    Example: badges print "EXZ-000123". See README for other formats.
-- insert into public.lc_qr_formats (event_id, name, format_type, config, match_on)
-- values (7, 'Printed badge', 'prefix_id', '{"prefix":"EXZ-"}', 'qr_reference');

-- 3. (Optional) visitors, if you have a registration list. consent_status = 'granted'
--    means exhibitors who scan the badge receive the visitor's details.
-- insert into public.lc_event_visitors (event_id, registration_reference, qr_reference, full_name, company_name, job_title, email, phone, country, consent_status)
-- values (7, 'REG-1001', '000123', 'Sara Ahmed', 'Beta Energy', 'Procurement Manager', 'sara@beta.ae', '+971501234567', 'UAE', 'granted');

-- 4. (Optional) products shown as "Product interest" chips for one company
-- insert into public.lc_company_settings (company_id, settings)
-- values (2, '{"products":["Solar panels","Inverters","Batteries"]}')
-- on conflict (company_id) do update set settings = excluded.settings;

-- ---------------------------------------------------------------------
-- Checks: who can do what?
-- ---------------------------------------------------------------------
-- Companies linked to this event (companies.event_id must match events.event_key, slug or id):
select c.id, c.name, c.event_id
from public.companies c
where c.event_id = any(public.lc_event_keys(7))
order by c.name
limit 20;

-- company_users roles in use (edit lc_map_company_role() if yours differ):
select role, public.lc_map_company_role(role) as lead_capture_role, count(*)
from public.company_users group by role order by count(*) desc;
