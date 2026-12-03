begin;

create function public.erp_action_center(queue_kind text default 'all',search_term text default '',page_number int default 0)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare business_today date:=erp_finance.today();
declare inventory_allowed boolean:=public.erp_has_permission('inventory.view');
declare reorders_allowed boolean:=public.erp_has_permission('reorders.view');
declare receipts_allowed boolean:=public.erp_has_permission('purchases.view');
declare followups_allowed boolean:=public.erp_has_permission('customers.view');
declare deliveries_allowed boolean:=public.erp_has_permission('delivery.view');
declare payments_allowed boolean:=public.erp_has_permission('payments.view') or public.erp_has_permission('payments.manage_payments');
declare enabled text[];
declare term text:=lower(trim(left(coalesce(search_term,''),100)));
declare skipped int:=greatest(0,least(coalesce(page_number,0),100000))*25;
begin
  enabled:=array(
    select k from (values ('sold_out',inventory_allowed),('low_stock',inventory_allowed),('stock_losses',inventory_allowed),
      ('reorders',reorders_allowed),('receipts',receipts_allowed),('followups',followups_allowed),
      ('deliveries',deliveries_allowed),('receivables',payments_allowed),('payables',payments_allowed)) t(k,allowed)
    where allowed
  );
  if cardinality(enabled)=0 or queue_kind is null or (queue_kind<>'all' and not queue_kind=any(enabled)) then
    raise exception 'Access denied';
  end if;
  if queue_kind<>'all' then enabled:=array[queue_kind]; end if;

  return (
    with balances as materialized (
      select d.document_id as id,d.kind,d.due_on,
        coalesce(erp_statements.document_number('INV-',i.number),erp_statements.document_number('PO-',p.number),b.reference) as reference,
        coalesce(i.customer_snapshot->>'name',v.name) as title,
        erp_finance.document_total(d.document_id,k.kind)-erp_finance.paid(d.document_id,k.kind) as amount
      from erp_insights.due_dates d
      cross join lateral (select case d.kind when 'receivables' then 'customer_payment' else 'vendor_payment' end) k(kind)
      left join erp_trade.invoices i on i.id=d.invoice_id
      left join erp_trade.purchases p on p.id=d.purchase_id
      left join erp_cutover.opening_balances b on b.id=d.opening_balance_id
      left join erp_trade.parties v on v.id=coalesce(p.vendor_id,b.party_id)
      where d.kind=any(enabled) and d.due_on<=business_today and (d.kind='payables' or d.due_on<business_today)
    ), actions as (
      select p.id,case when p.stock=0 then 'sold_out' else 'low_stock' end as kind,p.name as title,p.sku as reference,
        null::date as due_on,null::text as note,p.sku as destination_search,p.stock as quantity,p.unit,
        null::numeric as amount
      from erp_trade.products p
      where (p.stock=0 and 'sold_out'=any(enabled)) or (p.stock>0 and p.stock<=p.low_stock and 'low_stock'=any(enabled))
      union all
      select e.id,'stock_losses',e.product_name,e.sku,null,w.name,e.sku,-e.delta,e.unit,null
      from erp_stock_counts.entries e join erp_fulfil.warehouses w on w.id=e.warehouse_id
      where 'stock_losses'=any(enabled) and e.delta<0
        and e.created_at>=business_today::timestamp at time zone 'Asia/Kolkata'
      union all
      select r.id,'reorders',p.name,p.sku,null,r.status,p.sku,r.quantity,p.unit,null
      from erp_operations.reorders r join erp_trade.products p on p.id=r.product_id
      where 'reorders'=any(enabled) and r.status in ('Pending','Approved')
      union all
      select p.id,'receipts',v.name,erp_statements.document_number('PO-',p.number),null,null,
        erp_statements.document_number('PO-',p.number),null,null,null
      from erp_trade.purchases p join erp_trade.parties v on v.id=p.vendor_id
      where 'receipts'=any(enabled) and exists (
        select 1 from erp_trade.purchase_lines l where l.purchase_id=p.id and l.received<l.quantity
      )
      union all
      select f.id,'followups',c.name,null,f.due_on,f.stage,c.name,null,null,null
      from erp_operations.followups f join erp_trade.parties c on c.id=f.customer_id
      where 'followups'=any(enabled) and not f.completed and f.due_on<=business_today
        and (f.assigned_to=auth.uid() or f.created_by=auth.uid() or public.erp_has_permission('customers.approve'))
      union all
      select d.id,'deliveries',i.customer_snapshot->>'name',erp_statements.document_number('DL-',d.number),
        d.scheduled_on,d.status,erp_statements.document_number('INV-',i.number),d.quantity-d.delivered,l.unit,null
      from erp_fulfil.deliveries d join erp_trade.invoice_lines l on l.id=d.invoice_line_id join erp_trade.invoices i on i.id=l.invoice_id
      where 'deliveries'=any(enabled) and d.status not in ('Delivered','Cancelled') and d.scheduled_on<=business_today
      union all
      select b.id,b.kind,b.title,b.reference,b.due_on,null,b.reference,null,null,b.amount
      from balances b where b.amount>0
    ), matching as materialized (
      select a.* from actions a where strpos(lower(concat_ws(' ',a.title,a.reference,a.note)),term)>0
    ), page as (
      select m.* from matching m order by due_on nulls last,kind,title,id limit 25 offset skipped
    )
    select jsonb_build_object('as_of',business_today,'count',(select count(*) from matching),'rows',
      (select coalesce(jsonb_agg(to_jsonb(p) order by p.due_on nulls last,p.kind,p.title,p.id),'[]') from page p))
  );
end
$$;
revoke execute on function public.erp_action_center(text,text,int) from public,anon,authenticated;
grant execute on function public.erp_action_center(text,text,int) to authenticated;
commit;
