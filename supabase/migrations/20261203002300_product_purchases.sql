begin;

create function public.erp_product_purchases(from_date date,to_date date,search_term text default '',
  sort_by text default 'cost',page_number int default 0,output text default 'view')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare first_time timestamptz;
declare last_time timestamptz;
declare term text:=lower(trim(left(coalesce(search_term,''),100)));
declare cap int;
declare skipped int;
declare result jsonb;
begin
  if not (public.erp_has_permission('purchases.view') and public.erp_has_permission('purchases.view_purchase_prices')
    and public.erp_has_permission('reports.view')) then raise exception 'Access denied'; end if;
  if output is null or output not in ('view','xlsx','pdf') then raise exception 'Choose a valid report format'; end if;
  if output<>'view' and not public.erp_has_permission('reports.export') then raise exception 'Access denied'; end if;
  if sort_by is null or sort_by not in ('cost','name') then raise exception 'Choose a valid sort order'; end if;
  if from_date is null or to_date is null or not isfinite(from_date) or not isfinite(to_date)
    or from_date>to_date or to_date-from_date>365 or to_date>erp_finance.today() then
    raise exception 'Choose a period of up to 366 days ending on or before today';
  end if;
  first_time:=from_date::timestamp at time zone 'Asia/Kolkata';
  last_time:=(to_date+1)::timestamp at time zone 'Asia/Kolkata';
  cap:=case output when 'view' then 25 when 'pdf' then 1000 else 5000 end;
  skipped:=case when output='view' then greatest(0,least(coalesce(page_number,0),100000))*25 else 0 end;

  with products as materialized (
    select p.id,p.name,p.sku,c.name as category
    from erp_trade.products p left join erp_trade.categories c on c.id=p.category_id
    where strpos(lower(concat_ws(' ',p.name,p.sku,c.name)),term)>0
  ), received as (
    select distinct r.purchase_id
    from erp_trade.receipts r
    where r.created_at>=first_time and r.created_at<last_time
      and not exists(select 1 from erp_trade.receipts later where later.purchase_id=r.purchase_id and later.created_at>=last_time)
  ), completed as materialized (
    select r.purchase_id from received r where erp_trade.order_status(r.purchase_id)='Received'
  ), events as (
    select l.product_id,l.unit,l.quantity as received,0::numeric as returned,l.taxable_amount as goods,l.tax as gst
    from completed r join erp_trade.purchase_lines l on l.purchase_id=r.purchase_id join products p on p.id=l.product_id
    union all
    select l.product_id,l.unit,0,k.quantity,-k.taxable,-k.gst
    from erp_supplier_returns.notes n join erp_supplier_returns.lines k on k.note_id=n.id
    join erp_trade.purchase_lines l on l.id=k.purchase_line_id join products p on p.id=l.product_id
    where n.created_at>=first_time and n.created_at<last_time
    union all
    select l.product_id,l.unit,0,-k.quantity,k.taxable,k.gst
    from erp_return_reversals.entries r join erp_supplier_returns.lines k on k.note_id=r.supplier_note_id
    join erp_trade.purchase_lines l on l.id=k.purchase_line_id join products p on p.id=l.product_id
    where r.created_at>=first_time and r.created_at<last_time
  ), grouped as (
    select e.product_id,e.unit,sum(e.received) as received,sum(e.returned) as returned,
      sum(e.received-e.returned) as net_quantity,sum(e.goods) as goods,sum(e.gst) as gst,sum(e.goods+e.gst) as total
    from events e group by e.product_id,e.unit
  ), matching as materialized (
    select p.id,p.name,p.sku,p.category,g.unit,g.received,g.returned,g.net_quantity,g.goods,g.gst,g.total,
      case when sort_by='cost' then g.goods end as cost_order
    from grouped g join products p on p.id=g.product_id
  ), totals as (
    select count(*) as count,coalesce(sum(goods),0) as goods,coalesce(sum(gst),0) as gst,coalesce(sum(total),0) as total
    from matching
  ), page as (
    select m.* from matching m order by cost_order desc,name,sku,unit,id limit cap offset skipped
  )
  select jsonb_build_object('count',t.count,'totals',to_jsonb(t)-'count','rows',
    (select coalesce(jsonb_agg(to_jsonb(p)-'cost_order' order by p.cost_order desc,p.name,p.sku,p.unit,p.id),'[]') from page p))
  into result from totals t;
  if output<>'view' and (result->>'count')::bigint>cap then
    raise exception 'This export exceeds % product lines. Narrow the filters',cap;
  end if;
  return result;
end
$$;
revoke execute on function public.erp_product_purchases(date,date,text,text,int,text) from public,anon,authenticated;
grant execute on function public.erp_product_purchases(date,date,text,text,int,text) to authenticated;
commit;
