begin;
create schema erp_operations;
revoke all on schema erp_operations from public, anon, authenticated;

create table erp_operations.followups (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references erp_trade.parties,
  assigned_to uuid not null references erp_access.members(user_id),
  created_by uuid not null references auth.users,
  due_on date not null,
  stage text not null check (stage in ('New lead','Contacted','Interested','Quotation sent','Follow-up pending','Converted','Not interested')),
  notes text not null check (length(notes) between 1 and 2000),
  source text not null,
  expected_value numeric(16,2) not null check (expected_value>=0),
  completed boolean not null default false,
  created_at timestamptz not null default now()
);
create table erp_operations.quotations (
  id uuid primary key default gen_random_uuid(),
  number bigint generated always as identity unique,
  customer_id uuid not null references erp_trade.parties,
  customer_name text not null,
  supplier_state text not null,
  supply_state text not null,
  valid_through date not null,
  lines jsonb not null,
  subtotal numeric(18,2) not null,
  gst numeric(18,2) not null,
  total numeric(18,2) not null,
  status text not null default 'Draft' check (status in ('Draft','Sent','Accepted','Declined','Invoiced')),
  invoice_id uuid unique references erp_trade.invoices,
  created_by uuid not null references auth.users
);
create table erp_operations.reorders (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references erp_trade.products,
  vendor_id uuid references erp_trade.parties,
  order_id uuid unique references erp_trade.purchases,
  quantity numeric(16,3) not null check (quantity>0),
  status text not null default 'Pending' check (status in ('Pending','Approved','Cancelled','Ordered')),
  created_by uuid not null references auth.users,
  created_at timestamptz not null default now()
);
create unique index active_reorder on erp_operations.reorders(product_id) where status in ('Pending','Approved');
create table erp_operations.vendor_rates (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references erp_trade.products,
  vendor_id uuid not null references erp_trade.parties,
  quoted_rate numeric(16,2) not null check (quoted_rate>=0),
  freight_per_unit numeric(16,2) not null check (freight_per_unit>=0),
  quoted_on date not null default erp_finance.today(),
  created_by uuid not null references auth.users,
  created_at timestamptz not null default now()
);
alter table erp_operations.followups enable row level security;
alter table erp_operations.quotations enable row level security;
alter table erp_operations.reorders enable row level security;
alter table erp_operations.vendor_rates enable row level security;

create function erp_operations.compare_allowed() returns boolean language sql stable set search_path = '' as $$
  select public.erp_has_permission('vendors.view') and public.erp_has_permission('vendors.view_purchase_prices')
$$;

create function public.erp_operations_read(section text, product_key uuid default null, page_number integer default 0, search_term text default '')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
declare term text := '%'||lower(left(coalesce(search_term,''),100))||'%';
declare skipped integer := greatest(0,least(coalesce(page_number,0),100000))*25;
begin
  if section='followups' and public.erp_has_permission('customers.view') then
    select jsonb_build_object('rows',coalesce(jsonb_agg(to_jsonb(s)),'[]')) into result from (
      select f.*,c.name as customer,m.email as assignee,not f.completed and f.due_on<erp_finance.today() as overdue,
        not f.completed and f.due_on=erp_finance.today() as due_today
      from erp_operations.followups f join erp_trade.parties c on c.id=f.customer_id
      join erp_access.members m on m.user_id=f.assigned_to
      where (f.assigned_to=auth.uid() or f.created_by=auth.uid() or public.erp_has_permission('customers.approve'))
      and lower(c.name||' '||f.stage||' '||f.notes) like term
      order by f.completed,f.due_on,f.id limit 26 offset skipped
    ) s;
  elsif section='quotations' and public.erp_has_permission('sales.view') then
    select jsonb_build_object('rows',coalesce(jsonb_agg(to_jsonb(s)),'[]')) into result from (
      select q.*,q.valid_through<erp_finance.today() as expired from erp_operations.quotations q
      where lower(q.customer_name||' '||q.status||' QT-'||lpad(q.number::text,greatest(5,length(q.number::text)),'0')) like term
      order by q.number desc limit 26 offset skipped
    ) s;
  elsif section in ('reorders','low_stock') and public.erp_has_permission('reorders.view') then
    if section='reorders' then
      select jsonb_build_object('rows',coalesce(jsonb_agg(to_jsonb(s)),'[]')) into result from (
        select r.id,r.product_id,r.vendor_id,r.order_id,r.quantity,r.created_at,
          case when r.order_id is null then r.status else erp_trade.order_status(r.order_id) end as status,
          p.name,p.unit,p.fractional,p.stock,p.low_stock,p.gst_rate,p.sku,c.name as category,
          v.name as vendor,v.phone,m.email as requested_by
        from erp_operations.reorders r join erp_trade.products p on p.id=r.product_id
        join erp_access.members m on m.user_id=r.created_by left join erp_trade.categories c on c.id=p.category_id
        left join erp_trade.parties v on v.id=r.vendor_id
        where lower(concat_ws(' ',p.name,p.sku,v.name,r.status)) like term
        order by r.created_at desc,r.id limit 26 offset skipped
      ) s;
    else
      select jsonb_build_object('rows',coalesce(jsonb_agg(to_jsonb(s)),'[]')) into result from (
        select p.id,p.name,p.sku,p.unit,p.stock,p.low_stock,p.fractional,c.name as category,
          greatest(p.low_stock-p.stock,case when p.fractional then 0.001 else 1 end) as suggested
        from erp_trade.products p left join erp_trade.categories c on c.id=p.category_id
        where p.stock<=p.low_stock and lower(p.name||' '||p.sku) like term
          and not exists(select 1 from erp_operations.reorders r where r.product_id=p.id and
            (r.status in ('Pending','Approved') or (r.status='Ordered' and erp_trade.order_status(r.order_id)<>'Received')))
        order by p.stock,p.name,p.id limit 26 offset skipped
      ) s;
    end if;
  elsif section='rates' and erp_operations.compare_allowed() then
    select jsonb_build_object('rows',coalesce(jsonb_agg(to_jsonb(s)),'[]')) into result from (
      select v.id,v.name,v.phone,q.quoted_rate,q.quoted_on,q.freight_per_unit,
        q.quoted_rate+q.freight_per_unit as quote_landed, last.rate as purchase_rate,
        last.received_on as purchased_on,last.landed_cost
      from erp_trade.parties v
      left join lateral (
        select quoted_rate,quoted_on,freight_per_unit from erp_operations.vendor_rates
        where vendor_id=v.id and product_id=product_key order by quoted_on desc,created_at desc,id desc limit 1
      ) q on true
      left join lateral (
        select l.rate,l.landed_cost,r.created_at as received_on from erp_trade.purchase_lines l
        join erp_trade.purchases p on p.id=l.purchase_id join erp_trade.receipts r on r.purchase_id=p.id
        join erp_trade.stock_moves m on m.receipt_id=r.id and m.product_id=l.product_id
        where p.vendor_id=v.id and l.product_id=product_key
        order by r.created_at desc,p.number desc limit 1
      ) last on true
      where v.kind='vendor' and (q.quoted_rate is not null or last.rate is not null)
        and lower(v.name||' '||v.phone) like term
      order by coalesce(q.quoted_rate+q.freight_per_unit,last.landed_cost),v.name,v.id limit 26 offset skipped
    ) s;
  else raise exception 'Access denied';
  end if;
  return result;
end
$$;

create function public.erp_operations_choices(choice text, search_term text default '')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
declare term text := '%'||lower(left(coalesce(search_term,''),100))||'%';
begin
  if choice='customers' and public.erp_has_permission('customers.view')
    and (public.erp_has_permission('customers.edit') or public.erp_has_permission('customers.create')) then
    select coalesce(jsonb_agg(to_jsonb(s)),'[]') into result from (
      select id,name,phone from erp_trade.parties where kind='customer' and lower(name||' '||phone) like term order by name,id limit 30
    ) s;
  elsif choice='employees' and public.erp_has_permission('customers.approve') then
    select coalesce(jsonb_agg(to_jsonb(s)),'[]') into result from (
      select user_id as id,email as name from erp_access.members where active and lower(email) like term order by email limit 30
    ) s;
  elsif choice='products' and (public.erp_has_permission('reorders.create') or erp_operations.compare_allowed()) then
    select coalesce(jsonb_agg(to_jsonb(s)),'[]') into result from (
      select id,name,sku,unit,fractional,stock,low_stock,gst_rate from erp_trade.products
      where lower(name||' '||sku) like term order by name,id limit 30
    ) s;
  elsif choice='vendors' and (public.erp_has_permission('reorders.edit') or public.erp_has_permission('reorders.create')
    or (public.erp_has_permission('reorders.approve') and public.erp_has_permission('purchases.create'))
    or (erp_operations.compare_allowed() and public.erp_has_permission('vendors.edit'))) then
    select coalesce(jsonb_agg(to_jsonb(s)),'[]') into result from (
      select id,name,phone from erp_trade.parties where kind='vendor' and lower(name||' '||phone) like term order by name,id limit 30
    ) s;
  else raise exception 'Access denied';
  end if;
  return result;
end
$$;

create function public.erp_operations_change(operation text, request_id uuid, payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor_id uuid := auth.uid();
  permission text := case operation
    when 'followup.create' then 'customers.create' when 'followup.update' then 'customers.edit'
    when 'quotation.create' then 'sales.create' when 'quotation.status' then 'sales.edit'
    when 'quotation.convert' then 'sales.create' when 'reorder.create' then 'reorders.create'
    when 'reorder.update' then 'reorders.edit' when 'reorder.status' then 'reorders.approve'
    when 'reorder.order' then 'purchases.create' when 'rate.create' then 'vendors.edit' end;
  record_key uuid := nullif(payload->>'id','')::uuid;
  vendor_key uuid := nullif(payload->>'vendor_id','')::uuid;
  customer_key uuid := nullif(payload->>'customer_id','')::uuid;
  assignee_key uuid := nullif(payload->>'assigned_to','')::uuid;
  status_value text := payload->>'status';
  date_value date;
  product erp_trade.products;
  party erp_trade.parties;
  followup erp_operations.followups;
  quotation erp_operations.quotations;
  reorder erp_operations.reorders;
  saved erp_trade.requests;
  result jsonb;
  trade_result jsonb;
  line jsonb;
  quote_lines jsonb := '[]';
  trade_lines jsonb := '[]';
  seen uuid[] := '{}';
  quantity_value numeric;
  discount_value numeric;
  taxable_value numeric;
  tax_value numeric;
  subtotal_value numeric := 0;
  gst_value numeric := 0;
  supplier_code text;
  supply_code text;
begin
  if permission is null or not public.erp_has_permission(permission) then raise exception 'Access denied'; end if;
  if request_id is null or payload is null or jsonb_typeof(payload)<>'object' then raise exception 'Invalid request'; end if;
  perform pg_advisory_xact_lock(42019);
  if not public.erp_has_permission(permission) then raise exception 'Access denied'; end if;
  select * into saved from erp_trade.requests r where r.actor=actor_id and r.request_id=erp_operations_change.request_id;
  if found then
    if saved.operation<>operation or saved.payload<>payload then raise exception 'Request already used for another change'; end if;
    return saved.result;
  end if;
  if vendor_key is not null and not exists(select 1 from erp_trade.parties where id=vendor_key and kind='vendor') then raise exception 'Select a valid vendor'; end if;

  if operation in ('followup.create','followup.update') then
    if operation='followup.update' then
      select * into strict followup from erp_operations.followups where id=record_key;
      if actor_id not in (followup.assigned_to,followup.created_by) and not public.erp_has_permission('customers.approve') then raise exception 'Access denied'; end if;
    end if;
    customer_key := coalesce(customer_key,followup.customer_id);
    assignee_key := coalesce(assignee_key,followup.assigned_to,actor_id);
    if assignee_key<>coalesce(followup.assigned_to,actor_id) and not public.erp_has_permission('customers.approve') then raise exception 'Assigning another employee requires approval access'; end if;
    if not exists(select 1 from erp_access.members where user_id=assignee_key and active) then raise exception 'Select an active employee'; end if;
    if not exists(select 1 from erp_trade.parties where id=customer_key and kind='customer') then raise exception 'Select a valid customer'; end if;
    date_value := (payload->>'due_on')::date;
    if date_value is null or not isfinite(date_value) then raise exception 'Enter a valid follow-up date'; end if;
    taxable_value := erp_trade.decimal_value(coalesce(payload->>'expected_value','0'),2,0,9999999999);
    if operation='followup.create' then
      insert into erp_operations.followups(customer_id,assigned_to,created_by,due_on,stage,notes,source,expected_value)
      values(customer_key,assignee_key,actor_id,date_value,payload->>'stage',trim(payload->>'notes'),
        left(trim(coalesce(payload->>'source','')),100),taxable_value) returning id into record_key;
    else
      update erp_operations.followups set customer_id=customer_key,assigned_to=assignee_key,due_on=date_value,
        stage=payload->>'stage',notes=trim(payload->>'notes'),source=left(trim(coalesce(payload->>'source','')),100),
        expected_value=taxable_value,completed=coalesce((payload->>'completed')::boolean,followup.completed) where id=record_key;
    end if;

  elsif operation='quotation.create' then
    select * into strict party from erp_trade.parties where id=customer_key and kind='customer';
    date_value := (payload->>'valid_through')::date;
    if date_value is null or not isfinite(date_value) or date_value<erp_finance.today() then raise exception 'Choose a valid quotation expiry date'; end if;
    supplier_code := payload->>'supplier_state';
    supply_code := payload->>'supply_state';
    if supplier_code is null or supply_code is null or supplier_code !~ '^(0[1-9]|1[0-9]|2[0-4679]|3[0-8])$'
      or supply_code !~ '^(0[1-9]|1[0-9]|2[0-4679]|3[0-8])$' then raise exception 'Select valid GST states'; end if;
    if jsonb_typeof(payload->'lines') is distinct from 'array' or jsonb_array_length(payload->'lines') not between 1 and 100 then raise exception 'Provide between one and 100 lines'; end if;
    for line in select value from jsonb_array_elements(payload->'lines') loop
      select * into strict product from erp_trade.products where id=(line->>'product_id')::uuid;
      if product.id=any(seen) then raise exception 'Each product may appear only once'; end if;
      seen := array_append(seen,product.id);
      quantity_value := erp_trade.decimal_value(line->>'quantity',case when product.fractional then 3 else 0 end,0.001,9999999999);
      discount_value := erp_trade.decimal_value(coalesce(line->>'discount','0'),2,0,product.max_discount);
      if (line ? 'expected_rate' and (line->>'expected_rate')::numeric is distinct from product.sale_rate)
        or (line ? 'expected_gst_rate' and (line->>'expected_gst_rate')::numeric is distinct from product.gst_rate) then
        raise exception 'Product pricing or GST changed. Reselect the product.';
      end if;
      taxable_value := round(quantity_value*product.sale_rate,2);
      taxable_value := taxable_value-round(taxable_value*discount_value/100,2);
      select cgst+sgst+igst into tax_value from erp_trade.tax(taxable_value,product.gst_rate,supplier_code=supply_code);
      subtotal_value := subtotal_value+taxable_value;
      gst_value := gst_value+tax_value;
      quote_lines := quote_lines || jsonb_build_array(jsonb_build_object('product_id',product.id,'name',product.name,'unit',product.unit,
        'quantity',quantity_value,'expected_rate',product.sale_rate,'expected_gst_rate',product.gst_rate,'discount',discount_value,'taxable',taxable_value,'gst',tax_value));
    end loop;
    insert into erp_operations.quotations(customer_id,customer_name,supplier_state,supply_state,valid_through,lines,subtotal,gst,total,created_by)
    values(party.id,party.name,supplier_code,supply_code,date_value,quote_lines,subtotal_value,gst_value,subtotal_value+gst_value,actor_id)
    returning id into record_key;
  elsif operation in ('quotation.status','quotation.convert') then
    select * into strict quotation from erp_operations.quotations where id=record_key;
    if operation='quotation.status' then
      if status_value is null or not (
        (quotation.status='Draft' and status_value in ('Sent','Declined'))
        or (quotation.status='Sent' and status_value in ('Accepted','Declined'))
      ) then raise exception 'That quotation status change is unavailable'; end if;
      if status_value<>'Declined' and quotation.valid_through<erp_finance.today() then raise exception 'This quotation has expired'; end if;
      update erp_operations.quotations set status=status_value where id=record_key;
    else
      if quotation.status<>'Accepted' or quotation.valid_through<erp_finance.today() then raise exception 'Only a current accepted quotation can be invoiced'; end if;
      select jsonb_agg(jsonb_build_object('product_id',value->'product_id','quantity',trim_scale((value->>'quantity')::numeric)::text,
        'discount',value->'discount','expected_rate',value->'expected_rate','expected_gst_rate',value->'expected_gst_rate'))
      into trade_lines from jsonb_array_elements(quotation.lines);
      trade_result := public.erp_trade_change('invoice.post',gen_random_uuid(),jsonb_build_object('party_id',quotation.customer_id,
        'supplier_state',quotation.supplier_state,'supply_state',quotation.supply_state,'lines',trade_lines));
      update erp_operations.quotations set status='Invoiced',invoice_id=(trade_result->>'id')::uuid where id=record_key;
    end if;

  elsif operation in ('reorder.create','reorder.update','reorder.status','reorder.order') then
    if operation<>'reorder.create' then
      select * into strict reorder from erp_operations.reorders where id=record_key;
    end if;
    if operation in ('reorder.create','reorder.update') then
      select * into strict product from erp_trade.products where id=coalesce(reorder.product_id,(payload->>'product_id')::uuid);
      quantity_value := erp_trade.decimal_value(payload->>'quantity',case when product.fractional then 3 else 0 end,0.001,9999999999);
      if operation='reorder.create' then
        if exists(select 1 from erp_operations.reorders r where r.product_id=product.id and
          (r.status in ('Pending','Approved') or (r.status='Ordered' and erp_trade.order_status(r.order_id)<>'Received'))) then
          raise exception 'An open reorder already exists for this product';
        end if;
        insert into erp_operations.reorders(product_id,vendor_id,quantity,created_by)
          values(product.id,vendor_key,quantity_value,actor_id) returning id into record_key;
      else
        if reorder.status<>'Pending' then raise exception 'Only pending requests can be edited'; end if;
        update erp_operations.reorders set vendor_id=vendor_key,quantity=quantity_value where id=record_key;
      end if;
    elsif operation='reorder.status' then
      if status_value is null or not ((reorder.status='Pending' and status_value in ('Approved','Cancelled'))
        or (reorder.status='Approved' and status_value='Cancelled')) then raise exception 'That reorder status change is unavailable'; end if;
      update erp_operations.reorders set status=status_value where id=record_key;
    else
      if not public.erp_has_permission('reorders.approve') then raise exception 'Access denied'; end if;
      if reorder.status<>'Approved' or coalesce(vendor_key,reorder.vendor_id) is null then raise exception 'Approve the request and select a vendor first'; end if;
      trade_result := public.erp_trade_change('purchase.create',gen_random_uuid(),
        jsonb_build_object('party_id',coalesce(vendor_key,reorder.vendor_id),'lines',jsonb_build_array(
          jsonb_build_object('product_id',reorder.product_id,'quantity',trim_scale(reorder.quantity)::text,'rate',payload->>'rate','gst_rate',payload->>'gst_rate'))));
      update erp_operations.reorders set vendor_id=coalesce(vendor_key,reorder.vendor_id),
        status='Ordered',order_id=(trade_result->>'id')::uuid where id=record_key;
    end if;

  else
    if not erp_operations.compare_allowed() then raise exception 'Access denied'; end if;
    if vendor_key is null then raise exception 'Select a vendor'; end if;
    insert into erp_operations.vendor_rates(product_id,vendor_id,quoted_rate,freight_per_unit,created_by)
    values((payload->>'product_id')::uuid,vendor_key,erp_trade.decimal_value(payload->>'rate',2,0,9999999999),
      erp_trade.decimal_value(coalesce(payload->>'freight','0'),2,0,9999999999),actor_id) returning id into record_key;
  end if;

  result := jsonb_build_object('id',record_key,'linked_document',trade_result->'id');
  insert into erp_trade.requests(actor,request_id,operation,payload,result) values(actor_id,request_id,operation,payload,result);
  insert into erp_access.audit(actor,action,target) values(actor_id,operation,record_key::text);
  return result;
exception when no_data_found then raise exception 'A referenced record was not found';
end
$$;

revoke all on all tables in schema erp_operations from public,anon,authenticated;
revoke execute on all functions in schema erp_operations from public,anon,authenticated;
revoke execute on function public.erp_operations_read(text,uuid,integer,text),public.erp_operations_choices(text,text),
  public.erp_operations_change(text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.erp_operations_read(text,uuid,integer,text),public.erp_operations_choices(text,text),
  public.erp_operations_change(text,uuid,jsonb) to authenticated;
commit;
