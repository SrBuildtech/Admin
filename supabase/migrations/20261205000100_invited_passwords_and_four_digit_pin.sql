begin;

-- Existing hashes keep their original length until the user changes their PIN.
alter table erp_access.portal_pins add column digits smallint not null default 6 check (digits in (4,6));
alter table erp_access.portal_pins alter column digits set default 4;

create or replace function erp_access.verified_email() returns text
language sql stable set search_path = '' as $$
  select lower(u.email) from auth.users u
  where u.id=auth.uid() and u.email_confirmed_at is not null
    and (
      -- Require a completed confirmation challenge for password-only identities.
      (u.confirmation_sent_at is not null and u.email_confirmed_at >= u.confirmation_sent_at
        and exists(select from auth.identities i where i.user_id=u.id and i.provider='email'
          and lower(i.identity_data->>'email')=lower(u.email)))
      or exists(select from auth.identities i where i.user_id=u.id and i.provider='google'
        and lower(i.identity_data->>'email')=lower(u.email) and i.identity_data->>'email_verified'='true')
    )
$$;

create function public.erp_password_login_available() returns boolean
language sql immutable set search_path = '' as $$ select true $$;

-- Check a submitted address without disclosing the invitation's recipient.
create function public.erp_invitation_matches(invite_token uuid, address text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select from erp_access.invitations
    where token=invite_token and state='pending' and expires_at>now() and email=lower(trim(address)))
$$;
revoke all on function public.erp_password_login_available(),public.erp_invitation_matches(uuid,text) from public,anon,authenticated;
grant execute on function public.erp_password_login_available(),public.erp_invitation_matches(uuid,text) to anon,authenticated;

create or replace function public.erp_accept_invitation(invite_token uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare invite erp_access.invitations;
begin
  perform pg_advisory_xact_lock(42019);
  select * into invite from erp_access.invitations where token=invite_token and state='pending' and expires_at>now();
  if not found or erp_access.verified_email() is distinct from invite.email then
    raise exception 'This invitation is invalid, expired, or belongs to a different email address.';
  end if;
  if exists(select 1 from erp_access.members where user_id=auth.uid() or email=invite.email) then
    raise exception 'This account already has a membership. Ask an administrator to review your access.';
  end if;
  insert into erp_access.members(user_id,email,role_id,grants,denials,display_name)
    values(auth.uid(),invite.email,invite.role_id,invite.grants,invite.denials,invite.display_name);
  update erp_access.invitations set state='accepted' where id=invite.id;
  insert into erp_access.audit(actor,action,target) values(auth.uid(),'invitation.accepted',invite.id::text);
end
$$;

create or replace function public.erp_portal_pin(operation text, pin text default null, next_pin text default null)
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
    raise exception 'An active portal session is required';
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
    return jsonb_build_object('enabled',enabled,'locked',locked,'retry_at',retry_time,'digits',coalesce(saved.digits,4));
  end if;
  if tab_hash is null then raise exception 'Open the portal in your browser to use a PIN'; end if;

  if operation='enable' then
    if enabled then raise exception 'PIN lock is already on'; end if;
    if next_pin is null or next_pin !~ '^[0-9]{4}$' then raise exception 'Enter exactly four digits'; end if;
    insert into erp_access.portal_pins(session_id,user_id,pin_hash,unlock_hashes)
    values(session_key,auth.uid(),extensions.crypt(next_pin,extensions.gen_salt('bf',11)),array[tab_hash]);
  elsif not enabled then
    raise exception 'PIN lock is off for this browser session';
  elsif operation='lock' then
    update erp_access.portal_pins set unlock_hashes='{}' where session_id=session_key and tab_hash=any(unlock_hashes);
  else
    if operation in ('change','remove') and locked then raise exception 'Unlock this tab first'; end if;
    if operation='change' and (next_pin is null or next_pin !~ '^[0-9]{4}$') then
      raise exception 'Enter exactly four digits for the new PIN';
    end if;
    if retry_time is not null then
      message := 'Too many attempts. Try again in 15 minutes or sign in again.';
    elsif pin is null or pin !~ ('^[0-9]{'||saved.digits||'}$') or extensions.crypt(pin,saved.pin_hash) is distinct from saved.pin_hash then
      failures_count := case when saved.retry_at is not null then 1 else saved.failures+1 end;
      retry_time := case when failures_count>=5 then now_at+interval '15 minutes' end;
      update erp_access.portal_pins set failures=failures_count,retry_at=retry_time,
        unlock_hashes=case when retry_time is not null then '{}' else unlock_hashes end where session_id=session_key;
      message := case when retry_time is not null then 'Too many attempts. Try again in 15 minutes or sign in again.'
        else 'That PIN is incorrect.' end;
    elsif operation='remove' then
      delete from erp_access.portal_pins where session_id=session_key;
    else
      update erp_access.portal_pins set
        unlock_hashes=case when operation='change' then array[tab_hash]
          else (array_prepend(tab_hash,array_remove(unlock_hashes,tab_hash)))[1:128] end,
        failures=0,retry_at=null,
        digits=case when operation='change' then 4 else digits end,
        pin_hash=case when operation='change' then extensions.crypt(next_pin,extensions.gen_salt('bf',11))
          else pin_hash end where session_id=session_key;
    end if;
  end if;

  select * into saved from erp_access.portal_pins p where p.session_id=session_key and p.user_id=auth.uid();
  enabled := found;
  return jsonb_build_object('enabled',enabled,
    'locked',enabled and not coalesce(tab_hash=any(saved.unlock_hashes),false),
    'digits',coalesce(saved.digits,4),'retry_at',case when saved.retry_at>now_at then saved.retry_at end,'message',message);
end
$$;

commit;
