begin;
create schema erp_cutover;
revoke all on schema erp_cutover from public,anon,authenticated;

create table erp_cutover.opening_balances (
  id uuid primary key default gen_random_uuid(),
  party_id uuid not null references erp_trade.parties,
  kind text not null check(kind in ('customer_payment','vendor_payment')),
  reference text not null check(length(trim(reference)) between 1 and 100),
  as_of date not null check(isfinite(as_of)),
  amount numeric(16,2) not null check(amount>0),
  created_by uuid not null references auth.users,
  created_at timestamptz not null default now()
);
create unique index cutover_balance_reference on erp_cutover.opening_balances(party_id,lower(reference));
alter table erp_cutover.opening_balances enable row level security;

create table erp_cutover.purchase_history (
  id uuid primary key default gen_random_uuid(),
  vendor_id uuid not null references erp_trade.parties,
  reference text not null check(length(trim(reference)) between 1 and 100),
  invoice_date date not null check(isfinite(invoice_date)),
  product_id uuid not null references erp_trade.products,
  sku text not null,
  product_name text not null,
  unit text not null,
  quantity numeric(16,3) not null check(quantity>0),
  rate numeric(16,2) not null check(rate>=0),
  gst numeric(16,2) not null check(gst>=0),
  freight_loading numeric(16,2) not null check(freight_loading>=0),
  created_by uuid not null references auth.users,
  created_at timestamptz not null default now()
);
create unique index cutover_purchase_reference on erp_cutover.purchase_history(vendor_id,lower(reference),product_id);
alter table erp_cutover.purchase_history enable row level security;

alter table erp_finance.entries add column opening_balance_id uuid references erp_cutover.opening_balances;
alter table erp_finance.entries drop constraint entries_check;
alter table erp_finance.entries add constraint entry_source_check check(
  (kind='expense' and invoice_id is null and purchase_id is null and opening_balance_id is null and category is not null and length(trim(category)) between 1 and 80)
  or (kind='customer_payment' and purchase_id is null and num_nonnulls(invoice_id,opening_balance_id)=1 and category is null)
  or (kind='vendor_payment' and invoice_id is null and num_nonnulls(purchase_id,opening_balance_id)=1 and category is null)
);
create index finance_opening_balance on erp_finance.entries(opening_balance_id) where opening_balance_id is not null;

create function erp_cutover.guard_purchase_reference() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.vendor_reference<>'' and exists(select 1 from erp_cutover.purchase_history h
    where h.vendor_id=new.vendor_id and lower(h.reference)=lower(new.vendor_reference)) then
    raise exception 'This vendor invoice reference already exists in purchase history';
  end if;
  return new;
end
$$;
create trigger cutover_purchase_duplicate before insert on erp_trade.purchases
  for each row execute function erp_cutover.guard_purchase_reference();

create function erp_cutover.post_row(dataset text, item jsonb) returns uuid
language plpgsql set search_path = '' as $$
declare party_key uuid;
declare party_count bigint;
declare product erp_trade.products;
declare record_key uuid;
declare is_customer boolean := dataset='opening_receivables';
declare party_kind text := case when is_customer then 'customer' else 'vendor' end;
declare payment_kind text := case when is_customer then 'customer_payment' else 'vendor_payment' end;
declare lookup_name text := trim(item->>case when is_customer then 'customer' else 'vendor' end);
declare reference_value text := trim(item->>'reference');
declare date_value date;
declare amount_value numeric;
begin
  if length(reference_value) is null or length(reference_value) not between 1 and 100 then raise exception 'Enter a legacy invoice reference'; end if;
  select count(*),min(id::text)::uuid into party_count,party_key from erp_trade.parties where kind=party_kind and lower(name)=lower(lookup_name);
  if party_count<>1 then raise exception 'Enter the exact name of one existing %',party_kind; end if;
  date_value := (item->>case when dataset='purchase_history' then 'invoice_date' else 'as_of' end)::date;
  if date_value is null or date_value<'1900-01-01' or date_value>erp_finance.today() then raise exception 'Enter a valid historical date on or before today'; end if;
  if dataset='purchase_history' then
    select * into product from erp_trade.products where sku=upper(trim(item->>'sku'));
    if not found then raise exception 'Enter a valid existing product SKU'; end if;
    if exists(select 1 from erp_trade.purchases where vendor_id=party_key and lower(vendor_reference)=lower(reference_value)) then
      raise exception 'This reference belongs to an operational purchase';
    end if;
    if exists(select 1 from erp_cutover.purchase_history where vendor_id=party_key and lower(reference)=lower(reference_value) and invoice_date<>date_value) then
      raise exception 'All lines for this vendor reference must use the same invoice date';
    end if;
    insert into erp_cutover.purchase_history(vendor_id,reference,invoice_date,product_id,sku,product_name,unit,quantity,rate,gst,freight_loading,created_by)
      values(party_key,reference_value,date_value,product.id,product.sku,product.name,product.unit,
        erp_trade.decimal_value(item->>'quantity',case when product.fractional then 3 else 0 end,0.001,9999999999),
        erp_trade.decimal_value(item->>'rate',2,0,9999999999),erp_trade.decimal_value(coalesce(item->>'gst','0'),2,0,9999999999),
        erp_trade.decimal_value(coalesce(item->>'freight_loading','0'),2,0,9999999999),auth.uid())
      returning id into record_key;
  else
    if is_customer and exists(select 1 from erp_trade.invoices where customer_id=party_key and upper(reference_value)=
      'INV-'||lpad(number::text,greatest(5,length(number::text)),'0')) then raise exception 'This reference belongs to a posted invoice'; end if;
    if not is_customer and exists(select 1 from erp_trade.purchases where vendor_id=party_key and
      (lower(vendor_reference)=lower(reference_value) or upper(reference_value)='PO-'||lpad(number::text,greatest(5,length(number::text)),'0'))) then
      raise exception 'This reference belongs to an operational purchase';
    end if;
    amount_value := erp_trade.decimal_value(item->>'amount',2,0.01,9999999999);
    insert into erp_cutover.opening_balances(party_id,kind,reference,as_of,amount,created_by)
      values(party_key,payment_kind,reference_value,date_value,amount_value,auth.uid()) returning id into record_key;
    if nullif(item->>'due_on','') is not null then
      perform public.erp_insights_due_set(case when is_customer then 'receivables' else 'payables' end,record_key,(item->>'due_on')::date);
    end if;
  end if;
  return record_key;
end
$$;

create function public.erp_cutover_history(search_term text default '', page_number int default 0)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare prices boolean := public.erp_has_permission('purchases.view_purchase_prices');
begin
  if not public.erp_has_permission('purchases.view') then raise exception 'Access denied'; end if;
  return (select coalesce(jsonb_agg(s.record),'[]') from (
    select jsonb_build_object('id',h.id,'vendor',p.name,'reference',h.reference,'invoice_date',h.invoice_date,'sku',h.sku,
      'product_name',h.product_name,'quantity',h.quantity,'unit',h.unit)
      || case when prices then jsonb_build_object('rate',h.rate,'gst',h.gst,'freight_loading',h.freight_loading,
        'total',round(h.quantity*h.rate,2)+h.gst+h.freight_loading) else '{}' end as record
    from erp_cutover.purchase_history h join erp_trade.parties p on p.id=h.vendor_id
    where lower(concat_ws(' ',h.reference,p.name,h.product_name,h.sku)) like '%'||lower(left(coalesce(search_term,''),100))||'%'
    order by h.invoice_date desc,h.id limit 26 offset greatest(0,least(coalesce(page_number,0),100000))*25) s);
end
$$;

alter table erp_insights.due_dates add column opening_balance_id uuid unique references erp_cutover.opening_balances;
alter table erp_insights.due_dates drop constraint due_dates_check;
alter table erp_insights.due_dates add constraint due_date_source_check check(
  num_nonnulls(invoice_id,purchase_id,opening_balance_id)=1 and
  ((kind='receivables' and invoice_id=document_id and purchase_id is null)
    or (kind='payables' and purchase_id=document_id and invoice_id is null)
    or opening_balance_id=document_id) is true
);
create or replace function erp_finance.paid(document_key uuid, payment_kind text, through_date date default 'infinity')
returns numeric language sql stable set search_path = '' as $$
  select coalesce(sum(case when reversal_of is null then amount else -amount end),0)
  from erp_finance.entries
  where kind=payment_kind and (invoice_id=document_key or purchase_id=document_key or opening_balance_id=document_key) and booked_on<=through_date
$$;

create or replace function erp_finance.document_total(document_key uuid, payment_kind text)
returns numeric language sql stable set search_path = '' as $$
  select coalesce(case payment_kind
    when 'customer_payment' then (select total from erp_trade.invoices where id=document_key)
    when 'vendor_payment' then (select subtotal+gst+freight+loading from erp_trade.purchases
      where id=document_key and erp_trade.order_status(id)='Received')
  end,(select amount from erp_cutover.opening_balances where id=document_key and kind=payment_kind))
$$;

create or replace function public.erp_finance_change(operation text, request_id uuid, payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor_id uuid := auth.uid();
  kind_value text := payload->>'kind';
  permission text;
  document_key uuid;
  invoice_key uuid;
  purchase_key uuid;
  opening_key uuid;
  reversal_key uuid;
  entry_key uuid;
  method_value text;
  original erp_finance.entries;
  saved erp_trade.requests;
  booked_date date;
  doc_date date;
  amount_value numeric;
  total_value numeric;
  memo_value text := trim(coalesce(payload->>'memo',''));
  category_value text;
  result jsonb;
begin
  if operation is null or operation not in ('finance.post','finance.reverse') then raise exception 'Unknown operation'; end if;
  if request_id is null or payload is null or jsonb_typeof(payload)<>'object' then raise exception 'Invalid request'; end if;
  if kind_value is null or kind_value not in ('customer_payment','vendor_payment','expense') then raise exception 'Select a valid entry type'; end if;
  permission := case when kind_value='expense' and operation='finance.reverse' then 'expenses.archive'
    when kind_value='expense' then 'expenses.create' else 'payments.manage_payments' end;
  if not public.erp_has_permission(permission) then raise exception 'Access denied'; end if;
  perform pg_advisory_xact_lock(42019);
  if not public.erp_has_permission(permission) then raise exception 'Access denied'; end if;

  select * into saved from erp_trade.requests r where r.actor=actor_id and r.request_id=erp_finance_change.request_id;
  if found then
    if saved.operation<>operation or saved.payload<>payload then raise exception 'Request already used for another change'; end if;
    return saved.result;
  end if;
  if length(memo_value)>300 then raise exception 'Limit the memo to 300 characters'; end if;
  if payload->>'booked_on' is null or payload->>'booked_on' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Enter a valid booking date'; end if;
  booked_date := (payload->>'booked_on')::date;
  if booked_date<'2000-01-01' or booked_date>erp_finance.today() then raise exception 'Booking date must be on or before today'; end if;

  if operation='finance.reverse' then
    select * into original from erp_finance.entries where id=(payload->>'entry_id')::uuid and kind=kind_value;
    if not found or original.reversal_of is not null
      or exists(select 1 from erp_finance.entries where reversal_of=original.id) then
      raise exception 'This entry is unavailable or has already been reversed';
    end if;
    if booked_date<original.booked_on or memo_value='' then raise exception 'Explain the reversal and use a date on or after the original entry'; end if;
    reversal_key := original.id;
    amount_value := original.amount;
    method_value := original.method;
    invoice_key := original.invoice_id;
    purchase_key := original.purchase_id;
    opening_key := original.opening_balance_id;
    category_value := original.category;
  else
    amount_value := erp_trade.decimal_value(payload->>'amount',2,0.01,9999999999);
    method_value := payload->>'method';
    if method_value is null or method_value not in ('cash','upi','bank_transfer','credit_card','debit_card') then raise exception 'Select a valid payment method'; end if;
    if kind_value='expense' then
      category_value := trim(coalesce(payload->>'category',''));
      if length(category_value) not between 1 and 80 or memo_value='' then raise exception 'Enter an expense category and description'; end if;
    else
      document_key := (payload->>'document_id')::uuid;
      total_value := erp_finance.document_total(document_key,kind_value);
      if total_value is null then raise exception 'Choose a posted invoice or a fully received purchase'; end if;
      select b.id,b.as_of into opening_key,doc_date from erp_cutover.opening_balances b
        where b.id=document_key and b.kind=kind_value;
      if opening_key is null then
        if kind_value='customer_payment' then
          invoice_key := document_key;
          select (created_at at time zone 'Asia/Kolkata')::date into doc_date from erp_trade.invoices where id=document_key;
        else
          purchase_key := document_key;
          select max((created_at at time zone 'Asia/Kolkata')::date) into doc_date from erp_trade.receipts where purchase_id=document_key;
        end if;
      end if;
      if booked_date<doc_date then raise exception 'Booking date cannot precede the invoice, final receipt, or opening balance date'; end if;
      -- Backdated entries must also fit the balance on every later posting date.
      if amount_value>total_value-coalesce((
        select max(erp_finance.paid(document_key,kind_value,dates.date_value))
        from (
          select booked_date as date_value
          union select booked_on from erp_finance.entries
            where (invoice_id=document_key or purchase_id=document_key or opening_balance_id=document_key) and kind=kind_value and booked_on>=booked_date
        ) dates
      ),0) then raise exception 'Payment exceeds the outstanding balance for the booking date'; end if;
    end if;
  end if;

  insert into erp_finance.entries(kind,invoice_id,purchase_id,opening_balance_id,amount,method,booked_on,memo,category,reversal_of,created_by)
    values(kind_value,invoice_key,purchase_key,opening_key,amount_value,method_value,booked_date,memo_value,category_value,reversal_key,actor_id)
    returning id into entry_key;
  result := jsonb_build_object('id',entry_key);
  insert into erp_trade.requests(actor,request_id,operation,payload,result) values(actor_id,request_id,operation,payload,result);
  insert into erp_access.audit(actor,action,target,details) values(actor_id,operation,entry_key::text,jsonb_build_object('kind',kind_value));
  return result;
end
$$;

create or replace function public.erp_finance_directory(section text, page_number integer default 0, search_term text default '')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
declare term text := '%'||lower(left(coalesce(search_term,''),100))||'%';
declare offset_rows integer := greatest(0,least(coalesce(page_number,0),100000))*25;
declare kind_value text;
begin
  if section in ('receivables','payables') then
    if not (public.erp_has_permission('payments.view') or public.erp_has_permission('payments.manage_payments')) then raise exception 'Access denied'; end if;
    kind_value := case section when 'receivables' then 'customer_payment' else 'vendor_payment' end;
    with documents as (
      select i.id, 'INV-'||lpad(i.number::text,greatest(5,length(i.number::text)),'0') as number,
        i.customer_snapshot->>'name' as party,i.total,false as opening
      from erp_trade.invoices i where section='receivables'
      union all
      select p.id,'PO-'||lpad(p.number::text,greatest(5,length(p.number::text)),'0'),v.name,p.subtotal+p.gst+p.freight+p.loading,false
      from erp_trade.purchases p join erp_trade.parties v on v.id=p.vendor_id
      where section='payables' and erp_trade.order_status(p.id)='Received'
      union all
      select b.id,b.reference,p.name,b.amount,true from erp_cutover.opening_balances b
        join erp_trade.parties p on p.id=b.party_id where b.kind=kind_value
    ), calculated as (
      select d.*,erp_finance.paid(d.id,kind_value) as paid from documents d where lower(d.number||' '||d.party) like term
    )
    select coalesce(jsonb_agg(to_jsonb(s) order by s.number desc),'[]') into result from (
      select c.*,c.total-c.paid as due from calculated c order by c.number desc,c.id limit 26 offset offset_rows
    ) s;
  elsif section in ('payments','expenses') then
    if not public.erp_has_permission(section||'.view') then raise exception 'Access denied'; end if;
    select coalesce(jsonb_agg(to_jsonb(s) order by s.booked_on desc,s.entry_number desc),'[]') into result from (
      select e.id,e.entry_number,e.kind,case when e.reversal_of is null then e.amount else -e.amount end as amount,
        e.method,e.booked_on,e.memo,e.category,e.reversal_of,
        exists(select 1 from erp_finance.entries r where r.reversal_of=e.id) as reversed,
        coalesce(i.customer_snapshot->>'name',v.name,party.name) as party,
        case when i.id is not null then 'INV-'||lpad(i.number::text,greatest(5,length(i.number::text)),'0')
          when p.id is not null then 'PO-'||lpad(p.number::text,greatest(5,length(p.number::text)),'0') else b.reference end as document, b.id is not null as opening
      from erp_finance.entries e left join erp_trade.invoices i on e.invoice_id=i.id
        left join erp_trade.purchases p on e.purchase_id=p.id left join erp_trade.parties v on p.vendor_id=v.id
        left join erp_cutover.opening_balances b on b.id=e.opening_balance_id left join erp_trade.parties party on party.id=b.party_id
      where (e.kind='expense')=(section='expenses') and lower(concat_ws(' ',e.memo,e.category,e.method,i.customer_snapshot->>'name',v.name,party.name,b.reference)) like term
      order by e.booked_on desc,e.entry_number desc limit 26 offset offset_rows
    ) s;
  else raise exception 'Unknown finance section';
  end if;
  return result;
end
$$;

create or replace function public.erp_insights_due_set(kind text, document_id uuid, due_on date) returns void
language plpgsql security definer set search_path = '' as $$
declare original_date date;
declare opening_key uuid;
begin
  if not public.erp_has_permission('payments.manage_payments') then raise exception 'Access denied'; end if;
  perform pg_advisory_xact_lock(42019);
  if not public.erp_has_permission('payments.manage_payments') then raise exception 'Access denied'; end if;
  select b.id into opening_key from erp_cutover.opening_balances b
    where b.id=document_id and ((erp_insights_due_set.kind='receivables' and b.kind='customer_payment') or (erp_insights_due_set.kind='payables' and b.kind='vendor_payment'));
  if opening_key is not null then original_date := '1900-01-01';
  elsif kind='receivables' then
    select (i.created_at at time zone 'Asia/Kolkata')::date into original_date from erp_trade.invoices i where i.id=document_id;
  elsif kind='payables' then
    select (p.created_at at time zone 'Asia/Kolkata')::date into original_date from erp_trade.purchases p where p.id=document_id and erp_trade.order_status(p.id)='Received';
  end if;
  if original_date is null then raise exception 'Select an eligible document'; end if;
  if due_on is null then
    delete from erp_insights.due_dates d where d.document_id=erp_insights_due_set.document_id;
  else
    if not isfinite(due_on) or due_on<original_date then raise exception 'Due date cannot precede the document'; end if;
    insert into erp_insights.due_dates as d(document_id,kind,invoice_id,purchase_id,opening_balance_id,due_on)
      values(document_id,kind,case when kind='receivables' and opening_key is null then document_id end,case when kind='payables' and opening_key is null then document_id end,opening_key,due_on)
    on conflict on constraint due_dates_pkey do update set due_on=excluded.due_on;
  end if;
  insert into erp_access.audit(actor,action,target,details) values(auth.uid(),'payment.due_date',document_id::text,jsonb_build_object('kind',kind));
end
$$;

create or replace function public.erp_insights_dashboard(from_date date, to_date date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare active_today date := erp_finance.today();
declare result jsonb := '{}';
declare alerts jsonb := '[]';
declare items jsonb;
declare count_rows bigint;
declare total_value numeric;
begin
  if not public.erp_has_permission('dashboard.view') then raise exception 'Access denied'; end if;
  if from_date is null or to_date is null or not isfinite(from_date) or not isfinite(to_date)
    or from_date>to_date or to_date-from_date>366 then raise exception 'Choose a date range of up to one year'; end if;
  if public.erp_has_permission('sales.view') then
    select count(*),coalesce(sum(total),0) into count_rows,total_value
    from erp_trade.invoices where created_at>=from_date::timestamp at time zone 'Asia/Kolkata'
      and created_at<(to_date+1)::timestamp at time zone 'Asia/Kolkata';
    select coalesce(jsonb_agg(to_jsonb(s) order by s.period),'[]') into items from (
      select date_trunc(case when to_date-from_date>45 then 'month' else 'day' end,created_at at time zone 'Asia/Kolkata')::date as period,
        sum(total) as total,count(*) as invoices
      from erp_trade.invoices where created_at>=from_date::timestamp at time zone 'Asia/Kolkata'
        and created_at<(to_date+1)::timestamp at time zone 'Asia/Kolkata'
      group by 1) s;
    result := result || jsonb_build_object('sales_total',total_value,'invoices',count_rows,'sales_trend',items);
  end if;
  if public.erp_has_permission('reports.view') and public.erp_has_permission('reports.view_profit') then
    result := result || jsonb_build_object('operating_result',public.erp_finance_report(from_date,to_date)->'operating_result');
  end if;
  if public.erp_has_permission('inventory.view') then
    select count(*) into count_rows from erp_trade.products;
    result := result || jsonb_build_object('products',count_rows);
    select count(*) into count_rows from erp_trade.products where stock=0;
    alerts := alerts || jsonb_build_array(jsonb_build_object('kind','sold_out','count',count_rows));
    select count(*) into count_rows from erp_trade.products where stock>0 and stock<=low_stock;
    alerts := alerts || jsonb_build_array(jsonb_build_object('kind','low_stock','count',count_rows));
  end if;
  if public.erp_has_permission('reorders.view') then
    select count(*) into count_rows from erp_operations.reorders where status in ('Pending','Approved');
    alerts := alerts || jsonb_build_array(jsonb_build_object('kind','reorders','count',count_rows));
  end if;
  if public.erp_has_permission('purchases.view') then
    select count(distinct purchase_id) into count_rows from erp_trade.purchase_lines where received<quantity;
    alerts := alerts || jsonb_build_array(jsonb_build_object('kind','receipts','count',count_rows));
  end if;
  if public.erp_has_permission('customers.view') then
    select count(*) into count_rows from erp_operations.followups where not completed and due_on<=active_today
      and (assigned_to=auth.uid() or created_by=auth.uid() or public.erp_has_permission('customers.approve'));
    alerts := alerts || jsonb_build_array(jsonb_build_object('kind','followups','count',count_rows));
  end if;
  if public.erp_has_permission('delivery.view') then
    select count(*) into count_rows from erp_fulfil.deliveries where status not in ('Delivered','Cancelled') and scheduled_on<=active_today;
    alerts := alerts || jsonb_build_array(jsonb_build_object('kind','deliveries','count',count_rows));
  end if;
  if public.erp_has_permission('payments.view') or public.erp_has_permission('payments.manage_payments') then
    select count(*) into count_rows from erp_insights.due_dates d join erp_trade.invoices i on i.id=d.invoice_id
      where d.due_on<active_today and i.total>erp_finance.paid(i.id,'customer_payment');
    count_rows := count_rows + (select count(*) from erp_insights.due_dates d join erp_cutover.opening_balances b on b.id=d.opening_balance_id
      where d.kind='receivables' and d.due_on<active_today and b.amount>erp_finance.paid(b.id,'customer_payment'));
    alerts := alerts || jsonb_build_array(jsonb_build_object('kind','receivables','count',count_rows));
    select count(*) into count_rows from erp_insights.due_dates d join erp_trade.purchases p on p.id=d.purchase_id
      where d.due_on<=active_today and p.subtotal+p.gst+p.freight+p.loading>erp_finance.paid(p.id,'vendor_payment');
    count_rows := count_rows + (select count(*) from erp_insights.due_dates d join erp_cutover.opening_balances b on b.id=d.opening_balance_id
      where d.kind='payables' and d.due_on<=active_today and b.amount>erp_finance.paid(b.id,'vendor_payment'));
    alerts := alerts || jsonb_build_array(jsonb_build_object('kind','payables','count',count_rows));
  end if;
  return result || jsonb_build_object('alerts',alerts);
end
$$;

create or replace function public.erp_exchange_import(dataset text, mode text, rows jsonb, dry_run boolean, request_id uuid, preview_token text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor_id uuid := auth.uid();
declare permission_module text := case dataset when 'customers' then 'customers' when 'vendors' then 'vendors'
  when 'staff' then 'hr' when 'inventory' then 'inventory' when 'categories' then 'inventory' when 'opening_stock' then 'inventory'
  when 'purchase_history' then 'purchases' when 'opening_receivables' then 'payments' when 'opening_payables' then 'payments' end;
declare is_cutover boolean := dataset in ('purchase_history','opening_receivables','opening_payables');
declare item jsonb;
declare incoming jsonb;
declare summary jsonb := '[]';
declare seen text[] := '{}';
declare key text;
declare category text;
declare record_key uuid;
declare category_key uuid;
declare product_key uuid;
declare matches bigint;
declare row_number int := 1;
declare row_status text;
declare message text;
declare action text;
declare invalid int := 0;
declare cache erp_trade.requests;
declare request_payload jsonb := jsonb_build_object('dataset',dataset,'mode',mode,'rows',rows);
declare result jsonb;
declare fingerprint text;
declare plan jsonb := '[]';
declare calculated_token text;
declare stale boolean := false;
begin
  if permission_module is null or not public.erp_has_permission('excel.view')
    or not public.erp_has_permission('excel.create') or not public.erp_has_permission(permission_module||'.view')
    or (dataset='opening_stock' and not (public.erp_has_permission('inventory.edit') and public.erp_has_permission('inventory.view_purchase_prices')))
    or (dataset='purchase_history' and not (public.erp_has_permission('purchases.create') and public.erp_has_permission('purchases.view_purchase_prices')))
    or (dataset in ('opening_receivables','opening_payables') and not public.erp_has_permission('payments.manage_payments'))
    or (not is_cutover and dataset<>'opening_stock' and not public.erp_has_permission(permission_module||'.create'))
    or (mode='update' and not public.erp_has_permission(permission_module||'.edit')) then raise exception 'Access denied'; end if;
  if dry_run is null or request_id is null or mode is null or mode not in ('new','skip','update')
    or (mode='update' and (is_cutover or dataset in ('categories','opening_stock'))) or jsonb_typeof(rows) is distinct from 'array'
    or jsonb_array_length(rows) not between 1 and 200 or octet_length(rows::text)>1000000 then raise exception 'Invalid import request or batch size'; end if;

  perform pg_advisory_xact_lock(42019);
  if not public.erp_has_permission('excel.create') or not public.erp_has_permission('excel.view')
    or not public.erp_has_permission(permission_module||'.view')
    or (dataset='purchase_history' and not (public.erp_has_permission('purchases.create') and public.erp_has_permission('purchases.view_purchase_prices')))
    or (dataset in ('opening_receivables','opening_payables') and not public.erp_has_permission('payments.manage_payments'))
    or (not is_cutover and dataset<>'opening_stock' and not public.erp_has_permission(permission_module||'.create')) then raise exception 'Access denied'; end if;
  select * into cache from erp_trade.requests r where r.actor=actor_id and r.request_id=erp_exchange_import.request_id;
  if found and not dry_run then
    if cache.operation<>'excel.import' or cache.payload<>request_payload then raise exception 'Request already used for another change'; end if;
    return cache.result;
  end if;

  begin
    for item in select value from jsonb_array_elements(rows) loop
      row_number := row_number+1;
      message := '';
      key := null;
      fingerprint := null;
      row_status := 'Created';
      begin
        if jsonb_typeof(item) is distinct from 'object' then raise exception 'Invalid row'; end if;
        if is_cutover then
          key := coalesce(item->>'reference','');
          begin
            perform erp_cutover.post_row(dataset,item);
          exception when unique_violation then
            if mode<>'skip' then raise exception 'A matching legacy reference and record already exists'; end if;
            row_status := 'Skipped'; message := 'Existing legacy row kept';
          end;
        else
          key := lower(trim(case dataset when 'inventory' then item->>'sku' when 'opening_stock' then item->>'sku'
            when 'staff' then item->>'code' else item->>'name' end));
          if key is null or key='' or length(key)>150 then raise exception 'A valid SKU, staff code, or name is required'; end if;
          if key=any(seen) then
            if mode='skip' then row_status := 'Skipped'; message := 'Duplicate key within this workbook';
            else raise exception 'Duplicate key within this workbook'; end if;
          else
            seen := array_append(seen,key);
            if dataset in ('inventory','opening_stock') then
              select p.id into product_key from erp_trade.products p where p.sku=upper(key);
              record_key := product_key;
              if dataset='opening_stock' then
                if product_key is null then raise exception 'Import the product before its opening stock'; end if;
                if not exists(select 1 from erp_trade.stock_moves where product_id=product_key) then record_key := null; end if;
              end if;
            elsif dataset='categories' then
              select c.id into record_key from erp_trade.categories c where lower(c.name)=key;
            elsif dataset='staff' then
              select s.id into record_key from erp_fulfil.staff s where s.code=upper(key);
            else
              select count(*),min(id::text)::uuid into matches,record_key from erp_trade.parties
                where kind=case dataset when 'customers' then 'customer' else 'vendor' end and lower(name)=key;
              if matches>1 then raise exception 'Multiple existing contacts match this name'; end if;
            end if;
            if record_key is not null and mode='new' then raise exception 'A matching record already exists'; end if;
            if record_key is not null and mode='skip' then
              row_status := 'Skipped'; message := 'Existing record kept';
            else
              if record_key is not null then
                row_status := 'Updated';
                if dataset='inventory' then
                  select md5(to_jsonb(p)::text) into fingerprint from erp_trade.products p where p.id=record_key;
                elsif dataset='staff' then
                  select md5(to_jsonb(s)::text) into fingerprint from erp_fulfil.staff s where s.id=record_key;
                else
                  select md5(to_jsonb(p)::text) into fingerprint from erp_trade.parties p where p.id=record_key;
                end if;
              end if;
              incoming := item || jsonb_build_object('id',record_key);
              if dataset='inventory' then
                category := nullif(lower(trim(item->>'category')),'');
                select c.id into category_key from erp_trade.categories c where lower(c.name)=category;
                if category is not null and category_key is null then raise exception 'Category does not exist'; end if;
                incoming := incoming || jsonb_build_object('category_id',category_key);
                action := 'product.';
              elsif dataset='categories' then action := 'category.';
              elsif dataset='customers' then action := 'customer.';
              elsif dataset='vendors' then action := 'vendor.';
              end if;
              if dataset='staff' then
                perform public.erp_fulfil_change(case when record_key is null then 'staff.create' else 'staff.update' end,gen_random_uuid(),incoming);
              elsif dataset='opening_stock' then
                perform public.erp_trade_change('stock.opening',gen_random_uuid(),incoming||jsonb_build_object('id',product_key));
              else
                perform public.erp_trade_change(action||case when record_key is null then 'create' else 'edit' end,gen_random_uuid(),incoming);
              end if;
            end if;
          end if;
        end if;
      exception when data_exception or integrity_constraint_violation or raise_exception then
        row_status := 'Error'; message := SQLERRM; invalid := invalid+1;
      end;
      plan := plan || jsonb_build_array(fingerprint);
      summary := summary || jsonb_build_array(jsonb_build_object('row',row_number,'key',key,'status',row_status,'message',message));
    end loop;
    calculated_token := md5((request_payload||jsonb_build_object('summary',summary,'plan',plan))::text);
    stale := not dry_run and preview_token is distinct from calculated_token;
    if dry_run or invalid>0 or stale then raise sqlstate 'PZ001'; end if;
  exception when sqlstate 'PZ001' then null;
  end;

  result := jsonb_build_object('rows',summary,'errors',invalid,'saved',not dry_run and invalid=0 and not stale,
    'stale',stale,'preview_token',calculated_token);
  if not dry_run and invalid=0 and not stale then
    insert into erp_trade.requests(actor,request_id,operation,payload,result) values(actor_id,request_id,'excel.import',request_payload,result);
    insert into erp_access.audit(actor,action,target,details)
      values(actor_id,'excel.import',dataset,jsonb_build_object('rows',jsonb_array_length(rows),'mode',mode));
  end if;
  return result;
end
$$;

create or replace function public.erp_exchange_export(dataset text, search_term text default '', from_date date default null, to_date date default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare permission_module text := case dataset when 'customers' then 'customers' when 'vendors' then 'vendors' when 'staff' then 'hr'
  when 'inventory' then 'inventory' when 'categories' then 'inventory' when 'sales' then 'sales' when 'purchases' then 'purchases' when 'purchase_history' then 'purchases'
  when 'payments' then 'payments' when 'expenses' then 'expenses' when 'reorders' then 'reorders' when 'delivery' then 'delivery'
  when 'quotations' then 'sales' when 'warehouse' then 'inventory' when 'reports' then 'reports' end;
declare selected_page int := 0;
declare page_rows jsonb;
declare result jsonb := '[]';
declare item jsonb;
declare booked date;
declare source_count int := 0;
begin
  if permission_module is null or not public.erp_has_permission('excel.view') or not public.erp_has_permission('excel.export')
    or not public.erp_has_permission(permission_module||'.view') or not public.erp_has_permission(permission_module||'.export') then raise exception 'Access denied'; end if;
  if (from_date is not null and not isfinite(from_date)) or (to_date is not null and not isfinite(to_date))
    or from_date>to_date then raise exception 'Choose a valid date range'; end if;
  if (from_date is not null or to_date is not null)
    and dataset not in ('sales','purchases','payments','expenses','reorders','delivery','quotations','reports','purchase_history') then raise exception 'Date filters are unavailable for this data set'; end if;

  if dataset='reports' then
    return (select coalesce(jsonb_agg(jsonb_build_object('metric',value.key,'amount',value.value) order by value.key),'[]')
      from jsonb_each(public.erp_finance_report(coalesce(from_date,date_trunc('month',erp_finance.today())::date),coalesce(to_date,erp_finance.today()))) value
      where lower(replace(value.key,'_',' ')) like '%'||lower(left(coalesce(search_term,''),100))||'%');
  end if;

  loop
    if dataset in ('inventory','categories','customers','vendors','sales','purchases') then
      page_rows := public.erp_trade_directory(case when dataset='categories' then 'inventory' else dataset end,selected_page,search_term)
        -> case when dataset='categories' then 'categories' else 'rows' end;
    elsif dataset='purchase_history' then
      page_rows := public.erp_cutover_history(search_term,selected_page);
    elsif dataset in ('payments','expenses') then
      page_rows := public.erp_finance_directory(dataset,selected_page,search_term);
    elsif dataset in ('reorders','quotations') then
      page_rows := public.erp_operations_read(dataset,null,selected_page,search_term)->'rows';
    else
      page_rows := public.erp_fulfil_read(dataset,null,selected_page,search_term);
    end if;
    for item in select value from jsonb_array_elements(page_rows) with ordinality where dataset='categories' or ordinality<=25 loop
      source_count := source_count+1;
      if source_count>5000 then raise exception 'Export exceeds 5,000 source records. Narrow the search before downloading.'; end if;
      booked := coalesce((item->>'invoice_date')::date,(item->>'booked_on')::date,(item->>'scheduled_on')::date,(item->>'valid_through')::date,
        ((item->>'created_at')::timestamptz at time zone 'Asia/Kolkata')::date);
      if (from_date is null and to_date is null) or (booked is not null and (from_date is null or booked>=from_date) and (to_date is null or booked<=to_date)) then
        if dataset='categories' and lower(item->>'name') not like '%'||lower(left(coalesce(search_term,''),100))||'%' then continue; end if;
        if dataset='inventory' then
          item := item || jsonb_build_object('category',(select c.name from erp_trade.categories c where c.id=(item->>'category_id')::uuid));
        end if;
        result := result || jsonb_build_array(item
          - 'id' - 'created_by' - 'requested_by' - 'staff_id' - 'portal_user' - 'portal_email' - 'portal_role' - 'portal_active'
          - 'reversal_of' - 'customer_id' - 'product_id' - 'vendor_id' - 'order_id' - 'invoice_id' - 'invoice_line_id' - 'lines' - 'category_id'
         );
      end if;
    end loop;
    exit when dataset='categories' or jsonb_array_length(page_rows)<=25;
    selected_page := selected_page+1;
  end loop;
  return result;
end
$$;

revoke all on all tables in schema erp_cutover from public,anon,authenticated;
revoke execute on all functions in schema erp_cutover from public,anon,authenticated;
revoke execute on function public.erp_cutover_history(text,int) from public,anon,authenticated;
grant execute on function public.erp_cutover_history(text,int) to authenticated;
commit;
