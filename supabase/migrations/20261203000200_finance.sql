begin;
create schema erp_finance;
revoke all on schema erp_finance from public, anon, authenticated;

create table erp_finance.entries (
  id uuid primary key default gen_random_uuid(),
  entry_number bigint generated always as identity unique,
  kind text not null check (kind in ('customer_payment','vendor_payment','expense')),
  invoice_id uuid references erp_trade.invoices,
  purchase_id uuid references erp_trade.purchases,
  amount numeric(16,2) not null check (amount>0),
  method text not null check (method in ('cash','upi','bank_transfer','credit_card','debit_card')),
  booked_on date not null,
  memo text not null,
  category text,
  reversal_of uuid unique references erp_finance.entries,
  created_by uuid not null references auth.users,
  created_at timestamptz not null default now(),
  check (
    (kind='customer_payment' and invoice_id is not null and purchase_id is null and category is null)
    or (kind='vendor_payment' and purchase_id is not null and invoice_id is null and category is null)
    or (kind='expense' and purchase_id is null and invoice_id is null and length(trim(category)) between 1 and 80)
  )
);
create index finance_invoice on erp_finance.entries(invoice_id) where invoice_id is not null;
create index finance_purchase on erp_finance.entries(purchase_id) where purchase_id is not null;
create index finance_booked on erp_finance.entries(booked_on desc,entry_number desc);
alter table erp_finance.entries enable row level security;

create function erp_finance.today() returns date language sql stable set search_path = '' as $$
  select (now() at time zone 'Asia/Kolkata')::date
$$;
create function erp_finance.paid(document_key uuid, payment_kind text, through_date date default 'infinity')
returns numeric language sql stable set search_path = '' as $$
  select coalesce(sum(case when reversal_of is null then amount else -amount end),0)
  from erp_finance.entries
  where kind=payment_kind and (invoice_id=document_key or purchase_id=document_key) and booked_on<=through_date
$$;
create function erp_finance.document_total(document_key uuid, payment_kind text)
returns numeric language sql stable set search_path = '' as $$
  select case payment_kind
    when 'customer_payment' then (select total from erp_trade.invoices where id=document_key)
    when 'vendor_payment' then (select subtotal+gst+freight+loading from erp_trade.purchases
      where id=document_key and erp_trade.order_status(id)='Received')
  end
$$;

create function public.erp_finance_change(operation text, request_id uuid, payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor_id uuid := auth.uid();
  kind_value text := payload->>'kind';
  permission text;
  document_key uuid;
  invoice_key uuid;
  purchase_key uuid;
  reversal_key uuid;
  entry_key uuid;
  method_value text;
  original erp_finance.entries;
  saved erp_trade.requests;
  booked_date date;
  doc_date date;
  amount_value numeric;
  total_value numeric;
  memo_value text := trim(coalesce(payload->>'memo',''));
  category_value text;
  result jsonb;
begin
  if operation is null or operation not in ('finance.post','finance.reverse') then raise exception 'Unknown operation'; end if;
  if request_id is null or payload is null or jsonb_typeof(payload)<>'object' then raise exception 'Invalid request'; end if;
  if kind_value is null or kind_value not in ('customer_payment','vendor_payment','expense') then raise exception 'Select a valid entry type'; end if;
  permission := case when kind_value='expense' and operation='finance.reverse' then 'expenses.archive'
    when kind_value='expense' then 'expenses.create' else 'payments.manage_payments' end;
  if not public.erp_has_permission(permission) then raise exception 'Access denied'; end if;
  perform pg_advisory_xact_lock(42019);
  if not public.erp_has_permission(permission) then raise exception 'Access denied'; end if;

  select * into saved from erp_trade.requests r where r.actor=actor_id and r.request_id=erp_finance_change.request_id;
  if found then
    if saved.operation<>operation or saved.payload<>payload then raise exception 'Request already used for another change'; end if;
    return saved.result;
  end if;
  if length(memo_value)>300 then raise exception 'Limit the memo to 300 characters'; end if;
  if payload->>'booked_on' is null or payload->>'booked_on' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Enter a valid booking date'; end if;
  booked_date := (payload->>'booked_on')::date;
  if booked_date<'2000-01-01' or booked_date>erp_finance.today() then raise exception 'Booking date must be on or before today'; end if;

  if operation='finance.reverse' then
    select * into original from erp_finance.entries where id=(payload->>'entry_id')::uuid and kind=kind_value;
    if not found or original.reversal_of is not null
      or exists(select 1 from erp_finance.entries where reversal_of=original.id) then
      raise exception 'This entry is unavailable or has already been reversed';
    end if;
    if booked_date<original.booked_on or memo_value='' then raise exception 'Explain the reversal and use a date on or after the original entry'; end if;
    reversal_key := original.id;
    amount_value := original.amount;
    method_value := original.method;
    invoice_key := original.invoice_id;
    purchase_key := original.purchase_id;
    category_value := original.category;
  else
    amount_value := erp_trade.decimal_value(payload->>'amount',2,0.01,9999999999);
    method_value := payload->>'method';
    if method_value is null or method_value not in ('cash','upi','bank_transfer','credit_card','debit_card') then raise exception 'Select a valid payment method'; end if;
    if kind_value='expense' then
      category_value := trim(coalesce(payload->>'category',''));
      if length(category_value) not between 1 and 80 or memo_value='' then raise exception 'Enter an expense category and description'; end if;
    else
      document_key := (payload->>'document_id')::uuid;
      total_value := erp_finance.document_total(document_key,kind_value);
      if total_value is null then raise exception 'Choose a posted invoice or a fully received purchase'; end if;
      if kind_value='customer_payment' then
        invoice_key := document_key;
        select (created_at at time zone 'Asia/Kolkata')::date into doc_date from erp_trade.invoices where id=document_key;
      else
        purchase_key := document_key;
        select max((created_at at time zone 'Asia/Kolkata')::date) into doc_date from erp_trade.receipts where purchase_id=document_key;
      end if;
      if booked_date<doc_date then raise exception 'Booking date cannot precede the invoice or final receipt'; end if;
      -- Backdated entries must also fit the balance on every later posting date.
      if amount_value>total_value-coalesce((
        select max(erp_finance.paid(document_key,kind_value,dates.date_value))
        from (
          select booked_date as date_value
          union select booked_on from erp_finance.entries
            where (invoice_id=document_key or purchase_id=document_key) and kind=kind_value and booked_on>=booked_date
        ) dates
      ),0) then raise exception 'Payment exceeds the outstanding balance for the booking date'; end if;
    end if;
  end if;

  insert into erp_finance.entries(kind,invoice_id,purchase_id,amount,method,booked_on,memo,category,reversal_of,created_by)
    values(kind_value,invoice_key,purchase_key,amount_value,method_value,booked_date,memo_value,category_value,reversal_key,actor_id)
    returning id into entry_key;
  result := jsonb_build_object('id',entry_key);
  insert into erp_trade.requests(actor,request_id,operation,payload,result) values(actor_id,request_id,operation,payload,result);
  insert into erp_access.audit(actor,action,target,details) values(actor_id,operation,entry_key::text,jsonb_build_object('kind',kind_value));
  return result;
end
$$;

create function public.erp_finance_directory(section text, page_number integer default 0, search_term text default '')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
declare term text := '%'||lower(left(coalesce(search_term,''),100))||'%';
declare offset_rows integer := greatest(0,least(coalesce(page_number,0),100000))*25;
declare kind_value text;
begin
  if section in ('receivables','payables') then
    if not (public.erp_has_permission('payments.view') or public.erp_has_permission('payments.manage_payments')) then raise exception 'Access denied'; end if;
    kind_value := case section when 'receivables' then 'customer_payment' else 'vendor_payment' end;
    with documents as (
      select i.id, 'INV-'||lpad(i.number::text,greatest(5,length(i.number::text)),'0') as number,
        i.customer_snapshot->>'name' as party,i.total
      from erp_trade.invoices i where section='receivables'
      union all
      select p.id,'PO-'||lpad(p.number::text,greatest(5,length(p.number::text)),'0'),v.name,p.subtotal+p.gst+p.freight+p.loading
      from erp_trade.purchases p join erp_trade.parties v on v.id=p.vendor_id
      where section='payables' and erp_trade.order_status(p.id)='Received'
    ), calculated as (
      select d.*,erp_finance.paid(d.id,kind_value) as paid from documents d where lower(d.number||' '||d.party) like term
    )
    select coalesce(jsonb_agg(to_jsonb(s) order by s.number desc),'[]') into result from (
      select c.*,c.total-c.paid as due from calculated c order by c.number desc,c.id limit 26 offset offset_rows
    ) s;
  elsif section in ('payments','expenses') then
    if not public.erp_has_permission(section||'.view') then raise exception 'Access denied'; end if;
    select coalesce(jsonb_agg(to_jsonb(s) order by s.booked_on desc,s.entry_number desc),'[]') into result from (
      select e.id,e.entry_number,e.kind,case when e.reversal_of is null then e.amount else -e.amount end as amount,
        e.method,e.booked_on,e.memo,e.category,e.reversal_of,
        exists(select 1 from erp_finance.entries r where r.reversal_of=e.id) as reversed,
        coalesce(i.customer_snapshot->>'name',v.name) as party,
        case when i.id is not null then 'INV-'||lpad(i.number::text,greatest(5,length(i.number::text)),'0')
          when p.id is not null then 'PO-'||lpad(p.number::text,greatest(5,length(p.number::text)),'0') end as document
      from erp_finance.entries e left join erp_trade.invoices i on e.invoice_id=i.id
        left join erp_trade.purchases p on e.purchase_id=p.id left join erp_trade.parties v on p.vendor_id=v.id
      where (e.kind='expense')=(section='expenses') and lower(concat_ws(' ',e.memo,e.category,e.method,i.customer_snapshot->>'name',v.name)) like term
      order by e.booked_on desc,e.entry_number desc limit 26 offset offset_rows
    ) s;
  else raise exception 'Unknown finance section';
  end if;
  return result;
end
$$;

create function public.erp_finance_report(from_date date, to_date date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
declare can_profit boolean := public.erp_has_permission('reports.view_profit');
declare revenue numeric;
declare gst numeric;
declare cogs numeric;
declare expenses numeric;
begin
  if not public.erp_has_permission('reports.view') then raise exception 'Access denied'; end if;
  if from_date is null or to_date is null or from_date>to_date or to_date-from_date>366 then raise exception 'Choose a date range of up to one year'; end if;
  select coalesce(sum(taxable_amount+charges),0),coalesce(sum(cgst+sgst+igst),0) into revenue,gst
  from erp_trade.invoices where (created_at at time zone 'Asia/Kolkata')::date between from_date and to_date;
  select jsonb_build_object('revenue',revenue,'gst',gst,
    'receipts',coalesce(sum(signed_amount) filter(where kind='customer_payment'),0),
    'vendor_payments',coalesce(sum(signed_amount) filter(where kind='vendor_payment'),0),
    'expense_payments',coalesce(sum(signed_amount) filter(where kind='expense'),0),
    'cash_net',coalesce(sum(case when kind='customer_payment' then signed_amount else -signed_amount end) filter(where method='cash'),0),
    'noncash_net',coalesce(sum(case when kind='customer_payment' then signed_amount else -signed_amount end) filter(where method<>'cash'),0))
  into result from (
    select kind,method,case when reversal_of is null then amount else -amount end signed_amount
    from erp_finance.entries where booked_on between from_date and to_date
  ) e;
  if can_profit then
    select coalesce(round(sum(l.cost_snapshot*l.quantity),2),0) into cogs
      from erp_trade.invoice_lines l join erp_trade.invoices i on i.id=l.invoice_id
      where (i.created_at at time zone 'Asia/Kolkata')::date between from_date and to_date;
    expenses := (result->>'expense_payments')::numeric;
    result := result || jsonb_build_object('cogs',cogs,'gross_profit',revenue-cogs,'operating_result',revenue-cogs-expenses);
  end if;
  return result;
end
$$;

revoke all on all tables in schema erp_finance from public,anon,authenticated;
revoke execute on all functions in schema erp_finance from public,anon,authenticated;
revoke execute on function public.erp_finance_change(text,uuid,jsonb),public.erp_finance_directory(text,integer,text),
  public.erp_finance_report(date,date) from public,anon,authenticated;
grant execute on function public.erp_finance_change(text,uuid,jsonb),public.erp_finance_directory(text,integer,text),
  public.erp_finance_report(date,date) to authenticated;
commit;
