begin;

create function public.erp_vendor_purchasing(from_date date,to_date date,search_term text default '',
  sort_by text default 'purchases',page_number int default 0,output text default 'view')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare first_time timestamptz;
declare last_time timestamptz;
declare term text:=lower(trim(left(coalesce(search_term,''),100)));
declare cap int;
declare skipped int;
declare result jsonb;
begin
  if not (public.erp_has_permission('vendors.view') and public.erp_has_permission('purchases.view')
    and public.erp_has_permission('purchases.view_purchase_prices') and public.erp_has_permission('reports.view')) then
    raise exception 'Access denied';
  end if;
  if output is null or output not in ('view','xlsx','pdf') then raise exception 'Choose a valid report format'; end if;
  if output<>'view' and not public.erp_has_permission('reports.export') then raise exception 'Access denied'; end if;
  if sort_by is null or sort_by not in ('purchases','name','recent') then raise exception 'Choose a valid sort order'; end if;
  if from_date is null or to_date is null or not isfinite(from_date) or not isfinite(to_date)
    or from_date>to_date or to_date-from_date>365 or to_date>erp_finance.today() then
    raise exception 'Choose a period of up to 366 days ending on or before today';
  end if;
  first_time:=from_date::timestamp at time zone 'Asia/Kolkata';
  last_time:=(to_date+1)::timestamp at time zone 'Asia/Kolkata';
  cap:=case output when 'view' then 25 when 'pdf' then 1000 else 5000 end;
  skipped:=case when output='view' then greatest(0,least(coalesce(page_number,0),100000))*25 else 0 end;

  with vendors as materialized (
    select p.id,p.name from erp_trade.parties p where p.kind='vendor' and strpos(lower(p.name),term)>0
  ), received as (
    select r.purchase_id,max(r.created_at) as completed_at
    from erp_trade.receipts r
    where r.created_at>=first_time and r.created_at<last_time
      and not exists(select 1 from erp_trade.receipts later where later.purchase_id=r.purchase_id and later.created_at>=last_time)
    group by r.purchase_id
  ), events as (
    select v.id as vendor_id,'purchase'::text as kind,r.completed_at as event_at,p.subtotal+p.freight+p.loading as net_purchases,p.gst
    from received r join erp_trade.purchases p on p.id=r.purchase_id join vendors v on v.id=p.vendor_id
    where erp_trade.order_status(p.id)='Received'
    union all
    select v.id,'return',n.created_at,-n.taxable,-n.gst
    from erp_supplier_returns.notes n join erp_trade.purchases p on p.id=n.purchase_id join vendors v on v.id=p.vendor_id
    where n.created_at>=first_time and n.created_at<last_time
    union all
    select v.id,'reversal',r.created_at,n.taxable,n.gst
    from erp_return_reversals.entries r join erp_supplier_returns.notes n on n.id=r.supplier_note_id
    join erp_trade.purchases p on p.id=n.purchase_id join vendors v on v.id=p.vendor_id
    where r.created_at>=first_time and r.created_at<last_time
  ), grouped as (
    select e.vendor_id,count(*) filter(where e.kind='purchase') as purchases,
      count(*) filter(where e.kind='return') as returns,count(*) filter(where e.kind='reversal') as reversals,
      max(e.event_at) filter(where e.kind='purchase') as last_receipt,sum(e.net_purchases) as net_purchases,
      sum(e.gst) as gst,sum(e.net_purchases+e.gst) as total
    from events e group by e.vendor_id
  ), matching as materialized (
    select v.id,v.name,g.purchases,g.returns,g.reversals,g.net_purchases,g.gst,g.total,
      (g.last_receipt at time zone 'Asia/Kolkata')::date as last_receipt,
      case when sort_by='purchases' then g.net_purchases end as purchase_order,
      case when sort_by='recent' then g.last_receipt end as receipt_order
    from grouped g join vendors v on v.id=g.vendor_id
  ), totals as (
    select count(*) as count,coalesce(sum(purchases),0) as purchases,coalesce(sum(returns),0) as returns,
      coalesce(sum(reversals),0) as reversals,coalesce(sum(net_purchases),0) as net_purchases,
      coalesce(sum(gst),0) as gst,coalesce(sum(total),0) as total
    from matching
  ), page as (
    select m.* from matching m order by purchase_order desc,receipt_order desc nulls last,name,id limit cap offset skipped
  )
  select jsonb_build_object('count',t.count,'totals',to_jsonb(t)-'count','rows',
    (select coalesce(jsonb_agg(to_jsonb(p)-'purchase_order'-'receipt_order'
      order by p.purchase_order desc,p.receipt_order desc nulls last,p.name,p.id),'[]') from page p))
  into result from totals t;
  if output<>'view' and (result->>'count')::bigint>cap then
    raise exception 'This export exceeds % vendors. Narrow the filters',cap;
  end if;
  return result;
end
$$;
revoke execute on function public.erp_vendor_purchasing(date,date,text,text,int,text) from public,anon,authenticated;
grant execute on function public.erp_vendor_purchasing(date,date,text,text,int,text) to authenticated;
commit;
