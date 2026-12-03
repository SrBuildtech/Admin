begin;

create function erp_insights.import_opening_stock(product_key uuid, item jsonb) returns uuid
language plpgsql set search_path = '' as $$
declare warehouse_name text := nullif(trim(item->>'warehouse'),'');
declare warehouse_key uuid;
begin
  if not (public.erp_has_permission('inventory.edit') and public.erp_has_permission('inventory.view_purchase_prices')) then
    raise exception 'Opening stock requires Inventory Edit and View purchase prices';
  end if;
  if warehouse_name is not null then
    select id into warehouse_key from erp_fulfil.warehouses where lower(name)=lower(warehouse_name);
    if not found then raise exception 'Warehouse does not exist: %', warehouse_name; end if;
  end if;
  if nullif(trim(item->>'rate'),'') is null then raise exception 'Enter the opening stock unit cost'; end if;
  perform public.erp_fulfil_trade_change('stock.opening',gen_random_uuid(),
    jsonb_build_object('id',product_key,'quantity',item->>'quantity','rate',item->>'rate','warehouse_id',warehouse_key));
  return (select warehouse_id from erp_trade.stock_moves where product_id=product_key and source='opening');
end
$$;
revoke all on function erp_insights.import_opening_stock(uuid,jsonb) from public,anon,authenticated;

create or replace function public.erp_exchange_import(dataset text, mode text, rows jsonb, dry_run boolean, request_id uuid, preview_token text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor_id uuid := auth.uid();
declare permission_module text := case dataset when 'customers' then 'customers' when 'vendors' then 'vendors'
  when 'staff' then 'hr' when 'inventory' then 'inventory' when 'categories' then 'inventory' when 'opening_stock' then 'inventory'
  when 'purchase_history' then 'purchases' when 'opening_receivables' then 'payments' when 'opening_payables' then 'payments' end;
declare is_cutover boolean := dataset in ('purchase_history','opening_receivables','opening_payables');
declare item jsonb;
declare incoming jsonb;
declare summary jsonb := '[]';
declare seen text[] := '{}';
declare key text;
declare category text;
declare record_key uuid;
declare category_key uuid;
declare product_key uuid;
declare posted_warehouse uuid;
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
    or (dataset='purchase_history' and not (public.erp_has_permission('purchases.create') and public.erp_has_permission('purchases.view_purchase_prices')))
    or (dataset in ('opening_receivables','opening_payables') and not public.erp_has_permission('payments.manage_payments'))
    or (not is_cutover and dataset<>'opening_stock' and not public.erp_has_permission(permission_module||'.create'))
    or (mode='update' and not public.erp_has_permission(permission_module||'.edit')) then raise exception 'Access denied'; end if;
  if dry_run is null or request_id is null or mode is null or mode not in ('new','skip','update')
    or (mode='update' and (is_cutover or dataset in ('categories','opening_stock'))) or jsonb_typeof(rows) is distinct from 'array'
    or jsonb_array_length(rows) not between 1 and 200 or octet_length(rows::text)>1000000 then raise exception 'Invalid import request or batch size'; end if;

  perform pg_advisory_xact_lock(42019);
  if not public.erp_has_permission('excel.create') or not public.erp_has_permission('excel.view')
    or not public.erp_has_permission(permission_module||'.view')
    or (dataset='purchase_history' and not (public.erp_has_permission('purchases.create') and public.erp_has_permission('purchases.view_purchase_prices')))
    or (dataset in ('opening_receivables','opening_payables') and not public.erp_has_permission('payments.manage_payments'))
    or (not is_cutover and dataset<>'opening_stock' and not public.erp_has_permission(permission_module||'.create')) then raise exception 'Access denied'; end if;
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
      posted_warehouse := null;
      row_status := 'Created';
      begin
        if jsonb_typeof(item) is distinct from 'object' then raise exception 'Invalid row'; end if;
        if is_cutover then
          key := coalesce(item->>'reference','');
          begin
            perform erp_cutover.post_row(dataset,item);
          exception when unique_violation then
            if mode<>'skip' then raise exception 'A matching legacy reference and record already exists'; end if;
            row_status := 'Skipped'; message := 'Existing legacy row kept';
          end;
        else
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
                posted_warehouse := erp_insights.import_opening_stock(product_key,incoming);
              elsif dataset='inventory' then
                action := action||case when record_key is null then 'create' else 'edit' end;
                if item ? 'hsn_sac' then
                  product_key := (public.erp_billing_item(action,gen_random_uuid(),incoming)->>'id')::uuid;
                else
                  product_key := (public.erp_trade_change(action,gen_random_uuid(),incoming)->>'id')::uuid;
                end if;
                if nullif(trim(item->>'opening_quantity'),'') is null then
                  if nullif(trim(item->>'opening_cost'),'') is not null or nullif(trim(item->>'warehouse'),'') is not null then
                    raise exception 'Enter the opening quantity alongside its cost or warehouse';
                  end if;
                elsif erp_trade.decimal_value(item->>'opening_quantity',3,0,9999999999)>0 then
                  posted_warehouse := erp_insights.import_opening_stock(product_key,jsonb_build_object(
                    'quantity',item->>'opening_quantity','rate',item->>'opening_cost','warehouse',item->>'warehouse'));
                end if;
              else
                perform public.erp_trade_change(action||case when record_key is null then 'create' else 'edit' end,gen_random_uuid(),incoming);
              end if;
            end if;
          end if;
        end if;
      exception when data_exception or integrity_constraint_violation or raise_exception then
        row_status := 'Error'; message := SQLERRM; invalid := invalid+1;
      end;
      if posted_warehouse is not null then
        fingerprint := concat(fingerprint,':',posted_warehouse::text);
        message := 'Includes opening stock';
      end if;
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

commit;
