begin;
create schema erp_insights;
revoke all on schema erp_insights from public,anon,authenticated;
create index trade_invoice_created on erp_trade.invoices(created_at);
create index trade_purchase_created on erp_trade.purchases(created_at);
create index operations_followup_due on erp_operations.followups(due_on,assigned_to) where not completed;
create index fulfil_delivery_schedule on erp_fulfil.deliveries(scheduled_on) where status not in ('Delivered','Cancelled');

create table erp_insights.due_dates (
  document_id uuid primary key,
  kind text not null check(kind in ('receivables','payables')),
  invoice_id uuid unique references erp_trade.invoices,
  purchase_id uuid unique references erp_trade.purchases,
  due_on date not null check(isfinite(due_on)),
  check((kind='receivables' and invoice_id is not distinct from document_id and purchase_id is null)
    or (kind='payables' and purchase_id is not distinct from document_id and invoice_id is null))
);
create index insights_due_on on erp_insights.due_dates(due_on);
alter table erp_insights.due_dates enable row level security;

create function public.erp_insights_due_get(kind text, documents uuid[]) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not (public.erp_has_permission('payments.view') or public.erp_has_permission('payments.manage_payments')) then raise exception 'Access denied'; end if;
  if coalesce(cardinality(documents),0)>26 then raise exception 'Request too many documents'; end if;
  return (select coalesce(jsonb_object_agg(d.document_id,d.due_on),'{}') from erp_insights.due_dates d
    where d.kind=erp_insights_due_get.kind and d.document_id=any(documents));
end
$$;

create function public.erp_insights_due_set(kind text, document_id uuid, due_on date) returns void
language plpgsql security definer set search_path = '' as $$
declare original_date date;
begin
  if not public.erp_has_permission('payments.manage_payments') then raise exception 'Access denied'; end if;
  perform pg_advisory_xact_lock(42019);
  if not public.erp_has_permission('payments.manage_payments') then raise exception 'Access denied'; end if;
  if kind='receivables' then
    select (i.created_at at time zone 'Asia/Kolkata')::date into original_date from erp_trade.invoices i where i.id=document_id;
  elsif kind='payables' then
    select (p.created_at at time zone 'Asia/Kolkata')::date into original_date from erp_trade.purchases p where p.id=document_id and erp_trade.order_status(p.id)='Received';
  end if;
  if original_date is null then raise exception 'Select an eligible document'; end if;
  if due_on is null then
    delete from erp_insights.due_dates d where d.document_id=erp_insights_due_set.document_id;
  else
    if not isfinite(due_on) or due_on<original_date then raise exception 'Due date cannot precede the document'; end if;
    insert into erp_insights.due_dates as d(document_id,kind,invoice_id,purchase_id,due_on)
      values(document_id,kind,case when kind='receivables' then document_id end,case when kind='payables' then document_id end,due_on)
    on conflict on constraint due_dates_pkey do update set due_on=excluded.due_on;
  end if;
  insert into erp_access.audit(actor,action,target,details) values(auth.uid(),'payment.due_date',document_id::text,jsonb_build_object('kind',kind));
end
$$;

create function public.erp_insights_dashboard(from_date date, to_date date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare active_today date := erp_finance.today();
declare result jsonb := '{}';
declare alerts jsonb := '[]';
declare items jsonb;
declare count_rows bigint;
declare total_value numeric;
begin
  if not public.erp_has_permission('dashboard.view') then raise exception 'Access denied'; end if;
  if from_date is null or to_date is null or not isfinite(from_date) or not isfinite(to_date)
    or from_date>to_date or to_date-from_date>366 then raise exception 'Choose a date range of up to one year'; end if;
  if public.erp_has_permission('sales.view') then
    select count(*),coalesce(sum(total),0) into count_rows,total_value
    from erp_trade.invoices where created_at>=from_date::timestamp at time zone 'Asia/Kolkata'
      and created_at<(to_date+1)::timestamp at time zone 'Asia/Kolkata';
    select coalesce(jsonb_agg(to_jsonb(s) order by s.period),'[]') into items from (
      select date_trunc(case when to_date-from_date>45 then 'month' else 'day' end,created_at at time zone 'Asia/Kolkata')::date as period,
        sum(total) as total,count(*) as invoices
      from erp_trade.invoices where created_at>=from_date::timestamp at time zone 'Asia/Kolkata'
        and created_at<(to_date+1)::timestamp at time zone 'Asia/Kolkata'
      group by 1) s;
    result := result || jsonb_build_object('sales_total',total_value,'invoices',count_rows,'sales_trend',items);
  end if;
  if public.erp_has_permission('reports.view') and public.erp_has_permission('reports.view_profit') then
    result := result || jsonb_build_object('operating_result',public.erp_finance_report(from_date,to_date)->'operating_result');
  end if;
  if public.erp_has_permission('inventory.view') then
    select count(*) into count_rows from erp_trade.products;
    result := result || jsonb_build_object('products',count_rows);
    select count(*) into count_rows from erp_trade.products where stock=0;
    alerts := alerts || jsonb_build_array(jsonb_build_object('kind','sold_out','count',count_rows));
    select count(*) into count_rows from erp_trade.products where stock>0 and stock<=low_stock;
    alerts := alerts || jsonb_build_array(jsonb_build_object('kind','low_stock','count',count_rows));
  end if;
  if public.erp_has_permission('reorders.view') then
    select count(*) into count_rows from erp_operations.reorders where status in ('Pending','Approved');
    alerts := alerts || jsonb_build_array(jsonb_build_object('kind','reorders','count',count_rows));
  end if;
  if public.erp_has_permission('purchases.view') then
    select count(distinct purchase_id) into count_rows from erp_trade.purchase_lines where received<quantity;
    alerts := alerts || jsonb_build_array(jsonb_build_object('kind','receipts','count',count_rows));
  end if;
  if public.erp_has_permission('customers.view') then
    select count(*) into count_rows from erp_operations.followups where not completed and due_on<=active_today
      and (assigned_to=auth.uid() or created_by=auth.uid() or public.erp_has_permission('customers.approve'));
    alerts := alerts || jsonb_build_array(jsonb_build_object('kind','followups','count',count_rows));
  end if;
  if public.erp_has_permission('delivery.view') then
    select count(*) into count_rows from erp_fulfil.deliveries where status not in ('Delivered','Cancelled') and scheduled_on<=active_today;
    alerts := alerts || jsonb_build_array(jsonb_build_object('kind','deliveries','count',count_rows));
  end if;
  if public.erp_has_permission('payments.view') or public.erp_has_permission('payments.manage_payments') then
    select count(*) into count_rows from erp_insights.due_dates d join erp_trade.invoices i on i.id=d.invoice_id
      where d.due_on<active_today and i.total>erp_finance.paid(i.id,'customer_payment');
    alerts := alerts || jsonb_build_array(jsonb_build_object('kind','receivables','count',count_rows));
    select count(*) into count_rows from erp_insights.due_dates d join erp_trade.purchases p on p.id=d.purchase_id
      where d.due_on<=active_today and p.subtotal+p.gst+p.freight+p.loading>erp_finance.paid(p.id,'vendor_payment');
    alerts := alerts || jsonb_build_array(jsonb_build_object('kind','payables','count',count_rows));
  end if;
  return result || jsonb_build_object('alerts',alerts);
end
$$;

create function public.erp_exchange_import(dataset text, mode text, rows jsonb, dry_run boolean, request_id uuid, preview_token text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor_id uuid := auth.uid();
declare permission_module text := case dataset when 'customers' then 'customers' when 'vendors' then 'vendors'
  when 'staff' then 'hr' when 'inventory' then 'inventory' when 'categories' then 'inventory' when 'opening_stock' then 'inventory' end;
declare item jsonb;
declare incoming jsonb;
declare summary jsonb := '[]';
declare seen text[] := '{}';
declare key text;
declare category text;
declare record_key uuid;
declare category_key uuid;
declare product_key uuid;
declare matches bigint;
declare row_number int := 1;
declare row_status text;
declare message text;
declare action text;
declare invalid int := 0;
declare cache erp_trade.requests;
declare request_payload jsonb := jsonb_build_object('dataset',dataset,'mode',mode,'rows',rows);
declare result jsonb;
declare fingerprint text;
declare plan jsonb := '[]';
declare calculated_token text;
declare stale boolean := false;
begin
  if permission_module is null or not public.erp_has_permission('excel.view')
    or not public.erp_has_permission('excel.create') or not public.erp_has_permission(permission_module||'.view')
    or (dataset='opening_stock' and not (public.erp_has_permission('inventory.edit') and public.erp_has_permission('inventory.view_purchase_prices')))
    or (dataset<>'opening_stock' and not public.erp_has_permission(permission_module||'.create'))
    or (mode='update' and not public.erp_has_permission(permission_module||'.edit')) then raise exception 'Access denied'; end if;
  if dry_run is null or request_id is null or mode is null or mode not in ('new','skip','update')
    or (mode='update' and dataset in ('categories','opening_stock')) or jsonb_typeof(rows) is distinct from 'array'
    or jsonb_array_length(rows) not between 1 and 200 or octet_length(rows::text)>1000000 then raise exception 'Invalid import request or batch size'; end if;

  perform pg_advisory_xact_lock(42019);
  if not public.erp_has_permission('excel.create') or not public.erp_has_permission('excel.view')
    or not public.erp_has_permission(permission_module||'.view') then raise exception 'Access denied'; end if;
  select * into cache from erp_trade.requests r where r.actor=actor_id and r.request_id=erp_exchange_import.request_id;
  if found and not dry_run then
    if cache.operation<>'excel.import' or cache.payload<>request_payload then raise exception 'Request already used for another change'; end if;
    return cache.result;
  end if;

  begin
    for item in select value from jsonb_array_elements(rows) loop
      row_number := row_number+1;
      message := '';
      key := null;
      fingerprint := null;
      row_status := 'Created';
      begin
        if jsonb_typeof(item) is distinct from 'object' then raise exception 'Invalid row'; end if;
        key := lower(trim(case dataset when 'inventory' then item->>'sku' when 'opening_stock' then item->>'sku'
          when 'staff' then item->>'code' else item->>'name' end));
        if key is null or key='' or length(key)>150 then raise exception 'A valid SKU, staff code, or name is required'; end if;
        if key=any(seen) then
          if mode='skip' then row_status := 'Skipped'; message := 'Duplicate key within this workbook';
          else raise exception 'Duplicate key within this workbook'; end if;
        else
          seen := array_append(seen,key);
          if dataset in ('inventory','opening_stock') then
            select p.id into product_key from erp_trade.products p where p.sku=upper(key);
            record_key := product_key;
            if dataset='opening_stock' then
              if product_key is null then raise exception 'Import the product before its opening stock'; end if;
              if not exists(select 1 from erp_trade.stock_moves where product_id=product_key) then record_key := null; end if;
            end if;
          elsif dataset='categories' then
            select c.id into record_key from erp_trade.categories c where lower(c.name)=key;
          elsif dataset='staff' then
            select s.id into record_key from erp_fulfil.staff s where s.code=upper(key);
          else
            select count(*),min(id::text)::uuid into matches,record_key from erp_trade.parties
              where kind=case dataset when 'customers' then 'customer' else 'vendor' end and lower(name)=key;
            if matches>1 then raise exception 'Multiple existing contacts match this name'; end if;
          end if;
          if record_key is not null and mode='new' then raise exception 'A matching record already exists'; end if;
          if record_key is not null and mode='skip' then
            row_status := 'Skipped'; message := 'Existing record kept';
          else
            if record_key is not null then
              row_status := 'Updated';
              if dataset='inventory' then
                select md5(to_jsonb(p)::text) into fingerprint from erp_trade.products p where p.id=record_key;
              elsif dataset='staff' then
                select md5(to_jsonb(s)::text) into fingerprint from erp_fulfil.staff s where s.id=record_key;
              else
                select md5(to_jsonb(p)::text) into fingerprint from erp_trade.parties p where p.id=record_key;
              end if;
            end if;
            incoming := item || jsonb_build_object('id',record_key);
            if dataset='inventory' then
              category := nullif(lower(trim(item->>'category')),'');
              select c.id into category_key from erp_trade.categories c where lower(c.name)=category;
              if category is not null and category_key is null then raise exception 'Category does not exist'; end if;
              incoming := incoming || jsonb_build_object('category_id',category_key);
              action := 'product.';
            elsif dataset='categories' then action := 'category.';
            elsif dataset='customers' then action := 'customer.';
            elsif dataset='vendors' then action := 'vendor.';
            end if;
            if dataset='staff' then
              perform public.erp_fulfil_change(case when record_key is null then 'staff.create' else 'staff.update' end,gen_random_uuid(),incoming);
            elsif dataset='opening_stock' then
              perform public.erp_trade_change('stock.opening',gen_random_uuid(),incoming||jsonb_build_object('id',product_key));
            else
              perform public.erp_trade_change(action||case when record_key is null then 'create' else 'edit' end,gen_random_uuid(),incoming);
            end if;
          end if;
        end if;
      exception when data_exception or integrity_constraint_violation or raise_exception then
        row_status := 'Error'; message := SQLERRM; invalid := invalid+1;
      end;
      plan := plan || jsonb_build_array(fingerprint);
      summary := summary || jsonb_build_array(jsonb_build_object('row',row_number,'key',key,'status',row_status,'message',message));
    end loop;
    calculated_token := md5((request_payload||jsonb_build_object('summary',summary,'plan',plan))::text);
    stale := not dry_run and preview_token is distinct from calculated_token;
    if dry_run or invalid>0 or stale then raise sqlstate 'PZ001'; end if;
  exception when sqlstate 'PZ001' then null;
  end;

  result := jsonb_build_object('rows',summary,'errors',invalid,'saved',not dry_run and invalid=0 and not stale,
    'stale',stale,'preview_token',calculated_token);
  if not dry_run and invalid=0 and not stale then
    insert into erp_trade.requests(actor,request_id,operation,payload,result) values(actor_id,request_id,'excel.import',request_payload,result);
    insert into erp_access.audit(actor,action,target,details)
      values(actor_id,'excel.import',dataset,jsonb_build_object('rows',jsonb_array_length(rows),'mode',mode));
  end if;
  return result;
end
$$;

create function public.erp_exchange_export(dataset text, search_term text default '', from_date date default null, to_date date default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare permission_module text := case dataset when 'customers' then 'customers' when 'vendors' then 'vendors' when 'staff' then 'hr'
  when 'inventory' then 'inventory' when 'categories' then 'inventory' when 'sales' then 'sales' when 'purchases' then 'purchases'
  when 'payments' then 'payments' when 'expenses' then 'expenses' when 'reorders' then 'reorders' when 'delivery' then 'delivery'
  when 'quotations' then 'sales' when 'warehouse' then 'inventory' when 'reports' then 'reports' end;
declare selected_page int := 0;
declare page_rows jsonb;
declare result jsonb := '[]';
declare item jsonb;
declare booked date;
declare source_count int := 0;
begin
  if permission_module is null or not public.erp_has_permission('excel.view') or not public.erp_has_permission('excel.export')
    or not public.erp_has_permission(permission_module||'.view') or not public.erp_has_permission(permission_module||'.export') then raise exception 'Access denied'; end if;
  if (from_date is not null and not isfinite(from_date)) or (to_date is not null and not isfinite(to_date))
    or from_date>to_date then raise exception 'Choose a valid date range'; end if;
  if (from_date is not null or to_date is not null)
    and dataset not in ('sales','purchases','payments','expenses','reorders','delivery','quotations','reports') then raise exception 'Date filters are unavailable for this data set'; end if;

  if dataset='reports' then
    return (select coalesce(jsonb_agg(jsonb_build_object('metric',value.key,'amount',value.value) order by value.key),'[]')
      from jsonb_each(public.erp_finance_report(coalesce(from_date,date_trunc('month',erp_finance.today())::date),coalesce(to_date,erp_finance.today()))) value
      where lower(replace(value.key,'_',' ')) like '%'||lower(left(coalesce(search_term,''),100))||'%');
  end if;

  loop
    if dataset in ('inventory','categories','customers','vendors','sales','purchases') then
      page_rows := public.erp_trade_directory(case when dataset='categories' then 'inventory' else dataset end,selected_page,search_term)
        -> case when dataset='categories' then 'categories' else 'rows' end;
    elsif dataset in ('payments','expenses') then
      page_rows := public.erp_finance_directory(dataset,selected_page,search_term);
    elsif dataset in ('reorders','quotations') then
      page_rows := public.erp_operations_read(dataset,null,selected_page,search_term)->'rows';
    else
      page_rows := public.erp_fulfil_read(dataset,null,selected_page,search_term);
    end if;
    for item in select value from jsonb_array_elements(page_rows) with ordinality where dataset='categories' or ordinality<=25 loop
      source_count := source_count+1;
      if source_count>5000 then raise exception 'Export exceeds 5,000 source records. Narrow the search before downloading.'; end if;
      booked := coalesce((item->>'booked_on')::date,(item->>'scheduled_on')::date,(item->>'valid_through')::date,
        ((item->>'created_at')::timestamptz at time zone 'Asia/Kolkata')::date);
      if (from_date is null and to_date is null) or (booked is not null and (from_date is null or booked>=from_date) and (to_date is null or booked<=to_date)) then
        if dataset='categories' and lower(item->>'name') not like '%'||lower(left(coalesce(search_term,''),100))||'%' then continue; end if;
        if dataset='inventory' then
          item := item || jsonb_build_object('category',(select c.name from erp_trade.categories c where c.id=(item->>'category_id')::uuid));
        end if;
        result := result || jsonb_build_array(item
          - 'id' - 'created_by' - 'requested_by' - 'staff_id' - 'portal_user' - 'portal_email' - 'portal_role' - 'portal_active'
          - 'reversal_of' - 'customer_id' - 'product_id' - 'vendor_id' - 'order_id' - 'invoice_id' - 'invoice_line_id' - 'lines' - 'category_id'
         );
      end if;
    end loop;
    exit when dataset='categories' or jsonb_array_length(page_rows)<=25;
    selected_page := selected_page+1;
  end loop;
  return result;
end
$$;

revoke all on all tables in schema erp_insights from public,anon,authenticated;
revoke execute on function public.erp_insights_due_get(text,uuid[]),public.erp_insights_due_set(text,uuid,date),
  public.erp_insights_dashboard(date,date),public.erp_exchange_import(text,text,jsonb,boolean,uuid,text),
  public.erp_exchange_export(text,text,date,date) from public,anon,authenticated;
grant execute on function public.erp_insights_due_get(text,uuid[]),public.erp_insights_due_set(text,uuid,date),
  public.erp_insights_dashboard(date,date),public.erp_exchange_import(text,text,jsonb,boolean,uuid,text),
  public.erp_exchange_export(text,text,date,date) to authenticated;
commit;
