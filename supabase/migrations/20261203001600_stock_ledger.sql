begin;
create index if not exists stock_ledger_transfer_product on erp_fulfil.transfers(product_id,created_at);
create index if not exists stock_ledger_movement_product_date on erp_trade.stock_moves(product_id,created_at);

create function public.erp_stock_ledger_products(search_term text default '')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.erp_has_permission('inventory.view') then raise exception 'Access denied'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(s) order by s.name,s.sku,s.id),'[]') from (
    select p.id,p.name,p.sku,p.unit from erp_trade.products p
    where strpos(lower(concat_ws(' ',p.name,p.sku)),lower(trim(left(coalesce(search_term,''),100))))>0
    order by p.name,p.sku,p.id limit 30) s);
end
$$;

create function public.erp_stock_ledger(product_key uuid,warehouse_key uuid,from_date date,to_date date,
  page_number int default 0,output text default 'view')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare product erp_trade.products;
declare location text;
declare first_time timestamptz;
declare last_time timestamptz;
declare sale_refs boolean:=public.erp_has_permission('sales.view');
declare purchase_refs boolean:=public.erp_has_permission('purchases.view');
declare cap int:=case when output='view' then 25 else 5000 end;
declare skipped int:=case when output='view' then greatest(0,least(coalesce(page_number,0),100000))*25 else 0 end;
declare total_rows bigint;
declare summary_value jsonb;
declare rows_value jsonb;
begin
  if not public.erp_has_permission('inventory.view') then raise exception 'Access denied'; end if;
  if output is null or output not in ('view','xlsx','csv') then raise exception 'Choose a valid ledger format'; end if;
  if output<>'view' and not public.erp_has_permission('inventory.export') then raise exception 'Access denied'; end if;
  if from_date is null or to_date is null or not isfinite(from_date) or not isfinite(to_date)
    or from_date>to_date or to_date-from_date>366 or to_date>erp_finance.today() then
    raise exception 'Choose a period of up to one year ending on or before today';
  end if;
  select * into product from erp_trade.products p where p.id=product_key;
  if not found then raise exception 'Select an existing product'; end if;
  if warehouse_key is not null then
    select w.name into location from erp_fulfil.warehouses w where w.id=warehouse_key;
    if not found then raise exception 'Select an existing warehouse'; end if;
  end if;
  first_time:=from_date::timestamp at time zone 'Asia/Kolkata';
  last_time:=(to_date+1)::timestamp at time zone 'Asia/Kolkata';

  with activity as materialized (
    select m.id::text as id,0 as sort_group,m.id as sort_id,m.created_at,m.quantity as delta,abs(m.quantity) as moved,
      w.name as warehouse,
      case m.source when 'opening' then 'Opening stock' when 'receipt' then 'Purchase receipt'
        when 'invoice' then 'Sale' when 'return' then 'Customer return' when 'supplier_return' then 'Supplier return'
        when 'customer_return_reversal' then 'Customer return reversal' when 'supplier_return_reversal' then 'Supplier return reversal'
        when 'adjustment' then 'Stock adjustment' else 'Stock movement' end as label,
      case when m.source='invoice' and sale_refs then erp_statements.document_number('INV-',i.number)
        when m.source='receipt' and purchase_refs then erp_statements.document_number('PO-',p.number)
        when m.source='return' and sale_refs then erp_statements.document_number('CN-',cn.number)
        when m.source='supplier_return' and purchase_refs then erp_statements.document_number('SRN-',sn.number)
        when ((m.source='customer_return_reversal' and sale_refs) or (m.source='supplier_return_reversal' and purchase_refs))
          then erp_statements.document_number('RR-',rr.number) end as reference
    from erp_trade.stock_moves m join erp_fulfil.warehouses w on w.id=m.warehouse_id
    left join erp_trade.invoices i on i.id=m.invoice_id left join erp_trade.receipts r on r.id=m.receipt_id
    left join erp_trade.purchases p on p.id=r.purchase_id
    left join erp_returns.lines cl on cl.id=m.return_line_id left join erp_returns.notes cn on cn.id=cl.note_id
    left join erp_supplier_returns.lines sl on sl.id=m.supplier_return_line_id left join erp_supplier_returns.notes sn on sn.id=sl.note_id
    left join erp_return_reversals.entries rr on rr.id=m.return_reversal_id
    where m.product_id=product_key and (warehouse_key is null or m.warehouse_id=warehouse_key) and m.created_at<last_time
    union all
    select t.id::text,1,0,t.created_at,
      case when warehouse_key=t.from_warehouse then -t.quantity when warehouse_key=t.to_warehouse then t.quantity else 0 end,
      t.quantity,origin.name||' → '||destination.name,
      case when warehouse_key=t.from_warehouse then 'Transfer out' when warehouse_key=t.to_warehouse then 'Transfer in' else 'Warehouse transfer' end,
      null
    from erp_fulfil.transfers t
    join erp_fulfil.warehouses origin on origin.id=t.from_warehouse join erp_fulfil.warehouses destination on destination.id=t.to_warehouse
    where t.product_id=product_key and (warehouse_key is null or warehouse_key in (t.from_warehouse,t.to_warehouse))
      and t.created_at<last_time
  ), totals as (
    select coalesce(sum(a.delta) filter(where a.created_at<first_time),0) as opening,
      coalesce(sum(a.delta),0) as closing,
      coalesce(sum(a.delta) filter(where a.created_at>=first_time and a.delta>0),0) as added,
      coalesce(sum(-a.delta) filter(where a.created_at>=first_time and a.delta<0),0) as removed,
      count(*) filter(where a.created_at>=first_time) as movement_count
    from activity a
  ), page as (
    select a.*,t.opening+sum(a.delta) over(order by a.created_at,a.sort_group,a.sort_id,a.id rows unbounded preceding) as balance
    from activity a cross join totals t where a.created_at>=first_time
    order by a.created_at,a.sort_group,a.sort_id,a.id limit cap offset skipped
  )
  select t.movement_count,to_jsonb(t)-'movement_count',
    (select coalesce(jsonb_agg(to_jsonb(p)-'sort_group'-'sort_id' order by p.created_at,p.sort_group,p.sort_id,p.id),'[]') from page p)
  into total_rows,summary_value,rows_value from totals t;
  if output<>'view' and total_rows>cap then raise exception 'This export exceeds 5,000 movements. Shorten the date range'; end if;
  return jsonb_build_object('product',product.name,'sku',product.sku,'unit',product.unit,'warehouse',coalesce(location,'All warehouses'),
    'summary',summary_value,'count',total_rows,'rows',rows_value);
end
$$;
revoke execute on function public.erp_stock_ledger_products(text),public.erp_stock_ledger(uuid,uuid,date,date,int,text) from public,anon,authenticated;
grant execute on function public.erp_stock_ledger_products(text),public.erp_stock_ledger(uuid,uuid,date,date,int,text) to authenticated;
commit;
