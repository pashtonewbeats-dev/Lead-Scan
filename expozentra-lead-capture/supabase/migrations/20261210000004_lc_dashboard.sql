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
