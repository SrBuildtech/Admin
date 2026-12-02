begin;
create schema erp_fulfil;
revoke all on schema erp_fulfil from public,anon,authenticated;

create table erp_fulfil.warehouses (
  id uuid primary key default gen_random_uuid(),
  name text not null check(length(trim(name)) between 1 and 100),
  address text not null default '',
  main boolean not null default false
);
create unique index fulfil_warehouse_name on erp_fulfil.warehouses(lower(name));
create unique index fulfil_main on erp_fulfil.warehouses(main) where main;
insert into erp_fulfil.warehouses(name,main) values('Main Shop',true);
create table erp_fulfil.balances (
  warehouse_id uuid not null references erp_fulfil.warehouses,
  product_id uuid not null references erp_trade.products,
  quantity numeric(16,3) not null check(quantity>=0),
  primary key(warehouse_id,product_id)
);
insert into erp_fulfil.balances(warehouse_id,product_id,quantity)
  select w.id,p.id,p.stock from erp_fulfil.warehouses w cross join erp_trade.products p where w.main and p.stock>0;
alter table erp_trade.stock_moves add column warehouse_id uuid references erp_fulfil.warehouses;
update erp_trade.stock_moves set warehouse_id=(select id from erp_fulfil.warehouses where main);
alter table erp_trade.stock_moves alter column warehouse_id set not null;
create table erp_fulfil.transfers (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references erp_trade.products,
  from_warehouse uuid not null references erp_fulfil.warehouses,
  to_warehouse uuid not null references erp_fulfil.warehouses,
  quantity numeric(16,3) not null check(quantity>0),
  created_by uuid not null references auth.users,
  created_at timestamptz not null default now(),
  check(from_warehouse<>to_warehouse)
);
create table erp_fulfil.staff (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check(length(code) between 1 and 40),
  name text not null check(length(name) between 1 and 150),
  designation text not null,
  phone text not null,
  alternate_phone text not null,
  email text not null,
  address text not null,
  emergency_contact text not null,
  joined_on date not null,
  active boolean not null default true,
  portal_user uuid unique references erp_access.members(user_id)
);
create table erp_fulfil.attendance (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references erp_fulfil.staff,
  work_date date not null,
  status text not null check(status in ('Present','Absent','Half day','On leave')),
  notes text not null,
  unique(staff_id,work_date)
);
create table erp_fulfil.leaves (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references erp_fulfil.staff,
  starts_on date not null,
  ends_on date not null,
  reason text not null check(length(reason) between 1 and 500),
  status text not null default 'Pending' check(status in ('Pending','Approved','Declined')),
  check(starts_on<=ends_on)
);
create table erp_fulfil.payroll (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references erp_fulfil.staff,
  kind text not null check(kind in ('Salary','Advance')),
  amount numeric(16,2) not null check(amount>0),
  booked_on date not null,
  reference text not null check(length(reference) between 1 and 150)
);
create table erp_fulfil.deliveries (
  id uuid primary key default gen_random_uuid(),
  number bigint generated always as identity unique,
  invoice_line_id uuid not null references erp_trade.invoice_lines,
  quantity numeric(16,3) not null check(quantity>0),
  delivered numeric(16,3) not null default 0 check(delivered between 0 and quantity),
  address text not null check(length(address) between 1 and 600),
  vehicle text not null,
  driver text not null,
  driver_phone text not null,
  scheduled_on date not null,
  transport numeric(16,2) not null check(transport>=0),
  loading numeric(16,2) not null check(loading>=0),
  status text not null default 'Pending' check(status in ('Pending','Preparing','Dispatched','Partially delivered','Delivered','Cancelled')),
  proof text not null default '',
  created_at timestamptz not null default now()
);
create index fulfil_deliveries_invoice_line on erp_fulfil.deliveries(invoice_line_id);
alter table erp_fulfil.warehouses enable row level security;
alter table erp_fulfil.balances enable row level security;
alter table erp_fulfil.transfers enable row level security;
alter table erp_fulfil.staff enable row level security;
alter table erp_fulfil.attendance enable row level security;
alter table erp_fulfil.leaves enable row level security;
alter table erp_fulfil.payroll enable row level security;
alter table erp_fulfil.deliveries enable row level security;

create function erp_fulfil.apply_balance(location_key uuid, product_key uuid, delta numeric)
returns void language plpgsql set search_path = '' as $$
begin
  if delta>0 then
    insert into erp_fulfil.balances(warehouse_id,product_id,quantity) values(location_key,product_key,delta)
    on conflict(warehouse_id,product_id) do update set quantity=erp_fulfil.balances.quantity+excluded.quantity;
  else
    update erp_fulfil.balances set quantity=quantity+delta
      where warehouse_id=location_key and product_id=product_key and quantity>=-delta;
    if not found then raise exception 'Insufficient stock in the selected warehouse'; end if;
  end if;
end
$$;
create function erp_fulfil.capture_movement() returns trigger language plpgsql set search_path = '' as $$
begin
  new.warehouse_id := coalesce(nullif(current_setting('erp_fulfil.location',true),'')::uuid,
    (select id from erp_fulfil.warehouses where main));
  perform erp_fulfil.apply_balance(new.warehouse_id,new.product_id,new.quantity);
  return new;
end
$$;
create trigger allocate_stock before insert on erp_trade.stock_moves for each row execute function erp_fulfil.capture_movement();

create function public.erp_fulfil_trade_change(operation text, request_id uuid, payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare previous_location text := coalesce(current_setting('erp_fulfil.location',true),'');
declare location_key uuid := nullif(payload->>'warehouse_id','')::uuid;
declare result jsonb;
begin
  if operation is null or operation not in ('stock.opening','invoice.post','purchase.receive','quotation.convert') then raise exception 'Unknown stock operation'; end if;
  if location_key is not null and not exists(select 1 from erp_fulfil.warehouses where id=location_key) then raise exception 'Select a valid warehouse'; end if;
  perform set_config('erp_fulfil.location',coalesce(location_key::text,''),true);
  if operation='quotation.convert' then
    result := public.erp_operations_change(operation,request_id,payload);
  else
    result := public.erp_trade_change(operation,request_id,payload);
  end if;
  perform set_config('erp_fulfil.location',previous_location,true);
  return result;
end
$$;

create function public.erp_fulfil_choices(choice text, search_term text default '')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare term text := '%'||lower(left(coalesce(search_term,''),100))||'%';
declare result jsonb;
begin
  if choice='warehouses' and (public.erp_has_permission('inventory.view') or public.erp_has_permission('inventory.edit')
      or public.erp_has_permission('sales.create') or public.erp_has_permission('purchases.approve')) then
    select coalesce(jsonb_agg(to_jsonb(s) order by s.main desc,s.name),'[]') into result from (
      select id,name,main from erp_fulfil.warehouses where lower(name) like term) s;
  elsif choice='products' and public.erp_has_permission('inventory.edit') then
    select coalesce(jsonb_agg(to_jsonb(s)),'[]') into result from (
      select id,name,unit,fractional,sku from erp_trade.products
      where lower(name||' '||sku) like term order by name,id limit 30) s;
  elsif choice='invoice_lines' and public.erp_has_permission('delivery.create') then
    select coalesce(jsonb_agg(to_jsonb(s)),'[]') into result from (
      select l.id,l.product_name as name,l.unit,p.fractional,i.customer_snapshot->>'name' as customer,
        i.customer_snapshot->>'address' as address,'INV-'||lpad(i.number::text,greatest(5,length(i.number::text)),'0') as invoice,
        l.quantity-coalesce((select sum(d.quantity) from erp_fulfil.deliveries d where d.invoice_line_id=l.id and d.status<>'Cancelled'),0) as available
      from erp_trade.invoice_lines l join erp_trade.invoices i on i.id=l.invoice_id
      join erp_trade.products p on p.id=l.product_id
      where lower(concat_ws(' ',l.product_name,i.customer_snapshot->>'name','INV-'||lpad(i.number::text,greatest(5,length(i.number::text)),'0'))) like term
      order by i.number desc,l.product_name,l.id limit 30) s;
  elsif choice='portal_members' and public.erp_has_permission('hr.edit') and public.erp_has_permission('access.manage_users') then
    select coalesce(jsonb_agg(to_jsonb(s)),'[]') into result from (
      select user_id as id,email as name from erp_access.members where active and lower(email) like term order by email limit 30) s;
  else raise exception 'Access denied';
  end if;
  return result;
end
$$;

create function public.erp_fulfil_read(section text, record_id uuid default null, page_number integer default 0, search_term text default '')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare term text := '%'||lower(left(coalesce(search_term,''),100))||'%';
declare skipped integer := greatest(0,least(coalesce(page_number,0),100000))*25;
declare result jsonb;
begin
  if section='staff' and public.erp_has_permission('hr.view') then
    select coalesce(jsonb_agg(to_jsonb(s)),'[]') into result from (
      select e.*, m.email as portal_email, r.name as portal_role, m.active as portal_active
      from erp_fulfil.staff e left join erp_access.members m on m.user_id=e.portal_user
      left join erp_access.roles r on r.id=m.role_id where lower(e.name||' '||e.code||' '||e.designation) like term
      order by e.active desc,e.name,e.id limit 26 offset skipped) s;
  elsif section in ('attendance','leaves','payroll') and public.erp_has_permission('hr.view')
    and (section<>'payroll' or public.erp_has_permission('hr.manage_payments')) then
    if section='attendance' then
      select coalesce(jsonb_agg(to_jsonb(s)),'[]') into result from (
        select * from erp_fulfil.attendance where staff_id=record_id order by work_date desc,id desc limit 26 offset skipped) s;
    elsif section='leaves' then
      select coalesce(jsonb_agg(to_jsonb(s)),'[]') into result from (
        select * from erp_fulfil.leaves where staff_id=record_id order by starts_on desc,id desc limit 26 offset skipped) s;
    else
      select coalesce(jsonb_agg(to_jsonb(s)),'[]') into result from (
        select * from erp_fulfil.payroll where staff_id=record_id order by booked_on desc,id desc limit 26 offset skipped) s;
    end if;
  elsif section='staff_activity' and public.erp_has_permission('hr.view') and public.erp_has_permission('access.view_audit') then
    select coalesce(jsonb_agg(to_jsonb(s)),'[]') into result from (
      select a.id,a.action,a.occurred_at as created_at from erp_access.audit a
      join erp_fulfil.staff e on e.portal_user=a.actor and e.id=record_id
      order by a.id desc limit 26 offset skipped) s;
  elsif section='staff_performance' and public.erp_has_permission('hr.view')
    and (public.erp_has_permission('sales.view') or public.erp_has_permission('payments.view')) then
    select coalesce(jsonb_agg(to_jsonb(s)),'[]') into result from (
      select 'sales' as id,'Posted invoice value' as name,count(i.id) as products,coalesce(sum(i.total),0) as amount
        from erp_fulfil.staff e join erp_trade.invoices i on i.created_by=e.portal_user where e.id=record_id
        having public.erp_has_permission('sales.view')
      union all
      select 'collections','Customer payments recorded',count(original.id),coalesce(sum(original.amount-coalesce(reversal.amount,0)),0)
        from erp_fulfil.staff e join erp_finance.entries original on original.created_by=e.portal_user
        left join erp_finance.entries reversal on reversal.reversal_of=original.id
        where e.id=record_id and original.kind='customer_payment' and original.reversal_of is null
        having public.erp_has_permission('payments.view')) s;
  elsif section='delivery' and public.erp_has_permission('delivery.view') then
    select coalesce(jsonb_agg(to_jsonb(s)),'[]') into result from (
      select d.*,l.product_name,l.unit,p.fractional,'INV-'||lpad(i.number::text,greatest(5,length(i.number::text)),'0') as invoice,
        i.customer_snapshot->>'name' as customer
      from erp_fulfil.deliveries d join erp_trade.invoice_lines l on l.id=d.invoice_line_id
      join erp_trade.products p on p.id=l.product_id join erp_trade.invoices i on i.id=l.invoice_id
      where lower(concat_ws(' ',d.number,d.status,d.driver,d.vehicle,i.customer_snapshot->>'name','INV-'||lpad(i.number::text,greatest(5,length(i.number::text)),'0'))) like term
      order by d.number desc limit 26 offset skipped) s;
  elsif section in ('warehouse','warehouse_stock','transfers') and public.erp_has_permission('inventory.view') then
    if section='warehouse' then
      select coalesce(jsonb_agg(to_jsonb(s)),'[]') into result from (
        select w.*,(select count(*) from erp_fulfil.balances b where b.warehouse_id=w.id and b.quantity>0) as products
        from erp_fulfil.warehouses w where lower(w.name||' '||w.address) like term order by w.main desc,w.name,w.id limit 26 offset skipped) s;
    elsif section='warehouse_stock' then
      select coalesce(jsonb_agg(s.item),'[]') into result from (
        select jsonb_build_object('id',p.id,'name',p.name,'sku',p.sku,'quantity',b.quantity,'unit',p.unit)
          || case when public.erp_has_permission('inventory.view_purchase_prices') then jsonb_build_object('value',round(b.quantity*p.average_cost,2)) else '{}' end as item
        from erp_fulfil.balances b join erp_trade.products p on p.id=b.product_id
        where b.warehouse_id=record_id and b.quantity>0 and lower(p.name||' '||p.sku) like term
        order by p.name,p.id limit 26 offset skipped) s;
    else
      select coalesce(jsonb_agg(to_jsonb(s)),'[]') into result from (
        select t.id,t.created_at,t.quantity,p.name,p.unit,a.name as origin,b.name as destination
        from erp_fulfil.transfers t join erp_trade.products p on p.id=t.product_id
        join erp_fulfil.warehouses a on a.id=t.from_warehouse join erp_fulfil.warehouses b on b.id=t.to_warehouse
        where lower(concat_ws(' ',p.name,p.sku,a.name,b.name)) like term
        order by t.created_at desc,t.id limit 26 offset skipped) s;
    end if;
  else raise exception 'Access denied';
  end if;
  return result;
end
$$;

create function public.erp_fulfil_change(operation text, request_id uuid, payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor_id uuid := auth.uid();
  permission text := case operation
    when 'warehouse.create' then 'inventory.create' when 'warehouse.transfer' then 'inventory.edit'
    when 'staff.create' then 'hr.create' when 'staff.update' then 'hr.edit' when 'staff.archive' then 'hr.archive'
    when 'staff.link' then 'hr.edit' when 'attendance.save' then 'hr.edit' when 'leave.create' then 'hr.create'
    when 'leave.decide' then 'hr.approve' when 'payroll.create' then 'hr.manage_payments'
    when 'delivery.create' then 'delivery.create' when 'delivery.update' then 'delivery.edit'
    when 'delivery.cancel' then 'delivery.archive' end;
  record_key uuid := nullif(payload->>'id','')::uuid;
  staff_key uuid := nullif(payload->>'staff_id','')::uuid;
  from_key uuid;
  to_key uuid;
  member_key uuid;
  line erp_trade.invoice_lines;
  product erp_trade.products;
  staff_member erp_fulfil.staff;
  delivery erp_fulfil.deliveries;
  saved erp_trade.requests;
  result jsonb;
  amount_value numeric;
  date_value date;
  status_value text := payload->>'status';
  text_value text;
begin
  if permission is null or not public.erp_has_permission(permission) then raise exception 'Access denied'; end if;
  if request_id is null or jsonb_typeof(payload) is distinct from 'object' then raise exception 'Invalid request'; end if;
  perform pg_advisory_xact_lock(42019);
  if not public.erp_has_permission(permission) then raise exception 'Access denied'; end if;
  select * into saved from erp_trade.requests r where r.actor=actor_id and r.request_id=erp_fulfil_change.request_id;
  if found then
    if saved.operation<>operation or saved.payload<>payload then raise exception 'Request already used for another change'; end if;
    return saved.result;
  end if;

  if operation='warehouse.create' then
    insert into erp_fulfil.warehouses(name,address) values(trim(payload->>'name'),left(trim(coalesce(payload->>'address','')),600)) returning id into record_key;
  elsif operation='warehouse.transfer' then
    from_key := (payload->>'from_warehouse')::uuid;
    to_key := (payload->>'to_warehouse')::uuid;
    if from_key is not distinct from to_key or not exists(select 1 from erp_fulfil.warehouses where id=from_key)
      or not exists(select 1 from erp_fulfil.warehouses where id=to_key) then raise exception 'Select two different warehouses'; end if;
    select * into strict product from erp_trade.products where id=(payload->>'product_id')::uuid;
    amount_value := erp_trade.decimal_value(payload->>'quantity',case when product.fractional then 3 else 0 end,0.001,9999999999);
    perform erp_fulfil.apply_balance(from_key,product.id,-amount_value);
    perform erp_fulfil.apply_balance(to_key,product.id,amount_value);
    insert into erp_fulfil.transfers(product_id,from_warehouse,to_warehouse,quantity,created_by)
      values(product.id,from_key,to_key,amount_value,actor_id) returning id into record_key;

  elsif operation in ('staff.create','staff.update') then
    date_value := (payload->>'joined_on')::date;
    if date_value is null or not isfinite(date_value) then raise exception 'Enter a valid joining date'; end if;
    text_value := lower(trim(coalesce(payload->>'email','')));
    if text_value<>'' and (length(text_value)>254 or text_value !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$') then raise exception 'Enter a valid email'; end if;
    if operation='staff.create' then
      insert into erp_fulfil.staff(code,name,designation,phone,alternate_phone,email,address,emergency_contact,joined_on)
        values(upper(trim(payload->>'code')),trim(payload->>'name'),left(trim(coalesce(payload->>'designation','')),100),
          left(trim(coalesce(payload->>'phone','')),50),left(trim(coalesce(payload->>'alternate_phone','')),50),text_value,
          left(trim(coalesce(payload->>'address','')),600),left(trim(coalesce(payload->>'emergency_contact','')),150),date_value) returning id into record_key;
    else
      update erp_fulfil.staff set code=upper(trim(payload->>'code')),name=trim(payload->>'name'),designation=left(trim(coalesce(payload->>'designation','')),100),
        phone=left(trim(coalesce(payload->>'phone','')),50),alternate_phone=left(trim(coalesce(payload->>'alternate_phone','')),50),portal_user=case when email=text_value then portal_user end,email=text_value,
        address=left(trim(coalesce(payload->>'address','')),600),emergency_contact=left(trim(coalesce(payload->>'emergency_contact','')),150),joined_on=date_value
      where id=record_key;
      if not found then raise exception 'Staff record not found'; end if;
    end if;
  elsif operation='staff.archive' then
    update erp_fulfil.staff set active=false where id=record_key and active;
    if not found then raise exception 'Staff record is unavailable'; end if;
  elsif operation='staff.link' then
    if not public.erp_has_permission('access.manage_users') then raise exception 'Access denied'; end if;
    select * into strict staff_member from erp_fulfil.staff where id=record_key;
    member_key := nullif(payload->>'portal_user','')::uuid;
    if member_key is not null and not exists(select 1 from erp_access.members where user_id=member_key and active and email=staff_member.email) then
      raise exception 'Select an existing active portal account with the same email';
    end if;
    update erp_fulfil.staff set portal_user=member_key where id=record_key;
  elsif operation in ('attendance.save','leave.create','payroll.create') then
    select * into strict staff_member from erp_fulfil.staff where id=staff_key and active;
    if operation='attendance.save' then
      date_value := (payload->>'work_date')::date;
      if date_value is null or date_value<staff_member.joined_on or date_value>erp_finance.today() then raise exception 'Choose a work date between joining and today'; end if;
      insert into erp_fulfil.attendance(staff_id,work_date,status,notes)
        values(staff_key,date_value,status_value,left(trim(coalesce(payload->>'notes','')),500))
      on conflict(staff_id,work_date) do update set status=excluded.status,notes=excluded.notes returning id into record_key;
    elsif operation='leave.create' then
      date_value := (payload->>'starts_on')::date;
      if date_value is null or not isfinite(date_value) or date_value<staff_member.joined_on or not coalesce(isfinite((payload->>'ends_on')::date),false) then raise exception 'Enter a valid leave period'; end if;
      insert into erp_fulfil.leaves(staff_id,starts_on,ends_on,reason)
        values(staff_key,date_value,(payload->>'ends_on')::date,trim(payload->>'reason')) returning id into record_key;
    else
      date_value := (payload->>'booked_on')::date;
      if date_value is null or date_value<staff_member.joined_on or date_value>erp_finance.today() then raise exception 'Choose a payroll date between joining and today'; end if;
      insert into erp_fulfil.payroll(staff_id,kind,amount,booked_on,reference) values(staff_key,payload->>'kind',
        erp_trade.decimal_value(payload->>'amount',2,0.01,9999999999),date_value,trim(payload->>'reference')) returning id into record_key;
    end if;
  elsif operation='leave.decide' then
    if status_value is null or status_value not in ('Approved','Declined') then raise exception 'Choose a leave decision'; end if;
    if status_value='Approved' and exists(select 1 from erp_fulfil.leaves current_request join erp_fulfil.leaves other
      on current_request.staff_id=other.staff_id and current_request.id<>other.id
      where current_request.id=record_key and other.status='Approved' and current_request.starts_on<=other.ends_on and other.starts_on<=current_request.ends_on) then
      raise exception 'Approved leave already overlaps these dates';
    end if;
    update erp_fulfil.leaves set status=status_value where id=record_key and status='Pending';
    if not found then raise exception 'Leave request is unavailable'; end if;
  elsif operation='delivery.create' then
    select * into strict line from erp_trade.invoice_lines where id=(payload->>'invoice_line_id')::uuid;
    select * into strict product from erp_trade.products where id=line.product_id;
    amount_value := erp_trade.decimal_value(payload->>'quantity',case when product.fractional then 3 else 0 end,0.001,9999999999);
    if amount_value>line.quantity-coalesce((select sum(quantity) from erp_fulfil.deliveries where invoice_line_id=line.id and status<>'Cancelled'),0) then
      raise exception 'Delivery quantity exceeds the unallocated invoice quantity';
    end if;
    date_value := (payload->>'scheduled_on')::date;
    if date_value is null or not isfinite(date_value) then raise exception 'Enter a valid delivery date'; end if;
    insert into erp_fulfil.deliveries(invoice_line_id,quantity,address,vehicle,driver,driver_phone,scheduled_on,transport,loading)
      values(line.id,amount_value,trim(payload->>'address'),left(trim(coalesce(payload->>'vehicle','')),40),
        left(trim(coalesce(payload->>'driver','')),100),left(trim(coalesce(payload->>'driver_phone','')),50),date_value,
        erp_trade.decimal_value(coalesce(payload->>'transport','0'),2,0,9999999999),erp_trade.decimal_value(coalesce(payload->>'loading','0'),2,0,9999999999))
      returning id into record_key;
  elsif operation='delivery.cancel' then
    update erp_fulfil.deliveries set status='Cancelled' where id=record_key and status in ('Pending','Preparing','Dispatched') and delivered=0;
    if not found then raise exception 'This delivery cannot be cancelled'; end if;
  else
    select * into strict delivery from erp_fulfil.deliveries where id=record_key;
    if status_value is null or not (
      (delivery.status='Pending' and status_value='Preparing') or (delivery.status='Preparing' and status_value='Dispatched')
      or (delivery.status in ('Dispatched','Partially delivered') and status_value in ('Partially delivered','Delivered'))
    ) then raise exception 'That delivery status change is unavailable'; end if;
    amount_value := delivery.delivered;
    text_value := delivery.proof;
    if status_value in ('Partially delivered','Delivered') then
      select p.* into strict product from erp_trade.products p join erp_trade.invoice_lines l on l.product_id=p.id where l.id=delivery.invoice_line_id;
      amount_value := erp_trade.decimal_value(payload->>'delivered',case when product.fractional then 3 else 0 end,0.001,delivery.quantity);
      if amount_value<=delivery.delivered or (status_value='Delivered')<>(amount_value=delivery.quantity) then
        raise exception 'Enter a cumulative delivered quantity that matches the new status';
      end if;
      text_value := trim(coalesce(payload->>'proof',''));
      if length(text_value) not between 1 and 600 then raise exception 'Enter proof of delivery or a signed receipt reference'; end if;
    end if;
    update erp_fulfil.deliveries set status=status_value,delivered=amount_value,proof=text_value,
      vehicle=left(trim(coalesce(payload->>'vehicle',delivery.vehicle)),40),
      driver=left(trim(coalesce(payload->>'driver',delivery.driver)),100),
      driver_phone=left(trim(coalesce(payload->>'driver_phone',delivery.driver_phone)),50)
      where id=record_key;
  end if;

  result := jsonb_build_object('id',record_key);
  insert into erp_trade.requests(actor,request_id,operation,payload,result) values(actor_id,request_id,operation,payload,result);
  insert into erp_access.audit(actor,action,target) values(actor_id,operation,record_key::text);
  return result;
exception
  when no_data_found then raise exception 'A referenced record was not found';
  when unique_violation then raise exception 'That code, warehouse name, or portal link is already in use';
end
$$;
revoke all on all tables in schema erp_fulfil from public,anon,authenticated;
revoke execute on all functions in schema erp_fulfil from public,anon,authenticated;
revoke execute on function public.erp_fulfil_trade_change(text,uuid,jsonb),public.erp_fulfil_choices(text,text),
  public.erp_fulfil_read(text,uuid,integer,text),public.erp_fulfil_change(text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.erp_fulfil_trade_change(text,uuid,jsonb),public.erp_fulfil_choices(text,text),
  public.erp_fulfil_read(text,uuid,integer,text),public.erp_fulfil_change(text,uuid,jsonb) to authenticated;
commit;
