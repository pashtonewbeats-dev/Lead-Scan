-- Add the event's branding logo (event_branding.logo_url) to the booth context,
-- so the lead-scanning app can show the event's own logo instead of the ExpoZentra one.
-- event_branding is keyed by (instance_id, event_id); both are available on the booth.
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
    'event_logo', (select eb.logo_url from public.event_branding eb
                    where eb.instance_id = b.instance_id and eb.event_id = b.event_id::text
                    order by eb.updated_at desc nulls last limit 1),
    'instance_id', b.instance_id,
    'company_id', b.company_id, 'exhibitor_id', b.company_id, 'company_name', b.company_name,
    'role', v_role,
    'event_settings', coalesce((select settings from public.lc_event_settings where event_id = b.event_id), '{}'::jsonb),
    'company_settings', coalesce((select settings from public.lc_company_settings where company_id = b.company_id), '{}'::jsonb)
  );
end $$;
