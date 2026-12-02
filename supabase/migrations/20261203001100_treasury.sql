begin;
create schema erp_treasury;
revoke all on schema erp_treasury from public,anon,authenticated;
create table erp_treasury.accounts (
  id uuid primary key default gen_random_uuid(),
  name text not null check(length(name) between 1 and 100),
  kind text not null check(kind in ('cash','bank')),
  opening_date date not null check(isfinite(opening_date)),
  opening_balance numeric(18,2) not null check(kind='bank' or opening_balance>=0),
  created_by uuid not null references auth.users,
  created_at timestamptz not null default now()
);
create unique index treasury_account_name on erp_treasury.accounts(lower(name));
create table erp_treasury.assignments (
  source_kind text not null check(source_kind in ('finance','customer_refund','supplier_refund','return_reversal')),
  source_id uuid not null,
  account_id uuid not null references erp_treasury.accounts,
  primary key(source_kind,source_id)
);
create index treasury_assignment_account on erp_treasury.assignments(account_id);
create table erp_treasury.transfers (
  id uuid primary key default gen_random_uuid(),
  from_account uuid not null references erp_treasury.accounts,
  to_account uuid not null references erp_treasury.accounts,
  amount numeric(18,2) not null check(amount>0),
  booked_on date not null check(isfinite(booked_on)),
  reference text not null check(length(reference) between 1 and 150),
  reversal_of uuid unique references erp_treasury.transfers,
  created_by uuid not null references auth.users,
  created_at timestamptz not null default now(),
  check(from_account<>to_account)
);
create index treasury_transfer_from on erp_treasury.transfers(from_account,booked_on);
create index treasury_transfer_to on erp_treasury.transfers(to_account,booked_on);
create table erp_treasury.reconciliations (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references erp_treasury.accounts,
  closed_through date not null check(isfinite(closed_through)),
  statement_balance numeric(18,2) not null,
  reference text not null check(length(reference) between 1 and 150),
  created_by uuid not null references auth.users,
  created_at timestamptz not null default now()
);
create index treasury_reconciliation_account on erp_treasury.reconciliations(account_id,closed_through);
create table erp_treasury.reopenings (
  reconciliation_id uuid primary key references erp_treasury.reconciliations,
  reason text not null check(length(reason) between 1 and 150),
  created_by uuid not null references auth.users,
  created_at timestamptz not null default now()
);
alter table erp_treasury.accounts enable row level security;
alter table erp_treasury.assignments enable row level security;
alter table erp_treasury.transfers enable row level security;
alter table erp_treasury.reconciliations enable row level security;
alter table erp_treasury.reopenings enable row level security;

create view erp_treasury.movements as
  select e.id,'finance'::text as source_kind,coalesce(e.reversal_of,e.id) as source_id,e.booked_on,e.method,
    (case when e.kind='customer_payment' then 1 else -1 end)*(case when e.reversal_of is null then e.amount else -e.amount end) as amount,
    case when e.reversal_of is not null then 'Payment reversal' when e.kind='customer_payment' then 'Customer payment'
      when e.kind='vendor_payment' then 'Vendor payment' else 'Expense payment' end as label,
    concat_ws(' · ',nullif(e.memo,''),case when i.id is not null then 'INV-'||lpad(i.number::text,greatest(5,length(i.number::text)),'0')
      when p.id is not null then 'PO-'||lpad(p.number::text,greatest(5,length(p.number::text)),'0') else ob.reference end,
      i.customer_snapshot->>'name',coalesce(v.name,c.name)) as reference,e.created_at
  from erp_finance.entries e left join erp_trade.invoices i on i.id=e.invoice_id
  left join erp_trade.purchases p on p.id=e.purchase_id left join erp_trade.parties v on v.id=p.vendor_id
  left join erp_cutover.opening_balances ob on ob.id=e.opening_balance_id left join erp_trade.parties c on c.id=ob.party_id
  union all
  select n.id,'customer_refund',n.id,(n.created_at at time zone 'Asia/Kolkata')::date,n.refund_method,-n.refund,
    'Customer refund',concat_ws(' · ','CN-'||lpad(n.number::text,greatest(5,length(n.number::text)),'0'),n.refund_reference),n.created_at
  from erp_returns.notes n where n.refund>0
  union all
  select n.id,'supplier_refund',n.id,(n.created_at at time zone 'Asia/Kolkata')::date,n.refund_method,n.refund,
    'Supplier refund',concat_ws(' · ','SRN-'||lpad(n.number::text,greatest(5,length(n.number::text)),'0'),n.refund_reference),n.created_at
  from erp_supplier_returns.notes n where n.refund>0
  union all
  select r.id,'return_reversal',r.id,(r.created_at at time zone 'Asia/Kolkata')::date,r.method,
    case when r.customer_note_id is not null then r.refund else -r.refund end,
    'Refund reversal',concat_ws(' · ','RR-'||lpad(r.number::text,greatest(5,length(r.number::text)),'0'),r.reference),r.created_at
  from erp_return_reversals.entries r where r.refund>0;

create view erp_treasury.account_activity as
  select m.id,m.source_kind,m.source_id,a.account_id,m.booked_on,m.method,m.amount,m.label,m.reference,m.created_at,
    null::uuid as transfer_id,false as transfer_reversed,false as transfer_reversal
  from erp_treasury.movements m join erp_treasury.assignments a on a.source_kind=m.source_kind and a.source_id=m.source_id
  union all
  select t.id,'transfer',t.id,side.account_id,t.booked_on,null::text,side.amount,
    case when t.reversal_of is null then 'Internal transfer' else 'Transfer reversal' end,
    concat_ws(' · ',t.reference,case when side.amount<0 then 'To ' else 'From ' end||other.name),t.created_at,
    t.id,exists(select 1 from erp_treasury.transfers r where r.reversal_of=t.id),t.reversal_of is not null
  from erp_treasury.transfers t cross join lateral
    (values(t.from_account,t.to_account,-t.amount),(t.to_account,t.from_account,t.amount)) side(account_id,other_id,amount)
  join erp_treasury.accounts other on other.id=side.other_id;

create function erp_treasury.closed_date(account_key uuid) returns date
language sql stable set search_path = '' as $$
  select max(r.closed_through) from erp_treasury.reconciliations r
  where r.account_id=account_key and not exists(select 1 from erp_treasury.reopenings x where x.reconciliation_id=r.id)
$$;
create function erp_treasury.balance(account_key uuid, through_date date) returns numeric
language sql stable set search_path = '' as $$
  select a.opening_balance+coalesce((select sum(m.amount) from erp_treasury.account_activity m
    where m.account_id=a.id and m.booked_on<=through_date),0)
  from erp_treasury.accounts a where a.id=account_key and a.opening_date<=through_date
$$;
create function erp_treasury.valid_date(raw text) returns date
language plpgsql stable set search_path = '' as $$
declare parsed date;
begin
  if raw is null or raw !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Enter a valid date'; end if;
  parsed:=raw::date;
  if parsed<'1900-01-01' or parsed>erp_finance.today() then raise exception 'Use a date on or before today'; end if;
  return parsed;
end
$$;
create function erp_treasury.signed_amount(raw text) returns numeric
language sql immutable set search_path = '' as $$
  select erp_trade.decimal_value(case when left(raw,1)='-' then substr(raw,2) else raw end,2,0,999999999999)
    *case when left(raw,1)='-' then -1 else 1 end
$$;
create function erp_treasury.check_open_date(account_key uuid, booked date) returns void
language plpgsql stable set search_path = '' as $$
declare first_date date;
begin
  select opening_date into first_date from erp_treasury.accounts where id=account_key;
  if not found then raise exception 'Select a valid account'; end if;
  if booked<first_date then raise exception 'This movement predates the account opening date'; end if;
  if booked<=erp_treasury.closed_date(account_key) then raise exception 'Reopen the reconciled period before changing its movements'; end if;
end
$$;
create function erp_treasury.guard_entry_reversal() returns trigger
language plpgsql set search_path = '' as $$
declare account_key uuid;
begin
  if new.reversal_of is not null then
    select account_id into account_key from erp_treasury.assignments
      where source_kind='finance' and source_id=new.reversal_of;
    if account_key is not null then perform erp_treasury.check_open_date(account_key,new.booked_on); end if;
  end if;
  return new;
end
$$;
create trigger treasury_entry_reversal before insert on erp_finance.entries
  for each row execute function erp_treasury.guard_entry_reversal();

create function public.erp_treasury_read(section text, account_key uuid default null, page_number int default 0, search_term text default '')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare skipped integer:=greatest(0,least(coalesce(page_number,0),100000))*25;
declare term text:='%'||lower(left(coalesce(search_term,''),100))||'%';
begin
  if not (public.erp_has_permission('payments.view') or public.erp_has_permission('payments.manage_payments')) then raise exception 'Access denied'; end if;
  if section='accounts' then
    return (select coalesce(jsonb_agg(to_jsonb(s) order by s.kind,s.name,s.id),'[]') from (
      select a.id,a.name,a.kind,a.opening_date,a.opening_balance,erp_treasury.closed_date(a.id) as closed_through,
        erp_treasury.balance(a.id,erp_finance.today()) as balance
      from erp_treasury.accounts a order by a.kind,a.name,a.id limit 26 offset skipped) s);
  elsif section='choices' then
    return (select coalesce(jsonb_agg(to_jsonb(s) order by s.kind,s.name),'[]')
      from (select id,name,kind,opening_date from erp_treasury.accounts) s);
  elsif section='unassigned' then
    return (select coalesce(jsonb_agg(to_jsonb(s) order by s.booked_on desc,s.created_at desc,s.id),'[]') from (
      select m.* from erp_treasury.movements m
      where not exists(select 1 from erp_treasury.assignments a where a.source_kind=m.source_kind and a.source_id=m.source_id)
        and lower(concat_ws(' ',m.label,m.reference,m.method)) like term
      order by m.booked_on desc,m.created_at desc,m.id limit 26 offset skipped) s);
  elsif section='activity' then
    return (select coalesce(jsonb_agg(to_jsonb(s) order by s.booked_on desc,s.created_at desc,s.id),'[]') from (
      select m.* from erp_treasury.account_activity m where m.account_id=account_key
        and lower(concat_ws(' ',m.label,m.reference,m.method)) like term
      order by m.booked_on desc,m.created_at desc,m.id limit 26 offset skipped) s);
  elsif section='reconciliations' then
    return (select coalesce(jsonb_agg(to_jsonb(s) order by s.closed_through desc,s.created_at desc,s.id),'[]') from (
      select r.id,r.closed_through,r.statement_balance,r.reference,r.created_at,x.created_at as reopened_at,x.reason,
        x.reconciliation_id is null and r.closed_through=erp_treasury.closed_date(r.account_id) as can_reopen
      from erp_treasury.reconciliations r left join erp_treasury.reopenings x on r.id=x.reconciliation_id
      where r.account_id=account_key order by r.closed_through desc,r.created_at desc,r.id limit 26 offset skipped) s);
  else raise exception 'Invalid cash and bank section';
  end if;
end
$$;

create function public.erp_treasury_balance(account_key uuid, through_date date)
returns numeric language plpgsql stable security definer set search_path = '' as $$
begin
  if not (public.erp_has_permission('payments.view') or public.erp_has_permission('payments.manage_payments')) then raise exception 'Access denied'; end if;
  if through_date is null or not isfinite(through_date) or through_date>erp_finance.today() then raise exception 'Enter a valid closing date'; end if;
  return erp_treasury.balance(account_key,through_date);
end
$$;

create function public.erp_treasury_change(operation text, payload jsonb, request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor_id uuid:=auth.uid();
declare target uuid:=(payload->>'account_id')::uuid;
declare source uuid:=(payload->>'source_id')::uuid;
declare kind_value text:=payload->>'kind';
declare from_key uuid;
declare to_key uuid;
declare first_date date;
declare booked date;
declare amount_value numeric;
declare reference_value text:=trim(coalesce(payload->>'reference',''));
declare previous uuid;
declare result_id uuid;
declare saved erp_trade.requests;
declare original erp_treasury.transfers;
declare reconciliation erp_treasury.reconciliations;
declare movement erp_treasury.movements;
declare outcome jsonb;
begin
  if not public.erp_has_permission('payments.manage_payments') then raise exception 'Access denied'; end if;
  if request_id is null or jsonb_typeof(payload) is distinct from 'object' or operation is null then raise exception 'Invalid request'; end if;
  perform pg_advisory_xact_lock(42019);
  if not public.erp_has_permission('payments.manage_payments') then raise exception 'Access denied'; end if;
  select * into saved from erp_trade.requests r where r.actor=actor_id and r.request_id=erp_treasury_change.request_id;
  if found then
    if saved.operation<>operation or saved.payload<>payload then raise exception 'Request already used for another change'; end if;
    return saved.result;
  end if;

  case operation
    when 'treasury.account' then
      booked:=erp_treasury.valid_date(payload->>'opening_date');
      amount_value:=erp_treasury.signed_amount(payload->>'amount');
      if kind_value is null or kind_value not in ('cash','bank') then raise exception 'Select cash or bank'; end if;
      if kind_value='cash' and amount_value<0 then raise exception 'A cash account cannot open with a negative balance'; end if;
      insert into erp_treasury.accounts(name,kind,opening_date,opening_balance,created_by)
        values(trim(payload->>'name'),kind_value,booked,amount_value,actor_id) returning id into result_id;

    when 'treasury.assign' then
      select * into strict movement from erp_treasury.movements m where m.source_kind=kind_value and m.id=source and m.source_id=source;
      select min(booked_on) into first_date from erp_treasury.movements m where m.source_kind=kind_value and m.source_id=source;
      select account_id into previous from erp_treasury.assignments a where a.source_kind=kind_value and a.source_id=source;
      if previous is distinct from target then
        if previous is not null then perform erp_treasury.check_open_date(previous,first_date); end if;
        if target is not null then
          perform erp_treasury.check_open_date(target,first_date);
          if not exists(select 1 from erp_treasury.accounts a where a.id=target
            and a.kind=case when movement.method='cash' then 'cash' else 'bank' end) then
            raise exception 'Choose an account with the correct cash or bank type';
          end if;
          insert into erp_treasury.assignments(source_kind,source_id,account_id) values(kind_value,source,target)
          on conflict(source_kind,source_id) do update set account_id=excluded.account_id;
        else
          delete from erp_treasury.assignments a where a.source_kind=kind_value and a.source_id=source;
        end if;
      end if;
      result_id:=source;

    when 'treasury.transfer', 'treasury.transfer_reverse' then
      booked:=erp_treasury.valid_date(payload->>'booked_on');
      if length(reference_value) not between 1 and 150 then raise exception 'Enter a transfer reference or reversal reason'; end if;
      if operation='treasury.transfer_reverse' then
        select * into strict original from erp_treasury.transfers where id=source and reversal_of is null;
        if exists(select 1 from erp_treasury.transfers where reversal_of=original.id) then raise exception 'Transfer already reversed'; end if;
        if booked<original.booked_on then raise exception 'The reversal date cannot precede the transfer'; end if;
        from_key:=original.to_account;to_key:=original.from_account;amount_value:=original.amount;
      else
        from_key:=(payload->>'from_account')::uuid;to_key:=(payload->>'to_account')::uuid;
        amount_value:=erp_trade.decimal_value(payload->>'amount',2,0.01,999999999999);
      end if;
      if from_key is not distinct from to_key then raise exception 'Select two different accounts'; end if;
      perform erp_treasury.check_open_date(from_key,booked);
      perform erp_treasury.check_open_date(to_key,booked);
      insert into erp_treasury.transfers(from_account,to_account,amount,booked_on,reference,reversal_of,created_by)
        values(from_key,to_key,amount_value,booked,reference_value,original.id,actor_id) returning id into result_id;

    when 'treasury.reconcile' then
      booked:=erp_treasury.valid_date(payload->>'booked_on');
      perform erp_treasury.check_open_date(target,booked);
      amount_value:=erp_treasury.signed_amount(payload->>'amount');
      if length(reference_value) not between 1 and 150 then raise exception 'Enter a statement or cash-count reference'; end if;
      if amount_value<0 and exists(select 1 from erp_treasury.accounts a where a.id=target and a.kind='cash') then
        raise exception 'Counted cash cannot be negative';
      end if;
      if amount_value<>erp_treasury.balance(target,booked) then raise exception 'The statement balance differs from the account balance'; end if;
      insert into erp_treasury.reconciliations(account_id,closed_through,statement_balance,reference,created_by)
        values(target,booked,amount_value,reference_value,actor_id) returning id into result_id;

    when 'treasury.reopen' then
      select * into strict reconciliation from erp_treasury.reconciliations r where r.id=source
        and not exists(select 1 from erp_treasury.reopenings x where x.reconciliation_id=r.id);
      if reconciliation.closed_through is distinct from erp_treasury.closed_date(reconciliation.account_id) then
        raise exception 'Reopen the most recent reconciliation for this account first';
      end if;
      if length(reference_value) not between 1 and 150 then raise exception 'Enter the reopening reason'; end if;
      insert into erp_treasury.reopenings(reconciliation_id,reason,created_by) values(source,reference_value,actor_id);
      result_id:=source;
    else raise exception 'Invalid cash and bank operation';
  end case;
  outcome:=jsonb_build_object('id',result_id);
  insert into erp_trade.requests(actor,request_id,operation,payload,result) values(actor_id,request_id,operation,payload,outcome);
  insert into erp_access.audit(actor,action,target,details) values(actor_id,operation,result_id::text,
    case when operation='treasury.assign' then jsonb_build_object('account_id',target,'previous_account_id',previous) else '{}' end);
  return outcome;
exception when no_data_found then raise exception 'That account record or movement is unavailable';
  when unique_violation then raise exception 'That cash or bank record already exists';
end
$$;

revoke all on all tables in schema erp_treasury from public,anon,authenticated;
revoke execute on all functions in schema erp_treasury from public,anon,authenticated;
revoke execute on function public.erp_treasury_read(text,uuid,int,text),public.erp_treasury_balance(uuid,date),
  public.erp_treasury_change(text,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.erp_treasury_read(text,uuid,int,text),public.erp_treasury_balance(uuid,date),
  public.erp_treasury_change(text,jsonb,uuid) to authenticated;
commit;
