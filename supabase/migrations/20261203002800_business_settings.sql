begin;

create table erp_billing.business_settings (
  singleton boolean primary key default true check (singleton),
  trading_name text not null default '' check (length(trading_name) <= 150),
  warehouse_id uuid references erp_fulfil.warehouses,
  revision uuid not null default gen_random_uuid()
);
alter table erp_billing.business_settings enable row level security;
revoke all on erp_billing.business_settings from public, anon, authenticated;
insert into erp_billing.business_settings default values;

create function erp_billing.next_invoice_number() returns bigint
language sql volatile set search_path = '' as $$
  select greatest(last_value + case when is_called then 1 else 0 end,
    coalesce((select max(number) + 1 from erp_trade.invoices), 1))
  from erp_trade.invoices_number_seq
$$;
revoke all on function erp_billing.next_invoice_number() from public, anon, authenticated;

create function public.erp_business_settings() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.erp_has_permission('settings.view') then raise exception 'Access denied'; end if;
  return (select jsonb_build_object('trading_name', s.trading_name, 'warehouse_id', s.warehouse_id,
    'revision', s.revision, 'next_invoice_number', erp_billing.next_invoice_number(), 'warehouses',
    (select jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'main', w.main) order by w.main desc, w.name)
      from erp_fulfil.warehouses w)) from erp_billing.business_settings s where s.singleton);
end
$$;

create function public.erp_business_settings_save(payload jsonb, expected_revision uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare name_value text := trim(coalesce(payload->>'trading_name',''));
declare location_value uuid := nullif(payload->>'warehouse_id','')::uuid;
declare next_value text := nullif(payload->>'next_invoice_number','');
declare current_settings erp_billing.business_settings;
begin
  if not (public.erp_has_permission('settings.view') and public.erp_has_permission('settings.edit')) then
    raise exception 'Access denied';
  end if;
  perform pg_advisory_xact_lock(42019);
  if not (public.erp_has_permission('settings.view') and public.erp_has_permission('settings.edit')) then
    raise exception 'Access denied';
  end if;
  if jsonb_typeof(payload) is distinct from 'object' or length(name_value)>150 then
    raise exception 'Enter valid business settings';
  end if;
  select * into strict current_settings from erp_billing.business_settings where singleton;
  if current_settings.revision is distinct from expected_revision then
    raise exception 'Business settings changed. Reload them before saving.';
  end if;
  if location_value is not null and not exists(select 1 from erp_fulfil.warehouses where id=location_value) then
    raise exception 'Select a valid warehouse';
  end if;
  if next_value is not null then
    if next_value !~ '^[1-9][0-9]{0,8}$' or next_value::bigint < erp_billing.next_invoice_number() then
      raise exception 'Choose an invoice number at or above the current next number, with at most nine digits';
    end if;
    execute format('alter sequence erp_trade.invoices_number_seq restart with %s', next_value::bigint);
  end if;
  if next_value is not null or (name_value,location_value) is distinct from (current_settings.trading_name,current_settings.warehouse_id) then
    update erp_billing.business_settings set trading_name=name_value,warehouse_id=location_value,revision=gen_random_uuid() where singleton;
    insert into erp_access.audit(actor,action,target) values(auth.uid(),'business.settings','business');
  end if;
  return public.erp_business_settings();
end
$$;

create function public.erp_inventory_default() returns uuid
language plpgsql stable security definer set search_path = '' as $$
begin
  if not (public.erp_has_permission('inventory.view') or public.erp_has_permission('inventory.edit')
    or public.erp_has_permission('sales.create') or public.erp_has_permission('purchases.approve')) then
    raise exception 'Access denied';
  end if;
  return (select warehouse_id from erp_billing.business_settings where singleton);
end
$$;

create function erp_billing.capture_branding() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.supplier_snapshot is not null then
    new.supplier_snapshot := new.supplier_snapshot || jsonb_build_object('trading_name',
      (select trading_name from erp_billing.business_settings where singleton));
  end if;
  return new;
end
$$;
create trigger billing_supplier_branding before insert on erp_trade.invoices
  for each row execute function erp_billing.capture_branding();

create or replace function erp_fulfil.capture_movement() returns trigger language plpgsql set search_path = '' as $$
begin
  new.warehouse_id := coalesce(new.warehouse_id, nullif(current_setting('erp_fulfil.location',true),'')::uuid,
    case when new.source in ('opening','receipt','invoice') then
      (select warehouse_id from erp_billing.business_settings where singleton) end,
    (select id from erp_fulfil.warehouses where main));
  perform erp_fulfil.apply_balance(new.warehouse_id,new.product_id,new.quantity);
  return new;
end
$$;

revoke all on function erp_billing.capture_branding(), public.erp_business_settings(),
  public.erp_business_settings_save(jsonb,uuid), public.erp_inventory_default() from public, anon, authenticated;
grant execute on function public.erp_business_settings(), public.erp_business_settings_save(jsonb,uuid),
  public.erp_inventory_default() to authenticated;
commit;
