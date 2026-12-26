import {knownDistinctProducts} from './product-names.js';
// Confirmed supplier identity, scoped to one round. Never merge order or price IDs.
export const procurementGroup=(round,id)=>(round.procurementGroups||[]).find(g=>g.memberIds.includes(id));
export const procurementMembers=(round,id)=>procurementGroup(round,id)?.memberIds||[id];
// New selection uses the confirmed primary only. An already ordered old ID
// remains editable with its own snapshot price; it is not silently replaced.
export function roundProductChoices(round, products=round.products, quantities={},savedQuantities={}){
  const out=[];
  for(const p of products){
    const group=procurementGroup(round,p.id);
    if(!group){out.push(p);continue;}
    const kept=group.memberIds.filter(id=>((quantities[id]||0)>0||(savedQuantities[id]||0)>0)&&products.some(x=>x.id===id));
    const ids=kept.length?kept:[group.primaryId];
    if(!ids.includes(p.id))continue;
    const labels=group.memberIds.flatMap(id=>{
      const item=products.find(x=>x.id===id)||round.products.find(x=>x.id===id);
      return item?[item.name,item.sourceName,...(item.verifiedImportNames||[])].filter(Boolean):[];
    });
    out.push({...p,verifiedImportNames:[...new Set([...(p.verifiedImportNames||[]),...labels])]});
  }
  return out;
}
export function validateProcurementGroups(round){
  const seen=new Set(),products=new Set(round.products.map(p=>p.id));
  for(const g of round.procurementGroups||[]){
    if(!g.name?.trim()||!g.evidence?.trim()||!Array.isArray(g.memberIds)||g.memberIds.length<2||!g.memberIds.includes(g.primaryId))
      throw Error('発注商品の同一性・確認根拠を確認してください');
    for(const id of g.memberIds){
      if(!products.has(id)||seen.has(id))throw Error('発注商品の参照が不明または重複しています');
      seen.add(id);
    }
    const members=round.products.filter(p=>g.memberIds.includes(p.id));
    if(members.some(a=>members.some(b=>knownDistinctProducts(a,b))))throw Error('確認済みの別商品は統合できません');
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
