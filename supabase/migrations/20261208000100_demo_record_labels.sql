begin;

-- The seed manifest identifies the demo rows by primary key. Never match business records by their names.
create or replace function pg_temp.remove_sample_label(value text) returns text
language sql immutable strict as $$
  select case when value ~* '\msample\M'
    then btrim(regexp_replace(
      regexp_replace(value, '\msample\M[[:blank:]]*·[[:blank:]]*', '', 'gi'),
      '\msample\M[[:blank:]]*', '', 'gi'))
    else value end
$$;

create or replace function pg_temp.remove_sample_snapshot(value jsonb) returns jsonb
language plpgsql immutable strict as $$
begin
  case jsonb_typeof(value)
    when 'string' then return to_jsonb(pg_temp.remove_sample_label(value #>> '{}'));
    when 'array' then return (select coalesce(jsonb_agg(pg_temp.remove_sample_snapshot(item) order by position),'[]'::jsonb)
      from jsonb_array_elements(value) with ordinality as entries(item,position));
    when 'object' then return (select coalesce(jsonb_object_agg(key,pg_temp.remove_sample_snapshot(item)),'{}'::jsonb)
      from jsonb_each(value) as entries(key,item));
    else return value;
  end case;
end
$$;

-- Retain a demo qualifier only when the plain name would collide with a real name.
create or replace function pg_temp.available_demo_name(target regclass, row_id uuid, original text) returns text
language plpgsql as $$
declare cleaned text := pg_temp.remove_sample_label(original);
declare candidate text;
begin
  if cleaned=original then return original; end if;
  execute format(
    'select candidate from generate_series(0,100) n
       cross join lateral (select $2 || case n when 0 then '''' when 1 then '' · Demo'' else '' · Demo '' || n::text end candidate) names
     where not exists(select from %s other where other.id<>$1 and lower(other.name)=lower(candidate))
     order by n limit 1', target)
  into candidate using row_id,cleaned;
  if candidate is null then raise exception 'No available name for demo record % in %',row_id,target; end if;
  return candidate;
end
$$;

do $cleanup$
declare entry record;
declare total integer;
declare batch_key constant text := 'sr-build-tech-sample-2026-12';
declare demo_receipt constant bytea := decode($demo_receipt$
JVBERi0xLjMKJbrfrOAKMyAwIG9iago8PC9UeXBlIC9QYWdlCi9QYXJlbnQgMSAwIFIKL1Jlc291
cmNlcyAyIDAgUgovTWVkaWFCb3ggWzAgMCA1OTUuMjc5OTk5OTk5OTk5OTcyNyA4NDEuODg5OTk5
OTk5OTk5OTg2NF0KL0NvbnRlbnRzIDQgMCBSCj4+CmVuZG9iago0IDAgb2JqCjw8Ci9MZW5ndGgg
MjEyCi9GaWx0ZXIgL0ZsYXRlRGVjb2RlCj4+CnN0cmVhbQp4nH2PO1LDMBiEe51iy0Ah9LIelJkA
DUMRdAFj/QQxTuyRH5DbgzMJk4otd3b22xW8sk5cSeKLCTyxdWR3jxJKIL4zpTni86+/Y5XlNqgg
tfaVV9Y5V8E5yYW6GNKaIA1iYqsNtXmmckShhnI/3iB+sod4KZdqKZeau3AtH/6FScO1FsEY76X3
wVltT7DXLdZTbhMiNR8LsStpOBHjLVbbZcFMCW/He2xo32HII2GYeipzHrryl4ylzod82IG+633f
EsdLh7oZp7pFOh/i5yc/UipTAAplbmRzdHJlYW0KZW5kb2JqCjEgMCBvYmoKPDwvVHlwZSAvUGFn
ZXMKL0tpZHMgWzMgMCBSIF0KL0NvdW50IDEKPj4KZW5kb2JqCjUgMCBvYmoKPDwKL1R5cGUgL0Zv
bnQKL0Jhc2VGb250IC9IZWx2ZXRpY2EKL1N1YnR5cGUgL1R5cGUxCi9FbmNvZGluZyAvV2luQW5z
aUVuY29kaW5nCi9GaXJzdENoYXIgMzIKL0xhc3RDaGFyIDI1NQo+PgplbmRvYmoKNiAwIG9iago8
PAovVHlwZSAvRm9udAovQmFzZUZvbnQgL0hlbHZldGljYS1Cb2xkCi9TdWJ0eXBlIC9UeXBlMQov
RW5jb2RpbmcgL1dpbkFuc2lFbmNvZGluZwovRmlyc3RDaGFyIDMyCi9MYXN0Q2hhciAyNTUKPj4K
ZW5kb2JqCjcgMCBvYmoKPDwKL1R5cGUgL0ZvbnQKL0Jhc2VGb250IC9IZWx2ZXRpY2EtT2JsaXF1
ZQovU3VidHlwZSAvVHlwZTEKL0VuY29kaW5nIC9XaW5BbnNpRW5jb2RpbmcKL0ZpcnN0Q2hhciAz
MgovTGFzdENoYXIgMjU1Cj4+CmVuZG9iago4IDAgb2JqCjw8Ci9UeXBlIC9Gb250Ci9CYXNlRm9u
dCAvSGVsdmV0aWNhLUJvbGRPYmxpcXVlCi9TdWJ0eXBlIC9UeXBlMQovRW5jb2RpbmcgL1dpbkFu
c2lFbmNvZGluZwovRmlyc3RDaGFyIDMyCi9MYXN0Q2hhciAyNTUKPj4KZW5kb2JqCjkgMCBvYmoK
PDwKL1R5cGUgL0ZvbnQKL0Jhc2VGb250IC9Db3VyaWVyCi9TdWJ0eXBlIC9UeXBlMQovRW5jb2Rp
bmcgL1dpbkFuc2lFbmNvZGluZwovRmlyc3RDaGFyIDMyCi9MYXN0Q2hhciAyNTUKPj4KZW5kb2Jq
CjEwIDAgb2JqCjw8Ci9UeXBlIC9Gb250Ci9CYXNlRm9udCAvQ291cmllci1Cb2xkCi9TdWJ0eXBl
IC9UeXBlMQovRW5jb2RpbmcgL1dpbkFuc2lFbmNvZGluZwovRmlyc3RDaGFyIDMyCi9MYXN0Q2hh
ciAyNTUKPj4KZW5kb2JqCjExIDAgb2JqCjw8Ci9UeXBlIC9Gb250Ci9CYXNlRm9udCAvQ291cmll
ci1PYmxpcXVlCi9TdWJ0eXBlIC9UeXBlMQovRW5jb2RpbmcgL1dpbkFuc2lFbmNvZGluZwovRmly
c3RDaGFyIDMyCi9MYXN0Q2hhciAyNTUKPj4KZW5kb2JqCjEyIDAgb2JqCjw8Ci9UeXBlIC9Gb250
Ci9CYXNlRm9udCAvQ291cmllci1Cb2xkT2JsaXF1ZQovU3VidHlwZSAvVHlwZTEKL0VuY29kaW5n
IC9XaW5BbnNpRW5jb2RpbmcKL0ZpcnN0Q2hhciAzMgovTGFzdENoYXIgMjU1Cj4+CmVuZG9iagox
MyAwIG9iago8PAovVHlwZSAvRm9udAovQmFzZUZvbnQgL1RpbWVzLVJvbWFuCi9TdWJ0eXBlIC9U
eXBlMQovRW5jb2RpbmcgL1dpbkFuc2lFbmNvZGluZwovRmlyc3RDaGFyIDMyCi9MYXN0Q2hhciAy
NTUKPj4KZW5kb2JqCjE0IDAgb2JqCjw8Ci9UeXBlIC9Gb250Ci9CYXNlRm9udCAvVGltZXMtQm9s
ZAovU3VidHlwZSAvVHlwZTEKL0VuY29kaW5nIC9XaW5BbnNpRW5jb2RpbmcKL0ZpcnN0Q2hhciAz
MgovTGFzdENoYXIgMjU1Cj4+CmVuZG9iagoxNSAwIG9iago8PAovVHlwZSAvRm9udAovQmFzZUZv
bnQgL1RpbWVzLUl0YWxpYwovU3VidHlwZSAvVHlwZTEKL0VuY29kaW5nIC9XaW5BbnNpRW5jb2Rp
bmcKL0ZpcnN0Q2hhciAzMgovTGFzdENoYXIgMjU1Cj4+CmVuZG9iagoxNiAwIG9iago8PAovVHlw
ZSAvRm9udAovQmFzZUZvbnQgL1RpbWVzLUJvbGRJdGFsaWMKL1N1YnR5cGUgL1R5cGUxCi9FbmNv
ZGluZyAvV2luQW5zaUVuY29kaW5nCi9GaXJzdENoYXIgMzIKL0xhc3RDaGFyIDI1NQo+PgplbmRv
YmoKMTcgMCBvYmoKPDwKL1R5cGUgL0ZvbnQKL0Jhc2VGb250IC9aYXBmRGluZ2JhdHMKL1N1YnR5
cGUgL1R5cGUxCi9GaXJzdENoYXIgMzIKL0xhc3RDaGFyIDI1NQo+PgplbmRvYmoKMTggMCBvYmoK
PDwKL1R5cGUgL0ZvbnQKL0Jhc2VGb250IC9TeW1ib2wKL1N1YnR5cGUgL1R5cGUxCi9GaXJzdENo
YXIgMzIKL0xhc3RDaGFyIDI1NQo+PgplbmRvYmoKMiAwIG9iago8PAovUHJvY1NldCBbL1BERiAv
VGV4dCAvSW1hZ2VCIC9JbWFnZUMgL0ltYWdlSV0KL0ZvbnQgPDwKL0YxIDUgMCBSCi9GMiA2IDAg
UgovRjMgNyAwIFIKL0Y0IDggMCBSCi9GNSA5IDAgUgovRjYgMTAgMCBSCi9GNyAxMSAwIFIKL0Y4
IDEyIDAgUgovRjkgMTMgMCBSCi9GMTAgMTQgMCBSCi9GMTEgMTUgMCBSCi9GMTIgMTYgMCBSCi9G
MTMgMTcgMCBSCi9GMTQgMTggMCBSCj4+Ci9YT2JqZWN0IDw8Cj4+Cj4+CmVuZG9iagoxOSAwIG9i
ago8PAovUHJvZHVjZXIgKGpzUERGIDQuMi4xKQovQ3JlYXRpb25EYXRlIChEOjIwMjYxMjA4MDAw
MDAwKzAwJzAwJykKPj4KZW5kb2JqCjIwIDAgb2JqCjw8Ci9UeXBlIC9DYXRhbG9nCi9QYWdlcyAx
IDAgUgovT3BlbkFjdGlvbiBbMyAwIFIgL0ZpdEggbnVsbF0KL1BhZ2VMYXlvdXQgL09uZUNvbHVt
bgo+PgplbmRvYmoKeHJlZgowIDIxCjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDQzNiAwMDAw
MCBuIAowMDAwMDAyMjUzIDAwMDAwIG4gCjAwMDAwMDAwMTUgMDAwMDAgbiAKMDAwMDAwMDE1MiAw
MDAwMCBuIAowMDAwMDAwNDkzIDAwMDAwIG4gCjAwMDAwMDA2MTggMDAwMDAgbiAKMDAwMDAwMDc0
OCAwMDAwMCBuIAowMDAwMDAwODgxIDAwMDAwIG4gCjAwMDAwMDEwMTggMDAwMDAgbiAKMDAwMDAw
MTE0MSAwMDAwMCBuIAowMDAwMDAxMjcwIDAwMDAwIG4gCjAwMDAwMDE0MDIgMDAwMDAgbiAKMDAw
MDAwMTUzOCAwMDAwMCBuIAowMDAwMDAxNjY2IDAwMDAwIG4gCjAwMDAwMDE3OTMgMDAwMDAgbiAK
MDAwMDAwMTkyMiAwMDAwMCBuIAowMDAwMDAyMDU1IDAwMDAwIG4gCjAwMDAwMDIxNTcgMDAwMDAg
biAKMDAwMDAwMjUwMSAwMDAwMCBuIAowMDAwMDAyNTg3IDAwMDAwIG4gCnRyYWlsZXIKPDwKL1Np
emUgMjEKL1Jvb3QgMjAgMCBSCi9JbmZvIDE5IDAgUgovSUQgWyA8MDAwMDAwMDAwMDAwMDAwMDAw
MDAwMDAwMDAwMDAwMDE+IDwwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMT4gXQo+Pgpz
dGFydHhyZWYKMjY5MQolJUVPRg==
$demo_receipt$,'base64');
declare original_receipt_stream constant bytea := decode($original_receipt_stream$
eJx9j7lSwzAYhHs9xZaBQuiwdVBmOBqGIugFjPUTxDixR7INeXtykEwqttzZ2W9X8NpYcSWJbybw
zJaB3T1JKIHwwZTmCC97f81qw41XXmrtaqeMtbaGtZILdTakqbysECJbvDWboSNE6tJMeYdMLaVh
vEH4Yo/hzJDqwJCaW38t5/9lyoprLXxVOSed89Zoc2KusJxSFxGo/UQ5LdiD+xzLERxusVgdhswU
8b67xwNtepQ0Eso0UJ5T6fMlGXKTtmm7Bv0cqzheezTtODXd5Rf/O/QLr+dYRA==
$original_receipt_stream$,'base64');
begin
  perform pg_advisory_xact_lock(hashtext(batch_key));
  if to_regclass('erp_demo.records') is null then
    raise notice 'No tracked demo records found.';
    return;
  end if;

  for entry in select * from (values
    ('erp_fulfil.warehouses', 'name=pg_temp.available_demo_name(''erp_fulfil.warehouses'',r.id,r.name), address=pg_temp.remove_sample_label(r.address)', 'concat_ws('' '',r.name,r.address)'),
    ('erp_trade.categories', 'name=pg_temp.available_demo_name(''erp_trade.categories'',r.id,r.name)', 'r.name'),
    ('erp_trade.products', 'name=pg_temp.remove_sample_label(r.name)', 'r.name'),
    ('erp_trade.parties', 'name=pg_temp.remove_sample_label(r.name), address=pg_temp.remove_sample_label(r.address)', 'concat_ws('' '',r.name,r.address)'),
    ('erp_trade.purchase_lines', 'product_name=pg_temp.remove_sample_label(r.product_name)', 'r.product_name'),
    ('erp_trade.invoices', 'customer_snapshot=pg_temp.remove_sample_snapshot(r.customer_snapshot), supplier_snapshot=pg_temp.remove_sample_snapshot(r.supplier_snapshot)', 'concat_ws('' '',r.customer_snapshot,r.supplier_snapshot)'),
    ('erp_trade.invoice_lines', 'product_name=pg_temp.remove_sample_label(r.product_name)', 'r.product_name'),
    ('erp_cutover.purchase_history', 'product_name=pg_temp.remove_sample_label(r.product_name)', 'r.product_name'),
    ('erp_supplier_returns.notes', 'vendor_snapshot=pg_temp.remove_sample_snapshot(r.vendor_snapshot)', 'r.vendor_snapshot::text'),
    ('erp_stock_counts.entries', 'product_name=pg_temp.remove_sample_label(r.product_name), reason=pg_temp.remove_sample_label(r.reason)', 'concat_ws('' '',r.product_name,r.reason)'),
    ('erp_operations.quotations', 'customer_name=pg_temp.remove_sample_label(r.customer_name), lines=pg_temp.remove_sample_snapshot(r.lines)', 'concat_ws('' '',r.customer_name,r.lines)'),
    ('erp_fulfil.deliveries', 'address=pg_temp.remove_sample_label(r.address), proof=pg_temp.remove_sample_label(r.proof)', 'concat_ws('' '',r.address,r.proof)'),
    ('erp_fulfil.staff', 'name=pg_temp.remove_sample_label(r.name), address=pg_temp.remove_sample_label(r.address)', 'concat_ws('' '',r.name,r.address)'),
    ('erp_fulfil.leaves', 'reason=pg_temp.remove_sample_label(r.reason)', 'r.reason'),
    ('erp_treasury.accounts', 'name=pg_temp.available_demo_name(''erp_treasury.accounts'',r.id,r.name)', 'r.name')
  ) as fields(relation, assignments, preview)
  loop
    execute format(
      'update %s r set %s
        where %s ~* $1 and r.id in (
          select (key->>''id'')::uuid from erp_demo.records m
          cross join lateral jsonb_array_elements(m.row_keys) key
          where m.batch=$2 and m.relation=$3
        )', entry.relation,entry.assignments,entry.preview)
    using '\msample\M',batch_key,entry.relation;
    get diagnostics total = row_count;
    if total > 0 then raise notice '%: % demo records updated',entry.relation,total; end if;
  end loop;

  -- Match the original fixture PDF's text stream before replacing its wording.
  -- Uploaded receipts with different content retain their original bytes.
  update erp_fulfil.delivery_proofs p
  set content=demo_receipt
  where p.filename='demo-delivery-receipt.pdf' and p.media_type='application/pdf'
    and position(original_receipt_stream in p.content)>0
    and p.id in (select (key->>'id')::uuid from erp_demo.records m
      cross join lateral jsonb_array_elements(m.row_keys) key
      where m.batch=batch_key and m.relation='erp_fulfil.delivery_proofs');
  get diagnostics total = row_count;
  if total > 0 then raise notice '% demo delivery receipts updated',total; end if;
end
$cleanup$;

commit;
