begin;
create function public.erp_aging_read(side text, bucket_key text default 'all', search_term text default '',
  page_number int default 0, output text default 'view')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare as_of date:=erp_finance.today();
declare payment_kind text;
declare term text:=lower(trim(left(coalesce(search_term,''),100)));
declare skipped int:=case when output='view' then greatest(0,least(coalesce(page_number,0),100000))*25 else 0 end;
declare cap int:=case when output='view' then 25 else 5000 end;
declare total_rows bigint;
declare totals jsonb;
declare result_rows jsonb;
begin
  if not public.erp_has_permission('payments.view') then raise exception 'Access denied'; end if;
  if output is null or output not in ('view','xlsx','csv')
    or side is null or side not in ('receivables','payables')
    or bucket_key is null or bucket_key not in ('all','current','d1_30','d31_60','d61_90','d91_plus','undated') then
    raise exception 'Choose a valid aging report filter';
  end if;
  if output<>'view' and not public.erp_has_permission('payments.export') then raise exception 'Access denied'; end if;
  payment_kind:=case when side='receivables' then 'customer_payment' else 'vendor_payment' end;

  with documents as (
    select i.id,erp_statements.document_number('INV-',i.number) as reference,i.customer_snapshot->>'name' as party,
      (i.created_at at time zone 'Asia/Kolkata')::date as document_date,false as opening,''::text as external_reference
    from erp_trade.invoices i where side='receivables'
    union all
    select p.id,erp_statements.document_number('PO-',p.number),v.name,(p.created_at at time zone 'Asia/Kolkata')::date,false,p.vendor_reference
    from erp_trade.purchases p join erp_trade.parties v on v.id=p.vendor_id where side='payables'
    union all
    select b.id,b.reference,p.name,b.as_of,true,'' from erp_cutover.opening_balances b
    join erp_trade.parties p on p.id=b.party_id where b.kind=payment_kind
  ), evaluated as materialized (
    select d.*,terms.due_on,as_of-terms.due_on as days_past_due,
      erp_finance.document_total(d.id,payment_kind)-erp_finance.paid(d.id,payment_kind) as balance
    from documents d left join erp_insights.due_dates terms on terms.document_id=d.id and terms.kind=side
    where strpos(lower(concat_ws(' ',d.reference,d.party,d.external_reference)),term)>0
  ), aged as materialized (
    select e.*,case when e.days_past_due is null then 'undated' when e.days_past_due<=0 then 'current'
      when e.days_past_due<=30 then 'd1_30' when e.days_past_due<=60 then 'd31_60' when e.days_past_due<=90 then 'd61_90'
      else 'd91_plus' end as bucket
    from evaluated e where e.balance>0
  ), selected as (
    select a.* from aged a where bucket_key='all' or a.bucket=bucket_key
  ), page as (
    select * from selected order by due_on asc nulls last,balance desc,party,reference,id limit cap offset skipped
  )
  select (select count(*) from selected),
    (select jsonb_build_object('total',coalesce(sum(balance),0),'overdue',coalesce(sum(balance) filter(where days_past_due>0),0),
      'current',coalesce(sum(balance) filter(where bucket='current'),0),
      'd1_30',coalesce(sum(balance) filter(where bucket='d1_30'),0),
      'd31_60',coalesce(sum(balance) filter(where bucket='d31_60'),0),
      'd61_90',coalesce(sum(balance) filter(where bucket='d61_90'),0),
      'd91_plus',coalesce(sum(balance) filter(where bucket='d91_plus'),0),
      'undated',coalesce(sum(balance) filter(where bucket='undated'),0)) from aged),
    (select coalesce(jsonb_agg(to_jsonb(p) order by p.due_on asc nulls last,p.balance desc,p.party,p.reference,p.id),'[]') from page p)
    into total_rows,totals,result_rows;
  if output<>'view' and total_rows>cap then raise exception 'This export exceeds 5,000 balances. Narrow the search before downloading'; end if;
  return jsonb_build_object('as_of',as_of,'totals',totals,'count',total_rows,'rows',result_rows);
end
$$;
revoke execute on function public.erp_aging_read(text,text,text,int,text) from public,anon,authenticated;
grant execute on function public.erp_aging_read(text,text,text,int,text) to authenticated;
commit;
