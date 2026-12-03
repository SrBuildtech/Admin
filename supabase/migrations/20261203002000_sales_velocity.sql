begin;
create index sales_velocity_invoice_moves on erp_trade.stock_moves(created_at,warehouse_id,product_id)
  where source='invoice';

create function public.erp_sales_velocity(from_date date,to_date date,warehouse_key uuid default null,
  fast_days int default 5,movement_band text default 'all',search_term text default '',
  page_number int default 0,output text default 'view')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare first_time timestamptz;
declare last_time timestamptz;
declare warehouse text:='All warehouses';
declare term text:=lower(trim(left(coalesce(search_term,''),100)));
declare cap int;
declare skipped int;
declare result jsonb;
begin
  if not public.erp_has_permission('inventory.view') then raise exception 'Access denied'; end if;
  if output is null or output not in ('view','xlsx','pdf') then raise exception 'Choose a valid report format'; end if;
  if output<>'view' and not public.erp_has_permission('inventory.export') then raise exception 'Access denied'; end if;
  if from_date is null or to_date is null or not isfinite(from_date) or not isfinite(to_date)
    or from_date>to_date or to_date-from_date>365 or to_date>erp_finance.today() then
    raise exception 'Choose a period of up to 366 days ending on or before today';
  end if;
  if fast_days is null or fast_days not between 1 and 366 then
    raise exception 'Fast-moving threshold must be between 1 and 366 days';
  end if;
  if movement_band is null or movement_band not in ('all','fast','slow','none') then
    raise exception 'Choose a valid movement filter';
  end if;
  if warehouse_key is not null then
    select w.name into warehouse from erp_fulfil.warehouses w where w.id=warehouse_key;
    if not found then raise exception 'Select an existing warehouse'; end if;
  end if;
  first_time:=from_date::timestamp at time zone 'Asia/Kolkata';
  last_time:=(to_date+1)::timestamp at time zone 'Asia/Kolkata';
  cap:=case output when 'view' then 25 when 'pdf' then 1000 else 5000 end;
  skipped:=case when output='view' then greatest(0,least(coalesce(page_number,0),100000))*25 else 0 end;

  with sales as (
    select m.product_id,-sum(m.quantity) as sold,
      count(distinct (m.created_at at time zone 'Asia/Kolkata')::date) as selling_days,
      (max(m.created_at) at time zone 'Asia/Kolkata')::date as last_sale
    from erp_trade.stock_moves m
    where m.source='invoice' and m.created_at>=first_time and m.created_at<last_time
      and (warehouse_key is null or m.warehouse_id=warehouse_key)
    group by m.product_id
  ), products as (
    select p.id,p.name,p.sku,p.unit,c.name as category,coalesce(s.sold,0) as sold,
      coalesce(s.selling_days,0) as selling_days,s.last_sale,
      case when warehouse_key is null then p.stock else coalesce(b.quantity,0) end as on_hand,
      case when s.selling_days>=fast_days then 'fast' when s.selling_days>0 then 'slow' else 'none' end as band
    from erp_trade.products p left join erp_trade.categories c on c.id=p.category_id
    left join sales s on s.product_id=p.id
    left join erp_fulfil.balances b on b.warehouse_id=warehouse_key and b.product_id=p.id
    where strpos(lower(concat_ws(' ',p.name,p.sku,c.name)),term)>0
  ), matching as materialized (
    select p.* from products p where movement_band='all' or p.band=movement_band
  ), totals as (
    select count(*) as count,count(*) filter(where band='fast') as fast,
      count(*) filter(where band='slow') as slow,count(*) filter(where band='none') as none
    from matching
  ), page as (
    select m.* from matching m order by selling_days desc,name,sku,id limit cap offset skipped
  )
  select to_jsonb(t)||jsonb_build_object('warehouse',warehouse,'rows',
    (select coalesce(jsonb_agg(to_jsonb(p) order by p.selling_days desc,p.name,p.sku,p.id),'[]') from page p))
  into result from totals t;
  if output<>'view' and (result->>'count')::bigint>cap then
    raise exception 'This export exceeds % products. Narrow the filters',cap;
  end if;
  return result;
end
$$;
revoke execute on function public.erp_sales_velocity(date,date,uuid,int,text,text,int,text) from public,anon,authenticated;
grant execute on function public.erp_sales_velocity(date,date,uuid,int,text,text,int,text) to authenticated;
commit;
