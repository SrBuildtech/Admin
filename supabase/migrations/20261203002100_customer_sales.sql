begin;

create function public.erp_customer_sales(from_date date,to_date date,customer_status text default 'all',
  search_term text default '',sort_by text default 'sales',page_number int default 0,output text default 'view')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare first_time timestamptz;
declare last_time timestamptz;
declare term text:=lower(trim(left(coalesce(search_term,''),100)));
declare cap int;
declare skipped int;
declare result jsonb;
begin
  if not (public.erp_has_permission('customers.view') and public.erp_has_permission('sales.view')
    and public.erp_has_permission('reports.view')) then raise exception 'Access denied'; end if;
  if output is null or output not in ('view','xlsx','pdf') then raise exception 'Choose a valid report format'; end if;
  if output<>'view' and not public.erp_has_permission('reports.export') then raise exception 'Access denied'; end if;
  if customer_status is null or customer_status not in ('all','new','returning','inactive','none') then
    raise exception 'Choose a valid customer status';
  end if;
  if sort_by is null or sort_by not in ('sales','name','recent') then raise exception 'Choose a valid sort order'; end if;
  if from_date is null or to_date is null or not isfinite(from_date) or not isfinite(to_date)
    or from_date>to_date or to_date-from_date>365 or to_date>erp_finance.today() then
    raise exception 'Choose a period of up to 366 days ending on or before today';
  end if;
  first_time:=from_date::timestamp at time zone 'Asia/Kolkata';
  last_time:=(to_date+1)::timestamp at time zone 'Asia/Kolkata';
  cap:=case output when 'view' then 25 when 'pdf' then 1000 else 5000 end;
  skipped:=case when output='view' then greatest(0,least(coalesce(page_number,0),100000))*25 else 0 end;

  with contacts as materialized (
    select p.id,p.name from erp_trade.parties p where p.kind='customer' and strpos(lower(p.name),term)>0
  ), documents as (
    select i.customer_id,1 as invoices,i.taxable_amount+i.charges as net_sales,i.cgst+i.sgst+i.igst as gst
    from erp_trade.invoices i join contacts c on c.id=i.customer_id
    where i.created_at>=first_time and i.created_at<last_time
    union all
    select i.customer_id,0,-n.taxable,-(n.cgst+n.sgst+n.igst)
    from erp_returns.notes n join erp_trade.invoices i on i.id=n.invoice_id join contacts c on c.id=i.customer_id
    where n.created_at>=first_time and n.created_at<last_time
    union all
    select i.customer_id,0,n.taxable,n.cgst+n.sgst+n.igst
    from erp_return_reversals.entries r join erp_returns.notes n on n.id=r.customer_note_id
    join erp_trade.invoices i on i.id=n.invoice_id join contacts c on c.id=i.customer_id
    where r.created_at>=first_time and r.created_at<last_time
  ), period_sales as (
    select d.customer_id,sum(d.invoices) as invoices,sum(d.net_sales) as net_sales,sum(d.gst) as gst
    from documents d group by d.customer_id
  ), classified as (
    select c.id,c.name,coalesce(s.invoices,0) as invoices,coalesce(s.net_sales,0) as net_sales,coalesce(s.gst,0) as gst,
      coalesce(s.net_sales+s.gst,0) as total,(earliest.posted_at at time zone 'Asia/Kolkata')::date as first_invoice,
      (latest.posted_at at time zone 'Asia/Kolkata')::date as last_invoice,
      case when latest.posted_at is null then 'none' when latest.posted_at<first_time then 'inactive'
        when earliest.posted_at>=first_time then 'new' else 'returning' end as status
    from contacts c left join period_sales s on s.customer_id=c.id
    left join lateral (
      select i.created_at as posted_at from erp_trade.invoices i
      where i.customer_id=c.id and i.created_at<last_time order by i.created_at limit 1
    ) earliest on true
    left join lateral (
      select i.created_at as posted_at from erp_trade.invoices i
      where i.customer_id=c.id and i.created_at<last_time order by i.created_at desc limit 1
    ) latest on true
  ), matching as materialized (
    select c.*,case when sort_by='sales' then c.net_sales end as sales_order,
      case when sort_by='recent' then c.last_invoice end as recent_order
    from classified c where customer_status='all' or c.status=customer_status
  ), totals as (
    select count(*) as count,count(*) filter(where status='new') as new_count,
      count(*) filter(where status='returning') as returning_count,count(*) filter(where status='inactive') as inactive_count,
      coalesce(sum(invoices),0) as invoices,coalesce(sum(net_sales),0) as net_sales,
      coalesce(sum(gst),0) as gst,coalesce(sum(total),0) as total
    from matching
  ), page as (
    select m.* from matching m order by sales_order desc,recent_order desc nulls last,name,id limit cap offset skipped
  )
  select jsonb_build_object('count',t.count,'totals',to_jsonb(t)-'count','rows',
    (select coalesce(jsonb_agg(to_jsonb(p)-'sales_order'-'recent_order'
      order by p.sales_order desc,p.recent_order desc nulls last,p.name,p.id),'[]') from page p))
  into result from totals t;
  if output<>'view' and (result->>'count')::bigint>cap then
    raise exception 'This export exceeds % customers. Narrow the filters',cap;
  end if;
  return result;
end
$$;
revoke execute on function public.erp_customer_sales(date,date,text,text,text,int,text) from public,anon,authenticated;
grant execute on function public.erp_customer_sales(date,date,text,text,text,int,text) to authenticated;
commit;
