begin;

alter table erp_fulfil.payroll add column expense_id uuid unique references erp_finance.entries;

create function public.erp_salary_with_expense(request_id uuid, payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare payroll_id uuid;
declare expense_key uuid;
declare salary erp_fulfil.payroll;
begin
  if not (public.erp_has_permission('hr.view') and public.erp_has_permission('hr.manage_payments')
    and public.erp_has_permission('expenses.create')) then raise exception 'Access denied'; end if;
  if payload->>'kind' is distinct from 'Salary' then raise exception 'Only salary can be posted as a payroll expense'; end if;
  perform pg_advisory_xact_lock(42019);
  if not (public.erp_has_permission('hr.view') and public.erp_has_permission('hr.manage_payments')
    and public.erp_has_permission('expenses.create')) then raise exception 'Access denied'; end if;
  payroll_id := (public.erp_fulfil_change('payroll.create', request_id, payload)->>'id')::uuid;
  select * into strict salary from erp_fulfil.payroll where id=payroll_id;
  if salary.expense_id is not null then return jsonb_build_object('id',payroll_id); end if;
  expense_key := (public.erp_finance_change('finance.post',gen_random_uuid(),jsonb_build_object(
    'kind','expense','amount',salary.amount,'booked_on',salary.booked_on,'method',payload->>'expense_method',
    'category','Payroll','memo','Salary payment'))->>'id')::uuid;
  update erp_fulfil.payroll set expense_id=expense_key where id=payroll_id;
  return jsonb_build_object('id',payroll_id);
end
$$;

create table erp_fulfil.delivery_proofs (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references erp_fulfil.deliveries,
  filename text not null check (length(filename) between 1 and 150),
  media_type text not null check (media_type in ('image/jpeg','image/png','application/pdf')),
  content bytea not null check (octet_length(content) between 8 and 2097152),
  uploaded_by uuid not null references auth.users,
  uploaded_at timestamptz not null default now()
);
create index delivery_proofs_delivery on erp_fulfil.delivery_proofs(delivery_id);
alter table erp_fulfil.delivery_proofs enable row level security;
revoke all on erp_fulfil.delivery_proofs from public, anon, authenticated;

create function public.erp_delivery_proof_add(delivery_key uuid, proof_key uuid, filename text, media_type text, content_base64 text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare bytes bytea;
declare existing erp_fulfil.delivery_proofs;
begin
  if not (public.erp_has_permission('delivery.view') and public.erp_has_permission('delivery.edit')) then
    raise exception 'Access denied';
  end if;
  if proof_key is null or coalesce(length(filename),0) not between 1 and 150
    or filename ~ '[[:cntrl:]/\\]' or coalesce(length(content_base64),0) not between 12 and 2796204 then
    raise exception 'Choose a valid proof file up to 2 MB';
  end if;
  bytes := decode(content_base64,'base64');
  if octet_length(bytes) not between 8 and 2097152 or not coalesce(case media_type
    when 'image/jpeg' then left(encode(substring(bytes for 3),'hex'),6)='ffd8ff'
    when 'image/png' then encode(substring(bytes for 8),'hex')='89504e470d0a1a0a'
    when 'application/pdf' then encode(substring(bytes for 5),'hex')='255044462d'
    end,false) then
    raise exception 'Use a JPEG, PNG, or PDF proof file up to 2 MB';
  end if;
  perform 1 from erp_fulfil.deliveries where id=delivery_key and status in ('Partially delivered','Delivered') for update;
  if not found then raise exception 'Record delivered quantities before attaching proof'; end if;
  if not (public.erp_has_permission('delivery.view') and public.erp_has_permission('delivery.edit')) then
    raise exception 'Access denied';
  end if;
  select * into existing from erp_fulfil.delivery_proofs where id=proof_key;
  if found then
    if (existing.delivery_id,existing.filename,existing.media_type,existing.content,existing.uploaded_by)
      is distinct from (delivery_key,filename,media_type,bytes,auth.uid()) then raise exception 'Proof request already used'; end if;
    return proof_key;
  end if;
  if (select count(*) from erp_fulfil.delivery_proofs where delivery_id=delivery_key)>=10 then
    raise exception 'Each delivery supports up to ten proof files';
  end if;
  insert into erp_fulfil.delivery_proofs(id,delivery_id,filename,media_type,content,uploaded_by)
    values(proof_key,delivery_key,filename,media_type,bytes,auth.uid());
  insert into erp_access.audit(actor,action,target) values(auth.uid(),'delivery.proof',delivery_key::text);
  return proof_key;
end
$$;

create function public.erp_delivery_proofs(delivery_key uuid, proof_key uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.erp_has_permission('delivery.view') then raise exception 'Access denied'; end if;
  if proof_key is null then
    return (select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'filename',p.filename)
      order by p.uploaded_at, p.id),'[]') from erp_fulfil.delivery_proofs p where p.delivery_id=delivery_key);
  end if;
  return (select jsonb_build_object('filename',p.filename,'content',replace(encode(p.content,'base64'),chr(10),''))
    from erp_fulfil.delivery_proofs p where p.delivery_id=delivery_key and p.id=proof_key);
end
$$;

revoke all on function public.erp_salary_with_expense(uuid,jsonb),public.erp_delivery_proof_add(uuid,uuid,text,text,text),
  public.erp_delivery_proofs(uuid,uuid) from public, anon, authenticated;
grant execute on function public.erp_salary_with_expense(uuid,jsonb),public.erp_delivery_proof_add(uuid,uuid,text,text,text),
  public.erp_delivery_proofs(uuid,uuid) to authenticated;
commit;
