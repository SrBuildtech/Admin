begin;

alter table erp_trade.purchases add column gst_mode text
  check(gst_mode in ('split','utgst','igst'));

do $$
declare definition text := pg_get_functiondef('public.erp_trade_change(text,uuid,jsonb)'::regprocedure);
declare existing text := $old$insert into erp_trade.purchases(vendor_id,vendor_reference,freight,loading,created_by)
        values(party.id,left(trim(coalesce(payload->>'reference','')),120),freight,loading,actor_id) returning id into record_key;$old$;
begin
  if strpos(definition,existing)=0 then raise exception 'Purchase order creation clause not found'; end if;
  execute replace(definition,existing,$new$insert into erp_trade.purchases(vendor_id,vendor_reference,freight,loading,created_by,gst_mode)
        values(party.id,left(trim(coalesce(payload->>'reference','')),120),freight,loading,actor_id,payload->>'gst_mode') returning id into record_key;$new$);
end
$$;

do $$
declare definition text := pg_get_functiondef('public.erp_trade_detail(text,uuid)'::regprocedure);
declare existing text := $old$'taxable_amount',l.taxable_amount,'tax',l.tax,'landed_cost',l.landed_cost$old$;
begin
  if strpos(definition,existing)=0 then raise exception 'Purchase order detail clause not found'; end if;
  execute replace(definition,existing,$new$'taxable_amount',l.taxable_amount,'tax',l.tax,'landed_cost',l.landed_cost,
            'cgst',case when p.gst_mode in ('split','utgst') then round(l.taxable_amount*l.gst_rate/200,2) end$new$);
end
$$;

commit;
