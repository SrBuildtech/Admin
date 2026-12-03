begin;

create function erp_trade.calendar_trends(report_kind text,from_date date,to_date date,group_period text,
  page_number int,output text)
returns jsonb language plpgsql stable set search_path = '' as $$
declare first_time timestamptz;
declare last_time timestamptz;
declare period_step interval;
declare cap int;
declare skipped int;
declare result jsonb;
declare document_key text:=case report_kind when 'sales' then 'invoices' else 'purchases' end;
declare credit_key text:=case report_kind when 'sales' then 'credits' else 'returns' end;
declare amount_key text:=case report_kind when 'sales' then 'net_sales' else 'net_purchases' end;
begin
  if report_kind is null or report_kind not in ('sales','purchase') then raise exception 'Choose a valid report'; end if;
  if not (public.erp_has_permission('reports.view') and (
    (report_kind='sales' and public.erp_has_permission('sales.view')) or
    (report_kind='purchase' and public.erp_has_permission('purchases.view') and
      public.erp_has_permission('purchases.view_purchase_prices'))
  )) then
    raise exception 'Access denied';
  end if;
  if output is null or output not in ('view','xlsx','pdf') then raise exception 'Choose a valid report format'; end if;
  if output<>'view' and not public.erp_has_permission('reports.export') then raise exception 'Access denied'; end if;
  period_step:=case group_period when 'day' then interval '1 day' when 'week' then interval '1 week'
    when 'month' then interval '1 month' when 'year' then interval '1 year' end;
  if period_step is null then raise exception 'Choose a valid grouping'; end if;
  if from_date is null or to_date is null or not isfinite(from_date) or not isfinite(to_date)
    or from_date>to_date or to_date>erp_finance.today() or to_date>from_date+interval '10 years'-interval '1 day' then
    raise exception 'Choose a period of up to ten years ending on or before today';
  end if;
  first_time:=from_date::timestamp at time zone 'Asia/Kolkata';
  last_time:=(to_date+1)::timestamp at time zone 'Asia/Kolkata';
  cap:=case output when 'view' then 25 when 'pdf' then 1000 else 5000 end;
  skipped:=case when output='view' then greatest(0,least(coalesce(page_number,0),100000))*25 else 0 end;

  with received as (
    select r.purchase_id,max(r.created_at) as completed_at
    from erp_trade.receipts r
    where report_kind='purchase' and r.created_at>=first_time and r.created_at<last_time
      and not exists(select 1 from erp_trade.receipts later where later.purchase_id=r.purchase_id and later.created_at>=last_time)
    group by r.purchase_id
  ), events as (
    select i.created_at,1 as documents,0 as credits,0 as reversals,i.taxable_amount+i.charges as net_amount,
      i.cgst+i.sgst+i.igst as gst
    from erp_trade.invoices i where report_kind='sales' and i.created_at>=first_time and i.created_at<last_time
    union all
    select n.created_at,0,1,0,-n.taxable,-(n.cgst+n.sgst+n.igst)
    from erp_returns.notes n where report_kind='sales' and n.created_at>=first_time and n.created_at<last_time
    union all
    select r.created_at,0,0,1,n.taxable,n.cgst+n.sgst+n.igst
    from erp_return_reversals.entries r join erp_returns.notes n on n.id=r.customer_note_id
    where report_kind='sales' and r.created_at>=first_time and r.created_at<last_time
    union all
    select r.completed_at,1,0,0,p.subtotal+p.freight+p.loading,p.gst
    from received r join erp_trade.purchases p on p.id=r.purchase_id where erp_trade.order_status(p.id)='Received'
    union all
    select n.created_at,0,1,0,-n.taxable,-n.gst
    from erp_supplier_returns.notes n where report_kind='purchase' and n.created_at>=first_time and n.created_at<last_time
    union all
    select r.created_at,0,0,1,n.taxable,n.gst
    from erp_return_reversals.entries r join erp_supplier_returns.notes n on n.id=r.supplier_note_id
    where report_kind='purchase' and r.created_at>=first_time and r.created_at<last_time
  ), grouped as (
    select date_trunc(group_period,e.created_at at time zone 'Asia/Kolkata') as period_start,
      sum(e.documents) as documents,sum(e.credits) as credits,sum(e.reversals) as reversals,
      sum(e.net_amount) as net_amount,sum(e.gst) as gst,sum(e.net_amount+e.gst) as total
    from events e group by 1
  ), series as materialized (
    select greatest(s.period_start::date,from_date) as first_day,
      least((s.period_start+period_step)::date-1,to_date) as last_day,
      coalesce(g.documents,0) as documents,coalesce(g.credits,0) as credits,coalesce(g.reversals,0) as reversals,
      coalesce(g.net_amount,0) as net_amount,coalesce(g.gst,0) as gst,coalesce(g.total,0) as total
    from generate_series(date_trunc(group_period,from_date::timestamp),date_trunc(group_period,to_date::timestamp),
      period_step) s(period_start)
    left join grouped g on g.period_start=s.period_start
  ), totals as (
    select count(*) as count,sum(documents) as documents,sum(credits) as credits,sum(reversals) as reversals,
      sum(net_amount) as net_amount,sum(gst) as gst,sum(total) as total
    from series
  ), page as (
    select s.* from series s order by first_day desc limit cap offset skipped
  )
  select jsonb_build_object('count',t.count,'totals',
    jsonb_build_object(document_key,t.documents,credit_key,t.credits,amount_key,t.net_amount,
      'reversals',t.reversals,'gst',t.gst,'total',t.total),'rows',
    (select coalesce(jsonb_agg(jsonb_build_object(
      'first_day',p.first_day,'last_day',p.last_day,document_key,p.documents,credit_key,p.credits,
      amount_key,p.net_amount,'reversals',p.reversals,'gst',p.gst,'total',p.total)
      order by p.first_day desc),'[]') from page p))
  into result from totals t;
  if output<>'view' and (result->>'count')::bigint>cap then
    raise exception 'This export exceeds % periods. Shorten the date range or choose a larger grouping',cap;
  end if;
  return result;
end
$$;
revoke execute on function erp_trade.calendar_trends(text,date,date,text,int,text) from public,anon,authenticated;

create or replace function public.erp_sales_trends(from_date date,to_date date,group_period text default 'day',
  page_number int default 0,output text default 'view')
returns jsonb language sql stable security definer set search_path = '' as $$
  select erp_trade.calendar_trends('sales',from_date,to_date,group_period,page_number,output)
$$;

create function public.erp_purchase_trends(from_date date,to_date date,group_period text default 'day',
  page_number int default 0,output text default 'view')
returns jsonb language sql stable security definer set search_path = '' as $$
  select erp_trade.calendar_trends('purchase',from_date,to_date,group_period,page_number,output)
$$;
revoke execute on function public.erp_purchase_trends(date,date,text,int,text) from public,anon,authenticated;
grant execute on function public.erp_purchase_trends(date,date,text,int,text) to authenticated;
commit;
