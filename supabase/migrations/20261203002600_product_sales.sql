begin;

create or replace view erp_profitability.activity as
  select l.product_id,i.created_at as posted_at,l.quantity,l.taxable_amount as sales,l.cost_snapshot*l.quantity as cost,
    l.unit,l.cgst+l.sgst+l.igst as gst
  from erp_trade.invoice_lines l join erp_trade.invoices i on i.id=l.invoice_id
  union all
  select il.product_id,n.created_at,-l.quantity,-l.taxable,case when l.restock then -il.cost_snapshot*l.quantity else 0 end,
    il.unit,-(l.cgst+l.sgst+l.igst)
  from erp_returns.lines l join erp_returns.notes n on n.id=l.note_id join erp_trade.invoice_lines il on il.id=l.invoice_line_id
  union all
  select il.product_id,r.created_at,l.quantity,l.taxable,case when l.restock then il.cost_snapshot*l.quantity else 0 end,
    il.unit,l.cgst+l.sgst+l.igst
  from erp_return_reversals.entries r join erp_returns.lines l on l.note_id=r.customer_note_id
  join erp_trade.invoice_lines il on il.id=l.invoice_line_id;
revoke all on erp_profitability.activity from public,anon,authenticated;

create function public.erp_product_sales(from_date date,to_date date,group_by text default 'product',
  search_term text default '',sort_by text default 'sales',page_number int default 0,output text default 'view')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare first_time timestamptz;
declare last_time timestamptz;
declare term text:=lower(trim(left(coalesce(search_term,''),100)));
declare cap int;
declare skipped int;
declare charge_sales numeric;
declare charge_gst numeric;
declare result jsonb;
begin
  if not (public.erp_has_permission('sales.view') and public.erp_has_permission('reports.view')) then
    raise exception 'Access denied';
  end if;
  if output is null or output not in ('view','xlsx','pdf') then raise exception 'Choose a valid report format'; end if;
  if output<>'view' and not public.erp_has_permission('reports.export') then raise exception 'Access denied'; end if;
  if group_by is null or group_by not in ('product','category') then raise exception 'Choose a valid grouping'; end if;
  if sort_by is null or sort_by not in ('sales','name') then raise exception 'Choose a valid sort order'; end if;
  if from_date is null or to_date is null or not isfinite(from_date) or not isfinite(to_date)
    or from_date>to_date or to_date-from_date>365 or to_date>erp_finance.today() then
    raise exception 'Choose a period of up to 366 days ending on or before today';
  end if;
  first_time:=from_date::timestamp at time zone 'Asia/Kolkata';
  last_time:=(to_date+1)::timestamp at time zone 'Asia/Kolkata';
  cap:=case output when 'view' then 25 when 'pdf' then 1000 else 5000 end;
  skipped:=case when output='view' then greatest(0,least(coalesce(page_number,0),100000))*25 else 0 end;

  with items as (
    select case when group_by='product' then p.id else c.id end as id,
      case when group_by='product' then p.name else coalesce(c.name,'Uncategorised') end as name,
      case when group_by='product' then p.sku end as sku,case when group_by='product' then a.unit end as unit,
      coalesce(c.name,'Uncategorised') as category,case when group_by='product' then sum(a.quantity) end as quantity,
      sum(a.sales) as net_sales,sum(a.gst) as gst,sum(a.sales+a.gst) as total
    from erp_profitability.activity a join erp_trade.products p on p.id=a.product_id
    left join erp_trade.categories c on c.id=p.category_id
    where a.posted_at>=first_time and a.posted_at<last_time
      and strpos(lower(case group_by when 'product' then concat_ws(' ',p.name,p.sku,c.name)
        else coalesce(c.name,'Uncategorised') end),term)>0
    group by 1,2,3,4,5
  ), matching as materialized (
    select i.*,case when sort_by='sales' then i.net_sales end as sales_order from items i
  ), totals as (
    select count(*) as count,coalesce(sum(net_sales),0) as net_sales,coalesce(sum(gst),0) as gst,coalesce(sum(total),0) as total
    from matching
  ), page as (
    select m.* from matching m order by sales_order desc,name,sku,unit,id limit cap offset skipped
  )
  select jsonb_build_object('count',t.count,'totals',to_jsonb(t)-'count','rows',
    (select coalesce(jsonb_agg(to_jsonb(p)-'sales_order' order by p.sales_order desc,p.name,p.sku,p.unit,p.id),'[]') from page p))
  into result from totals t;
  if output<>'view' and (result->>'count')::bigint>cap then
    raise exception 'This export exceeds % lines. Narrow the filters',cap;
  end if;
  if term='' then
    select coalesce(sum(i.charges),0),coalesce(sum(i.cgst+i.sgst+i.igst-l.gst),0)
    into charge_sales,charge_gst from erp_trade.invoices i cross join lateral (
      select coalesce(sum(il.cgst+il.sgst+il.igst),0) as gst from erp_trade.invoice_lines il where il.invoice_id=i.id
    ) l
    where i.created_at>=first_time and i.created_at<last_time and i.charges<>0;
    result:=result||jsonb_build_object(
      'charges',jsonb_build_object('net_sales',charge_sales,'gst',charge_gst,'total',charge_sales+charge_gst),
      'register_total',jsonb_build_object(
        'net_sales',(result#>>'{totals,net_sales}')::numeric+charge_sales,
        'gst',(result#>>'{totals,gst}')::numeric+charge_gst,
        'total',(result#>>'{totals,total}')::numeric+charge_sales+charge_gst));
  end if;
  return result;
end
$$;
revoke execute on function public.erp_product_sales(date,date,text,text,text,int,text) from public,anon,authenticated;
grant execute on function public.erp_product_sales(date,date,text,text,text,int,text) to authenticated;
commit;
