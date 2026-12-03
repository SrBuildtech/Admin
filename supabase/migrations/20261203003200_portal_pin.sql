begin;

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

create table erp_access.portal_pins (
  session_id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  pin_hash text not null,
  unlock_hashes bytea[] not null default '{}',
  failures integer not null default 0,
  retry_at timestamptz
);
alter table erp_access.portal_pins enable row level security;
revoke all on erp_access.portal_pins from public,anon,authenticated;

create function erp_access.portal_tab_hash() returns bytea
language sql stable set search_path = '' as $$
  select case when token ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    then sha256(convert_to(token,'UTF8')) end
  from (select nullif(current_setting('request.headers',true),'')::jsonb->>'x-erp-unlock' as token) header
$$;

create function erp_access.portal_pin_locked() returns boolean
language sql stable set search_path = '' as $$
  select exists(
    select from erp_access.portal_pins p
    where p.session_id = nullif(auth.jwt()->>'session_id','')::uuid and p.user_id=auth.uid()
      and not coalesce(erp_access.portal_tab_hash()=any(p.unlock_hashes),false)
  )
$$;

create function public.erp_portal_pin(operation text, pin text default null, next_pin text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare session_key uuid := nullif(auth.jwt()->>'session_id','')::uuid;
declare tab_hash bytea := erp_access.portal_tab_hash();
declare saved erp_access.portal_pins;
declare enabled boolean;
declare locked boolean;
declare now_at timestamptz;
declare retry_time timestamptz;
declare failures_count integer;
declare message text;
begin
  if operation is null or operation not in ('status','enable','unlock','lock','change','remove') then
    raise exception 'Invalid PIN operation';
  end if;
  if session_key is null or not exists(select from erp_access.members m
      where m.user_id=auth.uid() and m.active and m.email=erp_access.verified_email()) then
    if operation='status' then return jsonb_build_object('enabled',false,'locked',false); end if;
    raise exception 'An active Google session is required';
  end if;

  if operation<>'status' then
    perform pg_advisory_xact_lock(hashtextextended(session_key::text,5329));
  end if;
  now_at := clock_timestamp();
  select * into saved from erp_access.portal_pins p where p.session_id=session_key and p.user_id=auth.uid();
  enabled := found;
  locked := enabled and not coalesce(tab_hash=any(saved.unlock_hashes),false);
  retry_time := case when saved.retry_at>now_at then saved.retry_at end;

  if operation='status' then
    return jsonb_build_object('enabled',enabled,'locked',locked,'retry_at',retry_time);
  end if;
  if tab_hash is null then raise exception 'Open the portal in your browser to use a PIN'; end if;

  if operation='enable' then
    if enabled then raise exception 'PIN lock is already on'; end if;
    if next_pin is null or next_pin !~ '^[0-9]{6}$' then raise exception 'Enter exactly six digits'; end if;
    insert into erp_access.portal_pins(session_id,user_id,pin_hash,unlock_hashes)
    values(session_key,auth.uid(),extensions.crypt(next_pin,extensions.gen_salt('bf',11)),array[tab_hash]);
  elsif not enabled then
    raise exception 'PIN lock is off for this Google session';
  elsif operation='lock' then
    update erp_access.portal_pins set unlock_hashes='{}' where session_id=session_key and tab_hash=any(unlock_hashes);
  else
    if operation in ('change','remove') and locked then raise exception 'Unlock this tab first'; end if;
    if operation='change' and (next_pin is null or next_pin !~ '^[0-9]{6}$') then
      raise exception 'Enter exactly six digits for the new PIN';
    end if;
    if retry_time is not null then
      message := 'Too many attempts. Try again in 15 minutes or sign in with Google.';
    elsif pin is null or pin !~ '^[0-9]{6}$' or extensions.crypt(pin,saved.pin_hash) is distinct from saved.pin_hash then
      failures_count := case when saved.retry_at is not null then 1 else saved.failures+1 end;
      retry_time := case when failures_count>=5 then now_at+interval '15 minutes' end;
      update erp_access.portal_pins set failures=failures_count,retry_at=retry_time,
        unlock_hashes=case when retry_time is not null then '{}' else unlock_hashes end where session_id=session_key;
      message := case when retry_time is not null then 'Too many attempts. Try again in 15 minutes or sign in with Google.'
        else 'That PIN is incorrect.' end;
    elsif operation='remove' then
      delete from erp_access.portal_pins where session_id=session_key;
    else
      update erp_access.portal_pins set
        unlock_hashes=case when operation='change' then array[tab_hash]
          else (array_prepend(tab_hash,array_remove(unlock_hashes,tab_hash)))[1:128] end,
        failures=0,retry_at=null,
        pin_hash=case when operation='change' then extensions.crypt(next_pin,extensions.gen_salt('bf',11))
          else pin_hash end where session_id=session_key;
    end if;
  end if;

  select * into saved from erp_access.portal_pins p where p.session_id=session_key and p.user_id=auth.uid();
  enabled := found;
  return jsonb_build_object('enabled',enabled,
    'locked',enabled and not coalesce(tab_hash=any(saved.unlock_hashes),false),
    'retry_at',case when saved.retry_at>now_at then saved.retry_at end,'message',message);
end
$$;

revoke all on function erp_access.portal_tab_hash(),erp_access.portal_pin_locked(),public.erp_portal_pin(text,text,text)
  from public,anon,authenticated;
grant execute on function public.erp_portal_pin(text,text,text) to authenticated;

create or replace function public.erp_has_permission(permission text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select permission = any(
      case when r.kind = 'owner' then erp_access.catalog()
      else erp_access.effective(r.permissions,m.grants,m.denials) end
    )
    from erp_access.members m join erp_access.roles r on r.id=m.role_id
    where m.user_id=auth.uid() and m.active and m.email=erp_access.verified_email()
      and not erp_access.portal_pin_locked()
  ),false)
$$;

create or replace function public.erp_session() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare result jsonb;
begin
  if erp_access.portal_pin_locked() then return null; end if;
  select jsonb_build_object('email',m.email,'role',r.name,'owner',r.kind='owner',
    'permissions',case when r.kind='owner' then erp_access.catalog() else erp_access.effective(r.permissions,m.grants,m.denials) end)
  into result from erp_access.members m join erp_access.roles r on r.id=m.role_id
  where m.user_id=auth.uid() and m.active and m.email=erp_access.verified_email();
  if result is not null and auth.jwt()->>'session_id' is not null then
    insert into erp_access.audit(actor,action,target) values(auth.uid(),'session.opened',auth.jwt()->>'session_id')
    on conflict do nothing;
  end if;
  return result;
end
$$;

commit;
