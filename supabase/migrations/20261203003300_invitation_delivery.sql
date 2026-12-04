begin;

alter table erp_access.invitations
  add column display_name text not null default '' check(length(display_name)<=120),
  add column mail_sent_at timestamptz,
  alter column expires_at set default (now()+interval '3 days');
alter table erp_access.members add column display_name text not null default '' check(length(display_name)<=120);
update erp_access.invitations set expires_at=expires_at-interval '4 days' where state='pending' and expires_at>now();

create or replace function public.erp_accept_invitation(invite_token uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare invite erp_access.invitations;
begin
  perform pg_advisory_xact_lock(42019);
  select * into invite from erp_access.invitations where token=invite_token and state='pending' and expires_at>now();
  if not found or erp_access.verified_email() is distinct from invite.email then
    raise exception 'This invitation is invalid, expired, or belongs to a different Google account.';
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

create or replace function public.erp_access_directory() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare manages_users boolean := public.erp_has_permission('access.manage_users');
declare manages_roles boolean := public.erp_has_permission('access.manage_roles');
declare reads_audit boolean := public.erp_has_permission('access.view_audit');
begin
  if not (manages_users or manages_roles or reads_audit) then raise exception 'Access denied'; end if;
  return jsonb_build_object(
    'roles',case when manages_users or manages_roles then (select coalesce(jsonb_agg(to_jsonb(r) order by lower(r.name),r.name),'[]') from erp_access.roles r) else '[]' end,
    'members',case when manages_users then (select coalesce(jsonb_agg(to_jsonb(m) order by lower(coalesce(nullif(m.display_name,''),m.email)),m.email),'[]') from erp_access.members m) else '[]' end,
    'invitations',case when manages_users then (select coalesce(jsonb_agg((to_jsonb(i)-'token') order by lower(coalesce(nullif(i.display_name,''),i.email)),i.email),'[]') from erp_access.invitations i where i.state='pending' and i.expires_at>now()) else '[]' end,
    'audit',case when reads_audit then (select coalesce(jsonb_agg(to_jsonb(a) order by a.id desc),'[]') from (
      select a.*, u.email as actor_email from erp_access.audit a join auth.users u on u.id=a.actor order by a.id desc limit 100
    ) a) else '[]' end
  );
end
$$;

create or replace function public.erp_change_access(operation text, payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  caller_session jsonb;
  scope text[];
  owner_account boolean;
  key uuid := (payload->>'id')::uuid;
  role_key uuid := (payload->>'role_id')::uuid;
  extras text[] := array(select jsonb_array_elements_text(coalesce(payload->'grants','[]')));
  blocked_permissions text[] := array(select jsonb_array_elements_text(coalesce(payload->'denials','[]')));
  selected_permissions text[] := array(select jsonb_array_elements_text(coalesce(payload->'permissions','[]')));
  address text := lower(trim(payload->>'email'));
  display_name_value text := trim(coalesce(payload->>'display_name',''));
  member erp_access.members;
  invite erp_access.invitations;
  previous_role erp_access.roles;
  summary jsonb := '{}';
  result jsonb := '{}';
begin
  perform pg_advisory_xact_lock(42019);
  caller_session := public.erp_session();
  scope := array(select jsonb_array_elements_text(caller_session->'permissions'));
  owner_account := coalesce((caller_session->>'owner')::boolean,false);
  if not ((extras || blocked_permissions || selected_permissions) <@ erp_access.catalog()) then
    raise exception 'Unknown permission';
  end if;
  if operation in ('role.save','role.delete') then
    if not ('access.manage_roles'=any(scope)) then raise exception 'Access denied'; end if;
    if not (selected_permissions <@ scope) then raise exception 'You can delegate only permissions you hold'; end if;
    if selected_permissions && array['access.manage_users','access.manage_roles','access.manage_admins']
        and not ('access.manage_admins'=any(scope)) then
      raise exception 'Managing administrators requires explicit permission';
    end if;
    if key is not null then
      select * into strict previous_role from erp_access.roles where id=key;
      if previous_role.kind<>'custom' then raise exception 'Built-in roles are protected'; end if;
      perform erp_access.check_scope(key,'{}','{}',scope);
      if not owner_account and exists(select 1 from erp_access.members where role_id=key) then
        raise exception 'Only the Super Admin can change a role assigned to a member';
      end if;
      if not owner_account and exists(select 1 from erp_access.invitations where role_id=key and state='pending') then
        raise exception 'Only the Super Admin can change a role used by an invitation';
      end if;
    end if;
    if operation='role.delete' then
      if key is null then raise exception 'Select a role'; end if;
      if exists(select 1 from erp_access.members where role_id=key)
        or exists(select 1 from erp_access.invitations where role_id=key and state='pending' and expires_at>now()) then
        raise exception 'Reassign members and revoke pending invitations before deleting this role';
      end if;
      delete from erp_access.invitations where role_id=key;
      delete from erp_access.roles where id=key;
      summary := to_jsonb(previous_role);
    elsif key is null then
      insert into erp_access.roles(name,permissions) values(trim(payload->>'name'),selected_permissions) returning id into key;
    else
      update erp_access.roles set name=trim(payload->>'name'),permissions=selected_permissions where id=key;
    end if;
    if operation='role.save' then
      summary := jsonb_build_object('name',trim(payload->>'name'),'permissions',selected_permissions);
    end if;
  elsif operation in ('invitation.create','invitation.revoke','member.update') then
    if not ('access.manage_users'=any(scope)) then raise exception 'Access denied'; end if;
    if operation='invitation.create' then
      if address is null or length(address)>254 or address !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' then
        raise exception 'Enter a valid Google account email';
      end if;
      if length(display_name_value)>120 then raise exception 'Use a name of up to 120 characters'; end if;
      perform erp_access.check_scope(role_key,extras,blocked_permissions,scope);
      if not (extras <@ scope) then raise exception 'You can delegate only permissions you hold'; end if;
      if exists(select 1 from erp_access.members where email=address) then raise exception 'This email already has a membership'; end if;
      update erp_access.invitations set state='revoked' where email=address and state='pending' and expires_at<=now();
      insert into erp_access.invitations(email,role_id,grants,denials,created_by,display_name)
        values(address,role_key,extras,blocked_permissions,caller,display_name_value) returning * into invite;
      key := invite.id;
      result := jsonb_build_object('id',invite.id,'token',invite.token,'email',address);
      summary := jsonb_build_object('email',address,'display_name',display_name_value,'role_id',role_key,'grants',extras,'denials',blocked_permissions);
    elsif operation='invitation.revoke' then
      select * into strict invite from erp_access.invitations where id=key and state='pending';
      perform erp_access.check_scope(invite.role_id,invite.grants,invite.denials,scope);
      update erp_access.invitations set state='revoked' where id=key;
      summary := jsonb_build_object('email',invite.email);
    else
      if key=caller then raise exception 'You cannot change your own membership'; end if;
      select * into strict member from erp_access.members where user_id=key;
      perform erp_access.check_scope(member.role_id,member.grants,member.denials,scope);
      perform erp_access.check_scope(role_key,extras,blocked_permissions,scope);
      if not (extras <@ scope) then raise exception 'You can delegate only permissions you hold'; end if;
      update erp_access.members set role_id=role_key,grants=extras,denials=blocked_permissions,
        active=coalesce((payload->>'active')::boolean,member.active) where user_id=key;
      summary := jsonb_build_object('email',member.email,'before',to_jsonb(member),
        'after',(select to_jsonb(m) from erp_access.members m where m.user_id=key));
    end if;
  else
    raise exception 'Unknown operation';
  end if;
  insert into erp_access.audit(actor,action,target,details) values(caller,operation,key::text,summary);
  return result;
end
$$;

create function public.erp_invitation_email(invitation_id uuid, mark_sent boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare invite erp_access.invitations;
declare chosen erp_access.roles;
declare scope text[];
begin
  if not public.erp_has_permission('access.manage_users') then raise exception 'Access denied'; end if;
  select * into invite from erp_access.invitations where id=invitation_id and state='pending'
    and expires_at>now() and created_by=auth.uid();
  if not found then raise exception 'Invitation is expired or unavailable'; end if;
  select * into strict chosen from erp_access.roles where id=invite.role_id;
  scope := array(select jsonb_array_elements_text(public.erp_session()->'permissions'));
  perform erp_access.check_scope(invite.role_id,invite.grants,invite.denials,scope);
  if mark_sent then
    update erp_access.invitations set mail_sent_at=coalesce(mail_sent_at,now()) where id=invite.id;
    return jsonb_build_object('sent',true);
  end if;
  return jsonb_build_object('name',invite.display_name,'email',invite.email,'token',invite.token,
    'expires_at',invite.expires_at,'sent',invite.mail_sent_at is not null,'role',chosen.name,
    'permissions',erp_access.effective(chosen.permissions,invite.grants,invite.denials));
end
$$;
revoke all on function public.erp_invitation_email(uuid,boolean) from public,anon,authenticated;
grant execute on function public.erp_invitation_email(uuid,boolean) to authenticated;
commit;
