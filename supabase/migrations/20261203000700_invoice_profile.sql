begin;
create schema erp_billing;
revoke all on schema erp_billing from public,anon,authenticated;

create table erp_billing.profile (
  singleton boolean primary key default true check(singleton),
  legal_name text not null check(length(legal_name) between 1 and 150),
  address text not null check(length(address) between 1 and 600),
  state_code text not null check(state_code ~ '^(0[1-9]|1[0-9]|2[0-4679]|3[0-8])$'),
  gstin text not null default '',
  phone text not null default '',
  email text not null default '',
  payment_days integer check(payment_days between 0 and 365),
  terms text not null default '',
  return_policy text not null default '',
  revision uuid not null default gen_random_uuid()
);
alter table erp_billing.profile enable row level security;
alter table erp_trade.products add column hsn_sac text not null default '' check(hsn_sac='' or hsn_sac ~ '^([0-9]{4}|[0-9]{6}|[0-9]{8})$');
alter table erp_trade.invoices add column supplier_snapshot jsonb;
alter table erp_trade.invoice_lines add column hsn_sac text not null default '';

create function erp_billing.valid_gstin(gstin text) returns boolean language plpgsql immutable set search_path = '' as $$
declare chars constant text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
declare total integer := 0;
declare value integer;
declare factor integer := 2;
declare position integer;
begin
  if gstin is null or gstin !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' then return false; end if;
  for position in reverse 14..1 loop
    value := (strpos(chars,substr(gstin,position,1))-1)*factor;
    total := total + value/36 + value%36;
    factor := 3-factor;
  end loop;
  return substr(chars,(36-total%36)%36+1,1)=right(gstin,1);
end
$$;

create function public.erp_billing_profile() returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not (public.erp_has_permission('settings.view') or public.erp_has_permission('sales.create')) then raise exception 'Access denied'; end if;
  return (select to_jsonb(p) from erp_billing.profile p where singleton);
end
$$;

create function public.erp_billing_save(payload jsonb, expected_revision uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare profile erp_billing.profile;
declare name_value text := trim(coalesce(payload->>'legal_name',''));
declare address_value text := trim(coalesce(payload->>'address',''));
declare state_value text := trim(coalesce(payload->>'state_code',''));
declare gstin_value text := upper(trim(coalesce(payload->>'gstin','')));
declare email_value text := lower(trim(coalesce(payload->>'email','')));
declare phone_value text := trim(coalesce(payload->>'phone',''));
declare terms_value text := trim(coalesce(payload->>'terms',''));
declare returns_value text := trim(coalesce(payload->>'return_policy',''));
declare days_value integer;
begin
  if not (public.erp_has_permission('settings.view') and public.erp_has_permission('settings.edit')) then raise exception 'Access denied'; end if;
  if jsonb_typeof(payload) is distinct from 'object' then raise exception 'Invalid supplier profile'; end if;
  if length(name_value) not between 1 and 150 or length(address_value) not between 1 and 600 then raise exception 'Enter the supplier legal name and address'; end if;
  if state_value !~ '^(0[1-9]|1[0-9]|2[0-4679]|3[0-8])$' then raise exception 'Select a valid GST state'; end if;
  if gstin_value<>'' and (not erp_billing.valid_gstin(gstin_value) or left(gstin_value,2)<>state_value) then
    raise exception 'Enter a valid GSTIN that matches the supplier state';
  end if;
  if email_value<>'' and (length(email_value)>254 or email_value !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$') then raise exception 'Enter a valid supplier email'; end if;
  if length(phone_value)>50 or length(terms_value)>1200 or length(returns_value)>1200 then raise exception 'Supplier contact details or terms exceed the maximum length'; end if;
  if nullif(payload->>'payment_days','') is not null then
    days_value := erp_trade.decimal_value(payload->>'payment_days',0,0,365)::integer;
  end if;
  perform pg_advisory_xact_lock(42019);
  if not (public.erp_has_permission('settings.view') and public.erp_has_permission('settings.edit')) then raise exception 'Access denied'; end if;
  select * into profile from erp_billing.profile where singleton;
  if profile.revision is distinct from expected_revision then raise exception 'The supplier profile changed. Reload settings before saving.'; end if;
  if found and (profile.legal_name,profile.address,profile.state_code,profile.gstin,profile.email,profile.phone,profile.terms,profile.return_policy,profile.payment_days)
    is not distinct from (name_value,address_value,state_value,gstin_value,email_value,phone_value,terms_value,returns_value,days_value) then
    return to_jsonb(profile);
  end if;
  insert into erp_billing.profile(legal_name,address,state_code,gstin,email,phone,terms,return_policy,payment_days)
    values(name_value,address_value,state_value,gstin_value,email_value,phone_value,terms_value,returns_value,days_value)
  on conflict(singleton) do update set legal_name=excluded.legal_name,address=excluded.address,state_code=excluded.state_code,
    gstin=excluded.gstin,email=excluded.email,phone=excluded.phone,terms=excluded.terms,return_policy=excluded.return_policy,
    payment_days=excluded.payment_days,revision=gen_random_uuid() returning * into profile;
  insert into erp_access.audit(actor,action,target) values(auth.uid(),'billing.profile','supplier');
  return to_jsonb(profile);
end
$$;

create function erp_billing.capture_supplier() returns trigger language plpgsql set search_path = '' as $$
declare profile erp_billing.profile;
begin
  select * into profile from erp_billing.profile where singleton;
  if not found then return new; end if;
  if new.supplier_state<>profile.state_code then raise exception 'Supplier state changed. Reload the invoice or reissue the quotation'; end if;
  new.supplier_snapshot := to_jsonb(profile)-'singleton'-'revision';
  return new;
end
$$;
create trigger billing_supplier before insert on erp_trade.invoices for each row execute function erp_billing.capture_supplier();

create function erp_billing.default_due_date() returns trigger language plpgsql set search_path = '' as $$
declare days integer := (new.supplier_snapshot->>'payment_days')::integer;
begin
  if days is not null then
    insert into erp_insights.due_dates(document_id,kind,invoice_id,due_on)
      values(new.id,'receivables',new.id,(new.created_at at time zone 'Asia/Kolkata')::date+days);
  end if;
  return new;
end
$$;
create trigger billing_invoice_due after insert on erp_trade.invoices for each row execute function erp_billing.default_due_date();

create function erp_billing.capture_hsn() returns trigger language plpgsql set search_path = '' as $$
begin
  select hsn_sac into new.hsn_sac from erp_trade.products where id=new.product_id;
  return new;
end
$$;
create trigger billing_line_code before insert on erp_trade.invoice_lines for each row execute function erp_billing.capture_hsn();

create function erp_billing.check_supplier_tax() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.supplier_snapshot is not null and coalesce(new.supplier_snapshot->>'gstin','')='' and new.cgst+new.sgst+new.igst>0 then
    raise exception 'Add the supplier GSTIN in Invoice settings before posting a GST invoice';
  end if;
  return new;
end
$$;
create trigger billing_check_tax before update of cgst,sgst,igst on erp_trade.invoices
  for each row execute function erp_billing.check_supplier_tax();

create function public.erp_billing_item(operation text, request_id uuid, payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor_id uuid := auth.uid();
declare allowed text := case operation when 'product.create' then 'inventory.create' when 'product.edit' then 'inventory.edit' end;
declare code text := trim(coalesce(payload->>'hsn_sac',''));
declare saved erp_trade.requests;
declare result jsonb;
declare operation_key text := 'billing.'||operation;
begin
  if allowed is null or not public.erp_has_permission(allowed) then raise exception 'Access denied'; end if;
  if request_id is null or jsonb_typeof(payload) is distinct from 'object' then raise exception 'Invalid product request'; end if;
  if code<>'' and code !~ '^([0-9]{4}|[0-9]{6}|[0-9]{8})$' then raise exception 'Enter a 4, 6, or 8 digit HSN or SAC code'; end if;
  perform pg_advisory_xact_lock(42019);
  if not public.erp_has_permission(allowed) then raise exception 'Access denied'; end if;
  select * into saved from erp_trade.requests r where r.actor=actor_id and r.request_id=erp_billing_item.request_id;
  if found then
    if saved.operation<>operation_key or saved.payload<>payload then raise exception 'Request already used for another change'; end if;
    return saved.result;
  end if;
  result := public.erp_trade_change(operation,gen_random_uuid(),payload-'hsn_sac');
  update erp_trade.products set hsn_sac=code where id=(result->>'id')::uuid;
  insert into erp_trade.requests(actor,request_id,operation,payload,result) values(actor_id,request_id,operation_key,payload,result);
  return result;
end
$$;

create function public.erp_billing_invoice_meta(invoice_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare document erp_trade.invoices;
declare due_date date;
declare paid_value numeric;
declare body jsonb;
begin
  if not public.erp_has_permission('sales.view') then raise exception 'Access denied'; end if;
  select * into document from erp_trade.invoices where id=invoice_id;
  if not found then raise exception 'Invoice not found'; end if;
  select due_on into due_date from erp_insights.due_dates d where d.document_id=erp_billing_invoice_meta.invoice_id;
  body := jsonb_build_object('due_on',due_date,'total_decimal',document.total::text);
  if public.erp_has_permission('payments.view') or public.erp_has_permission('payments.manage_payments') then
    paid_value := erp_finance.paid(invoice_id,'customer_payment');
    body := body || jsonb_build_object('paid',paid_value,'balance',document.total-paid_value);
  end if;
  return body;
end
$$;

revoke all on all tables in schema erp_billing from public,anon,authenticated;
revoke execute on all functions in schema erp_billing from public,anon,authenticated;
revoke execute on function public.erp_billing_profile(),public.erp_billing_save(jsonb,uuid),
  public.erp_billing_item(text,uuid,jsonb),public.erp_billing_invoice_meta(uuid) from public,anon,authenticated;
grant execute on function public.erp_billing_profile(),public.erp_billing_save(jsonb,uuid),
  public.erp_billing_item(text,uuid,jsonb),public.erp_billing_invoice_meta(uuid) to authenticated;
commit;
