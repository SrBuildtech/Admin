begin;
create schema erp_stock_counts;
revoke all on schema erp_stock_counts from public,anon,authenticated;
create table erp_stock_counts.entries (
  id uuid primary key default gen_random_uuid(),
  warehouse_id uuid not null references erp_fulfil.warehouses,
  product_id uuid not null references erp_trade.products,
  sku text not null,
  product_name text not null,
  unit text not null,
  reason_kind text not null check(reason_kind in ('count','damage','loss')),
  reason text not null check(length(reason) between 1 and 500),
  before_quantity numeric(16,3) not null check(before_quantity>=0),
  counted_quantity numeric(16,3) not null check(counted_quantity>=0),
  delta numeric(16,3) generated always as (counted_quantity-before_quantity) stored,
  unit_cost numeric(18,6) not null check(unit_cost>=0),
  created_by uuid not null references auth.users,
  created_at timestamptz not null default now(),
  check(before_quantity<>counted_quantity),
  check(reason_kind='count' or counted_quantity<before_quantity)
);
create index stock_count_posted on erp_stock_counts.entries(created_at desc,id);
alter table erp_stock_counts.entries enable row level security;
alter table erp_trade.stock_moves add column count_entry_id uuid unique references erp_stock_counts.entries;

alter table erp_trade.stock_moves drop constraint stock_move_source_check;
alter table erp_trade.stock_moves add constraint stock_move_source_check check(
  (source='adjustment' and count_entry_id is not null and
    num_nonnulls(receipt_id,invoice_id,return_line_id,supplier_return_line_id,return_reversal_id,reverses_move_id)=0)
  or (count_entry_id is null and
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
  end)
);

create function public.erp_stock_count_balance(product_key uuid, warehouse_key uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not (public.erp_has_permission('inventory.view') and public.erp_has_permission('inventory.edit')
    and public.erp_has_permission('inventory.approve')) then raise exception 'Access denied'; end if;
  return (select jsonb_build_object('quantity',coalesce(b.quantity,0),'unit',p.unit,'fractional',p.fractional)
    from erp_trade.products p cross join erp_fulfil.warehouses w
    left join erp_fulfil.balances b on b.product_id=p.id and b.warehouse_id=w.id
    where p.id=product_key and w.id=warehouse_key);
end
$$;

create function public.erp_stock_count_post(payload jsonb, request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor_id uuid:=auth.uid();
declare product_key uuid:=(payload->>'product_id')::uuid;
declare warehouse_key uuid:=(payload->>'warehouse_id')::uuid;
declare kind_value text:=payload->>'reason_kind';
declare note text:=trim(coalesce(payload->>'reason',''));
declare product erp_trade.products;
declare on_hand numeric;
declare counted numeric;
declare movement numeric;
declare entry_key uuid;
declare saved erp_trade.requests;
declare result jsonb;
begin
  if not (public.erp_has_permission('inventory.view') and public.erp_has_permission('inventory.edit')
    and public.erp_has_permission('inventory.approve')) then raise exception 'Access denied'; end if;
  if request_id is null or jsonb_typeof(payload) is distinct from 'object' then raise exception 'Invalid count request'; end if;
  perform pg_advisory_xact_lock(42019);
  if not (public.erp_has_permission('inventory.view') and public.erp_has_permission('inventory.edit')
    and public.erp_has_permission('inventory.approve')) then raise exception 'Access denied'; end if;

  select * into saved from erp_trade.requests r where r.actor=actor_id and r.request_id=erp_stock_count_post.request_id;
  if found then
    if saved.operation<>'inventory.count' or saved.payload<>payload then raise exception 'Request already used for another change'; end if;
    return saved.result;
  end if;
  if length(note) not between 1 and 500 or kind_value is null or kind_value not in ('count','damage','loss') then raise exception 'Enter an adjustment reason'; end if;
  select * into strict product from erp_trade.products where id=product_key;
  if not exists(select 1 from erp_fulfil.warehouses where id=warehouse_key) then raise exception 'Select a warehouse'; end if;
  select coalesce((select quantity from erp_fulfil.balances where warehouse_id=warehouse_key and product_id=product_key),0) into on_hand;
  if erp_trade.decimal_value(payload->>'expected_quantity',3,0,9999999999999.999)<>on_hand then
    raise exception 'Warehouse stock changed. Check the current balance and recount before posting';
  end if;
  counted:=erp_trade.decimal_value(payload->>'counted_quantity',case when product.fractional then 3 else 0 end,0,9999999999999.999);
  movement:=counted-on_hand;
  if movement=0 then raise exception 'The physical count matches the recorded stock'; end if;
  if kind_value<>'count' and movement>0 then raise exception 'Damage and loss must reduce available stock'; end if;
  insert into erp_stock_counts.entries(warehouse_id,product_id,sku,product_name,unit,reason_kind,reason,before_quantity,counted_quantity,unit_cost,created_by)
    values(warehouse_key,product_key,product.sku,product.name,product.unit,kind_value,note,on_hand,counted,product.average_cost,actor_id)
    returning id into entry_key;
  update erp_trade.products set stock=stock+movement where id=product_key;
  insert into erp_trade.stock_moves(product_id,quantity,source,warehouse_id,count_entry_id,created_by)
    values(product_key,movement,'adjustment',warehouse_key,entry_key,actor_id);
  result:=jsonb_build_object('id',entry_key);
  insert into erp_trade.requests(actor,request_id,operation,payload,result) values(actor_id,request_id,'inventory.count',payload,result);
  insert into erp_access.audit(actor,action,target,details) values(actor_id,'inventory.count',entry_key::text,
    jsonb_build_object('warehouse_id',warehouse_key,'product_id',product_key,'delta',movement));
  return result;
exception when no_data_found then raise exception 'Select a valid product';
end
$$;

create function public.erp_stock_counts_read(search_term text default '', page_number int default 0)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare show_cost boolean:=public.erp_has_permission('inventory.view_purchase_prices');
begin
  if not public.erp_has_permission('inventory.view') then raise exception 'Access denied'; end if;
  return (select coalesce(jsonb_agg(s.item order by s.created_at desc,s.id),'[]') from (
    select e.id,e.created_at,jsonb_build_object('id',e.id,'product_name',e.product_name,'sku',e.sku,'unit',e.unit,'warehouse',w.name,
      'reason_kind',e.reason_kind,'reason',e.reason,'before_quantity',e.before_quantity,'counted_quantity',e.counted_quantity,
      'delta',e.delta,'created_at',e.created_at,'actor',u.email)
      || case when show_cost then jsonb_build_object('value',round(e.delta*e.unit_cost,2)) else '{}' end as item
    from erp_stock_counts.entries e join erp_fulfil.warehouses w on w.id=e.warehouse_id join auth.users u on u.id=e.created_by
    where lower(concat_ws(' ',e.product_name,e.sku,w.name,e.reason,e.reason_kind)) like '%'||lower(left(coalesce(search_term,''),100))||'%'
    order by e.created_at desc,e.id limit 26 offset greatest(0,least(coalesce(page_number,0),100000))*25) s);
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
declare stock_count_value numeric;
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
    select coalesce(round(sum(e.delta*e.unit_cost),2),0) into stock_count_value from erp_stock_counts.entries e
      where (e.created_at at time zone 'Asia/Kolkata')::date between from_date and to_date;
    if stock_count_value<>0 then result:=result||jsonb_build_object('stock_adjustment_value',stock_count_value); end if;
    result := result || jsonb_build_object('cogs',cogs,'gross_profit',revenue-cogs,
      'supplier_return_variance',supplier_variance,'operating_result',revenue-cogs-expenses+supplier_variance+stock_count_value);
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
    select count(*) into count_rows from erp_stock_counts.entries where delta<0
      and created_at>=active_today::timestamp at time zone 'Asia/Kolkata';
    alerts := alerts || jsonb_build_array(jsonb_build_object('kind','stock_losses','count',count_rows));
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
revoke all on all tables in schema erp_stock_counts from public,anon,authenticated;
revoke execute on function public.erp_stock_count_balance(uuid,uuid),public.erp_stock_count_post(jsonb,uuid),
  public.erp_stock_counts_read(text,int) from public,anon,authenticated;
grant execute on function public.erp_stock_count_balance(uuid,uuid),public.erp_stock_count_post(jsonb,uuid),
  public.erp_stock_counts_read(text,int) to authenticated;
commit;
