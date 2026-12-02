begin;
create schema erp_supplier_returns;
revoke all on schema erp_supplier_returns from public,anon,authenticated;

create table erp_supplier_returns.notes (
  id uuid primary key default gen_random_uuid(),
  number bigint generated always as identity unique,
  purchase_id uuid not null references erp_trade.purchases,
  warehouse_id uuid not null references erp_fulfil.warehouses,
  vendor_snapshot jsonb not null,
  supplier_reference text not null check(length(supplier_reference) between 1 and 150),
  reason text not null check(length(reason) between 1 and 500),
  taxable numeric(18,2) not null check(taxable>=0),
  gst numeric(18,2) not null check(gst>=0),
  total numeric(18,2) generated always as (taxable+gst) stored,
  refund numeric(18,2) not null check(refund>=0 and refund<=taxable+gst),
  refund_method text check(refund_method in ('cash','upi','bank_transfer','credit_card','debit_card')),
  refund_reference text not null default '',
  created_by uuid not null references auth.users,
  created_at timestamptz not null default now(),
  check((refund=0 and refund_method is null) or (refund>0 and refund_method is not null and refund_reference<>''))
);
create unique index supplier_returns_reference on erp_supplier_returns.notes(purchase_id,lower(supplier_reference));
create index supplier_returns_created on erp_supplier_returns.notes(created_at);
create table erp_supplier_returns.lines (
  id uuid primary key default gen_random_uuid(),
  note_id uuid not null references erp_supplier_returns.notes,
  purchase_line_id uuid not null references erp_trade.purchase_lines,
  quantity numeric(16,3) not null check(quantity>0),
  taxable numeric(18,2) not null check(taxable>=0),
  gst numeric(18,2) not null check(gst>=0),
  unit_cost numeric(18,6) not null check(unit_cost>=0),
  unique(note_id,purchase_line_id)
);
create index supplier_returns_line on erp_supplier_returns.lines(purchase_line_id);
alter table erp_supplier_returns.notes enable row level security;
alter table erp_supplier_returns.lines enable row level security;

alter table erp_trade.stock_moves add column supplier_return_line_id uuid unique references erp_supplier_returns.lines;
alter table erp_trade.stock_moves drop constraint stock_move_source_check;
alter table erp_trade.stock_moves add constraint stock_move_source_check check(
  (source='supplier_return' and receipt_id is null and invoice_id is null and return_line_id is null and supplier_return_line_id is not null and quantity<0)
  or (supplier_return_line_id is null and (
    (source='return' and receipt_id is null and invoice_id is null and return_line_id is not null and quantity>0)
    or (return_line_id is null and (
      (source='receipt' and receipt_id is not null and invoice_id is null and quantity>0)
      or (source='opening' and receipt_id is null and invoice_id is null and quantity>0)
      or (source='invoice' and invoice_id is not null and receipt_id is null and quantity<0)))))
);

create function erp_supplier_returns.can_post() returns boolean language sql stable set search_path = '' as $$
  select public.erp_has_permission('purchases.view') and public.erp_has_permission('purchases.approve')
    and public.erp_has_permission('purchases.view_purchase_prices') and public.erp_has_permission('inventory.edit')
$$;

create function erp_supplier_returns.purchase_adjustment(purchase_key uuid)
returns table(credit numeric,refunded numeric) language sql stable set search_path = '' as $$
  select coalesce(sum(total),0),coalesce(sum(refund),0) from erp_supplier_returns.notes where purchase_id=purchase_key
$$;

create or replace function erp_returns.guard_payment_reversal() returns trigger language plpgsql set search_path = '' as $$
declare source_key uuid := coalesce(new.invoice_id,new.purchase_id);
begin
  if new.reversal_of is null or source_key is null then return new; end if;
  if exists(
    with refunds as (
      select (created_at at time zone 'Asia/Kolkata')::date as day,refund
        from erp_returns.notes where invoice_id=new.invoice_id and refund>0
      union all
      select (created_at at time zone 'Asia/Kolkata')::date,refund
        from erp_supplier_returns.notes where purchase_id=new.purchase_id and refund>0
    ), dates as (
      select new.booked_on as day
      union select e.booked_on from erp_finance.entries e where (e.invoice_id=source_key or e.purchase_id=source_key) and e.booked_on>=new.booked_on
      union select r.day from refunds r where r.day>=new.booked_on
    )
    select 1 from dates where exists(select 1 from refunds)
      and erp_finance.paid(source_key,new.kind,dates.day)-new.amount<
        coalesce((select sum(r.refund) from refunds r where r.day<=dates.day),0)
  ) then raise exception 'This reversal would leave a recorded refund without a matching payment'; end if;
  return new;
end
$$;

create function erp_supplier_returns.calculate(payload jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare purchase erp_trade.purchases;
declare line erp_trade.purchase_lines;
declare entry jsonb;
declare history record;
declare adjustment record;
declare seen uuid[] := '{}';
declare warehouse_key uuid := nullif(payload->>'warehouse_id','')::uuid;
declare location text;
declare selected_quantity numeric;
declare taxable_value numeric;
declare gst_value numeric;
declare total_taxable numeric := 0;
declare total_gst numeric := 0;
declare current_balance numeric;
declare selected_lines jsonb := '[]';
declare reason_value text := trim(coalesce(payload->>'reason',''));
declare reference_value text := trim(coalesce(payload->>'supplier_reference',''));
begin
  if jsonb_typeof(payload) is distinct from 'object' or jsonb_typeof(payload->'lines') is distinct from 'array'
    or jsonb_array_length(payload->'lines') not between 1 and 100 then raise exception 'Select one to 100 purchase lines'; end if;
  if length(reason_value) not between 1 and 500 then raise exception 'Enter a reason for the supplier return'; end if;
  if length(reference_value) not between 1 and 150 then raise exception 'Enter the supplier credit reference'; end if;
  select * into strict purchase from erp_trade.purchases where id=(payload->>'purchase_id')::uuid;
  if erp_trade.order_status(purchase.id)<>'Received' then raise exception 'Complete receipt of this purchase before posting a supplier return'; end if;
  if exists(select 1 from erp_supplier_returns.notes n where n.purchase_id=purchase.id and lower(n.supplier_reference)=lower(reference_value)) then
    raise exception 'This supplier credit reference is already recorded for the purchase';
  end if;
  select name into strict location from erp_fulfil.warehouses where id=warehouse_key;
  for entry in select value from jsonb_array_elements(payload->'lines') loop
    select l.* into strict line from erp_trade.purchase_lines l where id=(entry->>'purchase_line_id')::uuid and purchase_id=purchase.id;
    if line.id=any(seen) then raise exception 'Each purchase line may appear once'; end if;
    seen:=array_append(seen,line.id);
    selected_quantity:=erp_trade.decimal_value(entry->>'quantity',case when line.fractional then 3 else 0 end,0.001,line.received);
    select coalesce(sum(quantity),0) as quantity,coalesce(sum(taxable),0) as taxable,coalesce(sum(gst),0) as gst
      into history from erp_supplier_returns.lines where purchase_line_id=line.id;
    if history.quantity+selected_quantity>line.received then raise exception 'Return quantity exceeds the remaining received quantity for %',line.product_name; end if;
    if selected_quantity>coalesce((select b.quantity from erp_fulfil.balances b where b.warehouse_id=warehouse_key and b.product_id=line.product_id),0) then
      raise exception 'Insufficient stock for % in the selected warehouse',line.product_name;
    end if;
    taxable_value:=round(line.taxable_amount*(history.quantity+selected_quantity)/line.received,2)-history.taxable;
    gst_value:=round(line.tax*(history.quantity+selected_quantity)/line.received,2)-history.gst;
    total_taxable:=total_taxable+taxable_value;
    total_gst:=total_gst+gst_value;
    selected_lines:=selected_lines||jsonb_build_array(jsonb_build_object('purchase_line_id',line.id,'item',line.product_name,
      'quantity',selected_quantity,'unit',line.unit,'taxable',taxable_value,'gst',gst_value));
  end loop;
  select * into adjustment from erp_supplier_returns.purchase_adjustment(purchase.id);
  current_balance:=purchase.subtotal+purchase.gst+purchase.freight+purchase.loading-adjustment.credit
    -erp_finance.paid(purchase.id,'vendor_payment')+adjustment.refunded;
  return jsonb_build_object('lines',selected_lines,'taxable',total_taxable,'gst',total_gst,'total',total_taxable+total_gst,
    'refund',greatest(0,total_taxable+total_gst-current_balance),'warehouse',location);
exception when no_data_found then raise exception 'Select an existing received purchase, purchase line, and warehouse';
end
$$;

create function public.erp_supplier_returns_preview(payload jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not erp_supplier_returns.can_post() then raise exception 'Access denied'; end if;
  return erp_supplier_returns.calculate(payload);
end
$$;

create function public.erp_supplier_returns_post(payload jsonb, request_id uuid, expected jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare saved erp_trade.requests;
declare actor_id uuid := auth.uid();
declare preview jsonb;
declare note_key uuid;
declare return_key uuid;
declare entry jsonb;
declare line erp_trade.purchase_lines;
declare quantity_value numeric;
declare cost_value numeric;
declare refund_value numeric;
declare refund_method_value text := nullif(payload->>'refund_method','');
declare refund_reference_value text := trim(coalesce(payload->>'refund_reference',''));
declare warehouse_key uuid := nullif(payload->>'warehouse_id','')::uuid;
declare result jsonb;
begin
  if not erp_supplier_returns.can_post() then raise exception 'Access denied'; end if;
  if request_id is null then raise exception 'Invalid request'; end if;
  perform pg_advisory_xact_lock(42019);
  if not erp_supplier_returns.can_post() then raise exception 'Access denied'; end if;
  select * into saved from erp_trade.requests r where r.actor=actor_id and r.request_id=erp_supplier_returns_post.request_id;
  if found then
    if saved.operation<>'purchase.return' or saved.payload<>payload then raise exception 'Request already used for another change'; end if;
    return saved.result;
  end if;
  preview:=erp_supplier_returns.calculate(payload);
  if preview is distinct from expected then raise exception 'Return amounts changed. Review a new preview before posting'; end if;
  refund_value:=(preview->>'refund')::numeric;
  if refund_value>0 then
    if not public.erp_has_permission('payments.manage_payments') then raise exception 'Recording this supplier refund requires Manage payments permission'; end if;
    if refund_method_value is null or refund_method_value not in ('cash','upi','bank_transfer','credit_card','debit_card')
      or length(refund_reference_value) not between 1 and 150 then raise exception 'Record the received refund method and reference'; end if;
  else
    refund_method_value:=null;
    refund_reference_value:='';
  end if;
  insert into erp_supplier_returns.notes(purchase_id,warehouse_id,vendor_snapshot,supplier_reference,reason,taxable,gst,refund,refund_method,refund_reference,created_by)
    select p.id,warehouse_key,to_jsonb(v)-'id'-'kind',trim(payload->>'supplier_reference'),trim(payload->>'reason'),
      (preview->>'taxable')::numeric,(preview->>'gst')::numeric,refund_value,refund_method_value,refund_reference_value,actor_id
      from erp_trade.purchases p join erp_trade.parties v on v.id=p.vendor_id where p.id=(payload->>'purchase_id')::uuid
    returning id into note_key;
  for entry in select value from jsonb_array_elements(preview->'lines') loop
    quantity_value:=(entry->>'quantity')::numeric;
    select * into strict line from erp_trade.purchase_lines where id=(entry->>'purchase_line_id')::uuid;
    update erp_trade.products set stock=stock-quantity_value where id=line.product_id returning average_cost into cost_value;
    insert into erp_supplier_returns.lines(note_id,purchase_line_id,quantity,taxable,gst,unit_cost)
      values(note_key,line.id,quantity_value,(entry->>'taxable')::numeric,(entry->>'gst')::numeric,cost_value) returning id into return_key;
    insert into erp_trade.stock_moves(product_id,quantity,source,warehouse_id,supplier_return_line_id,created_by)
      values(line.product_id,-quantity_value,'supplier_return',warehouse_key,return_key,actor_id);
  end loop;
  result:=jsonb_build_object('id',note_key);
  insert into erp_trade.requests(actor,request_id,operation,payload,result) values(actor_id,request_id,'purchase.return',payload,result);
  insert into erp_access.audit(actor,action,target) values(actor_id,'purchase.return',note_key::text);
  return result;
end
$$;

create function public.erp_supplier_returns_choices(search_term text default '')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not erp_supplier_returns.can_post() then raise exception 'Access denied'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(s) order by s.number desc),'[]') from (
    select p.id,p.number,v.name as party,p.created_at,p.vendor_reference
    from erp_trade.purchases p join erp_trade.parties v on v.id=p.vendor_id
    where erp_trade.order_status(p.id)='Received' and lower(concat_ws(' ',v.name,p.vendor_reference,
      'PO-'||lpad(p.number::text,greatest(5,length(p.number::text)),'0'))) like '%'||lower(left(coalesce(search_term,''),100))||'%'
    order by p.number desc limit 25) s);
end
$$;

create function public.erp_supplier_returns_source(purchase_key uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  if not erp_supplier_returns.can_post() then raise exception 'Access denied'; end if;
  select jsonb_build_object('id',p.id,'number',p.number,'party',v.name,
    'lines',(select coalesce(jsonb_agg(to_jsonb(s) order by s.product_name,s.id),'[]') from (
      select l.id,l.product_name,l.unit,l.fractional,
        l.received-coalesce((select sum(r.quantity) from erp_supplier_returns.lines r where r.purchase_line_id=l.id),0) as remaining
      from erp_trade.purchase_lines l where l.purchase_id=p.id) s))
  into result from erp_trade.purchases p join erp_trade.parties v on v.id=p.vendor_id
  where p.id=purchase_key and erp_trade.order_status(p.id)='Received';
  if result is null then raise exception 'Select a fully received purchase'; end if;
  return result;
end
$$;

create function public.erp_supplier_returns_read(search_term text default '', page_number int default 0, note_key uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare prices boolean := public.erp_has_permission('purchases.view_purchase_prices');
declare finances boolean := prices and (public.erp_has_permission('payments.view') or public.erp_has_permission('payments.manage_payments'));
declare result jsonb;
begin
  if not public.erp_has_permission('purchases.view') then raise exception 'Access denied'; end if;
  select coalesce(jsonb_agg(s.item order by s.number desc),'[]') into result from (
    select n.number,jsonb_build_object('id',n.id,'number',n.number,'created_at',n.created_at,'purchase_id',p.id,'purchase_number',p.number,
      'purchase_date',p.created_at,'supplier_reference',n.supplier_reference,'party',n.vendor_snapshot->>'name','vendor',n.vendor_snapshot,
      'warehouse',w.name,'reason',n.reason)
      || case when prices then jsonb_build_object('taxable',n.taxable,'gst',n.gst,'total',n.total) else '{}' end
      || case when finances then jsonb_build_object('refund',n.refund,'refund_method',n.refund_method,'refund_reference',n.refund_reference) else '{}' end
      || case when note_key is not null then jsonb_build_object('lines',(select coalesce(jsonb_agg(
        jsonb_build_object('purchase_line_id',pl.id,'item',pl.product_name,'quantity',l.quantity,'unit',pl.unit)
        || case when prices then jsonb_build_object('taxable',l.taxable,'gst',l.gst) else '{}' end
        order by pl.product_name,l.id),'[]') from erp_supplier_returns.lines l
        join erp_trade.purchase_lines pl on pl.id=l.purchase_line_id where l.note_id=n.id)) else '{}' end as item
    from erp_supplier_returns.notes n join erp_trade.purchases p on p.id=n.purchase_id join erp_fulfil.warehouses w on w.id=n.warehouse_id
    where (note_key is null or n.id=note_key) and lower(concat_ws(' ',n.vendor_snapshot->>'name',n.supplier_reference,
      'SRN-'||lpad(n.number::text,greatest(5,length(n.number::text)),'0'),'PO-'||lpad(p.number::text,greatest(5,length(p.number::text)),'0')))
      like '%'||lower(left(coalesce(search_term,''),100))||'%'
    order by n.number desc limit 26 offset greatest(0,least(coalesce(page_number,0),100000))*25
  ) s;
  return result;
end
$$;


create or replace function erp_finance.document_total(document_key uuid, payment_kind text)
returns numeric language sql stable set search_path = '' as $$
  select coalesce(case payment_kind
    when 'customer_payment' then (select i.total-a.credit+a.refunded from erp_trade.invoices i
      cross join lateral erp_returns.invoice_adjustment(i.id) a where i.id=document_key)
    when 'vendor_payment' then (select p.subtotal+p.gst+p.freight+p.loading-a.credit+a.refunded from erp_trade.purchases p
      cross join lateral erp_supplier_returns.purchase_adjustment(p.id) a where p.id=document_key and erp_trade.order_status(p.id)='Received')
  end,(select amount from erp_cutover.opening_balances where id=document_key and kind=payment_kind))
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
        i.customer_snapshot->>'name' as party,i.total-a.credit as total,false as opening,a.refunded,a.credit
      from erp_trade.invoices i cross join lateral erp_returns.invoice_adjustment(i.id) a where section='receivables'
      union all
      select p.id,'PO-'||lpad(p.number::text,greatest(5,length(p.number::text)),'0'),v.name,p.subtotal+p.gst+p.freight+p.loading-a.credit,false,a.refunded,a.credit
      from erp_trade.purchases p join erp_trade.parties v on v.id=p.vendor_id
      cross join lateral erp_supplier_returns.purchase_adjustment(p.id) a
      where section='payables' and erp_trade.order_status(p.id)='Received'
      union all
      select b.id,b.reference,p.name,b.amount,true,0,0 from erp_cutover.opening_balances b
        join erp_trade.parties p on p.id=b.party_id where b.kind=kind_value
    ), calculated as (
      select d.*,erp_finance.paid(d.id,kind_value)-d.refunded as paid from documents d where lower(d.number||' '||d.party) like term
    )
    select coalesce(jsonb_agg(to_jsonb(s) order by s.number desc),'[]') into result from (
      select c.*,c.total-c.paid as due from calculated c order by c.number desc,c.id limit 26 offset offset_rows
    ) s;
  elsif section in ('payments','expenses') then
    if not public.erp_has_permission(section||'.view') then raise exception 'Access denied'; end if;
    select coalesce(jsonb_agg(to_jsonb(s) order by s.booked_on desc,s.entry_number desc,s.id),'[]') into result from (
      select e.id,e.entry_number,e.kind,case when e.reversal_of is null then e.amount else -e.amount end as amount,
        e.method,e.booked_on,e.memo,e.category,e.reversal_of,
        exists(select 1 from erp_finance.entries r where r.reversal_of=e.id) as reversed,
        coalesce(i.customer_snapshot->>'name',v.name,party.name) as party,
        case when i.id is not null then 'INV-'||lpad(i.number::text,greatest(5,length(i.number::text)),'0')
          when p.id is not null then 'PO-'||lpad(p.number::text,greatest(5,length(p.number::text)),'0') else b.reference end as document, b.id is not null as opening,false as refund_entry
      from erp_finance.entries e left join erp_trade.invoices i on e.invoice_id=i.id
        left join erp_trade.purchases p on e.purchase_id=p.id left join erp_trade.parties v on p.vendor_id=v.id
        left join erp_cutover.opening_balances b on b.id=e.opening_balance_id left join erp_trade.parties party on party.id=b.party_id
      where (e.kind='expense')=(section='expenses') and lower(concat_ws(' ',e.memo,e.category,e.method,i.customer_snapshot->>'name',v.name,party.name,b.reference)) like term
      union all
      select n.id,-n.number,'customer_payment',-n.refund,n.refund_method,(n.created_at at time zone 'Asia/Kolkata')::date,
        n.refund_reference,null,null,false,i.customer_snapshot->>'name',
        'CN-'||lpad(n.number::text,greatest(5,length(n.number::text)),'0'),false,true
      from erp_returns.notes n join erp_trade.invoices i on i.id=n.invoice_id
      where section='payments' and n.refund>0 and lower(concat_ws(' ',n.refund_reference,i.customer_snapshot->>'name',
        'CN-'||lpad(n.number::text,greatest(5,length(n.number::text)),'0'))) like term
      union all
      select n.id,-n.number,'vendor_payment',-n.refund,n.refund_method,(n.created_at at time zone 'Asia/Kolkata')::date,
        n.refund_reference,null,null,false,n.vendor_snapshot->>'name',
        'SRN-'||lpad(n.number::text,greatest(5,length(n.number::text)),'0'),false,true
      from erp_supplier_returns.notes n
      where section='payments' and n.refund>0 and lower(concat_ws(' ',n.refund_reference,n.vendor_snapshot->>'name',
        'SRN-'||lpad(n.number::text,greatest(5,length(n.number::text)),'0'))) like term
      order by booked_on desc,entry_number desc,id limit 26 offset offset_rows
    ) s;
  else raise exception 'Unknown finance section';
  end if;
  return result;
end
$$;

create or replace function public.erp_finance_report(from_date date, to_date date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
declare can_profit boolean := public.erp_has_permission('reports.view_profit');
declare revenue numeric;
declare gst numeric;
declare cogs numeric;
declare expenses numeric;
declare taxable_credits numeric;
declare tax_credits numeric;
declare restored_cogs numeric;
declare supplier_variance numeric;
begin
  if not public.erp_has_permission('reports.view') then raise exception 'Access denied'; end if;
  if from_date is null or to_date is null or from_date>to_date or to_date-from_date>366 then raise exception 'Choose a date range of up to one year'; end if;
  select coalesce(sum(taxable_amount+charges),0),coalesce(sum(cgst+sgst+igst),0) into revenue,gst
  from erp_trade.invoices where (created_at at time zone 'Asia/Kolkata')::date between from_date and to_date;
  select coalesce(sum(n.taxable),0),coalesce(sum(n.cgst+n.sgst+n.igst),0) into taxable_credits,tax_credits
    from erp_returns.notes n where (n.created_at at time zone 'Asia/Kolkata')::date between from_date and to_date;
  revenue:=revenue-taxable_credits;
  gst:=gst-tax_credits;
  select jsonb_build_object('revenue',revenue,'gst',gst,
    'receipts',coalesce(sum(signed_amount) filter(where kind='customer_payment'),0),
    'vendor_payments',coalesce(sum(signed_amount) filter(where kind='vendor_payment'),0),
    'expense_payments',coalesce(sum(signed_amount) filter(where kind='expense'),0),
    'cash_net',coalesce(sum(case when kind='customer_payment' then signed_amount else -signed_amount end) filter(where method='cash'),0),
    'noncash_net',coalesce(sum(case when kind='customer_payment' then signed_amount else -signed_amount end) filter(where method<>'cash'),0))
  into result from (
    select kind,method,case when reversal_of is null then amount else -amount end signed_amount
    from erp_finance.entries where booked_on between from_date and to_date
    union all
    select 'customer_payment',refund_method,-refund from erp_returns.notes
      where refund>0 and (created_at at time zone 'Asia/Kolkata')::date between from_date and to_date
    union all
    select 'vendor_payment',refund_method,-refund from erp_supplier_returns.notes
      where refund>0 and (created_at at time zone 'Asia/Kolkata')::date between from_date and to_date
  ) e;
  if can_profit then
    select coalesce(sum(l.cost_snapshot*l.quantity),0) into cogs
      from erp_trade.invoice_lines l join erp_trade.invoices i on i.id=l.invoice_id
      where (i.created_at at time zone 'Asia/Kolkata')::date between from_date and to_date;
    select coalesce(sum(il.cost_snapshot*l.quantity),0) into restored_cogs
      from erp_returns.lines l join erp_returns.notes n on n.id=l.note_id
      join erp_trade.invoice_lines il on il.id=l.invoice_line_id
      where l.restock and (n.created_at at time zone 'Asia/Kolkata')::date between from_date and to_date;
    cogs:=round(cogs-restored_cogs,2);
    expenses := (result->>'expense_payments')::numeric;
    select coalesce(round(sum(l.taxable-l.unit_cost*l.quantity),2),0) into supplier_variance
      from erp_supplier_returns.lines l join erp_supplier_returns.notes n on n.id=l.note_id
      where (n.created_at at time zone 'Asia/Kolkata')::date between from_date and to_date;
    result := result || jsonb_build_object('cogs',cogs,'gross_profit',revenue-cogs,
      'supplier_return_variance',supplier_variance,'operating_result',revenue-cogs-expenses+supplier_variance);
  end if;
  return result;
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
      where d.due_on<active_today and erp_finance.document_total(i.id,'customer_payment')>erp_finance.paid(i.id,'customer_payment');
    count_rows := count_rows + (select count(*) from erp_insights.due_dates d join erp_cutover.opening_balances b on b.id=d.opening_balance_id
      where d.kind='receivables' and d.due_on<active_today and b.amount>erp_finance.paid(b.id,'customer_payment'));
    alerts := alerts || jsonb_build_array(jsonb_build_object('kind','receivables','count',count_rows));
    select count(*) into count_rows from erp_insights.due_dates d join erp_trade.purchases p on p.id=d.purchase_id
      where d.due_on<=active_today and erp_finance.document_total(p.id,'vendor_payment')>erp_finance.paid(p.id,'vendor_payment');
    count_rows := count_rows + (select count(*) from erp_insights.due_dates d join erp_cutover.opening_balances b on b.id=d.opening_balance_id
      where d.kind='payables' and d.due_on<=active_today and b.amount>erp_finance.paid(b.id,'vendor_payment'));
    alerts := alerts || jsonb_build_array(jsonb_build_object('kind','payables','count',count_rows));
  end if;
  return result || jsonb_build_object('alerts',alerts);
end
$$;

create or replace function public.erp_exchange_export(dataset text, search_term text default '', from_date date default null, to_date date default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare permission_module text := case dataset when 'customers' then 'customers' when 'vendors' then 'vendors' when 'staff' then 'hr'
  when 'inventory' then 'inventory' when 'categories' then 'inventory' when 'sales' then 'sales' when 'purchases' then 'purchases' when 'purchase_history' then 'purchases' when 'supplier_returns' then 'purchases'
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
    and dataset not in ('sales','purchases','payments','expenses','reorders','delivery','quotations','reports','purchase_history','supplier_returns') then raise exception 'Date filters are unavailable for this data set'; end if;

  if dataset='reports' then
    return (select coalesce(jsonb_agg(jsonb_build_object('metric',value.key,'amount',value.value) order by value.key),'[]')
      from jsonb_each(public.erp_finance_report(coalesce(from_date,date_trunc('month',erp_finance.today())::date),coalesce(to_date,erp_finance.today()))) value
      where lower(replace(value.key,'_',' ')) like '%'||lower(left(coalesce(search_term,''),100))||'%');
  end if;

  loop
    if dataset in ('inventory','categories','customers','vendors','sales','purchases') then
      page_rows := public.erp_trade_directory(case when dataset='categories' then 'inventory' else dataset end,selected_page,search_term)
        -> case when dataset='categories' then 'categories' else 'rows' end;
    elsif dataset='supplier_returns' then
      page_rows := public.erp_supplier_returns_read(search_term,selected_page,null);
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
        if dataset='supplier_returns' then item := item-'vendor'; end if;
        result := result || jsonb_build_array(item
          - 'id' - 'created_by' - 'requested_by' - 'staff_id' - 'portal_user' - 'portal_email' - 'portal_role' - 'portal_active'
          - 'purchase_id' - 'reversal_of' - 'customer_id' - 'product_id' - 'vendor_id' - 'order_id' - 'invoice_id' - 'invoice_line_id' - 'lines' - 'category_id'
         );
      end if;
    end loop;
    exit when dataset='categories' or jsonb_array_length(page_rows)<=25;
    selected_page := selected_page+1;
  end loop;
  return result;
end
$$;

revoke all on all tables in schema erp_supplier_returns from public,anon,authenticated;
revoke execute on all functions in schema erp_supplier_returns from public,anon,authenticated;
revoke execute on function public.erp_supplier_returns_preview(jsonb),public.erp_supplier_returns_post(jsonb,uuid,jsonb),
  public.erp_supplier_returns_choices(text),public.erp_supplier_returns_source(uuid),public.erp_supplier_returns_read(text,int,uuid) from public,anon,authenticated;
grant execute on function public.erp_supplier_returns_preview(jsonb),public.erp_supplier_returns_post(jsonb,uuid,jsonb),
  public.erp_supplier_returns_choices(text),public.erp_supplier_returns_source(uuid),public.erp_supplier_returns_read(text,int,uuid) to authenticated;
commit;
