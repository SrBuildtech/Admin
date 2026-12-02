begin;
create schema erp_return_reversals;
revoke all on schema erp_return_reversals from public,anon,authenticated;

create table erp_return_reversals.entries (
  id uuid primary key default gen_random_uuid(),
  number bigint generated always as identity unique,
  customer_note_id uuid unique references erp_returns.notes,
  supplier_note_id uuid unique references erp_supplier_returns.notes,
  reason text not null check(length(reason) between 1 and 500),
  refund numeric(18,2) not null check(refund>=0),
  method text check(method in ('cash','upi','bank_transfer','credit_card','debit_card')),
  reference text not null default '',
  inventory_value numeric(38,9) not null default 0 check(inventory_value>=0),
  created_by uuid not null references auth.users,
  created_at timestamptz not null default now(),
  check(num_nonnulls(customer_note_id,supplier_note_id)=1),
  check((refund=0 and method is null) or (refund>0 and method is not null and reference<>''))
);
create index return_reversals_created on erp_return_reversals.entries(created_at);
alter table erp_return_reversals.entries enable row level security;

create view erp_return_reversals.customer_lines as
  select l.* from erp_returns.lines l where not exists(
    select 1 from erp_return_reversals.entries r where r.customer_note_id=l.note_id);
create view erp_return_reversals.supplier_lines as
  select l.* from erp_supplier_returns.lines l where not exists(
    select 1 from erp_return_reversals.entries r where r.supplier_note_id=l.note_id);

alter table erp_trade.stock_moves add column return_reversal_id uuid references erp_return_reversals.entries,
  add column reverses_move_id bigint unique references erp_trade.stock_moves;
alter table erp_trade.stock_moves drop constraint stock_move_source_check;
alter table erp_trade.stock_moves add constraint stock_move_source_check check(
  case when source in ('customer_return_reversal','supplier_return_reversal') then
    return_reversal_id is not null and reverses_move_id is not null and num_nonnulls(receipt_id,invoice_id,return_line_id,supplier_return_line_id)=0
    and ((source='customer_return_reversal' and quantity<0) or (source='supplier_return_reversal' and quantity>0))
  else
    return_reversal_id is null and reverses_move_id is null and case source
      when 'opening' then num_nonnulls(receipt_id,invoice_id,return_line_id,supplier_return_line_id)=0 and quantity>0
      when 'receipt' then receipt_id is not null and num_nonnulls(invoice_id,return_line_id,supplier_return_line_id)=0 and quantity>0
      when 'invoice' then invoice_id is not null and num_nonnulls(receipt_id,return_line_id,supplier_return_line_id)=0 and quantity<0
      when 'return' then return_line_id is not null and num_nonnulls(receipt_id,invoice_id,supplier_return_line_id)=0 and quantity>0
      when 'supplier_return' then supplier_return_line_id is not null and num_nonnulls(receipt_id,invoice_id,return_line_id)=0 and quantity<0
      else false end
  end
);

create function public.erp_return_reverse(payload jsonb, request_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor_id uuid := auth.uid();
declare kind_value text := payload->>'kind';
declare customer boolean := kind_value='customer';
declare note_key uuid := (payload->>'note_id')::uuid;
declare reason_value text := trim(coalesce(payload->>'reason',''));
declare method_value text := nullif(payload->>'method','');
declare reference_value text := trim(coalesce(payload->>'reference',''));
declare confirmation boolean := coalesce((payload->>'physical_confirmed')::boolean,false);
declare note record;
declare original_move record;
declare had_moves boolean;
declare reversal_key uuid;
declare stock_cost numeric;
declare returned_cost numeric := 0;
declare request_record erp_trade.requests;
declare result jsonb;
begin
  if jsonb_typeof(payload) is distinct from 'object' or kind_value is null or kind_value not in ('customer','supplier')
    or request_id is null or note_key is null then raise exception 'Invalid reversal request'; end if;
  if (customer and not (public.erp_has_permission('sales.view') and public.erp_has_permission('sales.approve')))
    or (not customer and not erp_supplier_returns.can_post()) then raise exception 'Access denied'; end if;
  if length(reason_value) not between 1 and 500 then raise exception 'Enter a reversal reason'; end if;
  perform pg_advisory_xact_lock(42019);
  if (customer and not (public.erp_has_permission('sales.view') and public.erp_has_permission('sales.approve')))
    or (not customer and not erp_supplier_returns.can_post()) then raise exception 'Access denied'; end if;

  select * into request_record from erp_trade.requests r where r.actor=actor_id and r.request_id=erp_return_reverse.request_id;
  if found then
    if request_record.operation<>'return.reverse' or request_record.payload<>payload then raise exception 'Request already used for another change'; end if;
    return request_record.result;
  end if;

  if customer then
    select n.id,n.number,n.invoice_id as document_id,n.refund into strict note from erp_returns.notes n where n.id=note_key;
    if exists(select 1 from erp_return_reversals.entries r where r.customer_note_id=note_key) then raise exception 'This note was already reversed'; end if;
    if exists(select 1 from erp_returns.notes n where n.invoice_id=note.document_id and n.number>note.number
      and not exists(select 1 from erp_return_reversals.entries r where r.customer_note_id=n.id)) then
      raise exception 'Reverse the latest active credit note for this invoice first';
    end if;
    select exists(select 1 from erp_returns.lines l where l.note_id=note_key and l.restock) into had_moves;
  else
    select n.id,n.number,n.purchase_id as document_id,n.refund into strict note from erp_supplier_returns.notes n where n.id=note_key;
    if exists(select 1 from erp_return_reversals.entries r where r.supplier_note_id=note_key) then raise exception 'This note was already reversed'; end if;
    if exists(select 1 from erp_supplier_returns.notes n where n.purchase_id=note.document_id and n.number>note.number
      and not exists(select 1 from erp_return_reversals.entries r where r.supplier_note_id=n.id)) then
      raise exception 'Reverse the latest active supplier return for this purchase first';
    end if;
    had_moves:=true;
  end if;
  if had_moves and not public.erp_has_permission('inventory.edit') then raise exception 'Reversing stock requires Inventory Edit permission'; end if;
  if had_moves and not confirmation then raise exception 'Confirm the physical stock correction before posting'; end if;
  if note.refund>0 then
    if not public.erp_has_permission('payments.manage_payments') then raise exception 'Reversing this refund requires Manage payments permission'; end if;
    if method_value is null or method_value not in ('cash','upi','bank_transfer','credit_card','debit_card')
      or length(reference_value) not between 1 and 150 then raise exception 'Record the completed refund reversal method and reference'; end if;
  else
    method_value:=null;
    reference_value:='';
  end if;

  insert into erp_return_reversals.entries(customer_note_id,supplier_note_id,reason,refund,method,reference,created_by)
    values(case when customer then note_key end,case when not customer then note_key end,
      reason_value,note.refund,method_value,reference_value,actor_id)
    returning id into reversal_key;

  for original_move in
    select m.id,m.product_id,m.warehouse_id,m.quantity,null::numeric as unit_cost
      from erp_trade.stock_moves m join erp_returns.lines l on l.id=m.return_line_id
      where customer and l.note_id=note_key
    union all
    select m.id,m.product_id,m.warehouse_id,m.quantity,l.unit_cost
      from erp_trade.stock_moves m join erp_supplier_returns.lines l on l.id=m.supplier_return_line_id
      where not customer and l.note_id=note_key
    order by id
  loop
    if customer then
      update erp_trade.products set stock=stock-original_move.quantity
        where id=original_move.product_id and stock>=original_move.quantity returning average_cost into stock_cost;
      if not found then raise exception 'Insufficient stock to reverse this restock'; end if;
    else
      stock_cost:=original_move.unit_cost;
      update erp_trade.products set stock=stock-original_move.quantity,
        average_cost=round((stock*average_cost-original_move.quantity*stock_cost)/(stock-original_move.quantity),6)
        where id=original_move.product_id;
    end if;
    insert into erp_trade.stock_moves(product_id,quantity,source,warehouse_id,return_reversal_id,reverses_move_id,created_by)
      values(original_move.product_id,-original_move.quantity,case when customer then 'customer_return_reversal' else 'supplier_return_reversal' end,
        original_move.warehouse_id,reversal_key,original_move.id,actor_id);
    returned_cost:=returned_cost+abs(original_move.quantity)*stock_cost;
  end loop;
  update erp_return_reversals.entries set inventory_value=returned_cost where id=reversal_key;
  result:=jsonb_build_object('id',reversal_key);
  insert into erp_trade.requests(actor,request_id,operation,payload,result) values(actor_id,request_id,'return.reverse',payload,result);
  insert into erp_access.audit(actor,action,target,details) values(actor_id,'return.reverse',reversal_key::text,
    jsonb_build_object('kind',kind_value,'original_note',note_key));
  return result;
exception when no_data_found then raise exception 'Return note not found';
end
$$;


create or replace function erp_returns.invoice_adjustment(invoice_key uuid)
returns table(credit numeric, refunded numeric) language sql stable set search_path = '' as $$
  select coalesce(sum(total),0),coalesce(sum(refund),0) from erp_returns.notes n where not exists(select 1 from erp_return_reversals.entries r where r.customer_note_id=n.id) and n.invoice_id=invoice_key
$$;

create or replace function erp_supplier_returns.purchase_adjustment(purchase_key uuid)
returns table(credit numeric,refunded numeric) language sql stable set search_path = '' as $$
  select coalesce(sum(total),0),coalesce(sum(refund),0) from erp_supplier_returns.notes n where not exists(select 1 from erp_return_reversals.entries r where r.supplier_note_id=n.id) and n.purchase_id=purchase_key
$$;

create or replace function erp_returns.calculate(payload jsonb) returns jsonb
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
      from erp_return_reversals.customer_lines where invoice_line_id=line.id;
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

create or replace function erp_supplier_returns.calculate(payload jsonb) returns jsonb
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
      into history from erp_return_reversals.supplier_lines where purchase_line_id=line.id;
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

create or replace function public.erp_returns_source(invoice_key uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  if not (public.erp_has_permission('sales.view') and public.erp_has_permission('sales.approve')) then raise exception 'Access denied'; end if;
  select jsonb_build_object('id',i.id,'number',i.number,'party',i.customer_snapshot->>'name',
    'lines',(select coalesce(jsonb_agg(to_jsonb(s) order by s.product_name,s.id),'[]') from (
      select l.id,l.product_name,l.unit,p.fractional,
        l.quantity-coalesce((select sum(r.quantity) from erp_return_reversals.customer_lines r where r.invoice_line_id=l.id),0) as remaining,
        exists(select 1 from erp_fulfil.deliveries d where d.invoice_line_id=l.id and d.status not in ('Delivered','Cancelled')) as open_delivery
      from erp_trade.invoice_lines l join erp_trade.products p on p.id=l.product_id where l.invoice_id=i.id) s))
  into result from erp_trade.invoices i where i.id=invoice_key;
  if result is null then raise exception 'Invoice not found'; end if;
  return result;
end
$$;

create or replace function public.erp_supplier_returns_source(purchase_key uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  if not erp_supplier_returns.can_post() then raise exception 'Access denied'; end if;
  select jsonb_build_object('id',p.id,'number',p.number,'party',v.name,
    'lines',(select coalesce(jsonb_agg(to_jsonb(s) order by s.product_name,s.id),'[]') from (
      select l.id,l.product_name,l.unit,l.fractional,
        l.received-coalesce((select sum(r.quantity) from erp_return_reversals.supplier_lines r where r.purchase_line_id=l.id),0) as remaining
      from erp_trade.purchase_lines l where l.purchase_id=p.id) s))
  into result from erp_trade.purchases p join erp_trade.parties v on v.id=p.vendor_id
  where p.id=purchase_key and erp_trade.order_status(p.id)='Received';
  if result is null then raise exception 'Select a fully received purchase'; end if;
  return result;
end
$$;

create or replace function erp_returns.delivery_available(line_key uuid) returns numeric
language sql stable set search_path = '' as $$
  select greatest(0,l.quantity
    - greatest(
      coalesce((select sum(x.quantity) from erp_return_reversals.customer_lines x where x.invoice_line_id=l.id),0),
      coalesce((select sum(d.quantity) from erp_fulfil.deliveries d where d.invoice_line_id=l.id and d.status='Delivered'),0))
    - coalesce((select sum(d.quantity) from erp_fulfil.deliveries d where d.invoice_line_id=l.id and d.status not in ('Delivered','Cancelled')),0))
  from erp_trade.invoice_lines l where l.id=line_key
$$;

create or replace function public.erp_returns_read(search_term text default '', page_number int default 0, note_key uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare finances boolean := public.erp_has_permission('payments.view') or public.erp_has_permission('payments.manage_payments');
declare result jsonb;
begin
  if not public.erp_has_permission('sales.view') then raise exception 'Access denied'; end if;
  select coalesce(jsonb_agg(s.item order by s.number desc),'[]') into result from (
    select n.number, (to_jsonb(n)-'created_by'-'refund'-'refund_method'-'refund_reference')
      || case when finances then jsonb_build_object('refund',n.refund,'refund_method',n.refund_method,'refund_reference',n.refund_reference) else '{}' end
      || case when r.id is not null then jsonb_build_object('reversal_number',r.number,'reversed_at',r.created_at,'reversal_reason',r.reason)
        || case when finances then jsonb_build_object('refund_reversal_method',r.method,'refund_reversal_reference',r.reference) else '{}' end
        else '{}' end
      || jsonb_build_object('invoice_number',i.number,'invoice_date',i.created_at,'party',i.customer_snapshot->>'name',
        'customer',i.customer_snapshot,'supplier',i.supplier_snapshot,'supplier_state',i.supplier_state,'supply_state',i.supply_state,'warehouse',w.name)
      || case when note_key is not null then jsonb_build_object('lines',(select coalesce(jsonb_agg(
        (to_jsonb(l)-'note_id')||jsonb_build_object('item',il.product_name,'unit',il.unit,'hsn_sac',il.hsn_sac) order by il.product_name,l.id),'[]')
        from erp_returns.lines l join erp_trade.invoice_lines il on il.id=l.invoice_line_id where l.note_id=n.id)) else '{}' end as item
    from erp_returns.notes n join erp_trade.invoices i on i.id=n.invoice_id left join erp_fulfil.warehouses w on w.id=n.warehouse_id
    left join erp_return_reversals.entries r on r.customer_note_id=n.id
    where (note_key is null or n.id=note_key) and lower(concat_ws(' ',i.customer_snapshot->>'name',
      'CN-'||lpad(n.number::text,greatest(5,length(n.number::text)),'0'),
      'INV-'||lpad(i.number::text,greatest(5,length(i.number::text)),'0'))) like '%'||lower(left(coalesce(search_term,''),100))||'%'
    order by n.number desc limit 26 offset greatest(0,least(coalesce(page_number,0),100000))*25
  ) s;
  return result;
end
$$;

create or replace function public.erp_supplier_returns_read(search_term text default '', page_number int default 0, note_key uuid default null)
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
      || case when r.id is not null then jsonb_build_object('reversal_number',r.number,'reversed_at',r.created_at,'reversal_reason',r.reason)
        || case when finances then jsonb_build_object('refund_reversal_method',r.method,'refund_reversal_reference',r.reference) else '{}' end
        else '{}' end
      || case when note_key is not null then jsonb_build_object('lines',(select coalesce(jsonb_agg(
        jsonb_build_object('purchase_line_id',pl.id,'item',pl.product_name,'quantity',l.quantity,'unit',pl.unit)
        || case when prices then jsonb_build_object('taxable',l.taxable,'gst',l.gst) else '{}' end
        order by pl.product_name,l.id),'[]') from erp_supplier_returns.lines l
        join erp_trade.purchase_lines pl on pl.id=l.purchase_line_id where l.note_id=n.id)) else '{}' end as item
    from erp_supplier_returns.notes n join erp_trade.purchases p on p.id=n.purchase_id join erp_fulfil.warehouses w on w.id=n.warehouse_id
    left join erp_return_reversals.entries r on r.supplier_note_id=n.id
    where (note_key is null or n.id=note_key) and lower(concat_ws(' ',n.vendor_snapshot->>'name',n.supplier_reference,
      'SRN-'||lpad(n.number::text,greatest(5,length(n.number::text)),'0'),'PO-'||lpad(p.number::text,greatest(5,length(p.number::text)),'0')))
      like '%'||lower(left(coalesce(search_term,''),100))||'%'
    order by n.number desc limit 26 offset greatest(0,least(coalesce(page_number,0),100000))*25
  ) s;
  return result;
end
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
      union all
      select (r.created_at at time zone 'Asia/Kolkata')::date,-r.refund
        from erp_return_reversals.entries r join erp_returns.notes n on n.id=r.customer_note_id
        where n.invoice_id=new.invoice_id and r.refund>0
      union all
      select (r.created_at at time zone 'Asia/Kolkata')::date,-r.refund
        from erp_return_reversals.entries r join erp_supplier_returns.notes n on n.id=r.supplier_note_id
        where n.purchase_id=new.purchase_id and r.refund>0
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
          when p.id is not null then 'PO-'||lpad(p.number::text,greatest(5,length(p.number::text)),'0') else b.reference end as document, b.id is not null as opening,false as refund_entry,false as refund_reversal
      from erp_finance.entries e left join erp_trade.invoices i on e.invoice_id=i.id
        left join erp_trade.purchases p on e.purchase_id=p.id left join erp_trade.parties v on p.vendor_id=v.id
        left join erp_cutover.opening_balances b on b.id=e.opening_balance_id left join erp_trade.parties party on party.id=b.party_id
      where (e.kind='expense')=(section='expenses') and lower(concat_ws(' ',e.memo,e.category,e.method,i.customer_snapshot->>'name',v.name,party.name,b.reference)) like term
      union all
      select n.id,-n.number,'customer_payment',-n.refund,n.refund_method,(n.created_at at time zone 'Asia/Kolkata')::date,
        n.refund_reference,null,null,false,i.customer_snapshot->>'name',
        'CN-'||lpad(n.number::text,greatest(5,length(n.number::text)),'0'),false,true,false
      from erp_returns.notes n join erp_trade.invoices i on i.id=n.invoice_id
      where section='payments' and n.refund>0 and lower(concat_ws(' ',n.refund_reference,i.customer_snapshot->>'name',
        'CN-'||lpad(n.number::text,greatest(5,length(n.number::text)),'0'))) like term
      union all
      select n.id,-n.number,'vendor_payment',-n.refund,n.refund_method,(n.created_at at time zone 'Asia/Kolkata')::date,
        n.refund_reference,null,null,false,n.vendor_snapshot->>'name',
        'SRN-'||lpad(n.number::text,greatest(5,length(n.number::text)),'0'),false,true,false
      from erp_supplier_returns.notes n
      where section='payments' and n.refund>0 and lower(concat_ws(' ',n.refund_reference,n.vendor_snapshot->>'name',
        'SRN-'||lpad(n.number::text,greatest(5,length(n.number::text)),'0'))) like term
      union all
      select r.id,-r.number,case when r.customer_note_id is not null then 'customer_payment' else 'vendor_payment' end,r.refund,r.method,
        (r.created_at at time zone 'Asia/Kolkata')::date,r.reference,null,null,false,
        coalesce(i.customer_snapshot->>'name',sn.vendor_snapshot->>'name'),
        'RR-'||lpad(r.number::text,greatest(5,length(r.number::text)),'0'),false,true,true
      from erp_return_reversals.entries r left join erp_returns.notes cn on cn.id=r.customer_note_id
      left join erp_trade.invoices i on i.id=cn.invoice_id left join erp_supplier_returns.notes sn on sn.id=r.supplier_note_id
      where section='payments' and r.refund>0 and lower(concat_ws(' ',r.reference,i.customer_snapshot->>'name',sn.vendor_snapshot->>'name',
        'RR-'||lpad(r.number::text,greatest(5,length(r.number::text)),'0'))) like term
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
declare taxable_reversed numeric;
declare tax_reversed numeric;
declare cogs_reversed numeric;
declare supplier_reversed numeric;
begin
  if not public.erp_has_permission('reports.view') then raise exception 'Access denied'; end if;
  if from_date is null or to_date is null or from_date>to_date or to_date-from_date>366 then raise exception 'Choose a date range of up to one year'; end if;
  select coalesce(sum(taxable_amount+charges),0),coalesce(sum(cgst+sgst+igst),0) into revenue,gst
  from erp_trade.invoices where (created_at at time zone 'Asia/Kolkata')::date between from_date and to_date;
  select coalesce(sum(n.taxable),0),coalesce(sum(n.cgst+n.sgst+n.igst),0) into taxable_credits,tax_credits
    from erp_returns.notes n where (n.created_at at time zone 'Asia/Kolkata')::date between from_date and to_date;
  select coalesce(sum(n.taxable),0),coalesce(sum(n.cgst+n.sgst+n.igst),0) into taxable_reversed,tax_reversed
    from erp_return_reversals.entries r join erp_returns.notes n on n.id=r.customer_note_id
    where (r.created_at at time zone 'Asia/Kolkata')::date between from_date and to_date;
  revenue:=revenue-taxable_credits+taxable_reversed;
  gst:=gst-tax_credits+tax_reversed;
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
    union all
    select case when customer_note_id is not null then 'customer_payment' else 'vendor_payment' end,method,refund
      from erp_return_reversals.entries where refund>0 and (created_at at time zone 'Asia/Kolkata')::date between from_date and to_date
  ) e;
  if can_profit then
    select coalesce(sum(l.cost_snapshot*l.quantity),0) into cogs
      from erp_trade.invoice_lines l join erp_trade.invoices i on i.id=l.invoice_id
      where (i.created_at at time zone 'Asia/Kolkata')::date between from_date and to_date;
    select coalesce(sum(il.cost_snapshot*l.quantity),0) into restored_cogs
      from erp_returns.lines l join erp_returns.notes n on n.id=l.note_id
      join erp_trade.invoice_lines il on il.id=l.invoice_line_id
      where l.restock and (n.created_at at time zone 'Asia/Kolkata')::date between from_date and to_date;
    select coalesce(sum(r.inventory_value),0) into cogs_reversed
      from erp_return_reversals.entries r where r.customer_note_id is not null and
      (r.created_at at time zone 'Asia/Kolkata')::date between from_date and to_date;
    cogs:=round(cogs-restored_cogs+cogs_reversed,2);
    expenses := (result->>'expense_payments')::numeric;
    select coalesce(sum(l.taxable-l.unit_cost*l.quantity),0) into supplier_variance
      from erp_supplier_returns.lines l join erp_supplier_returns.notes n on n.id=l.note_id
      where (n.created_at at time zone 'Asia/Kolkata')::date between from_date and to_date;
    select coalesce(sum(r.inventory_value-n.taxable),0) into supplier_reversed
      from erp_return_reversals.entries r join erp_supplier_returns.notes n on n.id=r.supplier_note_id
      where (r.created_at at time zone 'Asia/Kolkata')::date between from_date and to_date;
    supplier_variance:=round(supplier_variance+supplier_reversed,2);
    result := result || jsonb_build_object('cogs',cogs,'gross_profit',revenue-cogs,
      'supplier_return_variance',supplier_variance,'operating_result',revenue-cogs-expenses+supplier_variance);
  end if;
  return result;
end
$$;

revoke all on all tables in schema erp_return_reversals from public,anon,authenticated;
revoke execute on function public.erp_return_reverse(jsonb,uuid) from public,anon,authenticated;
grant execute on function public.erp_return_reverse(jsonb,uuid) to authenticated;
commit;
