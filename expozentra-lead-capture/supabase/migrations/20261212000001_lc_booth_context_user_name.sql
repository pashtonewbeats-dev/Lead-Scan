-- !!! SUPERSEDED by database/142-lead-scanning-autoscan.sql (16 Dec). Do NOT run this file again:
-- it replaces lc_booth_context with an older copy (no plan, no lead form, no organizer controls).

-- Add the signed-in person's first name to the booth context so the Home
-- greeting says "Good morning, Ahmed" instead of the email prefix.
-- Looked up like lc_team_names: the portal's company_users row for this
-- company (by user id or email), then team_members, then lc_staff.display_name.
create or replace function public.lc_booth_context(p_booth uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare b record; v_role text; v_email text; v_first text;
begin
  select bo.*, e.name as event_name, e.status as event_status, c.name as company_name,
         c.instance_id as company_instance, c.event_id as company_event,
         eb.logo_url as event_logo, eb.favicon_url as event_favicon
    into b
  from public.lc_booths bo
  join public.events e on e.id = bo.event_id
  join public.companies c on c.id = bo.company_id
  left join lateral (
    select logo_url, favicon_url
    from public.event_branding x
    where x.instance_id = bo.instance_id and x.event_id = bo.event_id::text
    order by x.updated_at desc nulls last
    limit 1
  ) eb on true
  where bo.id = p_booth;
  if not found or b.status <> 'active' then raise exception 'booth_not_active'; end if;
  if not public.lc_event_open(b.event_id) then raise exception 'event_not_open'; end if;

  v_role := public.lc_company_role(b.company_id);
  if v_role is null and public.lc_is_organizer(b.event_id) then v_role := 'organizer'; end if;
  if v_role is null then raise exception 'not_allowed'; end if;

  select lower(u.email::text) into v_email from auth.users u where u.id = auth.uid();

  select nullif(trim(cu.first_name), '') into v_first
  from public.company_users cu
  where cu.instance_id is not distinct from b.company_instance and cu.event_id = b.company_event
    and lower(trim(cu.company)) = lower(trim(b.company_name))
    and (cu.user_id = auth.uid() or lower(cu.email) = v_email)
    and nullif(trim(cu.first_name), '') is not null
  limit 1;

  if v_first is null then
    select nullif(trim(tm.first_name), '') into v_first
    from public.team_members tm
    where tm.instance_id = b.company_instance
      and (tm.user_id = auth.uid() or lower(tm.email) = v_email)
      and nullif(trim(tm.first_name), '') is not null
    limit 1;
  end if;

  if v_first is null then
    select split_part(nullif(trim(s.display_name), ''), ' ', 1) into v_first
    from public.lc_staff s
    where s.company_id = b.company_id and s.user_id = auth.uid()
    limit 1;
  end if;

  return jsonb_build_object(
    'booth_id', b.id, 'booth_number', b.booth_number, 'booth_name', b.booth_name,
    'event_id', b.event_id, 'event_name', b.event_name, 'event_status', b.event_status,
    'event_logo', b.event_logo, 'event_favicon', b.event_favicon,
    'instance_id', b.instance_id,
    'company_id', b.company_id, 'exhibitor_id', b.company_id, 'company_name', b.company_name,
    'role', v_role,
    'user_first_name', v_first,
    'event_settings', coalesce((select settings from public.lc_event_settings where event_id = b.event_id), '{}'::jsonb),
    'company_settings', coalesce((select settings from public.lc_company_settings where company_id = b.company_id), '{}'::jsonb)
  );
end $$;
