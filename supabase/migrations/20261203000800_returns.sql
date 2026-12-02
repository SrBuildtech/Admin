begin;
create schema erp_returns;
revoke all on schema erp_returns from public,anon,authenticated;
create table erp_returns.notes (
  id uuid primary key default gen_random_uuid(),
  number bigint generated always as identity unique,
  invoice_id uuid not null references erp_trade.invoices,
  warehouse_id uuid references erp_fulfil.warehouses,
  reason text not null check(length(reason) between 1 and 500),
  taxable numeric(18,2) not null check(taxable>=0),
  cgst numeric(18,2) not null check(cgst>=0),
  sgst numeric(18,2) not null check(sgst>=0),
  igst numeric(18,2) not null check(igst>=0),
  total numeric(18,2) generated always as (taxable+cgst+sgst+igst) stored,
  refund numeric(18,2) not null check(refund>=0 and refund<=taxable+cgst+sgst+igst),
  refund_method text check(refund_method in ('cash','upi','bank_transfer','credit_card','debit_card')),
  refund_reference text not null default '',
  created_by uuid not null references auth.users,
  created_at timestamptz not null default now(),
  check((refund=0 and refund_method is null) or (refund>0 and refund_method is not null and refund_reference<>''))
);
create index returns_invoice on erp_returns.notes(invoice_id);
create index returns_created on erp_returns.notes(created_at);
create table erp_returns.lines (
  id uuid primary key default gen_random_uuid(),
  note_id uuid not null references erp_returns.notes,
  invoice_line_id uuid not null references erp_trade.invoice_lines,
  quantity numeric(16,3) not null check(quantity>0),
  restock boolean not null,
  taxable numeric(18,2) not null check(taxable>=0),
  cgst numeric(18,2) not null check(cgst>=0),
  sgst numeric(18,2) not null check(sgst>=0),
  igst numeric(18,2) not null check(igst>=0),
  unique(note_id,invoice_line_id)
);
create index returns_invoice_line on erp_returns.lines(invoice_line_id);
alter table erp_returns.notes enable row level security;
alter table erp_returns.lines enable row level security;

alter table erp_trade.stock_moves add column return_line_id uuid unique references erp_returns.lines;
alter table erp_trade.stock_moves drop constraint stock_moves_source_check;
alter table erp_trade.stock_moves drop constraint stock_moves_check;
alter table erp_trade.stock_moves add constraint stock_move_source_check check(
  (source='return' and receipt_id is null and invoice_id is null and return_line_id is not null and quantity>0)
  or (return_line_id is null and (
    (source='receipt' and receipt_id is not null and invoice_id is null and quantity>0)
    or (source='opening' and receipt_id is null and invoice_id is null and quantity>0)
    or (source='invoice' and invoice_id is not null and receipt_id is null and quantity<0)))
);
create or replace function erp_fulfil.capture_movement() returns trigger language plpgsql set search_path = '' as $$
begin
  new.warehouse_id := coalesce(new.warehouse_id,nullif(current_setting('erp_fulfil.location',true),'')::uuid,
    (select id from erp_fulfil.warehouses where main));
  perform erp_fulfil.apply_balance(new.warehouse_id,new.product_id,new.quantity);
  return new;
end
$$;

create function erp_returns.invoice_adjustment(invoice_key uuid)
returns table(credit numeric, refunded numeric) language sql stable set search_path = '' as $$
  select coalesce(sum(total),0),coalesce(sum(refund),0) from erp_returns.notes where invoice_id=invoice_key
$$;

create function erp_returns.guard_payment_reversal() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.reversal_of is not null and new.invoice_id is not null and exists(
    select 1 from erp_returns.notes n where n.invoice_id=new.invoice_id and n.refund>0
  ) and exists(
    select 1 from (
      select new.booked_on as day
      union select e.booked_on from erp_finance.entries e where e.invoice_id=new.invoice_id and e.booked_on>=new.booked_on
      union select (n.created_at at time zone 'Asia/Kolkata')::date from erp_returns.notes n where n.invoice_id=new.invoice_id
        and n.refund>0 and (n.created_at at time zone 'Asia/Kolkata')::date>=new.booked_on
    ) days where erp_finance.paid(new.invoice_id,'customer_payment',days.day)-new.amount<
      coalesce((select sum(n.refund) from erp_returns.notes n where n.invoice_id=new.invoice_id
        and (n.created_at at time zone 'Asia/Kolkata')::date<=days.day),0)
  ) then raise exception 'This reversal would leave a recorded refund without a matching customer receipt'; end if;
  return new;
end
$$;
create trigger returns_payment_reversal before insert on erp_finance.entries for each row execute function erp_returns.guard_payment_reversal();

create function erp_returns.calculate(payload jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare document erp_trade.invoices;
declare entry jsonb;
declare line erp_trade.invoice_lines;
declare historical record;
declare adjustment record;
declare selected uuid[] := '{}';
declare warehouse_key uuid := nullif(payload->>'warehouse_id','')::uuid;
declare location text;
declare quantity_value numeric;
declare taxable_value numeric;
declare cgst_value numeric;
declare sgst_value numeric;
declare igst_value numeric;
declare sum_taxable numeric := 0;
declare sum_cgst numeric := 0;
declare sum_sgst numeric := 0;
declare sum_igst numeric := 0;
declare credit_total numeric;
declare current_balance numeric;
declare restock_value boolean;
declare quantities_fractional boolean;
declare preview_lines jsonb := '[]';
declare reason_value text := trim(coalesce(payload->>'reason',''));
begin
  if jsonb_typeof(payload) is distinct from 'object' or jsonb_typeof(payload->'lines') is distinct from 'array'
    or jsonb_array_length(payload->'lines') not between 1 and 100 then raise exception 'Select one to 100 invoice lines'; end if;
  if length(reason_value) not between 1 and 500 then raise exception 'Enter a reason for this return'; end if;
  select * into strict document from erp_trade.invoices where id=(payload->>'invoice_id')::uuid;
  if warehouse_key is not null then
    select name into strict location from erp_fulfil.warehouses where id=warehouse_key;
  end if;
  for entry in select value from jsonb_array_elements(payload->'lines') loop
    select l.* into strict line from erp_trade.invoice_lines l where id=(entry->>'invoice_line_id')::uuid and invoice_id=document.id;
    if line.id=any(selected) then raise exception 'Each invoice line may appear once'; end if;
    selected:=array_append(selected,line.id);
    if exists(select 1 from erp_fulfil.deliveries d where d.invoice_line_id=line.id and d.status not in ('Delivered','Cancelled')) then
      raise exception 'Complete or cancel open deliveries for % before posting a return',line.product_name;
    end if;
    select p.fractional into quantities_fractional from erp_trade.products p where p.id=line.product_id;
    quantity_value:=erp_trade.decimal_value(entry->>'quantity',case when quantities_fractional then 3 else 0 end,0.001,line.quantity);
    restock_value:=coalesce((entry->>'restock')::boolean,false);
    if restock_value and warehouse_key is null then raise exception 'Select a warehouse for resalable stock'; end if;
    if restock_value and not public.erp_has_permission('inventory.edit') then raise exception 'Restocking requires inventory edit permission'; end if;
    select coalesce(sum(quantity),0) as quantity,coalesce(sum(taxable),0) as taxable,coalesce(sum(cgst),0) as cgst,
      coalesce(sum(sgst),0) as sgst,coalesce(sum(igst),0) as igst into historical
      from erp_returns.lines where invoice_line_id=line.id;
    if historical.quantity+quantity_value>line.quantity then raise exception 'Return quantity exceeds the remaining quantity for %',line.product_name; end if;
    taxable_value:=round(line.taxable_amount*(historical.quantity+quantity_value)/line.quantity,2)-historical.taxable;
    cgst_value:=round(line.cgst*(historical.quantity+quantity_value)/line.quantity,2)-historical.cgst;
    sgst_value:=round(line.sgst*(historical.quantity+quantity_value)/line.quantity,2)-historical.sgst;
    igst_value:=round(line.igst*(historical.quantity+quantity_value)/line.quantity,2)-historical.igst;
    sum_taxable:=sum_taxable+taxable_value;
    sum_cgst:=sum_cgst+cgst_value;
    sum_sgst:=sum_sgst+sgst_value;
    sum_igst:=sum_igst+igst_value;
    preview_lines:=preview_lines||jsonb_build_array(jsonb_build_object('invoice_line_id',line.id,'item',line.product_name,
      'quantity',quantity_value,'unit',line.unit,'hsn_sac',line.hsn_sac,'restock',restock_value,
      'taxable',taxable_value,'cgst',cgst_value,'sgst',sgst_value,'igst',igst_value));
  end loop;
  credit_total:=sum_taxable+sum_cgst+sum_sgst+sum_igst;
  select * into adjustment from erp_returns.invoice_adjustment(document.id);
  current_balance:=document.total-adjustment.credit-erp_finance.paid(document.id,'customer_payment')+adjustment.refunded;
  return jsonb_build_object('lines',preview_lines,'taxable',sum_taxable,'cgst',sum_cgst,'sgst',sum_sgst,
    'igst',sum_igst,'total',credit_total,'refund',greatest(0,credit_total-current_balance),'warehouse',location);
exception when no_data_found then raise exception 'Invoice, invoice line, or warehouse was not found';
end
$$;

create function public.erp_returns_preview(payload jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not (public.erp_has_permission('sales.view') and public.erp_has_permission('sales.approve')) then raise exception 'Access denied'; end if;
  return erp_returns.calculate(payload);
end
$$;

create function public.erp_returns_post(payload jsonb, request_id uuid, expected jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare saved erp_trade.requests;
declare actor_id uuid := auth.uid();
declare preview jsonb;
declare note_key uuid;
declare return_key uuid;
declare entry jsonb;
declare original erp_trade.invoice_lines;
declare amount_value numeric;
declare refund_value numeric;
declare refund_method_value text := nullif(payload->>'refund_method','');
declare refund_reference_value text := trim(coalesce(payload->>'refund_reference',''));
declare warehouse_key uuid := nullif(payload->>'warehouse_id','')::uuid;
declare restock_value boolean;
declare result jsonb;
begin
  if not (public.erp_has_permission('sales.view') and public.erp_has_permission('sales.approve')) then raise exception 'Access denied'; end if;
  if request_id is null then raise exception 'Invalid request'; end if;
  perform pg_advisory_xact_lock(42019);
  if not (public.erp_has_permission('sales.view') and public.erp_has_permission('sales.approve')) then raise exception 'Access denied'; end if;
  select * into saved from erp_trade.requests r where r.actor=actor_id and r.request_id=erp_returns_post.request_id;
  if found then
    if saved.operation<>'sales.return' or saved.payload<>payload then raise exception 'Request already used for another change'; end if;
    return saved.result;
  end if;
  preview:=erp_returns.calculate(payload);
  if preview is distinct from expected then raise exception 'Return amounts changed. Review a new preview before posting'; end if;
  refund_value:=(preview->>'refund')::numeric;
  if refund_value>0 then
    if not public.erp_has_permission('payments.manage_payments') then raise exception 'Posting this refund requires Manage payments permission'; end if;
    if refund_method_value is null or refund_method_value not in ('cash','upi','bank_transfer','credit_card','debit_card')
      or length(refund_reference_value) not between 1 and 150 then raise exception 'Record the completed refund method and reference'; end if;
  else
    refund_method_value:=null;
    refund_reference_value:='';
  end if;
  insert into erp_returns.notes(invoice_id,warehouse_id,reason,taxable,cgst,sgst,igst,refund,refund_method,refund_reference,created_by)
    values((payload->>'invoice_id')::uuid,warehouse_key,trim(payload->>'reason'),(preview->>'taxable')::numeric,(preview->>'cgst')::numeric,
      (preview->>'sgst')::numeric,(preview->>'igst')::numeric,refund_value,refund_method_value,refund_reference_value,actor_id)
    returning id into note_key;
  for entry in select value from jsonb_array_elements(preview->'lines') loop
    amount_value:=(entry->>'quantity')::numeric;
    restock_value:=(entry->>'restock')::boolean;
    select * into strict original from erp_trade.invoice_lines where id=(entry->>'invoice_line_id')::uuid;
    insert into erp_returns.lines(note_id,invoice_line_id,quantity,restock,taxable,cgst,sgst,igst)
      values(note_key,original.id,amount_value,restock_value,(entry->>'taxable')::numeric,(entry->>'cgst')::numeric,
        (entry->>'sgst')::numeric,(entry->>'igst')::numeric) returning id into return_key;
    if restock_value then
      update erp_trade.products set stock=stock+amount_value,
        average_cost=round((stock*average_cost+amount_value*original.cost_snapshot)/(stock+amount_value),6) where id=original.product_id;
      insert into erp_trade.stock_moves(product_id,quantity,source,warehouse_id,return_line_id,created_by)
        values(original.product_id,amount_value,'return',warehouse_key,return_key,actor_id);
    end if;
  end loop;
  result:=jsonb_build_object('id',note_key);
  insert into erp_trade.requests(actor,request_id,operation,payload,result) values(actor_id,request_id,'sales.return',payload,result);
  insert into erp_access.audit(actor,action,target) values(actor_id,'sales.return',note_key::text);
  return result;
end
$$;

create function public.erp_returns_source(invoice_key uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  if not (public.erp_has_permission('sales.view') and public.erp_has_permission('sales.approve')) then raise exception 'Access denied'; end if;
  select jsonb_build_object('id',i.id,'number',i.number,'party',i.customer_snapshot->>'name',
    'lines',(select coalesce(jsonb_agg(to_jsonb(s) order by s.product_name,s.id),'[]') from (
      select l.id,l.product_name,l.unit,p.fractional,
        l.quantity-coalesce((select sum(r.quantity) from erp_returns.lines r where r.invoice_line_id=l.id),0) as remaining,
        exists(select 1 from erp_fulfil.deliveries d where d.invoice_line_id=l.id and d.status not in ('Delivered','Cancelled')) as open_delivery
      from erp_trade.invoice_lines l join erp_trade.products p on p.id=l.product_id where l.invoice_id=i.id) s))
  into result from erp_trade.invoices i where i.id=invoice_key;
  if result is null then raise exception 'Invoice not found'; end if;
  return result;
end
$$;

create function public.erp_returns_read(search_term text default '', page_number int default 0, note_key uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare finances boolean := public.erp_has_permission('payments.view') or public.erp_has_permission('payments.manage_payments');
declare result jsonb;
begin
  if not public.erp_has_permission('sales.view') then raise exception 'Access denied'; end if;
  select coalesce(jsonb_agg(s.item order by s.number desc),'[]') into result from (
    select n.number, (to_jsonb(n)-'created_by'-'refund'-'refund_method'-'refund_reference')
      || case when finances then jsonb_build_object('refund',n.refund,'refund_method',n.refund_method,'refund_reference',n.refund_reference) else '{}' end
      || jsonb_build_object('invoice_number',i.number,'invoice_date',i.created_at,'party',i.customer_snapshot->>'name',
        'customer',i.customer_snapshot,'supplier',i.supplier_snapshot,'supplier_state',i.supplier_state,'supply_state',i.supply_state,'warehouse',w.name)
      || case when note_key is not null then jsonb_build_object('lines',(select coalesce(jsonb_agg(
        (to_jsonb(l)-'note_id')||jsonb_build_object('item',il.product_name,'unit',il.unit,'hsn_sac',il.hsn_sac) order by il.product_name,l.id),'[]')
        from erp_returns.lines l join erp_trade.invoice_lines il on il.id=l.invoice_line_id where l.note_id=n.id)) else '{}' end as item
    from erp_returns.notes n join erp_trade.invoices i on i.id=n.invoice_id left join erp_fulfil.warehouses w on w.id=n.warehouse_id
    where (note_key is null or n.id=note_key) and lower(concat_ws(' ',i.customer_snapshot->>'name',
      'CN-'||lpad(n.number::text,greatest(5,length(n.number::text)),'0'),
      'INV-'||lpad(i.number::text,greatest(5,length(i.number::text)),'0'))) like '%'||lower(left(coalesce(search_term,''),100))||'%'
    order by n.number desc limit 26 offset greatest(0,least(coalesce(page_number,0),100000))*25
  ) s;
  return result;
end
$$;

create function erp_returns.delivery_available(line_key uuid) returns numeric
language sql stable set search_path = '' as $$
  select greatest(0,l.quantity
    - greatest(
      coalesce((select sum(x.quantity) from erp_returns.lines x where x.invoice_line_id=l.id),0),
      coalesce((select sum(d.quantity) from erp_fulfil.deliveries d where d.invoice_line_id=l.id and d.status='Delivered'),0))
    - coalesce((select sum(d.quantity) from erp_fulfil.deliveries d where d.invoice_line_id=l.id and d.status not in ('Delivered','Cancelled')),0))
  from erp_trade.invoice_lines l where l.id=line_key
$$;

create function erp_returns.limit_delivery() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.quantity>erp_returns.delivery_available(new.invoice_line_id) then raise exception 'Delivery quantity exceeds the remaining non-returned invoice quantity'; end if;
  return new;
end
$$;
create trigger returns_delivery_limit before insert on erp_fulfil.deliveries for each row execute function erp_returns.limit_delivery();


create or replace function erp_finance.document_total(document_key uuid, payment_kind text)
returns numeric language sql stable set search_path = '' as $$
  select coalesce(case payment_kind
    when 'customer_payment' then (select i.total-a.credit+a.refunded from erp_trade.invoices i
      cross join lateral erp_returns.invoice_adjustment(i.id) a where i.id=document_key)
    when 'vendor_payment' then (select subtotal+gst+freight+loading from erp_trade.purchases
      where id=document_key and erp_trade.order_status(id)='Received')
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
      select p.id,'PO-'||lpad(p.number::text,greatest(5,length(p.number::text)),'0'),v.name,p.subtotal+p.gst+p.freight+p.loading,false,0,0
      from erp_trade.purchases p join erp_trade.parties v on v.id=p.vendor_id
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
    select coalesce(jsonb_agg(to_jsonb(s) order by s.booked_on desc,s.entry_number desc),'[]') into result from (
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
      order by booked_on desc,entry_number desc limit 26 offset offset_rows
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
    result := result || jsonb_build_object('cogs',cogs,'gross_profit',revenue-cogs,'operating_result',revenue-cogs-expenses);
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
      where d.due_on<=active_today and p.subtotal+p.gst+p.freight+p.loading>erp_finance.paid(p.id,'vendor_payment');
    count_rows := count_rows + (select count(*) from erp_insights.due_dates d join erp_cutover.opening_balances b on b.id=d.opening_balance_id
      where d.kind='payables' and d.due_on<=active_today and b.amount>erp_finance.paid(b.id,'vendor_payment'));
    alerts := alerts || jsonb_build_array(jsonb_build_object('kind','payables','count',count_rows));
  end if;
  return result || jsonb_build_object('alerts',alerts);
end
$$;

create or replace function public.erp_billing_invoice_meta(invoice_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare document erp_trade.invoices;
declare due_date date;
declare paid_value numeric;
declare body jsonb;
declare adjustment record;
begin
  if not public.erp_has_permission('sales.view') then raise exception 'Access denied'; end if;
  select * into document from erp_trade.invoices where id=invoice_id;
  if not found then raise exception 'Invoice not found'; end if;
  select due_on into due_date from erp_insights.due_dates d where d.document_id=erp_billing_invoice_meta.invoice_id;
  select * into adjustment from erp_returns.invoice_adjustment(document.id);
  body := jsonb_build_object('due_on',due_date,'total_decimal',document.total::text,'credited',adjustment.credit);
  if public.erp_has_permission('payments.view') or public.erp_has_permission('payments.manage_payments') then
    paid_value := erp_finance.paid(invoice_id,'customer_payment')-adjustment.refunded;
    body := body || jsonb_build_object('paid',paid_value,'balance',document.total-adjustment.credit-paid_value);
  end if;
  return body;
end
$$;

create or replace function public.erp_fulfil_choices(choice text, search_term text default '')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare term text := '%'||lower(left(coalesce(search_term,''),100))||'%';
declare result jsonb;
begin
  if choice='warehouses' and (public.erp_has_permission('inventory.view') or public.erp_has_permission('inventory.edit')
      or public.erp_has_permission('sales.create') or public.erp_has_permission('purchases.approve')) then
    select coalesce(jsonb_agg(to_jsonb(s) order by s.main desc,s.name),'[]') into result from (
      select id,name,main from erp_fulfil.warehouses where lower(name) like term) s;
  elsif choice='products' and public.erp_has_permission('inventory.edit') then
    select coalesce(jsonb_agg(to_jsonb(s)),'[]') into result from (
      select id,name,unit,fractional,sku from erp_trade.products
      where lower(name||' '||sku) like term order by name,id limit 30) s;
  elsif choice='invoice_lines' and public.erp_has_permission('delivery.create') then
    select coalesce(jsonb_agg(to_jsonb(s)),'[]') into result from (
      select l.id,l.product_name as name,l.unit,p.fractional,i.customer_snapshot->>'name' as customer,
        i.customer_snapshot->>'address' as address,'INV-'||lpad(i.number::text,greatest(5,length(i.number::text)),'0') as invoice,
        erp_returns.delivery_available(l.id) as available
      from erp_trade.invoice_lines l join erp_trade.invoices i on i.id=l.invoice_id
      join erp_trade.products p on p.id=l.product_id
      where lower(concat_ws(' ',l.product_name,i.customer_snapshot->>'name','INV-'||lpad(i.number::text,greatest(5,length(i.number::text)),'0'))) like term
      order by i.number desc,l.product_name,l.id limit 30) s;
  elsif choice='portal_members' and public.erp_has_permission('hr.edit') and public.erp_has_permission('access.manage_users') then
    select coalesce(jsonb_agg(to_jsonb(s)),'[]') into result from (
      select user_id as id,email as name from erp_access.members where active and lower(email) like term order by email limit 30) s;
  else raise exception 'Access denied';
  end if;
  return result;
end
$$;

revoke all on all tables in schema erp_returns from public,anon,authenticated;
revoke execute on all functions in schema erp_returns from public,anon,authenticated;
revoke execute on function public.erp_returns_preview(jsonb),public.erp_returns_post(jsonb,uuid,jsonb),
  public.erp_returns_source(uuid),public.erp_returns_read(text,int,uuid) from public,anon,authenticated;
grant execute on function public.erp_returns_preview(jsonb),public.erp_returns_post(jsonb,uuid,jsonb),
  public.erp_returns_source(uuid),public.erp_returns_read(text,int,uuid) to authenticated;
commit;
