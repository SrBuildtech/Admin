begin;

alter table erp_operations.followups drop constraint followups_stage_check;
alter table erp_operations.followups add constraint followups_stage_check
  check (stage in ('Not contacted','New lead','Contacted','Interested','Quotation sent','Follow-up pending','Converted','Not interested'));

alter table erp_trade.parties add column contact_person text not null default '' check(length(contact_person)<=150),
  add column email text not null default '' check(length(email)<=254);
create table erp_trade.vendor_products (
  vendor_id uuid not null references erp_trade.parties(id) on delete cascade,
  product_id uuid not null references erp_trade.products(id) on delete cascade,
  primary key(vendor_id,product_id)
);
alter table erp_trade.vendor_products enable row level security;
revoke all on erp_trade.vendor_products from public,anon,authenticated;

create function erp_trade.save_vendor_details(vendor_key uuid,payload jsonb) returns void
language plpgsql set search_path = '' as $$
declare codes text[];
declare count_found integer;
declare mail text := lower(trim(coalesce(payload->>'email','')));
begin
  if length(mail)>254 or (mail<>'' and mail !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$') then
    raise exception 'Enter a valid vendor email';
  end if;
  update erp_trade.parties set contact_person=case when payload ? 'contact_person'
    then trim(coalesce(payload->>'contact_person','')) else contact_person end,
    email=case when payload ? 'email' then mail else email end where id=vendor_key and kind='vendor';
  if payload ? 'supplied_skus' then
    select coalesce(array_agg(distinct upper(trim(code))),'{}') into codes
      from regexp_split_to_table(coalesce(payload->>'supplied_skus',''),'[,;\n]+') code where trim(code)<>'';
    if cardinality(codes)>250 then raise exception 'Enter at most 250 vendor SKUs'; end if;
    select count(*) into count_found from erp_trade.products where sku=any(codes);
    if count_found<>cardinality(codes) then
      raise exception 'Unknown vendor SKU: %',(select code from unnest(codes) code
        where not exists(select from erp_trade.products where sku=code) order by code limit 1);
    end if;
    delete from erp_trade.vendor_products where vendor_id=vendor_key and product_id not in
      (select id from erp_trade.products where sku=any(codes));
    insert into erp_trade.vendor_products(vendor_id,product_id)
      select vendor_key,id from erp_trade.products where sku=any(codes) on conflict do nothing;
  end if;
end
$$;
revoke all on function erp_trade.save_vendor_details(uuid,jsonb) from public,anon,authenticated;

create function public.erp_export_identity() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if erp_access.portal_pin_locked() or not exists(
    select from erp_access.members m join erp_access.roles r on r.id=m.role_id
      cross join lateral unnest(case when r.kind='owner' then erp_access.catalog()
        else erp_access.effective(r.permissions,m.grants,m.denials) end) as allowed(permission)
    where m.user_id=auth.uid() and m.active and m.email=erp_access.verified_email()
      and right(allowed.permission,7)='.export') then
    raise exception 'Access denied';
  end if;
  return jsonb_build_object(
    'firm',coalesce((select legal_name from erp_billing.profile where singleton),'SR Build Tech'),
    'gstin',coalesce((select gstin from erp_billing.profile where singleton),''),
    'exported_by',(select concat_ws(' · ',nullif(display_name,''),email) from erp_access.members where user_id=auth.uid())
  );
end
$$;
revoke all on function public.erp_export_identity() from public,anon,authenticated;
grant execute on function public.erp_export_identity() to authenticated;

alter table erp_trade.invoices add column round_off numeric(18,2) not null default 0 check(abs(round_off)<=0.50);
alter table erp_returns.notes add column round_off numeric(18,2) not null default 0 check(abs(round_off)<=0.50);
alter table erp_returns.notes alter column total set expression as (taxable+cgst+sgst+igst+round_off);
alter table erp_returns.notes drop constraint notes_check;
alter table erp_returns.notes add constraint notes_refund_check check(refund>=0 and total>=0 and refund<=total);

create function erp_trade.rounding_profit(from_date date,to_date date) returns numeric
language sql stable set search_path = '' as $$
  select coalesce(sum(amount),0) from (
    select round_off as amount, created_at from erp_trade.invoices where round_off<>0
    union all select -round_off,created_at from erp_returns.notes where round_off<>0
    union all select n.round_off,r.created_at from erp_return_reversals.entries r
      join erp_returns.notes n on n.id=r.customer_note_id where n.round_off<>0
  ) changes where (created_at at time zone 'Asia/Kolkata')::date between from_date and to_date
$$;
revoke all on function erp_trade.rounding_profit(date,date) from public,anon,authenticated;

-- Keep the existing posting and permission rules as single sources of truth.
do $$
declare patch record;
declare definition text;
begin
  for patch in select * from (values
    ('public.erp_trade_change(text,uuid,jsonb)', $old$  selected_gst_rate numeric;$old$, $new$  selected_gst_rate numeric;
  adjusted_total numeric;
  rounding numeric := 0;
  gst_mode text;$new$),
    ('public.erp_trade_change(text,uuid,jsonb)', $old$    end if;
  else
    if jsonb_typeof(payload->'lines')$old$, $new$    end if;
    if split_part(operation,'.',1)='vendor' then perform erp_trade.save_vendor_details(record_key,payload); end if;
  else
    if jsonb_typeof(payload->'lines')$new$),
    ('public.erp_trade_change(text,uuid,jsonb)', $old$      same_state := supplier_state=supply_state;$old$, $new$      same_state := supplier_state=supply_state;
      gst_mode := coalesce(payload->>'gst_mode',case when same_state then 'split' else 'igst' end);
      if gst_mode is distinct from (case when same_state then 'split' else 'igst' end) then
        raise exception 'GST type must match the supplier state and place of supply';
      end if;$new$),
    ('public.erp_trade_change(text,uuid,jsonb)', $old$        select * into taxes from erp_trade.tax(line_taxable,product.gst_rate,same_state);$old$, $new$        selected_gst_rate := erp_trade.decimal_value(coalesce(entry->>'applied_gst_rate',product.gst_rate::text),2,0,100);
        select * into taxes from erp_trade.tax(line_taxable,selected_gst_rate,same_state);$new$),
    ('public.erp_trade_change(text,uuid,jsonb)', $old$line_taxable,product.gst_rate,taxes.cgst$old$, $new$line_taxable,selected_gst_rate,taxes.cgst$new$),
    ('public.erp_trade_change(text,uuid,jsonb)', $old$      update erp_trade.invoices set taxable_amount=document_subtotal,discount=total_discount,
        cgst=sum_cgst,sgst=sum_sgst,igst=sum_igst,total=document_subtotal+erp_trade.invoices.charges+sum_cgst+sum_sgst+sum_igst$old$, $new$      adjusted_total := document_subtotal+charges+sum_cgst+sum_sgst+sum_igst;
      if coalesce((payload->>'round_total')::boolean,false) then rounding := round(adjusted_total)-adjusted_total; end if;
      update erp_trade.invoices set taxable_amount=document_subtotal,discount=total_discount,
        cgst=sum_cgst,sgst=sum_sgst,igst=sum_igst,round_off=rounding,total=adjusted_total+rounding$new$),
    ('public.erp_trade_directory(text,integer,text)', $old$jsonb_agg(to_jsonb(s)),'[]')) into result from
        (select * from erp_trade.parties where kind=case section$old$, $new$jsonb_agg(to_jsonb(s)),'[]')) into result from
        (select p.*,case when p.kind='vendor' then coalesce((select string_agg(product.sku,', ' order by product.sku)
          from erp_trade.vendor_products v join erp_trade.products product on product.id=v.product_id where v.vendor_id=p.id),'') end as supplied_skus
          from erp_trade.parties p where kind=case section$new$),
    ('public.erp_trade_directory(text,integer,text)', $old$and lower(name||' '||phone||' '||gstin) like term order by name,id$old$, $new$and lower(concat_ws(' ',name,phone,gstin,contact_person,email)) like term order by lower(name),name,id$new$),
    ('public.erp_trade_directory(text,integer,text)', $old$from erp_trade.products p where lower(name||' '||sku) like term order by name,id$old$, $new$from erp_trade.products p where lower(name||' '||sku) like term order by lower(name),name,id$new$),
    ('erp_returns.calculate(jsonb)', $old$declare credit_total numeric;$old$, $new$declare credit_total numeric;
declare rounding numeric := 0;
declare prior_gross numeric;
declare prior_rounding numeric;$new$),
    ('erp_returns.calculate(jsonb)', $old$  credit_total:=sum_taxable+sum_cgst+sum_sgst+sum_igst;$old$, $new$  credit_total:=sum_taxable+sum_cgst+sum_sgst+sum_igst;
  if document.round_off<>0 and document.total-document.round_off>0 then
    select coalesce(sum(n.total-n.round_off),0),coalesce(sum(n.round_off),0) into prior_gross,prior_rounding
      from erp_returns.notes n where n.invoice_id=document.id and not exists
        (select from erp_return_reversals.entries r where r.customer_note_id=n.id);
    rounding := round(document.round_off*(prior_gross+credit_total)/(document.total-document.round_off),2)-prior_rounding;
    rounding := greatest(-credit_total,rounding);
  end if;
  credit_total:=credit_total+rounding;$new$),
    ('erp_returns.calculate(jsonb)', $old$'igst',sum_igst,'total',credit_total$old$, $new$'igst',sum_igst,'round_off',rounding,'total',credit_total$new$),
    ('public.erp_returns_post(jsonb,uuid,jsonb)', $old$reason,taxable,cgst,sgst,igst,refund,refund_method$old$, $new$reason,taxable,cgst,sgst,igst,round_off,refund,refund_method$new$),
    ('public.erp_returns_post(jsonb,uuid,jsonb)', $old$(preview->>'sgst')::numeric,(preview->>'igst')::numeric,refund_value$old$, $new$(preview->>'sgst')::numeric,(preview->>'igst')::numeric,(preview->>'round_off')::numeric,refund_value$new$),
    ('public.erp_sales_register(date,date,text,text,integer,text)', $old$i.taxable_amount+i.charges as net_sales,i.cgst,i.sgst,i.igst,i.total$old$, $new$i.taxable_amount+i.charges as net_sales,i.cgst,i.sgst,i.igst,i.total,i.round_off$new$),
    ('public.erp_sales_register(date,date,text,text,integer,text)', $old$-n.sgst,-n.igst,-n.total$old$, $new$-n.sgst,-n.igst,-n.total,-n.round_off$new$),
    ('public.erp_sales_register(date,date,text,text,integer,text)', $old$n.sgst,n.igst,n.total
    from erp_return_reversals$old$, $new$n.sgst,n.igst,n.total,n.round_off
    from erp_return_reversals$new$),
    ('public.erp_sales_register(date,date,text,text,integer,text)', $old$as customer,net_sales,cgst,sgst,igst,total$old$, $new$as customer,net_sales,cgst,sgst,igst,total,round_off$new$),
    ('public.erp_sales_register(date,date,text,text,integer,text)', $old$customer,net_sales,cgst,sgst,igst,total,
$old$, $new$customer,net_sales,cgst,sgst,igst,total,round_off,
$new$),
    ('public.erp_exchange_export(text,text,date,date)', $old$when 'quotations' then 'sales' when 'warehouse' then 'inventory' when 'reports' then 'reports' end;$old$,
      $new$when 'quotations' then 'sales' when 'warehouse' then 'inventory' when 'reports' then 'reports'
        when 'followups' then 'customers' when 'customer_returns' then 'sales'
        when 'stock_adjustments' then 'inventory' when 'transfers' then 'inventory'
        when 'receivables' then 'payments' when 'payables' then 'payments' when 'cash_accounts' then 'payments' end;$new$),
    ('public.erp_exchange_export(text,text,date,date)', $old$'purchase_history','supplier_returns') then raise exception 'Date filters$old$,
      $new$'purchase_history','supplier_returns','followups','customer_returns','stock_adjustments','transfers') then raise exception 'Date filters$new$),
    ('public.erp_exchange_export(text,text,date,date)', $old$    elsif dataset='supplier_returns' then$old$,
      $new$    elsif dataset='customer_returns' then page_rows := public.erp_returns_read(search_term,selected_page,null);
        elsif dataset='stock_adjustments' then page_rows := public.erp_stock_counts_read(search_term,selected_page);
        elsif dataset='cash_accounts' then page_rows := public.erp_treasury_read('accounts',null,selected_page,search_term);
        elsif dataset='supplier_returns' then$new$),
    ('public.erp_exchange_export(text,text,date,date)', $old$dataset in ('payments','expenses') then$old$,
      $new$dataset in ('payments','expenses','receivables','payables') then$new$),
    ('public.erp_exchange_export(text,text,date,date)', $old$dataset in ('reorders','quotations') then$old$,
      $new$dataset in ('reorders','quotations','followups') then$new$),
    ('public.erp_exchange_export(text,text,date,date)', $old$if dataset='supplier_returns' then item := item-'vendor'; end if;$old$,
      $new$if dataset='supplier_returns' then item := item-'vendor'; end if;
        if dataset='customer_returns' then item := item-'supplier'-'customer'; end if;
        if dataset='cash_accounts' and strpos(lower(item->>'name'),lower(left(coalesce(search_term,''),100)))=0 then continue; end if;$new$),
    ('public.erp_fulfil_read(text,uuid,integer,text)', $old$order by e.active desc,e.name,e.id$old$, $new$order by lower(e.name),e.name,e.id$new$),
    ('public.erp_fulfil_read(text,uuid,integer,text)', $old$order by w.main desc,w.name,w.id$old$, $new$order by lower(w.name),w.name,w.id$new$),
    ('public.erp_finance_report(date,date)', $old$'supplier_return_variance',supplier_variance,'operating_result',revenue-cogs-expenses+supplier_variance+stock_count_value$old$, $new$'supplier_return_variance',supplier_variance,
      'operating_result',revenue-cogs-expenses+supplier_variance+stock_count_value+
        erp_trade.rounding_profit(from_date,to_date)$new$)
  ) as patches(signature, previous, replacement)
  loop
    definition := pg_get_functiondef(patch.signature::regprocedure);
    if strpos(definition,patch.previous)=0 then
      raise exception 'Could not update %',patch.signature;
    end if;
    execute replace(definition,patch.previous,patch.replacement);
  end loop;
end
$$;
commit;
