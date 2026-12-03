begin;
create index sales_register_invoice_date on erp_trade.invoices(created_at);

create function public.erp_sales_register(from_date date,to_date date,document_kind text default 'all',
  search_term text default '',page_number int default 0,output text default 'view')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare first_time timestamptz;
declare last_time timestamptz;
declare term text:=lower(trim(left(coalesce(search_term,''),100)));
declare cap int;
declare skipped int;
declare result jsonb;
begin
  if not (public.erp_has_permission('sales.view') and public.erp_has_permission('reports.view')) then
    raise exception 'Access denied';
  end if;
  if output is null or output not in ('view','xlsx','pdf') then raise exception 'Choose a valid report format'; end if;
  if output<>'view' and not public.erp_has_permission('reports.export') then raise exception 'Access denied'; end if;
  if document_kind is null or document_kind not in ('all','invoice','credit','reversal') then
    raise exception 'Choose a valid document type';
  end if;
  if from_date is null or to_date is null or not isfinite(from_date) or not isfinite(to_date)
    or from_date>to_date or to_date-from_date>366 or to_date>erp_finance.today() then
    raise exception 'Choose a period of up to one year ending on or before today';
  end if;
  first_time:=from_date::timestamp at time zone 'Asia/Kolkata';
  last_time:=(to_date+1)::timestamp at time zone 'Asia/Kolkata';
  cap:=case output when 'view' then 25 when 'pdf' then 1000 else 5000 end;
  skipped:=case when output='view' then greatest(0,least(coalesce(page_number,0),100000))*25 else 0 end;

  with documents as (
    select i.id,i.created_at,'invoice'::text as kind,i.number,'INV-'::text as prefix,i.customer_snapshot,
      i.taxable_amount+i.charges as net_sales,i.cgst,i.sgst,i.igst,i.total
    from erp_trade.invoices i
    where document_kind in ('all','invoice') and i.created_at>=first_time and i.created_at<last_time
    union all
    select n.id,n.created_at,'credit',n.number,'CN-',i.customer_snapshot,-n.taxable,-n.cgst,-n.sgst,-n.igst,-n.total
    from erp_returns.notes n join erp_trade.invoices i on i.id=n.invoice_id
    where document_kind in ('all','credit') and n.created_at>=first_time and n.created_at<last_time
    union all
    select r.id,r.created_at,'reversal',r.number,'RR-',i.customer_snapshot,n.taxable,n.cgst,n.sgst,n.igst,n.total
    from erp_return_reversals.entries r join erp_returns.notes n on n.id=r.customer_note_id
    join erp_trade.invoices i on i.id=n.invoice_id
    where document_kind in ('all','reversal') and r.created_at>=first_time and r.created_at<last_time
  ), formatted as (
    select id,created_at,kind,erp_statements.document_number(prefix,number) as reference,
      customer_snapshot->>'name' as customer,net_sales,cgst,sgst,igst,total
    from documents
  ), matching as materialized (
    select * from formatted where strpos(lower(concat_ws(' ',reference,customer)),term)>0
  ), totals as (
    select count(*) as count,coalesce(sum(net_sales),0) as net_sales,coalesce(sum(cgst),0) as cgst,
      coalesce(sum(sgst),0) as sgst,coalesce(sum(igst),0) as igst,
      coalesce(sum(cgst+sgst+igst),0) as gst,coalesce(sum(total),0) as total
    from matching
  ), page as (
    select id,created_at,kind,reference,customer,net_sales,cgst,sgst,igst,total,
      (created_at at time zone 'Asia/Kolkata')::date as posted_on
    from matching order by created_at desc,id desc limit cap offset skipped
  )
  select jsonb_build_object('totals',to_jsonb(t)-'count','count',t.count,'rows',
    (select coalesce(jsonb_agg(to_jsonb(p)-'created_at' order by p.created_at desc,p.id desc),'[]') from page p))
  into result from totals t;
  if output<>'view' and (result->>'count')::bigint>cap then
    raise exception 'This export exceeds % documents. Shorten the period or filter by customer',cap;
  end if;
  return result;
end
$$;
revoke execute on function public.erp_sales_register(date,date,text,text,int,text) from public,anon,authenticated;
grant execute on function public.erp_sales_register(date,date,text,text,int,text) to authenticated;
commit;
