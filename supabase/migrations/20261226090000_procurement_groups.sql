-- Confirmed purchasing groups are round-local, not a rewrite of product or ledger IDs.
alter function public.wappan_validate(jsonb) rename to wappan_validate_before_procurement_groups;
create function public.wappan_validate(d jsonb) returns void language plpgsql set search_path='' as $$
declare r jsonb; g jsonb;
begin
 perform public.wappan_validate_before_procurement_groups(d);
 for r in select value from jsonb_array_elements(d->'rounds') loop
   if not r ? 'procurementGroups' then continue; end if;
   if jsonb_typeof(r->'procurementGroups') is distinct from 'array' then raise exception 'Invalid procurement groups'; end if;
   for g in select value from jsonb_array_elements(r->'procurementGroups') loop
     if jsonb_typeof(g->'name') is distinct from 'string' or length(btrim(g->>'name'))=0
       or jsonb_typeof(g->'evidence') is distinct from 'string' or length(btrim(g->>'evidence'))=0
       or jsonb_typeof(g->'memberIds') is distinct from 'array' or jsonb_typeof(g->'primaryId') is distinct from 'string'
     then raise exception 'Invalid procurement group identity'; end if;
     if jsonb_array_length(g->'memberIds')<2 or not (g->'memberIds' ? (g->>'primaryId')) or exists(
       select 1 from jsonb_array_elements(g->'memberIds') m where jsonb_typeof(m) is distinct from 'string' or
       not exists(select 1 from jsonb_array_elements(r->'products') p where to_jsonb(p->>'id')=m))
     then raise exception 'Invalid procurement group reference'; end if;
     if exists(select 1 from jsonb_array_elements(r->'products') p
          where g->'memberIds' ? (p->>'id') and p->>'name' like 'ソーセージパン%')
        and exists(select 1 from jsonb_array_elements(r->'products') p
          where g->'memberIds' ? (p->>'id') and p->>'name' like 'ソーセージロール%')
     then raise exception 'Confirmed distinct procurement products'; end if;
   end loop;
   if exists(select 1 from jsonb_array_elements(r->'procurementGroups') x,
       jsonb_array_elements_text(x->'memberIds') m group by m having count(*)>1)
   then raise exception 'Duplicate procurement group member'; end if;
 end loop;
end;$$;
revoke all on function public.wappan_validate(jsonb) from public,anon,authenticated;
revoke all on function public.wappan_validate_before_procurement_groups(jsonb) from public,anon,authenticated;
