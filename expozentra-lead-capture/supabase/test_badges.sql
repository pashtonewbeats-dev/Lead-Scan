-- =====================================================================
-- Test badges for "Expozentra test badges - print sheet.pdf".
-- Run in Supabase → SQL Editor. Safe to run more than once.
-- Loads into the event your test booth belongs to (change the name below).
-- =====================================================================

-- 1. One badge format: finds "EXZ-<id>" anywhere in the code, so it covers
--    a plain QR (#1), a Code 128 barcode (#6) and a link like
--    https://app.expozentra.com/badge/EXZ-TEST-000105 (#5).
insert into public.lc_qr_formats (event_id, name, format_type, config, match_on, priority)
select e.id, 'ExpoZentra badge ID', 'regex', '{"pattern":"EXZ-([A-Za-z0-9-]+)","group":1}'::jsonb, 'qr_reference', 10
from public.events e
where e.name = 'UAE International Trade Expo 2027'
  and not exists (select 1 from public.lc_qr_formats f where f.event_id = e.id and f.name = 'ExpoZentra badge ID');

-- 2. The six test visitors (qr_reference = the badge ID without "EXZ-").
--    consent_status 'granted' = exhibitors who scan the badge get the details.
insert into public.lc_event_visitors
  (event_id, registration_reference, qr_reference, full_name, job_title, company_name, email, phone, country, consent_status)
select e.id, v.reg, v.ref, v.name, v.title, v.company, v.email, v.phone, v.country, 'granted'
from public.events e
cross join (values
  ('REG-TEST-000101', 'TEST-000101', 'Ayesha Khan', 'Procurement Manager', 'Test Traders Pvt Ltd',   'ayesha.khan@example.com', '+92-300-0000101',  'Pakistan'),
  ('REG-TEST-000102', 'TEST-000102', 'Bilal Ahmed', 'Operations Head',     'Sample Cooling Co.',     'bilal.ahmed@example.com', '+92-321-0000102',  'Pakistan'),
  ('REG-TEST-000103', 'TEST-000103', 'Sara Malik',  'Purchase Officer',    'Demo HVAC Solutions',    'sara.malik@example.com',  '+971-50-0000103',  'UAE'),
  ('REG-TEST-000104', 'TEST-000104', 'Omar Farooq', 'Director',            'Placeholder Industries', 'omar.farooq@example.com', '+974-5000-0104',   'Qatar'),
  ('REG-TEST-000105', 'TEST-000105', 'Hina Raza',   'Project Engineer',    'Mock Builders',          'hina.raza@example.com',   '+92-300-0000105',  'Pakistan'),
  ('REG-TEST-000106', 'TEST-000106', 'Usman Tariq', 'Sales Lead',          'Trial Refrigeration',    'usman.tariq@example.com', '+92-300-0000106',  'Pakistan')
) as v(reg, ref, name, title, company, email, phone, country)
where e.name = 'UAE International Trade Expo 2027'
  and not exists (select 1 from public.lc_event_visitors x where x.event_id = e.id and x.qr_reference = v.ref);

-- Check: expect formats >= 1 and visitors >= 6
select (select count(*) from public.lc_qr_formats f join public.events e on e.id = f.event_id
        where e.name = 'UAE International Trade Expo 2027') as formats,
       (select count(*) from public.lc_event_visitors v join public.events e on e.id = v.event_id
        where e.name = 'UAE International Trade Expo 2027' and v.qr_reference like 'TEST-%') as visitors;
