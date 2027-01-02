-- ISOLATED DESIGN CANDIDATE ONLY. Do not apply to production or treat as a
-- migration. This guard proves the exact old/new envelope and append-only
-- audit for the first candidate. Full semantic/authorization and later-stage
-- validation must be completed before enabling any client entry point.
create function wappan_private.confirmed_correction_round_ref(d jsonb, round_id text)
returns boolean language sql immutable set search_path='' as $$
 select coalesce(round_id in (d->>'roundId',d->>'chargeRoundId',d->>'sourceRoundId',d->>'destinationRoundId'),false)
 or exists(select 1 from unnest(array['itemId','appliedTo','targetId']) k where starts_with(d->>k,'round:'||round_id||':'));
$$;
revoke all on function wappan_private.confirmed_correction_round_ref(jsonb,text) from public,anon,authenticated;

-- Derive the pre-delivery order quantities from stored source rows; do not
-- trust the client's proposed aggregate or the display in the audit.
create function wappan_private.confirmed_correction_quantities(d jsonb,r jsonb,ids text[])
returns jsonb language sql immutable set search_path='' as $$
 with sources as (
  select (o.value->'quantities'->>p.id)::bigint n,'personal' kind
  from jsonb_each(r->'orders') o cross join unnest(ids) p(id)
  union all
  select (st->>'qty')::bigint,case when st->>'channel'='external' then 'external' else 'onsite' end
  from jsonb_array_elements(coalesce(d->'stocks','[]'::jsonb)) st
  where st->>'roundId'=r->>'id' and coalesce(st->>'productId',st->>'id')=any(ids)
    and coalesce(st->>'sourceStockId','')='' and coalesce(st->>'sourceOrderTransferId','')='' and coalesce(st->>'eventId','')=''
  union all
  select (l->>'qty')::bigint,'event' from jsonb_array_elements(coalesce(d->'events','[]'::jsonb)) e,
    jsonb_array_elements(coalesce(e->'lines','[]'::jsonb)) l
  where e->>'roundId'=r->>'id' and coalesce(l->>'productId',l->>'id')=any(ids)
 ), counts as (select coalesce(sum(n) filter (where kind='personal'),0) personal,
  coalesce(sum(n) filter (where kind='onsite'),0) onsite,
  coalesce(sum(n) filter (where kind='external'),0) external,
  coalesce(sum(n) filter (where kind='event'),0) event from sources)
 select jsonb_build_object('personal',personal,'sales',onsite+external,'snack',event,
  'qty',personal+onsite+external+event,'onsite',onsite,'external',external,'event',event) from counts
$$;
revoke all on function wappan_private.confirmed_correction_quantities(jsonb,jsonb,text[]) from public,anon,authenticated;

create function wappan_private.check_confirmed_correction_transition(before_data jsonb, after_data jsonb)
returns void language plpgsql set search_path='' as $$
declare old_round jsonb; new_round jsonb; old_log jsonb; new_log jsonb;
 entry jsonb; pv jsonb; gp jsonb; pp jsonb; group_record jsonb;
 old_groups jsonb; new_groups jsonb; old_prices jsonb; new_prices jsonb;
 old_product jsonb; new_product jsonb; primary_product jsonb; expected_price_record jsonb;
 reverted jsonb; restored_round jsonb; old_i integer; new_i integer; product_i integer;
 n integer; added integer:=0; q bigint; reason_text text; request_id text; rid text; key_name text; stock_ids text[]; actual_buyers jsonb; actual_quantities jsonb; actual_before jsonb; expected_before jsonb; old_ids text[];
begin
 if after_data is null then raise exception 'Confirmed correction: missing workspace'; end if;
 -- A new round may not import a manufactured confirmed-correction history.
 for new_round in select value from jsonb_array_elements(after_data->'rounds') loop
   if new_round ? 'confirmedCorrections' and jsonb_typeof(new_round->'confirmedCorrections') is distinct from 'array'
   then raise exception 'Confirmed correction: invalid history'; end if;
   if jsonb_array_length(coalesce(new_round->'confirmedCorrections','[]'::jsonb))>0
      and not exists(select 1 from jsonb_array_elements(coalesce(before_data->'rounds','[]'::jsonb)) r where r->>'id'=new_round->>'id')
   then raise exception 'Confirmed correction: imported history'; end if;
 end loop;
 -- For each old history, preserve exact prefix and related price audit.
 for old_round,old_i in select value,ordinality::integer-1 from jsonb_array_elements(coalesce(before_data->'rounds','[]'::jsonb)) with ordinality loop
   old_log:=coalesce(old_round->'confirmedCorrections','[]'::jsonb);
   select value,ordinality::integer-1 into new_round,new_i from jsonb_array_elements(after_data->'rounds') with ordinality where value->>'id'=old_round->>'id';
   if new_round is null then
     if jsonb_array_length(old_log)>0 then raise exception 'Confirmed correction: history removed'; end if;
     continue;
   end if;
   new_log:=coalesce(new_round->'confirmedCorrections','[]'::jsonb);
   if jsonb_array_length(new_log)<jsonb_array_length(old_log) then raise exception 'Confirmed correction: history removed'; end if;
   for n in 0..jsonb_array_length(old_log)-1 loop
     if new_log->n is distinct from old_log->n then raise exception 'Confirmed correction: history changed'; end if;
     gp:=old_log->n->'preview'->'group';
     if not exists(select 1 from jsonb_array_elements(coalesce(new_round->'procurementGroups','[]'::jsonb)) g where g=(gp-'alreadyLinked'))
     then raise exception 'Confirmed correction: historical group changed'; end if;
     pp:=old_log->n->'preview'->'pricePlan';
     if pp is not null and pp<>'null'::jsonb and pp->>'delta'<>'0' then
       if not exists(select 1 from jsonb_array_elements(coalesce(old_round->'priceCorrections','[]'::jsonb)) pc
          where pc->>'id'='confirmed:'||(old_log->n->>'id')
          and exists(select 1 from jsonb_array_elements(coalesce(new_round->'priceCorrections','[]'::jsonb)) npc where npc=pc))
       then raise exception 'Confirmed correction: price history changed'; end if;
     end if;
   end loop;
   if jsonb_array_length(new_log)=jsonb_array_length(old_log) then
     if old_round->>'status'='注文確定' and coalesce(old_round->'procurementGroups','[]'::jsonb) is distinct from coalesce(new_round->'procurementGroups','[]'::jsonb)
     then raise exception 'Confirmed correction: group change without correction audit'; end if;
     continue;
   end if;
   added:=added+jsonb_array_length(new_log)-jsonb_array_length(old_log);
   if added<>1 or old_i<>new_i then raise exception 'Confirmed correction: one target only'; end if;
   if old_round->>'status' is distinct from '注文確定' or new_round->>'status' is distinct from '注文確定'
      or old_round->'invoice' is distinct from 'null'::jsonb
      or old_round->'orders' is distinct from old_round->'planned'
      or old_round->>'shortageConfirmation' is distinct from 'none'
      or old_round->'shortageReviewComplete' is distinct from 'true'::jsonb
      or jsonb_array_length(coalesce(old_round->'shortages','[]'::jsonb))<>0
   then raise exception 'Confirmed correction: invalid stage'; end if;
   rid:=old_round->>'id';
   if old_round->>'collectionClosedAt' is not null or old_round->>'collectionClose' is not null
     or exists(select 1 from jsonb_each(old_round->'orders') o where o.value->>'deliveredQuantities' is not null or o.value->>'transferredQuantities' is not null)
   then raise exception 'Confirmed correction: downstream state'; end if;
   select coalesce(array_agg(st->>'id'),array[]::text[]) into stock_ids from jsonb_array_elements(before_data->'stocks') st where st->>'roundId'=rid;
   if exists(select 1 from jsonb_array_elements(before_data->'stocks') st where
     (st->>'roundId'=rid and (st->>'receivedQty' is not null or st->>'sourceStockId' is not null or st->>'sourceOrderTransferId' is not null))
     or st->>'sourceStockId'=any(stock_ids))
     or exists(select 1 from jsonb_array_elements(before_data->'events') e where e->>'roundId'=rid and
       (e->>'billing' is not null or e->>'snackDraft' is not null or exists(select 1 from jsonb_array_elements(coalesce(e->'lines','[]'::jsonb)) l where l->>'receivedQty' is not null or coalesce((l->>'used')::numeric,0)>0 or l->>'sourceStockId' is not null)))
     or exists(select 1 from jsonb_array_elements(before_data->'events') e,jsonb_array_elements(coalesce(e->'lines','[]'::jsonb)) l where l->>'sourceStockId'=any(stock_ids))
     or exists(select 1 from jsonb_array_elements(before_data->'sales') x where x->>'stockId'=any(stock_ids) or wappan_private.confirmed_correction_round_ref(x,rid))
     or exists(select 1 from jsonb_array_elements(coalesce(before_data->'bundleSales','[]'::jsonb)) x where wappan_private.confirmed_correction_round_ref(x,rid) or exists(select 1 from jsonb_array_elements(coalesce(x->'components','[]'::jsonb)) c where c->>'stockId'=any(stock_ids)))
     or exists(select 1 from jsonb_array_elements(coalesce(before_data->'otherSales','[]'::jsonb)) x where wappan_private.confirmed_correction_round_ref(x,rid) or (x->>'date'=old_round->>'date' and x->'test'=old_round->'test') or exists(select 1 from jsonb_array_elements(coalesce(x->'allocations','[]'::jsonb)) a where wappan_private.confirmed_correction_round_ref(a,rid)))
     or exists(select 1 from jsonb_array_elements(coalesce(before_data->'collectionAllocations','[]'::jsonb)) x where wappan_private.confirmed_correction_round_ref(x,rid) or exists(select 1 from jsonb_array_elements(coalesce(x->'parts','[]'::jsonb)) a where wappan_private.confirmed_correction_round_ref(a,rid)))
   then raise exception 'Confirmed correction: downstream records'; end if;
   foreach key_name in array array['supplierDispatches','orderTransfers','externalAllocationBatches','salesPasteBatches','billingReviews','collectionEntries','receivableItems','collectionReconciliations','collectionCredits','collectionCorrections','receivableCorrections','collectionCases','supplierPlans','supplierPayments','supplierLegacyPaid','externalCashReceipts','adjustments'] loop
     if exists(select 1 from jsonb_array_elements(coalesce(before_data->key_name,'[]'::jsonb)) x where wappan_private.confirmed_correction_round_ref(x,rid))
     then raise exception 'Confirmed correction: downstream history %',key_name; end if;
   end loop;
   entry:=new_log->(jsonb_array_length(old_log));pv:=entry->'preview';gp:=pv->'group';pp:=pv->'pricePlan';
   reason_text:=entry->>'reason';request_id:=entry->>'id';
   if entry->>'kind' is distinct from 'supplier-identity-and-sheet-price'
      or pv->>'roundId' is distinct from old_round->>'id' or pv->>'status' is distinct from '注文確定'
      or coalesce(length(btrim(reason_text)),0) not between 1 and 500
      or coalesce(length(btrim(request_id)),0) not between 1 and 100
      or coalesce(length(entry->>'at'),0)=0
      or exists(select 1 from jsonb_array_elements(before_data->'rounds') r,
        jsonb_array_elements(coalesce(r->'confirmedCorrections','[]'::jsonb)) e where e->>'id'=request_id)
   then raise exception 'Confirmed correction: invalid audit'; end if;
   if jsonb_typeof(gp->'memberIds') is distinct from 'array' or jsonb_array_length(gp->'memberIds')<>2
      or gp->'memberIds'->>0=gp->'memberIds'->>1 or gp->>'primaryId' is distinct from gp->'memberIds'->>1
   then raise exception 'Confirmed correction: invalid member scope'; end if;
   select value,ordinality::integer-1 into old_product,product_i from jsonb_array_elements(old_round->'products') with ordinality where value->>'id'=gp->'memberIds'->>0;
   select value into primary_product from jsonb_array_elements(old_round->'products') where value->>'id'=gp->>'primaryId';
   if old_product is null or primary_product is null or old_product->'category' is distinct from primary_product->'category'
   then raise exception 'Confirmed correction: invalid members'; end if;
   old_groups:=coalesce(old_round->'procurementGroups','[]'::jsonb);new_groups:=coalesce(new_round->'procurementGroups','[]'::jsonb);
   group_record:=gp-'alreadyLinked';
   if gp->'alreadyLinked'='false'::jsonb then
     if new_groups is distinct from old_groups||jsonb_build_array(group_record) then raise exception 'Confirmed correction: group diff'; end if;
   elsif gp->'alreadyLinked'='true'::jsonb then
     if old_groups is distinct from new_groups or not old_groups @> jsonb_build_array(group_record) then raise exception 'Confirmed correction: existing group diff'; end if;
   else raise exception 'Confirmed correction: invalid group flag'; end if;
   -- Confirm every displayed category and total against immutable source order
   -- rows, including planned sales and snack quantities. Reject fabricated
   -- preview group labels, duplicate members, and a wrong after-row.
   old_ids:=array[old_product->>'id',primary_product->>'id'];
   actual_quantities:=wappan_private.confirmed_correction_quantities(before_data,old_round,old_ids);
   if (actual_quantities->>'qty')::numeric<=0 or pv->'quantities' is distinct from actual_quantities
     or pv->'after' is distinct from jsonb_build_array(actual_quantities||jsonb_build_object('id',primary_product->>'id','name',gp->>'name'))
   then raise exception 'Confirmed correction: delivery total mismatch'; end if;
   if gp->'alreadyLinked'='true'::jsonb then
     expected_before:=jsonb_build_array(actual_quantities||jsonb_build_object('id',primary_product->>'id','name',gp->>'name'));
   else
     select coalesce(jsonb_agg(x order by x->>'id'),'[]'::jsonb) into expected_before from (
       select wappan_private.confirmed_correction_quantities(before_data,old_round,array[p->>'id'])||jsonb_build_object('id',p->>'id','name',p->>'name') x
       from (values(old_product),(primary_product)) products(p)
     ) t where (x->>'qty')::numeric>0;
   end if;
   if jsonb_typeof(pv->'before') is distinct from 'array' then raise exception 'Confirmed correction: invalid delivery preview'; end if;
   select coalesce(jsonb_agg(x order by x->>'id'),'[]'::jsonb) into actual_before from jsonb_array_elements(pv->'before') x;
   if actual_before is distinct from expected_before then raise exception 'Confirmed correction: delivery detail mismatch'; end if;
   old_prices:=coalesce(old_round->'priceCorrections','[]'::jsonb);new_prices:=coalesce(new_round->'priceCorrections','[]'::jsonb);
   restored_round:=new_round;
   if pp is not null and pp<>'null'::jsonb then
     select coalesce(sum((o.value->'quantities'->>(old_product->>'id'))::bigint),0) into q from jsonb_each(old_round->'orders') o;
     if pp->>'roundId' is distinct from old_round->>'id' or pp->>'productId' is distinct from old_product->>'id'
       or pp->'before' is distinct from old_product->'price' or pp->'after' is distinct from primary_product->'price'
       or pp->'quantity' is distinct from to_jsonb(q) or q<=0
       or (wappan_private.confirmed_correction_quantities(before_data,old_round,array[old_product->>'id'])->>'sales')::numeric>0
       or (wappan_private.confirmed_correction_quantities(before_data,old_round,array[old_product->>'id'])->>'snack')::numeric>0
       or old_product->>'priceSource' is distinct from 'sheet' or primary_product->>'priceSource' is distinct from 'sheet'
       or pp->'delta' is distinct from to_jsonb(q*((pp->>'after')::bigint-(pp->>'before')::bigint))
       or exists(select 1 from jsonb_array_elements(old_prices) p where p->>'productId'=old_product->>'id')
     then raise exception 'Confirmed correction: price plan mismatch'; end if;
     if (pp->>'delta')::bigint<>0 then
       new_product:=new_round->'products'->product_i;
       if new_product is distinct from jsonb_set(old_product,'{price}',pp->'after',false) then raise exception 'Confirmed correction: price diff'; end if;
       expected_price_record:=jsonb_build_object('id','confirmed:'||request_id,'productId',pp->'productId','before',pp->'before','after',pp->'after','at',entry->'at','reason',entry->'reason');
       if new_prices is distinct from old_prices||jsonb_build_array(expected_price_record) then raise exception 'Confirmed correction: price history diff'; end if;
       restored_round:=jsonb_set(restored_round,array['products',product_i::text,'price'],old_product->'price',false);
     elsif new_prices is distinct from old_prices then raise exception 'Confirmed correction: unnecessary price history'; end if;
   elsif new_prices is distinct from old_prices then raise exception 'Confirmed correction: unexpected price history'; end if;
   if jsonb_typeof(pv->'buyers') is distinct from 'array' then raise exception 'Confirmed correction: invalid buyer preview'; end if;
   select coalesce(jsonb_agg(x order by x->>'buyerId',x->>'productId'),'[]'::jsonb) into actual_buyers
   from (select jsonb_build_object('buyerId',o.key,'name',o.value->'name','productId',p->'id',
     'quantity',(o.value->'quantities'->>(p->>'id'))::bigint,'beforePrice',p->'price',
     'afterPrice',case when pp is not null and pp<>'null'::jsonb and p->>'id'=old_product->>'id' then pp->'after' else p->'price' end,
     'delta',(o.value->'quantities'->>(p->>'id'))::bigint*(case when pp is not null and pp<>'null'::jsonb and p->>'id'=old_product->>'id' then (pp->>'after')::bigint-(p->>'price')::bigint else case when p->'price'='null'::jsonb then null else 0 end end),
     'cost',p->'cost') x
     from jsonb_each(old_round->'orders') o cross join (values(old_product),(primary_product)) products(p)
     where (o.value->'quantities'->>(p->>'id'))::bigint>0) rows;
   if actual_buyers is distinct from (select coalesce(jsonb_agg(x order by x->>'buyerId',x->>'productId'),'[]'::jsonb) from jsonb_array_elements(pv->'buyers') x)
   then raise exception 'Confirmed correction: buyer preview mismatch'; end if;
   if gp->'alreadyLinked'='true'::jsonb and (pp is null or pp='null'::jsonb or pp->>'delta'='0') then raise exception 'Confirmed correction: no change'; end if;
   -- Reverse the exact authorized fields, including absence versus empty array.
   for reason_text in select unnest(array['procurementGroups','priceCorrections','confirmedCorrections']) loop
     if old_round ? reason_text then restored_round:=jsonb_set(restored_round,array[reason_text],old_round->reason_text,true);
     else restored_round:=restored_round-reason_text; end if;
   end loop;
   reverted:=jsonb_set(after_data,array['rounds',new_i::text],restored_round,false);
   if reverted is distinct from before_data then raise exception 'Confirmed correction: unrelated diff'; end if;
 end loop;
end;
$$;
revoke all on function wappan_private.check_confirmed_correction_transition(jsonb,jsonb) from public,anon,authenticated;

create function wappan_private.guard_confirmed_correction_transition()
returns trigger language plpgsql set search_path='' as $$
begin
 perform wappan_private.check_confirmed_correction_transition(old.data,new.data);
 return new;
end;
$$;
revoke all on function wappan_private.guard_confirmed_correction_transition() from public,anon,authenticated;
create trigger wappan_confirmed_correction_transition
before update of data on public.wappan_workspace for each row
execute function wappan_private.guard_confirmed_correction_transition();
