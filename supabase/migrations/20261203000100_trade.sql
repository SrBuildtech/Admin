begin;
create schema erp_trade;
revoke all on schema erp_trade from public, anon, authenticated;

create table erp_trade.categories (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 100)
);
create unique index trade_category_name on erp_trade.categories(lower(name));
create table erp_trade.parties (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('customer','vendor')),
  name text not null check (length(trim(name)) between 1 and 150),
  phone text not null default '',
  address text not null default '',
  gstin text not null default '' check (gstin = '' or gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][A-Z0-9]Z[A-Z0-9]$')
);
create table erp_trade.products (
  id uuid primary key default gen_random_uuid(),
  sku text not null unique check (length(trim(sku)) between 1 and 40),
  name text not null check (length(trim(name)) between 1 and 150),
  category_id uuid references erp_trade.categories,
  unit text not null check (length(trim(unit)) between 1 and 40),
  fractional boolean not null default false,
  stock numeric(16,3) not null default 0 check (stock >= 0),
  low_stock numeric(16,3) not null default 0 check (low_stock >= 0),
  sale_rate numeric(16,2) not null check (sale_rate >= 0),
  gst_rate numeric(5,2) not null check (gst_rate between 0 and 100),
  max_discount numeric(5,2) not null default 0 check (max_discount between 0 and 100),
  average_cost numeric(18,6) not null default 0 check (average_cost >= 0)
);
create table erp_trade.purchases (
  id uuid primary key default gen_random_uuid(),
  number bigint generated always as identity unique,
  vendor_id uuid not null references erp_trade.parties,
  vendor_reference text not null,
  subtotal numeric(18,2) not null default 0,
  gst numeric(18,2) not null default 0,
  freight numeric(16,2) not null default 0,
  loading numeric(16,2) not null default 0,
  created_at timestamptz not null default now(),
  created_by uuid not null references auth.users
);
create unique index trade_vendor_reference on erp_trade.purchases(vendor_id,lower(vendor_reference))
  where vendor_reference <> '';
create table erp_trade.purchase_lines (
  id uuid primary key default gen_random_uuid(),
  purchase_id uuid not null references erp_trade.purchases,
  product_id uuid not null references erp_trade.products,
  product_name text not null,
  unit text not null,
  fractional boolean not null,
  quantity numeric(16,3) not null check (quantity > 0),
  received numeric(16,3) not null default 0 check (received between 0 and quantity),
  rate numeric(16,2) not null check (rate >= 0),
  gst_rate numeric(5,2) not null check (gst_rate between 0 and 100),
  taxable_amount numeric(18,2) not null,
  tax numeric(18,2) not null,
  landed_cost numeric(18,6) not null default 0,
  unique(purchase_id, product_id)
);
create table erp_trade.receipts (
  id uuid primary key default gen_random_uuid(),
  purchase_id uuid not null references erp_trade.purchases,
  created_at timestamptz not null default now(),
  created_by uuid not null references auth.users
);
create table erp_trade.invoices (
  id uuid primary key default gen_random_uuid(),
  number bigint generated always as identity unique,
  customer_id uuid not null references erp_trade.parties,
  customer_snapshot jsonb not null,
  supplier_state text not null,
  supply_state text not null,
  taxable_amount numeric(18,2) not null default 0,
  discount numeric(18,2) not null default 0,
  charges numeric(16,2) not null default 0,
  charge_gst_rate numeric(5,2) not null check (charge_gst_rate between 0 and 100),
  cgst numeric(18,2) not null default 0,
  sgst numeric(18,2) not null default 0,
  igst numeric(18,2) not null default 0,
  total numeric(18,2) not null default 0,
  created_at timestamptz not null default now(),
  created_by uuid not null references auth.users
);
create table erp_trade.invoice_lines (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references erp_trade.invoices,
  product_id uuid not null references erp_trade.products,
  product_name text not null,
  unit text not null,
  quantity numeric(16,3) not null check (quantity > 0),
  rate numeric(16,2) not null,
  discount_rate numeric(5,2) not null,
  discount numeric(18,2) not null,
  taxable_amount numeric(18,2) not null,
  gst_rate numeric(5,2) not null,
  cgst numeric(18,2) not null,
  sgst numeric(18,2) not null,
  igst numeric(18,2) not null,
  cost_snapshot numeric(18,6) not null,
  unique(invoice_id, product_id)
);
create table erp_trade.stock_moves (
  id bigint generated always as identity primary key,
  product_id uuid not null references erp_trade.products,
  quantity numeric(16,3) not null check (quantity <> 0),
  source text not null check (source in ('opening','receipt','invoice')),
  receipt_id uuid references erp_trade.receipts,
  invoice_id uuid references erp_trade.invoices,
  created_at timestamptz not null default now(),
  created_by uuid not null references auth.users,
  check ((source = 'receipt' and receipt_id is not null and invoice_id is null and quantity > 0)
    or (source = 'opening' and receipt_id is null and invoice_id is null and quantity > 0)
    or (source = 'invoice' and invoice_id is not null and receipt_id is null and quantity < 0))
);
create index trade_movements_product on erp_trade.stock_moves(product_id,id desc);
create table erp_trade.requests (
  actor uuid not null references auth.users,
  request_id uuid not null,
  operation text not null,
  payload jsonb not null,
  result jsonb not null,
  primary key(actor, request_id)
);
alter table erp_trade.categories enable row level security;
alter table erp_trade.parties enable row level security;
alter table erp_trade.products enable row level security;
alter table erp_trade.purchases enable row level security;
alter table erp_trade.purchase_lines enable row level security;
alter table erp_trade.receipts enable row level security;
alter table erp_trade.invoices enable row level security;
alter table erp_trade.invoice_lines enable row level security;
alter table erp_trade.stock_moves enable row level security;
alter table erp_trade.requests enable row level security;

create function erp_trade.decimal_value(raw text, places integer, minimum numeric, maximum numeric)
returns numeric language plpgsql immutable set search_path = '' as $$
declare value numeric;
begin
  if raw is null or length(raw)>24 or raw !~ '^[0-9]+([.][0-9]+)?$' then
    raise exception 'Enter a valid number';
  end if;
  value := raw::numeric;
  if value < minimum or value > maximum or scale(value)>places then
    raise exception 'Number outside the allowed range or precision';
  end if;
  return value;
end
$$;

create function erp_trade.tax(amount numeric, rate numeric, same_state boolean)
returns table(cgst numeric,sgst numeric,igst numeric) language sql immutable set search_path = '' as $$
  select case when same_state then round(amount*rate/200,2) else 0 end,
         case when same_state then round(amount*rate/200,2) else 0 end,
         case when same_state then 0 else round(amount*rate/100,2) end
$$;

create function erp_trade.order_status(order_id uuid) returns text
language sql stable set search_path = '' as $$
  select case when bool_and(received=quantity) then 'Received'
    when bool_or(received>0) then 'Partially received' else 'Ordered' end
  from erp_trade.purchase_lines where purchase_id=order_id
$$;

create function public.erp_trade_directory(section text, page_number integer default 0, search_term text default '')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
declare offset_rows integer := greatest(0,least(coalesce(page_number,0),100000))*25;
declare term text := '%' || lower(left(coalesce(search_term,''),100)) || '%';
declare can_cost boolean := public.erp_has_permission('inventory.view_purchase_prices');
declare can_purchase_cost boolean := public.erp_has_permission('purchases.view_purchase_prices');
begin
  if section not in ('inventory','customers','vendors','purchases','sales') or section is null
      or not public.erp_has_permission(section||'.view') then raise exception 'Access denied'; end if;
  case section
    when 'inventory' then
      select jsonb_build_object('rows',coalesce(jsonb_agg(item),'[]'),'categories',
        (select coalesce(jsonb_agg(to_jsonb(c) order by name),'[]') from erp_trade.categories c))
      into result from (select (to_jsonb(p)-'average_cost') ||
        case when can_cost then jsonb_build_object('average_cost',average_cost) else '{}' end item
        from erp_trade.products p where lower(name||' '||sku) like term order by name,id limit 26 offset offset_rows) s;
    when 'customers', 'vendors' then
      select jsonb_build_object('rows',coalesce(jsonb_agg(to_jsonb(s)),'[]')) into result from
        (select * from erp_trade.parties where kind=case section when 'customers' then 'customer' else 'vendor' end
          and lower(name||' '||phone||' '||gstin) like term order by name,id limit 26 offset offset_rows) s;
    when 'purchases' then
      select jsonb_build_object('rows',coalesce(jsonb_agg(item),'[]')) into result from (
        select jsonb_build_object('id',p.id,'number',p.number,'party',v.name,'vendor_reference',p.vendor_reference,
          'status',erp_trade.order_status(p.id),'created_at',p.created_at)
          || case when can_purchase_cost then jsonb_build_object('total',p.subtotal+p.gst+p.freight+p.loading) else '{}' end item
        from erp_trade.purchases p join erp_trade.parties v on v.id=p.vendor_id
        where lower(v.name||' '||p.vendor_reference||' PO-'||lpad(p.number::text,greatest(5,length(p.number::text)),'0')) like term
        order by p.number desc limit 26 offset offset_rows) s;
    when 'sales' then
      select jsonb_build_object('rows',coalesce(jsonb_agg(to_jsonb(s)),'[]')) into result from (
        select id,number,customer_snapshot->>'name' as party,total,created_at from erp_trade.invoices
        where lower((customer_snapshot->>'name')||' INV-'||lpad(number::text,greatest(5,length(number::text)),'0')) like term
        order by number desc limit 26 offset offset_rows) s;
  end case;
  return result;
end
$$;

create function public.erp_trade_choices(section text, choice text, search_term text default '')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare term text := '%' || lower(left(coalesce(search_term,''),100)) || '%';
declare result jsonb;
begin
  if section not in ('purchases','sales') or section is null
      or not public.erp_has_permission(section||'.create') then raise exception 'Access denied'; end if;
  if choice='products' then
    select coalesce(jsonb_agg(to_jsonb(s)),'[]') into result from (
      select id,name,sku,unit,fractional,stock,gst_rate,sale_rate,max_discount from erp_trade.products
      where lower(name||' '||sku) like term order by name,id limit 30) s;
  elsif choice='parties' then
    select coalesce(jsonb_agg(to_jsonb(s)),'[]') into result from (
      select id,name,phone,gstin from erp_trade.parties where kind=case section when 'sales' then 'customer' else 'vendor' end
        and lower(name||' '||phone||' '||gstin) like term order by name,id limit 30) s;
  else raise exception 'Unknown record type';
  end if;
  return result;
end
$$;

create function public.erp_trade_detail(section text, record_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
declare can_cost boolean := public.erp_has_permission('purchases.view_purchase_prices');
begin
  if section not in ('inventory','purchases','sales') or section is null
      or not public.erp_has_permission(section||'.view') then raise exception 'Access denied'; end if;
  if section='inventory' then
    select jsonb_build_object('id',id,'name',name,'unit',unit,'stock',stock,'fractional',fractional,'lines',
      (select coalesce(jsonb_agg(to_jsonb(s)),'[]') from (
        select id,quantity,source,created_at from erp_trade.stock_moves
        where product_id=record_id order by id desc limit 100) s))
    into result from erp_trade.products where id=record_id;
  elsif section='purchases' then
    select (to_jsonb(p)-'subtotal'-'gst'-'freight'-'loading'-'created_by') ||
      jsonb_build_object('party',v.name,'status',erp_trade.order_status(p.id),'lines',
        (select coalesce(jsonb_agg((to_jsonb(l)-'rate'-'gst_rate'-'taxable_amount'-'tax'-'landed_cost')
          || jsonb_build_object('name',l.product_name)
          || case when can_cost then jsonb_build_object('rate',l.rate,'gst_rate',l.gst_rate,'taxable_amount',l.taxable_amount,'tax',l.tax,'landed_cost',l.landed_cost) else '{}' end
          order by l.product_name,l.id),'[]')
          from erp_trade.purchase_lines l where l.purchase_id=p.id))
      || case when can_cost then jsonb_build_object('subtotal',p.subtotal,'gst',p.gst,'freight',p.freight,'loading',p.loading,
          'total',p.subtotal+p.gst+p.freight+p.loading) else '{}' end
    into result from erp_trade.purchases p join erp_trade.parties v on v.id=p.vendor_id where p.id=record_id;
  else
    select (to_jsonb(i)-'created_by') || jsonb_build_object('party',i.customer_snapshot->>'name','lines',
      (select coalesce(jsonb_agg((to_jsonb(l)-'cost_snapshot') order by l.product_name,l.id),'[]')
       from erp_trade.invoice_lines l where l.invoice_id=i.id))
    into result from erp_trade.invoices i where i.id=record_id;
  end if;
  if result is null then raise exception 'Record not found'; end if;
  return result;
end
$$;

create function public.erp_trade_change(operation text, request_id uuid, payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  required_permission text := case operation
    when 'category.create' then 'inventory.create' when 'product.create' then 'inventory.create'
    when 'product.edit' then 'inventory.edit' when 'stock.opening' then 'inventory.edit' when 'customer.create' then 'customers.create'
    when 'customer.edit' then 'customers.edit' when 'vendor.create' then 'vendors.create'
    when 'vendor.edit' then 'vendors.edit' when 'purchase.create' then 'purchases.create'
    when 'purchase.receive' then 'purchases.approve' when 'invoice.post' then 'sales.create' end;
  actor_id uuid := auth.uid();
  saved erp_trade.requests;
  record_key uuid;
  receipt_key uuid;
  party erp_trade.parties;
  product erp_trade.products;
  purchase_line erp_trade.purchase_lines;
  entry jsonb;
  amount numeric;
  rate numeric;
  selected_gst_rate numeric;
  discount_rate numeric;
  discount_amount numeric;
  line_taxable numeric;
  document_subtotal numeric := 0;
  total_discount numeric := 0;
  tax_total numeric := 0;
  freight numeric;
  loading numeric;
  charges numeric;
  charge_rate numeric;
  supplier_state text;
  supply_state text;
  same_state boolean;
  taxes record;
  sum_cgst numeric := 0;
  sum_sgst numeric := 0;
  sum_igst numeric := 0;
  result jsonb;
begin
  if required_permission is null or not public.erp_has_permission(required_permission) then raise exception 'Access denied'; end if;
  if request_id is null or payload is null or jsonb_typeof(payload)<>'object' then raise exception 'Invalid request'; end if;
  -- Share the access mutation lock so a change cannot race a suspension, and serialize stock writers.
  perform pg_advisory_xact_lock(42019);
  if not public.erp_has_permission(required_permission) then raise exception 'Access denied'; end if;
  select * into saved from erp_trade.requests r where r.actor=actor_id and r.request_id=erp_trade_change.request_id;
  if found then
    if saved.operation<>operation or saved.payload<>payload then raise exception 'Request already used for another change'; end if;
    return saved.result;
  end if;

  if operation='category.create' then
    insert into erp_trade.categories(name) values(trim(payload->>'name')) returning id into record_key;
  elsif operation in ('product.create','product.edit') then
    rate := erp_trade.decimal_value(payload->>'sale_rate',2,0,9999999999);
    selected_gst_rate := erp_trade.decimal_value(payload->>'gst_rate',2,0,100);
    discount_rate := erp_trade.decimal_value(coalesce(payload->>'max_discount','0'),2,0,100);
    amount := erp_trade.decimal_value(coalesce(payload->>'low_stock','0'),3,0,9999999999);
    if not coalesce((payload->>'fractional')::boolean,false) and trunc(amount)<>amount then
      raise exception 'This unit requires whole quantities';
    end if;
    if operation='product.create' then
      insert into erp_trade.products(sku,name,category_id,unit,fractional,low_stock,sale_rate,gst_rate,max_discount)
      values(upper(trim(payload->>'sku')),trim(payload->>'name'),nullif(payload->>'category_id','')::uuid,trim(payload->>'unit'),
        coalesce((payload->>'fractional')::boolean,false),amount,rate,selected_gst_rate,discount_rate) returning id into record_key;
    else
      record_key := (payload->>'id')::uuid;
      select * into strict product from erp_trade.products where id=record_key;
      if (product.unit<>trim(payload->>'unit') or product.fractional<>coalesce((payload->>'fractional')::boolean,false))
        and (exists(select 1 from erp_trade.purchase_lines where product_id=record_key)
          or exists(select 1 from erp_trade.stock_moves where product_id=record_key)) then
        raise exception 'Unit and quantity precision are locked after a purchase or stock movement is recorded';
      end if;
      update erp_trade.products set sku=upper(trim(payload->>'sku')),name=trim(payload->>'name'),
        category_id=nullif(payload->>'category_id','')::uuid,unit=trim(payload->>'unit'),
        fractional=coalesce((payload->>'fractional')::boolean,false),low_stock=amount,sale_rate=rate,gst_rate=selected_gst_rate,
        max_discount=discount_rate where id=record_key;
    end if;
  elsif operation='stock.opening' then
    if not public.erp_has_permission('inventory.view_purchase_prices') then raise exception 'Access denied'; end if;
    record_key := (payload->>'id')::uuid;
    select * into strict product from erp_trade.products where id=record_key;
    if exists(select 1 from erp_trade.stock_moves where product_id=record_key) then
      raise exception 'Opening stock is available only before the first stock movement';
    end if;
    amount := erp_trade.decimal_value(payload->>'quantity',case when product.fractional then 3 else 0 end,0.001,9999999999);
    rate := erp_trade.decimal_value(payload->>'rate',2,0,9999999999);
    update erp_trade.products set stock=amount,average_cost=rate where id=record_key;
    insert into erp_trade.stock_moves(product_id,quantity,source,created_by) values(record_key,amount,'opening',actor_id);
  elsif operation in ('customer.create','customer.edit','vendor.create','vendor.edit') then
    if split_part(operation,'.',2)='create' then
      insert into erp_trade.parties(kind,name,phone,address,gstin) values(split_part(operation,'.',1),trim(payload->>'name'),
        left(trim(coalesce(payload->>'phone','')),50),left(trim(coalesce(payload->>'address','')),1000),
        upper(trim(coalesce(payload->>'gstin','')))) returning id into record_key;
    else
      update erp_trade.parties set name=trim(payload->>'name'),phone=left(trim(coalesce(payload->>'phone','')),50),
        address=left(trim(coalesce(payload->>'address','')),1000),gstin=upper(trim(coalesce(payload->>'gstin','')))
      where id=(payload->>'id')::uuid and kind=split_part(operation,'.',1) returning id into record_key;
      if not found then raise exception 'Contact not found'; end if;
    end if;
  else
    if jsonb_typeof(payload->'lines') is distinct from 'array' then raise exception 'Add at least one line'; end if;
    if jsonb_array_length(payload->'lines') not between 1 and 100 then raise exception 'Provide between one and 100 lines'; end if;
    if operation='purchase.create' then
      select * into strict party from erp_trade.parties where id=(payload->>'party_id')::uuid and kind='vendor';
      freight := erp_trade.decimal_value(coalesce(payload->>'freight','0'),2,0,9999999999);
      loading := erp_trade.decimal_value(coalesce(payload->>'loading','0'),2,0,9999999999);
      insert into erp_trade.purchases(vendor_id,vendor_reference,freight,loading,created_by)
        values(party.id,left(trim(coalesce(payload->>'reference','')),120),freight,loading,actor_id) returning id into record_key;
      for entry in select value from jsonb_array_elements(payload->'lines') loop
        select * into strict product from erp_trade.products where id=(entry->>'product_id')::uuid;
        amount := erp_trade.decimal_value(entry->>'quantity',case when product.fractional then 3 else 0 end,0.001,9999999999);
        rate := erp_trade.decimal_value(entry->>'rate',2,0,9999999999);
        selected_gst_rate := erp_trade.decimal_value(coalesce(entry->>'gst_rate',product.gst_rate::text),2,0,100);
        line_taxable := round(amount*rate,2);
        document_subtotal := document_subtotal+line_taxable;
        tax_total := tax_total+round(line_taxable*selected_gst_rate/100,2);
        insert into erp_trade.purchase_lines(purchase_id,product_id,product_name,unit,fractional,quantity,rate,gst_rate,taxable_amount,tax)
          values(record_key,product.id,product.name,product.unit,product.fractional,amount,rate,selected_gst_rate,line_taxable,round(line_taxable*selected_gst_rate/100,2));
      end loop;
      update erp_trade.purchase_lines l set landed_cost=round(l.rate + (freight+loading) *
        case when document_subtotal>0 then l.taxable_amount/document_subtotal
        else l.quantity/(select sum(quantity) from erp_trade.purchase_lines where purchase_id=record_key) end / l.quantity,6)
        where purchase_id=record_key;
      update erp_trade.purchases set subtotal=document_subtotal,gst=tax_total where id=record_key;
    elsif operation='purchase.receive' then
      record_key := (payload->>'id')::uuid;
      insert into erp_trade.receipts(purchase_id,created_by) values(record_key,actor_id) returning id into receipt_key;
      for entry in select value from jsonb_array_elements(payload->'lines') loop
        select * into strict purchase_line from erp_trade.purchase_lines where id=(entry->>'line_id')::uuid and purchase_id=record_key;
        select * into strict product from erp_trade.products where id=purchase_line.product_id;
        amount := erp_trade.decimal_value(entry->>'quantity',case when product.fractional then 3 else 0 end,0.001,9999999999);
        if amount > purchase_line.quantity-purchase_line.received then raise exception 'Receipt exceeds outstanding order quantity'; end if;
        update erp_trade.purchase_lines set received=received+amount where id=purchase_line.id;
        update erp_trade.products set stock=stock+amount,
          average_cost=round((stock*average_cost+amount*purchase_line.landed_cost)/(stock+amount),6) where id=product.id;
        insert into erp_trade.stock_moves(product_id,quantity,source,receipt_id,created_by)
          values(product.id,amount,'receipt',receipt_key,actor_id);
      end loop;
    else
      select * into strict party from erp_trade.parties where id=(payload->>'party_id')::uuid and kind='customer';
      supplier_state := payload->>'supplier_state';
      supply_state := payload->>'supply_state';
      if supplier_state is null or supply_state is null or supplier_state !~ '^(0[1-9]|1[0-9]|2[0-4679]|3[0-8])$'
        or supply_state !~ '^(0[1-9]|1[0-9]|2[0-4679]|3[0-8])$' then raise exception 'Select valid GST state codes'; end if;
      same_state := supplier_state=supply_state;
      charges := erp_trade.decimal_value(coalesce(payload->>'charges','0'),2,0,9999999999);
      charge_rate := erp_trade.decimal_value(coalesce(payload->>'charge_gst_rate','0'),2,0,100);
      insert into erp_trade.invoices(customer_id,customer_snapshot,supplier_state,supply_state,charges,charge_gst_rate,created_by)
        values(party.id,to_jsonb(party)-'id'-'kind',supplier_state,supply_state,charges,charge_rate,actor_id) returning id into record_key;
      for entry in select value from jsonb_array_elements(payload->'lines') loop
        select * into strict product from erp_trade.products where id=(entry->>'product_id')::uuid;
        amount := erp_trade.decimal_value(entry->>'quantity',case when product.fractional then 3 else 0 end,0.001,9999999999);
        if amount>product.stock then raise exception 'Insufficient stock for %',product.name; end if;
        discount_rate := erp_trade.decimal_value(coalesce(entry->>'discount','0'),2,0,product.max_discount);
        rate := product.sale_rate;
        if (entry ? 'expected_rate' and (entry->>'expected_rate')::numeric is distinct from rate)
          or (entry ? 'expected_gst_rate' and (entry->>'expected_gst_rate')::numeric is distinct from product.gst_rate) then
          raise exception 'The price or GST rate for % changed. Reselect the product and review the total.',product.name;
        end if;
        discount_amount := round(round(amount*rate,2)*discount_rate/100,2);
        line_taxable := round(amount*rate,2)-discount_amount;
        select * into taxes from erp_trade.tax(line_taxable,product.gst_rate,same_state);
        document_subtotal := document_subtotal+line_taxable;
        total_discount := total_discount+discount_amount;
        sum_cgst := sum_cgst+taxes.cgst;
        sum_sgst := sum_sgst+taxes.sgst;
        sum_igst := sum_igst+taxes.igst;
        insert into erp_trade.invoice_lines(invoice_id,product_id,product_name,unit,quantity,rate,discount_rate,discount,
          taxable_amount,gst_rate,cgst,sgst,igst,cost_snapshot)
          values(record_key,product.id,product.name,product.unit,amount,rate,discount_rate,discount_amount,
            line_taxable,product.gst_rate,taxes.cgst,taxes.sgst,taxes.igst,product.average_cost);
        update erp_trade.products set stock=stock-amount where id=product.id;
        insert into erp_trade.stock_moves(product_id,quantity,source,invoice_id,created_by)
          values(product.id,-amount,'invoice',record_key,actor_id);
      end loop;
      select * into taxes from erp_trade.tax(charges,charge_rate,same_state);
      sum_cgst := sum_cgst+taxes.cgst;
      sum_sgst := sum_sgst+taxes.sgst;
      sum_igst := sum_igst+taxes.igst;
      update erp_trade.invoices set taxable_amount=document_subtotal,discount=total_discount,
        cgst=sum_cgst,sgst=sum_sgst,igst=sum_igst,total=document_subtotal+erp_trade.invoices.charges+sum_cgst+sum_sgst+sum_igst where id=record_key;
    end if;
  end if;
  result := jsonb_build_object('id',record_key);
  insert into erp_trade.requests(actor,request_id,operation,payload,result) values(actor_id,request_id,operation,payload,result);
  insert into erp_access.audit(actor,action,target) values(actor_id,operation,record_key::text);
  return result;
exception
  when no_data_found then raise exception 'A referenced record was not found';
  when unique_violation then raise exception 'A duplicate SKU, category, vendor reference, or document line was found';
end
$$;

revoke all on all tables in schema erp_trade from public, anon, authenticated;
revoke execute on all functions in schema erp_trade from public, anon, authenticated;
revoke execute on function public.erp_trade_directory(text,integer,text), public.erp_trade_choices(text,text,text),
  public.erp_trade_detail(text,uuid), public.erp_trade_change(text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.erp_trade_directory(text,integer,text), public.erp_trade_choices(text,text,text),
  public.erp_trade_detail(text,uuid), public.erp_trade_change(text,uuid,jsonb) to authenticated;
commit;
