-- Keep the original opening claim while canceling its effect on the balance.
-- This layer leaves the established receipt and allocation validators intact.
alter function public.wappan_validate(jsonb) rename to wappan_validate_before_opening_correction;
create function public.wappan_validate(d jsonb) returns void language plpgsql set search_path='' as $$
declare c jsonb; claim jsonb; source_round jsonb;
begin
 perform public.wappan_validate_before_opening_correction(d);
 if not d ? 'receivableCorrections' then return; end if;
 if jsonb_typeof(d->'receivableCorrections') is distinct from 'array' or
    exists(select 1 from jsonb_array_elements(d->'receivableCorrections') x group by x->>'id' having count(*)>1) or
    exists(select 1 from jsonb_array_elements(d->'receivableCorrections') x group by x->>'targetId' having count(*)>1)
 then raise exception 'Invalid opening receivable corrections'; end if;
 for c in select value from jsonb_array_elements(d->'receivableCorrections') loop
  select value into claim from jsonb_array_elements(coalesce(d->'receivableItems','[]'::jsonb)) x
   where x->>'id'=c->>'targetId' and x->>'kind'='opening' and x->>'buyerId'=c->>'buyerId' and
    x->>'date'=c->>'date' and x->'amount'=c->'amount';
  select value into source_round from jsonb_array_elements(coalesce(d->'rounds','[]'::jsonb)) r
   where r->>'id'=c->>'roundId' and r->>'date'>=c->>'date';
  if nullif(btrim(c->>'id'),'') is null or claim is null or source_round is null or
    nullif(btrim(c->>'reason'),'') is null or coalesce(c->>'at','') !~ '^\d{4}-\d{2}-\d{2}T' or
    exists(select 1 from jsonb_array_elements(coalesce(d->'collectionAllocations','[]'::jsonb)) a,
      jsonb_array_elements(coalesce(a->'parts','[]'::jsonb)) p
      where p->>'itemId'=c->>'targetId' and not exists
       (select 1 from jsonb_array_elements(coalesce(d->'collectionCorrections','[]'::jsonb)) x
        where x->>'kind'='collectionEntries' and x->>'targetId'=a->>'entryId'))
  then raise exception 'Invalid opening receivable correction'; end if;
 end loop;
end;$$;
revoke all on function public.wappan_validate(jsonb) from public,anon,authenticated;
revoke all on function public.wappan_validate_before_opening_correction(jsonb) from public,anon,authenticated;
