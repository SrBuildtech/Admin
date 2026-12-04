begin;

-- Publish a stable comparison key while keeping the source IDs out of workbooks.
do $$
declare signature regprocedure := 'public.erp_exchange_export(text,text,date,date)'::regprocedure;
declare definition text := pg_get_functiondef(signature);
declare append_row text := $old$result := result || jsonb_build_array(item$old$;
declare report_row text := $old$jsonb_build_object('metric',value.key,'amount',value.value)$old$;
begin
  if strpos(definition,append_row)=0 or strpos(definition,report_row)=0 then
    raise exception 'Expected Excel export clauses were not found';
  end if;
  definition := replace(definition,append_row,$new$if nullif(item->>'id','') is not null then
          item := item || jsonb_build_object('record_code','SR-' ||
            upper(left(encode(sha256(convert_to(dataset || ':' || (item->>'id'),'UTF8')),'hex'),24)));
        end if;
        result := result || jsonb_build_array(item$new$);
  definition := replace(definition,report_row,$new$jsonb_build_object(
        'metric',value.key,'amount',value.value,'record_code','REPORT-' || upper(value.key))$new$);
  execute definition;
end
$$;

commit;
