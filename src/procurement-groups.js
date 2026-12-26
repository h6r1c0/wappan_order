// Confirmed supplier identity, scoped to one round. Never merge order or price IDs.
export const procurementGroup=(round,id)=>(round.procurementGroups||[]).find(g=>g.memberIds.includes(id));
export const procurementMembers=(round,id)=>procurementGroup(round,id)?.memberIds||[id];
export function validateProcurementGroups(round){
  const seen=new Set(),products=new Set(round.products.map(p=>p.id));
  for(const g of round.procurementGroups||[]){
    if(!g.name?.trim()||!g.evidence?.trim()||!Array.isArray(g.memberIds)||g.memberIds.length<2||!g.memberIds.includes(g.primaryId))
      throw Error('発注商品の同一性・確認根拠を確認してください');
    for(const id of g.memberIds){
      if(!products.has(id)||seen.has(id))throw Error('発注商品の参照が不明または重複しています');
      seen.add(id);
    }
  }
}
export function linkProcurementGroup(state,roundId,group){
  const r=state.rounds.find(r=>r.id===roundId);
  if(!r||r.status!=='入力中'||r.invoice!=null||r.planned!=null||r.shortages?.length||r.shortageConfirmation||
    (state.billingReviews||[]).some(x=>x.roundId===roundId)||(state.collectionEntries||[]).some(x=>x.roundId===roundId)||
    (state.sales||[]).some(x=>!x.void&&state.stocks.some(st=>st.id===x.stockId&&st.roundId===roundId))||
    (state.collectionAllocations||[]).some(x=>x.parts?.some(p=>String(p.itemId||'').startsWith('round:'+roundId+':')))||
    (state.supplierDispatches||[]).some(x=>x.roundId===roundId)||
    (state.orderTransfers||[]).some(x=>x.sourceRoundId===roundId||x.destinationRoundId===roundId))
    throw Error('発注確定・精算前の注文回だけ同一商品を確認できます');
  const candidate={...r,procurementGroups:[...(r.procurementGroups||[]),structuredClone(group)]};
  validateProcurementGroups(candidate);
  // An explicit decision on supplier identity is required; no fuzzy merge.
  r.procurementGroups=candidate.procurementGroups;
}
