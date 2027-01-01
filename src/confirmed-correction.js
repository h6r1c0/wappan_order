// Read-only gate for a future, explicitly approved correction after order
// confirmation. This does not enable normal editing, or allow any save.
// Keep even voided downstream records as evidence of a completed operation.
const canonical=value=>{
  if(Array.isArray(value))return value.map(canonical);
  if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
  return value;
};
const identical=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));

export function confirmedCorrectionEligibility(state,roundId){
  const rounds=(state.rounds||[]).filter(r=>r.id===roundId);
  if(rounds.length!==1)return {allowed:false,blockers:['注文回を特定できません']};
  const r=rounds[0],blockers=[];
  if(r.status!=='注文確定'||r.invoice!=null||r.collectionClosedAt||r.collectionClose)
    blockers.push('注文確定・納品未処理の段階ではありません');
  if(!r.planned||!identical(r.orders,r.planned))
    blockers.push('確定した個人注文と現在の注文が一致しません');
  if(r.shortageConfirmation!=='none'||r.shortageReviewComplete!==true||r.shortages?.length)
    blockers.push('欠品なしの確認が完了していません');
  const tiedStock=(state.stocks||[]).filter(st=>st.roundId===roundId);
  const stockIds=new Set(tiedStock.map(st=>st.id));
  const events=(state.events||[]).filter(e=>e.roundId===roundId);
  if(Object.values(r.orders||{}).some(o=>o.deliveredQuantities||o.transferredQuantities)||
    tiedStock.some(st=>st.receivedQty!=null||st.sourceStockId||st.sourceOrderTransferId)||
    (state.stocks||[]).some(st=>stockIds.has(st.sourceStockId))||
    events.some(e=>e.billing||e.snackDraft||e.lines?.some(l=>l.receivedQty!=null||l.used>0||l.sourceStockId))||
    (state.events||[]).some(e=>e.lines?.some(l=>stockIds.has(l.sourceStockId)))||
    (state.orderTransfers||[]).some(x=>x.sourceRoundId===roundId||x.destinationRoundId===roundId))
    blockers.push('納品・使用・欠品配分・振替の記録があります');
  const roundRef=x=>[x.roundId,x.chargeRoundId,x.sourceRoundId,x.destinationRoundId].includes(roundId);
  const claimRef=id=>typeof id==='string'&&id.startsWith('round:'+roundId+':');
  const any=(keys,predicate=roundRef)=>keys.some(k=>(state[k]||[]).some(predicate));
  if(any(['supplierDispatches']))blockers.push('発注書の送付・変更履歴があります');
  if(any(['sales'],x=>roundRef(x)||stockIds.has(x.stockId))||
    any(['bundleSales'],x=>roundRef(x)||x.components?.some(c=>stockIds.has(c.stockId)))||
    any(['otherSales'],x=>roundRef(x)||(x.date===r.date&&x.test===r.test)||x.allocations?.some(roundRef))||
    any(['externalAllocationBatches','salesPasteBatches']))
    blockers.push('販売・振り分けの記録があります');
  if(any(['billingReviews','collectionEntries','receivableItems','collectionReconciliations','collectionCredits','collectionCorrections','receivableCorrections'],
      x=>roundRef(x)||claimRef(x.itemId)||claimRef(x.appliedTo)||claimRef(x.targetId))||
    any(['collectionAllocations'],x=>roundRef(x)||x.parts?.some(p=>claimRef(p.itemId))))
    blockers.push('請求・受取・未収・預かり・充当・訂正の記録があります');
  if(any(['supplierPlans','supplierPayments','supplierLegacyPaid','externalCashReceipts','adjustments']))
    blockers.push('仕入代金・現金受渡しの予定または履歴があります');
  return {allowed:blockers.length===0,blockers};
}
