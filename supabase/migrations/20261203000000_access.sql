begin;
create schema erp_access;
revoke all on schema erp_access from public, anon, authenticated;
create table erp_access.roles (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 60),
  kind text not null default 'custom' check (kind in ('owner','admin','preset','custom')),
  permissions text[] not null default '{}'
);
create unique index role_names on erp_access.roles(lower(name));
create unique index owner_role on erp_access.roles(kind) where kind = 'owner';
create table erp_access.members (
  user_id uuid primary key references auth.users(id) on delete restrict,
  email text not null unique,
  role_id uuid not null references erp_access.roles(id),
  grants text[] not null default '{}',
  denials text[] not null default '{}',
  active boolean not null default true
);
create table erp_access.invitations (
  id uuid primary key default gen_random_uuid(),
  token uuid unique not null default gen_random_uuid(),
  email text not null,
  role_id uuid not null references erp_access.roles(id),
  grants text[] not null default '{}',
  denials text[] not null default '{}',
  created_by uuid not null references auth.users(id),
  expires_at timestamptz not null default (now() + interval '7 days'),
  state text not null default 'pending' check (state in ('pending','accepted','revoked'))
);
create unique index pending_email on erp_access.invitations(email) where state = 'pending';
create table erp_access.audit (
  id bigint generated always as identity primary key,
  actor uuid not null references auth.users(id),
  action text not null,
  target text,
  details jsonb not null default '{}',
  occurred_at timestamptz not null default now()
);
create unique index login_session on erp_access.audit(actor,target) where action = 'session.opened';
alter table erp_access.roles enable row level security;
alter table erp_access.members enable row level security;
alter table erp_access.invitations enable row level security;
alter table erp_access.audit enable row level security;

insert into erp_access.roles(name,kind,permissions) values
('Super Admin','owner','{}'),
('Admin','admin','{dashboard.view}'),
('Manager','preset','{dashboard.view,inventory.view,customers.view,vendors.view,sales.view,purchases.view,reports.view}'),
('Accountant','preset','{sales.view,purchases.view,payments.view,payments.manage_payments,expenses.view,reports.view}'),
('Salesperson','preset','{sales.view,sales.create,customers.view,customers.create}'),
('Inventory Manager','preset','{inventory.view,inventory.create,inventory.edit,purchases.view,purchases.approve,reorders.view,reorders.edit}');

create function erp_access.catalog() returns text[] language sql immutable set search_path = '' as $$
  select array(
    select module || '.' || action
    from unnest(array['dashboard','inventory','sales','customers','vendors','purchases','reorders','payments','expenses','delivery','reports','hr','excel','settings']) module
    cross join unnest(array['view','create','edit','archive','export','print','approve','manage_payments','view_purchase_prices','view_profit']) action
    union all select unnest(array['access.manage_users','access.manage_roles','access.manage_admins','access.view_audit'])
  )
$$;

create function erp_access.effective(base text[], extra text[], denied text[]) returns text[]
language sql immutable set search_path = '' as $$
  select array(select distinct p from unnest(base || extra) p where not (p = any(denied)) order by p)
$$;

create function erp_access.verified_email() returns text language sql stable set search_path = '' as $$
  select lower(u.email) from auth.users u
  where u.id = auth.uid() and u.email_confirmed_at is not null
    and exists (select 1 from auth.identities i where i.user_id = u.id and i.provider = 'google'
      and lower(i.identity_data->>'email') = lower(u.email)
      and i.identity_data->>'email_verified' = 'true')
$$;

create function public.erp_has_permission(permission text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select permission = any(
      case when r.kind = 'owner' then erp_access.catalog()
      else erp_access.effective(r.permissions,m.grants,m.denials) end
    )
    from erp_access.members m join erp_access.roles r on r.id=m.role_id
    where m.user_id=auth.uid() and m.active and m.email=erp_access.verified_email()
  ),false)
$$;

create function public.erp_session() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare result jsonb;
begin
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

create function public.erp_accept_invitation(invite_token uuid) returns void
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
  insert into erp_access.members(user_id,email,role_id,grants,denials)
    values(auth.uid(),invite.email,invite.role_id,invite.grants,invite.denials);
  update erp_access.invitations set state='accepted' where id=invite.id;
  insert into erp_access.audit(actor,action,target) values(auth.uid(),'invitation.accepted',invite.id::text);
end
$$;

create function public.erp_access_directory() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare manages_users boolean := public.erp_has_permission('access.manage_users');
declare manages_roles boolean := public.erp_has_permission('access.manage_roles');
declare reads_audit boolean := public.erp_has_permission('access.view_audit');
begin
  if not (manages_users or manages_roles or reads_audit) then raise exception 'Access denied'; end if;
  return jsonb_build_object(
    'roles',case when manages_users or manages_roles then (select coalesce(jsonb_agg(to_jsonb(r) order by r.name),'[]') from erp_access.roles r) else '[]' end,
    'members',case when manages_users then (select coalesce(jsonb_agg(to_jsonb(m) order by m.email),'[]') from erp_access.members m) else '[]' end,
    'invitations',case when manages_users then (select coalesce(jsonb_agg((to_jsonb(i)-'token') order by i.expires_at desc),'[]') from erp_access.invitations i where i.state='pending') else '[]' end,
    'audit',case when reads_audit then (select coalesce(jsonb_agg(to_jsonb(a) order by a.id desc),'[]') from (
      select a.*, u.email as actor_email from erp_access.audit a join auth.users u on u.id=a.actor order by a.id desc limit 100
    ) a) else '[]' end
  );
end
$$;

create function erp_access.check_scope(role_key uuid, extras text[], denials text[], caller_scope text[])
returns void language plpgsql set search_path = '' as $$
declare target_role erp_access.roles;
begin
  select * into strict target_role from erp_access.roles where id=role_key;
  if target_role.kind='owner' then raise exception 'The Super Admin account is protected'; end if;
  if (target_role.kind='admin' or erp_access.effective(target_role.permissions,extras,denials)
      && array['access.manage_users','access.manage_roles','access.manage_admins'])
      and not ('access.manage_admins'=any(caller_scope)) then
    raise exception 'Managing administrators requires explicit permission';
  end if;
  if not (erp_access.effective(target_role.permissions,extras,denials) <@ caller_scope) then
    raise exception 'You can delegate only permissions you hold';
  end if;
end
$$;

create function public.erp_change_access(operation text, payload jsonb) returns jsonb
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
      perform erp_access.check_scope(role_key,extras,blocked_permissions,scope);
      if not (extras <@ scope) then raise exception 'You can delegate only permissions you hold'; end if;
      if exists(select 1 from erp_access.members where email=address) then raise exception 'This email already has a membership'; end if;
      update erp_access.invitations set state='revoked' where email=address and state='pending' and expires_at<=now();
      insert into erp_access.invitations(email,role_id,grants,denials,created_by)
        values(address,role_key,extras,blocked_permissions,caller) returning * into invite;
      key := invite.id;
      result := jsonb_build_object('token',invite.token,'email',address);
      summary := jsonb_build_object('email',address,'role_id',role_key,'grants',extras,'denials',blocked_permissions);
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

-- Execute this function with the database administrator role only.
create function erp_access.bootstrap_owner(owner_email text) returns uuid
language plpgsql set search_path = '' as $$
declare owner_id uuid;
begin
  perform pg_advisory_xact_lock(42019);
  if exists(select 1 from erp_access.members m join erp_access.roles r on r.id=m.role_id where r.kind='owner') then
    raise exception 'The Super Admin account is already configured';
  end if;
  select u.id into strict owner_id from auth.users u
    where lower(u.email)=lower(trim(owner_email)) and u.email_confirmed_at is not null
    and exists(select 1 from auth.identities i where i.user_id=u.id and i.provider='google'
      and lower(i.identity_data->>'email')=lower(u.email) and i.identity_data->>'email_verified'='true');
  insert into erp_access.members(user_id,email,role_id)
    select owner_id,lower(trim(owner_email)),id from erp_access.roles where kind='owner';
  insert into erp_access.audit(actor,action,target) values(owner_id,'owner.bootstrapped',owner_id::text);
  return owner_id;
end
$$;

revoke all on all tables in schema erp_access from public, anon, authenticated;
revoke execute on all functions in schema erp_access from public, anon, authenticated;
revoke execute on function public.erp_has_permission(text), public.erp_session(),
  public.erp_accept_invitation(uuid), public.erp_access_directory(),public.erp_change_access(text,jsonb)
  from public, anon, authenticated;
grant execute on function public.erp_has_permission(text), public.erp_session(),
  public.erp_accept_invitation(uuid), public.erp_access_directory(),public.erp_change_access(text,jsonb)
  to authenticated;
commit;
