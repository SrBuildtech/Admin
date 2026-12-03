begin;
create schema erp_profitability;
revoke all on schema erp_profitability from public,anon,authenticated;

create view erp_profitability.activity as
  select l.product_id,i.created_at as posted_at,l.quantity,l.taxable_amount as sales,l.cost_snapshot*l.quantity as cost
  from erp_trade.invoice_lines l join erp_trade.invoices i on i.id=l.invoice_id
  union all
  select il.product_id,n.created_at,-l.quantity,-l.taxable,case when l.restock then -il.cost_snapshot*l.quantity else 0 end
  from erp_returns.lines l join erp_returns.notes n on n.id=l.note_id join erp_trade.invoice_lines il on il.id=l.invoice_line_id
  union all
  select il.product_id,r.created_at,l.quantity,l.taxable,case when l.restock then il.cost_snapshot*l.quantity else 0 end
  from erp_return_reversals.entries r join erp_returns.lines l on l.note_id=r.customer_note_id
  join erp_trade.invoice_lines il on il.id=l.invoice_line_id;

create function public.erp_profitability_read(from_date date,to_date date,group_by text default 'product',
  search_term text default '',page_number int default 0,output text default 'view')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare first_time timestamptz;
declare last_time timestamptz;
declare filter_text text:=lower(trim(left(coalesce(search_term,''),100)));
declare skipped int:=case when output='view' then greatest(0,least(coalesce(page_number,0),100000))*25 else 0 end;
declare cap int:=case when output='view' then 25 else 5000 end;
declare total_rows bigint;
declare total_sales numeric;
declare total_cost numeric;
declare total_profit numeric;
declare charges numeric;
declare company_gross numeric;
declare rows_value jsonb;
declare bridge jsonb;
begin
  if not (public.erp_has_permission('reports.view') and public.erp_has_permission('reports.view_profit')) then
    raise exception 'Access denied';
  end if;
  if output is null or output not in ('view','xlsx','csv') or group_by is null or group_by not in ('product','category') then raise exception 'Choose a valid report format'; end if;
  if output<>'view' and not public.erp_has_permission('reports.export') then raise exception 'Access denied'; end if;
  if from_date is null or to_date is null or not isfinite(from_date) or not isfinite(to_date)
    or from_date>to_date or to_date-from_date>366 or to_date>erp_finance.today() then
    raise exception 'Choose a period of up to one year ending on or before today';
  end if;
  first_time:=from_date::timestamp at time zone 'Asia/Kolkata';
  last_time:=(to_date+1)::timestamp at time zone 'Asia/Kolkata';

  with products as (
    select a.product_id,sum(a.quantity) as quantity,sum(a.sales) as sales,sum(a.cost) as cost
    from erp_profitability.activity a where a.posted_at>=first_time and a.posted_at<last_time group by a.product_id
  ), grouped as (
    select case when group_by='product' then p.id else c.id end as id,
      case when group_by='product' then p.name else coalesce(c.name,'Uncategorised') end as name,
      case when group_by='product' then p.sku end as sku,case when group_by='product' then p.unit end as unit,
      coalesce(c.name,'Uncategorised') as category,
      case when group_by='product' then sum(a.quantity) end as quantity,sum(a.sales) as sales,sum(a.cost) as cost
    from products a join erp_trade.products p on p.id=a.product_id left join erp_trade.categories c on c.id=p.category_id
    where strpos(lower(case when group_by='product' then concat_ws(' ',p.name,p.sku,c.name) else coalesce(c.name,'Uncategorised') end),filter_text)>0
    group by 1,2,3,4,5
  ), page as (
    select g.id,g.name,g.sku,g.unit,g.category,g.quantity, g.sales,round(g.cost,2) as cost,
      g.sales-round(g.cost,2) as profit,
      case when g.sales>0 then round(100*(g.sales-round(g.cost,2))/g.sales,2) end as margin
    from grouped g order by (g.sales-round(g.cost,2)) desc,g.name,g.id limit cap offset skipped
  )
  select count(*),coalesce(sum(g.sales),0),coalesce(round(sum(g.cost),2),0),
    (select coalesce(jsonb_agg(to_jsonb(p) order by p.profit desc,p.name,p.id),'[]') from page p)
    into total_rows,total_sales,total_cost,rows_value from grouped g;

  if output<>'view' and total_rows>cap then raise exception 'This report exceeds 5,000 rows. Narrow the search before downloading'; end if;
  total_profit:=total_sales-total_cost;
  if filter_text='' then
    select coalesce(sum(i.charges),0) into charges from erp_trade.invoices i where i.created_at>=first_time and i.created_at<last_time;
    company_gross:=(public.erp_finance_report(from_date,to_date)->>'gross_profit')::numeric;
    bridge:=jsonb_build_object('invoice_charges',charges,'unallocated_cost',total_profit+charges-company_gross,'company_gross',company_gross);
  end if;
  return jsonb_build_object('rows',rows_value,'count',total_rows,'sales',total_sales,'cost',total_cost,'profit',total_profit,
    'margin',case when total_sales>0 then round(100*total_profit/total_sales,2) end,'bridge',bridge);
end
$$;
revoke all on all tables in schema erp_profitability from public,anon,authenticated;
revoke execute on function public.erp_profitability_read(date,date,text,text,int,text) from public,anon,authenticated;
grant execute on function public.erp_profitability_read(date,date,text,text,int,text) to authenticated;
commit;
