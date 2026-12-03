begin;
create schema erp_statements;
revoke all on schema erp_statements from public,anon,authenticated;
create index statement_invoice_customer on erp_trade.invoices(customer_id,created_at);
create index statement_purchase_vendor on erp_trade.purchases(vendor_id);
create index statement_purchase_receipts on erp_trade.receipts(purchase_id,created_at desc);

create function erp_statements.document_number(prefix text, number bigint) returns text
language sql immutable set search_path = '' as $$
  select prefix||lpad(number::text,greatest(5,length(number::text)),'0')
$$;

-- The sign represents how much the customer owes or how much is owed to the vendor.
create view erp_statements.movements as
  select i.customer_id as party_id,i.id,(i.created_at at time zone 'Asia/Kolkata')::date as booked_on,
    i.created_at as event_at,'invoice'::text as kind,'Invoice'::text as label,
    erp_statements.document_number('INV-',i.number) as reference,''::text as memo,i.total as change_amount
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
    concat_ws(' · ',case when i.id is not null then erp_statements.document_number('INV-',i.number)
      when p.id is not null then erp_statements.document_number('PO-',p.number) else b.reference end,nullif(e.memo,'')),
    case when e.reversal_of is null then -e.amount else e.amount end
  from erp_finance.entries e left join erp_trade.invoices i on i.id=e.invoice_id
  left join erp_trade.purchases p on p.id=e.purchase_id left join erp_cutover.opening_balances b on b.id=e.opening_balance_id
  where e.kind in ('customer_payment','vendor_payment')
  union all
  select i.customer_id,n.id,(n.created_at at time zone 'Asia/Kolkata')::date,n.created_at,'customer_credit','Customer credit note',
    erp_statements.document_number('CN-',n.number),erp_statements.document_number('INV-',i.number),-n.total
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

create function public.erp_statement_contacts(party_kind text, search_term text default '')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.erp_has_permission('payments.view') then raise exception 'Access denied'; end if;
  if party_kind is null or party_kind not in ('customer','vendor') then raise exception 'Select customer or vendor'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(s) order by s.name,s.id),'[]') from (
    select id,name,phone,gstin from erp_trade.parties where kind=party_kind
      and lower(concat_ws(' ',name,phone,gstin)) like '%'||lower(left(coalesce(search_term,''),100))||'%'
    order by name,id limit 30) s);
end
$$;

create function public.erp_statement_read(party_key uuid, from_date date, to_date date, page_number int default 0, output text default 'view')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare contact erp_trade.parties;
declare first_balance numeric;
declare last_balance numeric;
declare debit_total numeric;
declare credit_total numeric;
declare event_count bigint;
declare row_limit int := case when output='view' then 25 else 5000 end;
declare skipped bigint := case when output='view' then greatest(0,least(coalesce(page_number,0),100000))*25 else 0 end;
declare rows_value jsonb;
begin
  if not public.erp_has_permission('payments.view') then raise exception 'Access denied'; end if;
  if output is null or output not in ('view','xlsx','csv','pdf') then raise exception 'Choose a valid statement format'; end if;
  if output in ('xlsx','csv') and not public.erp_has_permission('payments.export') then raise exception 'Access denied'; end if;
  if output='pdf' and not public.erp_has_permission('payments.print') then raise exception 'Access denied'; end if;
  if from_date is null or to_date is null or not isfinite(from_date) or not isfinite(to_date)
    or from_date>to_date or to_date-from_date>366 or to_date>erp_finance.today() then
    raise exception 'Choose a statement period of up to one year ending on or before today'; end if;
  select * into contact from erp_trade.parties p where p.id=party_key;
  if not found then raise exception 'Customer or vendor not found'; end if;

  with movements as materialized (
    select id,kind,label,reference,memo,booked_on,event_at,change_amount,
      case kind when 'opening' then 0 when 'invoice' then 1 when 'purchase' then 1
        when 'customer_credit' then 2 when 'supplier_credit' then 2 when 'credit_reversal' then 3 else 4 end as display_order
    from erp_statements.movements where party_id=party_key and booked_on<=to_date
  ), summary as (
    select coalesce(sum(change_amount) filter(where booked_on<from_date),0) as opening_balance,
      coalesce(sum(change_amount),0) as closing_balance,
      coalesce(sum(greatest(case when contact.kind='customer' then change_amount else -change_amount end,0))
        filter(where booked_on>=from_date),0) as debit,
      coalesce(sum(greatest(case when contact.kind='customer' then -change_amount else change_amount end,0))
        filter(where booked_on>=from_date),0) as credit,
      count(*) filter(where booked_on>=from_date) as event_count
    from movements
  ), page as (
    select m.id,m.kind,m.label,m.reference,m.memo,m.booked_on,m.event_at,m.display_order,
      greatest(case when contact.kind='customer' then change_amount else -change_amount end,0) as debit,
      greatest(case when contact.kind='customer' then -change_amount else change_amount end,0) as credit,
      s.opening_balance+sum(change_amount) over(order by m.booked_on,(m.kind<>'opening'),m.event_at,m.display_order,m.id,m.kind rows unbounded preceding) as balance
    from movements m cross join summary s where m.booked_on>=from_date
    order by m.booked_on,(m.kind<>'opening'),m.event_at,m.display_order,m.id,m.kind limit row_limit offset skipped
  )
  select s.opening_balance,s.closing_balance,s.debit,s.credit,s.event_count,
    (select coalesce(jsonb_agg(to_jsonb(p)-'event_at'-'display_order' order by p.booked_on,(p.kind<>'opening'),p.event_at,p.display_order,p.id,p.kind),'[]') from page p)
    into first_balance,last_balance,debit_total,credit_total,event_count,rows_value from summary s;

  if output<>'view' and event_count>row_limit then raise exception 'This statement exceeds 5,000 lines. Shorten the date range before downloading'; end if;
  return jsonb_build_object('name',contact.name,'party_kind',contact.kind,'gstin',contact.gstin,
    'opening_balance',first_balance,'closing_balance',last_balance,'debit_total',debit_total,'credit_total',credit_total,
    'count',event_count,'rows',rows_value);
end
$$;

revoke all on all tables in schema erp_statements from public,anon,authenticated;
revoke execute on all functions in schema erp_statements from public,anon,authenticated;
revoke execute on function public.erp_statement_contacts(text,text),public.erp_statement_read(uuid,date,date,int,text)
  from public,anon,authenticated;
grant execute on function public.erp_statement_contacts(text,text),public.erp_statement_read(uuid,date,date,int,text) to authenticated;
commit;
