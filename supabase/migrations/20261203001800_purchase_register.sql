begin;
create index purchase_register_receipt_date on erp_trade.receipts(created_at,purchase_id);

create function public.erp_purchase_register(from_date date,to_date date,document_kind text default 'all',
  search_term text default '',page_number int default 0,output text default 'view')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare first_time timestamptz;
declare last_time timestamptz;
declare term text:=lower(trim(left(coalesce(search_term,''),100)));
declare cap int;
declare skipped int;
declare result jsonb;
begin
  if not (public.erp_has_permission('purchases.view') and public.erp_has_permission('purchases.view_purchase_prices')
    and public.erp_has_permission('reports.view')) then
    raise exception 'Access denied';
  end if;
  if output is null or output not in ('view','xlsx','pdf') then raise exception 'Choose a valid report format'; end if;
  if output<>'view' and not public.erp_has_permission('reports.export') then raise exception 'Access denied'; end if;
  if document_kind is null or document_kind not in ('all','purchase','return','reversal') then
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

  with received as (
    select r.purchase_id,max(r.created_at) as completed_at
    from erp_trade.receipts r
    where document_kind in ('all','purchase') and r.created_at>=first_time and r.created_at<last_time
      and not exists(select 1 from erp_trade.receipts later where later.purchase_id=r.purchase_id and later.created_at>=last_time)
    group by r.purchase_id
  ), documents as (
    select p.id,r.completed_at as created_at,'purchase'::text as kind,p.number,'PO-'::text as prefix,
      v.name as vendor,p.vendor_reference as supplier_reference,p.subtotal as goods,p.freight,p.loading,p.gst
    from received r join erp_trade.purchases p on p.id=r.purchase_id join erp_trade.parties v on v.id=p.vendor_id
    where erp_trade.order_status(p.id)='Received'
    union all
    select n.id,n.created_at,'return',n.number,'SRN-',n.vendor_snapshot->>'name',n.supplier_reference,-n.taxable,0,0,-n.gst
    from erp_supplier_returns.notes n
    where document_kind in ('all','return') and n.created_at>=first_time and n.created_at<last_time
    union all
    select r.id,r.created_at,'reversal',r.number,'RR-',n.vendor_snapshot->>'name',n.supplier_reference,n.taxable,0,0,n.gst
    from erp_return_reversals.entries r join erp_supplier_returns.notes n on n.id=r.supplier_note_id
    where document_kind in ('all','reversal') and r.created_at>=first_time and r.created_at<last_time
  ), formatted as (
    select id,created_at,kind,erp_statements.document_number(prefix,number) as reference,vendor,supplier_reference,
      goods,freight,loading,gst,goods+freight+loading as net_purchases,goods+freight+loading+gst as total
    from documents
  ), matching as materialized (
    select * from formatted where strpos(lower(concat_ws(' ',reference,vendor,supplier_reference)),term)>0
  ), totals as (
    select count(*) as count,coalesce(sum(goods),0) as goods,coalesce(sum(freight),0) as freight,
      coalesce(sum(loading),0) as loading,coalesce(sum(net_purchases),0) as net_purchases,
      coalesce(sum(gst),0) as gst,coalesce(sum(total),0) as total
    from matching
  ), page as (
    select m.*,(created_at at time zone 'Asia/Kolkata')::date as posted_on
    from matching m order by created_at desc,id desc limit cap offset skipped
  )
  select jsonb_build_object('totals',to_jsonb(t)-'count','count',t.count,'rows',
    (select coalesce(jsonb_agg(to_jsonb(p)-'created_at' order by p.created_at desc,p.id desc),'[]') from page p))
  into result from totals t;
  if output<>'view' and (result->>'count')::bigint>cap then
    raise exception 'This export exceeds % documents. Shorten the period or filter by vendor',cap;
  end if;
  return result;
end
$$;
revoke execute on function public.erp_purchase_register(date,date,text,text,int,text) from public,anon,authenticated;
grant execute on function public.erp_purchase_register(date,date,text,text,int,text) to authenticated;
commit;
