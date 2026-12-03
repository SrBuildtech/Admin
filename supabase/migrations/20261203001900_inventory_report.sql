begin;

create function public.erp_inventory_report(warehouse_key uuid default null,category_key uuid default null,
  stock_status text default 'all',search_term text default '',sort_by text default 'name',
  page_number int default 0,output text default 'view')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare show_value boolean:=public.erp_has_permission('inventory.view_purchase_prices');
declare location_name text:='All warehouses';
declare term text:=lower(trim(left(coalesce(search_term,''),100)));
declare cap int;
declare skipped int;
declare result jsonb;
begin
  if not public.erp_has_permission('inventory.view') then raise exception 'Access denied'; end if;
  if output is null or output not in ('view','xlsx','pdf') then raise exception 'Choose a valid report format'; end if;
  if output<>'view' and not public.erp_has_permission('inventory.export') then raise exception 'Access denied'; end if;
  if sort_by is null or sort_by not in ('name','status','value') then raise exception 'Choose a valid sort order'; end if;
  if sort_by='value' and not show_value then raise exception 'Access denied'; end if;
  if stock_status is null or stock_status not in ('all','in_stock','low','out') then raise exception 'Choose a valid stock status'; end if;
  if warehouse_key is not null then
    select w.name into location_name from erp_fulfil.warehouses w where w.id=warehouse_key;
    if not found then raise exception 'Select an existing warehouse'; end if;
  end if;
  if category_key is not null and not exists(select 1 from erp_trade.categories c where c.id=category_key) then
    raise exception 'Select an existing category';
  end if;
  cap:=case output when 'view' then 25 when 'pdf' then 1000 else 5000 end;
  skipped:=case when output='view' then greatest(0,least(coalesce(page_number,0),100000))*25 else 0 end;

  with stock as (
    select p.id,p.sku,p.name,p.unit,coalesce(c.name,'Uncategorised') as category,p.low_stock,
      case when warehouse_key is null then p.stock else coalesce(b.quantity,0) end as quantity,
      case when show_value then p.average_cost end as unit_cost
    from erp_trade.products p
    left join erp_trade.categories c on c.id=p.category_id
    left join erp_fulfil.balances b on b.warehouse_id=warehouse_key and b.product_id=p.id
    where (category_key is null or category_key=p.category_id)
      and strpos(lower(concat_ws(' ',p.name,p.sku,c.name)),term)>0
  ), classified as (
    select s.*,case when s.quantity=0 then 'out' when s.quantity<=s.low_stock then 'low' else 'in_stock' end as status,
      round(s.quantity*s.unit_cost,2) as value
    from stock s
  ), matching as materialized (
    select c.*,case when sort_by='status' then case c.status when 'out' then 0 when 'low' then 1 else 2 end end as status_order,
      case when sort_by='value' then c.value end as value_order
    from classified c where stock_status='all' or c.status=stock_status
  ), totals as (
    select count(*) as count,count(*) filter(where m.status='low') as low_count,count(*) filter(where m.status='out') as out_count,
      case when show_value then coalesce(sum(m.value),0) end as value
    from matching m
  ), page as (
    select m.* from matching m order by status_order,value_order desc,name,sku,id limit cap offset skipped
  )
  select jsonb_build_object('warehouse',location_name,'count',t.count,'low_count',t.low_count,'out_count',t.out_count,
    'value',t.value,'rows',(select coalesce(jsonb_agg(
      to_jsonb(p)-'status_order'-'value_order' order by p.status_order,p.value_order desc,p.name,p.sku,p.id),'[]') from page p))
    || case when output='view' then jsonb_build_object('categories',(select coalesce(jsonb_agg(
      jsonb_build_object('id',c.id,'name',c.name) order by c.name,c.id),'[]') from erp_trade.categories c)) else '{}' end
  into result from totals t;
  if output<>'view' and (result->>'count')::bigint>cap then
    raise exception 'This export exceeds % products. Narrow the filters',cap;
  end if;
  return result;
end
$$;
revoke execute on function public.erp_inventory_report(uuid,uuid,text,text,text,int,text) from public,anon,authenticated;
grant execute on function public.erp_inventory_report(uuid,uuid,text,text,text,int,text) to authenticated;
commit;
