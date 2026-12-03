begin;

create table erp_billing.invoice_logos (
  id uuid primary key default gen_random_uuid(),
  content_hash bytea not null unique,
  media_type text not null check (media_type in ('image/png','image/jpeg')),
  content bytea not null check (octet_length(content) between 8 and 153600)
);
alter table erp_billing.invoice_logos enable row level security;
revoke all on erp_billing.invoice_logos from public, anon, authenticated;

alter table erp_billing.business_settings
  add column invoice_prefix text not null default 'INV-' check (invoice_prefix ~ '^[A-Z][A-Z0-9]{0,5}-$'),
  add column logo_id uuid references erp_billing.invoice_logos,
  add column reorder_threshold integer not null default 0 check (reorder_threshold between 0 and 999999999);

alter table erp_trade.invoices
  add column invoice_prefix text not null default 'INV-',
  add column invoice_ref text generated always as (invoice_prefix || lpad(number::text,greatest(5,length(number::text)),'0')) stored;

create or replace function erp_billing.capture_branding() returns trigger
language plpgsql set search_path = '' as $$
declare settings erp_billing.business_settings;
begin
  select * into strict settings from erp_billing.business_settings where singleton;
  new.invoice_prefix := settings.invoice_prefix;
  if new.supplier_snapshot is not null then
    new.supplier_snapshot := new.supplier_snapshot || jsonb_build_object(
      'trading_name', settings.trading_name, 'logo_id', settings.logo_id);
  end if;
  return new;
end
$$;

create function public.erp_invoice_logo(invoice_key uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.erp_has_permission('sales.view') then raise exception 'Access denied'; end if;
  return (select 'data:'||logo.media_type||';base64,'||replace(encode(logo.content,'base64'),chr(10),'')
    from erp_trade.invoices i join erp_billing.invoice_logos logo on logo.id=(i.supplier_snapshot->>'logo_id')::uuid
    where i.id=invoice_key);
end
$$;
revoke all on function public.erp_invoice_logo(uuid) from public, anon, authenticated;
grant execute on function public.erp_invoice_logo(uuid) to authenticated;

create or replace function public.erp_business_settings() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.erp_has_permission('settings.view') then raise exception 'Access denied'; end if;
  return (select jsonb_build_object('trading_name', s.trading_name, 'warehouse_id', s.warehouse_id,
    'revision', s.revision, 'invoice_prefix', s.invoice_prefix, 'has_logo', s.logo_id is not null, 'reorder_threshold', s.reorder_threshold,
    'next_invoice_number', erp_billing.next_invoice_number(), 'warehouses',
    (select jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'main', w.main) order by w.main desc, w.name)
      from erp_fulfil.warehouses w)) from erp_billing.business_settings s where s.singleton);
end
$$;

create or replace function public.erp_business_settings_save(payload jsonb, expected_revision uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare name_value text := trim(coalesce(payload->>'trading_name',''));
declare location_value uuid := nullif(payload->>'warehouse_id','')::uuid;
declare next_value text := nullif(payload->>'next_invoice_number','');
declare prefix_value text;
declare media_type text := payload->>'logo_type';
declare bytes bytea;
declare selected_logo uuid;
declare threshold_value integer;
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
  threshold_value := erp_trade.decimal_value(coalesce(payload->>'reorder_threshold',current_settings.reorder_threshold::text),0,0,999999999)::integer;
  prefix_value := upper(trim(coalesce(payload->>'invoice_prefix',current_settings.invoice_prefix)));
  if prefix_value !~ '^[A-Z][A-Z0-9]{0,5}-$' then
    raise exception 'Enter up to six letters or digits, starting with a letter and ending with a hyphen';
  end if;
  selected_logo := current_settings.logo_id;
  if payload->>'remove_logo' = 'on' then
    selected_logo := null;
  end if;
  if nullif(payload->>'logo_base64','') is not null then
    if payload->>'remove_logo' = 'on' or length(payload->>'logo_base64')>204800 then
      raise exception 'Choose a single PNG or JPEG logo up to 150 KB';
    end if;
    bytes := decode(payload->>'logo_base64','base64');
    if octet_length(bytes) not between 8 and 153600 or not coalesce(case media_type
      when 'image/jpeg' then encode(substring(bytes for 3),'hex')='ffd8ff'
      when 'image/png' then encode(substring(bytes for 8),'hex')='89504e470d0a1a0a'
      end,false) then raise exception 'Choose a PNG or JPEG logo up to 150 KB'; end if;
    insert into erp_billing.invoice_logos(content_hash,media_type,content) values(sha256(bytes),media_type,bytes)
      on conflict(content_hash) do nothing;
    select id into strict selected_logo from erp_billing.invoice_logos where content_hash=sha256(bytes);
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
  if next_value is not null or (name_value,location_value,prefix_value,selected_logo,threshold_value) is distinct from
    (current_settings.trading_name,current_settings.warehouse_id,current_settings.invoice_prefix,current_settings.logo_id,current_settings.reorder_threshold) then
    update erp_billing.business_settings set trading_name=name_value,warehouse_id=location_value,invoice_prefix=prefix_value,logo_id=selected_logo,reorder_threshold=threshold_value,revision=gen_random_uuid() where singleton;
    insert into erp_access.audit(actor,action,target) values(auth.uid(),'business.settings','business');
  end if;
  return public.erp_business_settings();
end
$$;

create function public.erp_inventory_reorder_default() returns integer
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.erp_has_permission('inventory.create') then raise exception 'Access denied'; end if;
  return (select reorder_threshold from erp_billing.business_settings where singleton);
end
$$;
revoke all on function public.erp_inventory_reorder_default() from public, anon, authenticated;
grant execute on function public.erp_inventory_reorder_default() to authenticated;

-- Reuse the existing permission checks, search logic and report queries while
-- replacing only the historic hardcoded invoice formats in the named functions.
do $$
declare patch record;
declare definition text;
begin
  for patch in select * from (values
    ('public.erp_trade_change(text,uuid,jsonb)',
      $old$coalesce(payload->>'low_stock','0')$old$,
      $new$coalesce(nullif(payload->>'low_stock',''),case when operation='product.create' then
        (select reorder_threshold::text from erp_billing.business_settings where singleton) end,'0')$new$),
    ('public.erp_trade_directory(text,integer,text)', $old$||' INV-'||lpad(number::text,greatest(5,length(number::text)),'0')$old$, $new$||' '||invoice_ref$new$),
    ('public.erp_trade_directory(text,integer,text)', $old$select id,number,customer_snapshot$old$, $new$select id,number,invoice_ref,customer_snapshot$new$),
    ('public.erp_finance_directory(text,integer,text)', $old$'INV-'||lpad(i.number::text,greatest(5,length(i.number::text)),'0')$old$, $new$i.invoice_ref$new$),
    ('public.erp_fulfil_choices(text,text)', $old$'INV-'||lpad(i.number::text,greatest(5,length(i.number::text)),'0')$old$, $new$i.invoice_ref$new$),
    ('public.erp_fulfil_read(text,uuid,integer,text)', $old$'INV-'||lpad(i.number::text,greatest(5,length(i.number::text)),'0')$old$, $new$i.invoice_ref$new$),
    ('erp_cutover.post_row(text,jsonb)', $old$'INV-'||lpad(number::text,greatest(5,length(number::text)),'0')$old$, $new$invoice_ref$new$),
    ('public.erp_returns_read(text,integer,uuid)', $old$'INV-'||lpad(i.number::text,greatest(5,length(i.number::text)),'0')$old$, $new$i.invoice_ref$new$),
    ('public.erp_returns_read(text,integer,uuid)', $old$'invoice_number',i.number,$old$, $new$'invoice_number',i.number,'invoice_ref',i.invoice_ref,$new$),
    ('public.erp_returns_source(uuid)', $old$'number',i.number,$old$, $new$'number',i.number,'invoice_ref',i.invoice_ref,$new$),
    ('public.erp_aging_read(text,text,text,integer,text)', $old$erp_statements.document_number('INV-',i.number)$old$, $new$i.invoice_ref$new$),
    ('public.erp_stock_ledger(uuid,uuid,date,date,integer,text)', $old$erp_statements.document_number('INV-',i.number)$old$, $new$i.invoice_ref$new$),
    ('public.erp_sales_register(date,date,text,text,integer,text)', $old$'INV-'::text as prefix$old$, $new$i.invoice_prefix as prefix$new$),
    ('public.erp_action_center(text,text,integer)', $old$erp_statements.document_number('INV-',i.number)$old$, $new$i.invoice_ref$new$)
  ) as patches(signature, previous, replacement)
  loop
    definition := pg_get_functiondef(patch.signature::regprocedure);
    if strpos(definition, patch.previous)=0 then
      raise exception 'Invoice reference migration could not update %', patch.signature;
    end if;
    execute replace(definition,patch.previous,patch.replacement);
  end loop;
end
$$;

create or replace view erp_treasury.movements as
  select e.id,'finance'::text as source_kind,coalesce(e.reversal_of,e.id) as source_id,e.booked_on,e.method,
    (case when e.kind='customer_payment' then 1 else -1 end)*(case when e.reversal_of is null then e.amount else -e.amount end) as amount,
    case when e.reversal_of is not null then 'Payment reversal' when e.kind='customer_payment' then 'Customer payment'
      when e.kind='vendor_payment' then 'Vendor payment' else 'Expense payment' end as label,
    concat_ws(' · ',nullif(e.memo,''),case when i.id is not null then i.invoice_ref
      when p.id is not null then 'PO-'||lpad(p.number::text,greatest(5,length(p.number::text)),'0') else ob.reference end,
      i.customer_snapshot->>'name',coalesce(v.name,c.name)) as reference,e.created_at
  from erp_finance.entries e left join erp_trade.invoices i on i.id=e.invoice_id
  left join erp_trade.purchases p on p.id=e.purchase_id left join erp_trade.parties v on v.id=p.vendor_id
  left join erp_cutover.opening_balances ob on ob.id=e.opening_balance_id left join erp_trade.parties c on c.id=ob.party_id
  union all
  select n.id,'customer_refund',n.id,(n.created_at at time zone 'Asia/Kolkata')::date,n.refund_method,-n.refund,
    'Customer refund',concat_ws(' · ','CN-'||lpad(n.number::text,greatest(5,length(n.number::text)),'0'),n.refund_reference),n.created_at
  from erp_returns.notes n where n.refund>0
  union all
  select n.id,'supplier_refund',n.id,(n.created_at at time zone 'Asia/Kolkata')::date,n.refund_method,n.refund,
    'Supplier refund',concat_ws(' · ','SRN-'||lpad(n.number::text,greatest(5,length(n.number::text)),'0'),n.refund_reference),n.created_at
  from erp_supplier_returns.notes n where n.refund>0
  union all
  select r.id,'return_reversal',r.id,(r.created_at at time zone 'Asia/Kolkata')::date,r.method,
    case when r.customer_note_id is not null then r.refund else -r.refund end,
    'Refund reversal',concat_ws(' · ','RR-'||lpad(r.number::text,greatest(5,length(r.number::text)),'0'),r.reference),r.created_at
  from erp_return_reversals.entries r where r.refund>0;

create or replace view erp_statements.movements as
  select i.customer_id as party_id,i.id,(i.created_at at time zone 'Asia/Kolkata')::date as booked_on,
    i.created_at as event_at,'invoice'::text as kind,'Invoice'::text as label,
    i.invoice_ref as reference,''::text as memo,i.total as change_amount
  from erp_trade.invoices i
  union all
  select p.vendor_id,p.id,(receipt.received_at at time zone 'Asia/Kolkata')::date,receipt.received_at,
    'purchase','Purchase received',erp_statements.document_number('PO-',p.number),p.vendor_reference,
    p.subtotal+p.gst+p.freight+p.loading
  from erp_trade.purchases p cross join lateral (
    select max(r.created_at) as received_at from erp_trade.receipts r where r.purchase_id=p.id
  ) receipt
  where receipt.received_at is not null and erp_trade.order_status(p.id)='Received'
  union all
  select b.party_id,b.id,b.as_of,b.created_at,'opening','Opening balance',b.reference,'',b.amount
  from erp_cutover.opening_balances b
  union all
  select coalesce(i.customer_id,p.vendor_id,b.party_id),e.id,e.booked_on,e.created_at,'payment',
    case when e.reversal_of is not null then 'Payment reversal' when e.kind='customer_payment' then 'Customer payment' else 'Vendor payment' end,
    erp_statements.document_number('PAY-',e.entry_number),
    concat_ws(' · ',case when i.id is not null then i.invoice_ref
      when p.id is not null then erp_statements.document_number('PO-',p.number) else b.reference end,nullif(e.memo,'')),
    case when e.reversal_of is null then -e.amount else e.amount end
  from erp_finance.entries e left join erp_trade.invoices i on i.id=e.invoice_id
  left join erp_trade.purchases p on p.id=e.purchase_id left join erp_cutover.opening_balances b on b.id=e.opening_balance_id
  where e.kind in ('customer_payment','vendor_payment')
  union all
  select i.customer_id,n.id,(n.created_at at time zone 'Asia/Kolkata')::date,n.created_at,'customer_credit','Customer credit note',
    erp_statements.document_number('CN-',n.number),i.invoice_ref,-n.total
  from erp_returns.notes n join erp_trade.invoices i on i.id=n.invoice_id
  union all
  select p.vendor_id,n.id,(n.created_at at time zone 'Asia/Kolkata')::date,n.created_at,'supplier_credit','Supplier credit',
    erp_statements.document_number('SRN-',n.number),
    concat_ws(' · ',erp_statements.document_number('PO-',p.number),n.supplier_reference),-n.total
  from erp_supplier_returns.notes n join erp_trade.purchases p on p.id=n.purchase_id
  union all
  select i.customer_id,n.id,(n.created_at at time zone 'Asia/Kolkata')::date,n.created_at,'customer_refund','Customer refund',
    erp_statements.document_number('CN-',n.number),n.refund_reference,n.refund
  from erp_returns.notes n join erp_trade.invoices i on i.id=n.invoice_id where n.refund>0
  union all
  select p.vendor_id,n.id,(n.created_at at time zone 'Asia/Kolkata')::date,n.created_at,'supplier_refund','Supplier refund received',
    erp_statements.document_number('SRN-',n.number),n.refund_reference,n.refund
  from erp_supplier_returns.notes n join erp_trade.purchases p on p.id=n.purchase_id where n.refund>0
  union all
  select coalesce(i.customer_id,p.vendor_id),r.id,(r.created_at at time zone 'Asia/Kolkata')::date,r.created_at,
    'credit_reversal',case when r.customer_note_id is not null then 'Credit note reversal' else 'Supplier return reversal' end,
    erp_statements.document_number('RR-',r.number),
    case when r.customer_note_id is not null then erp_statements.document_number('CN-',cn.number)
      else erp_statements.document_number('SRN-',sn.number) end,coalesce(cn.total,sn.total)
  from erp_return_reversals.entries r left join erp_returns.notes cn on cn.id=r.customer_note_id
  left join erp_trade.invoices i on i.id=cn.invoice_id left join erp_supplier_returns.notes sn on sn.id=r.supplier_note_id
  left join erp_trade.purchases p on p.id=sn.purchase_id
  union all
  select coalesce(i.customer_id,p.vendor_id),r.id,(r.created_at at time zone 'Asia/Kolkata')::date,r.created_at,
    'refund_reversal','Refund reversal',erp_statements.document_number('RR-',r.number),r.reference,-r.refund
  from erp_return_reversals.entries r left join erp_returns.notes cn on cn.id=r.customer_note_id
  left join erp_trade.invoices i on i.id=cn.invoice_id left join erp_supplier_returns.notes sn on sn.id=r.supplier_note_id
  left join erp_trade.purchases p on p.id=sn.purchase_id where r.refund>0;

commit;
