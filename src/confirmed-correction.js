import {deliveryTotals} from './commerce.js';
import {validate} from './domain.js';
import {validateProcurementGroups} from './procurement-groups.js';
import {currentSheetGroupPricePlan} from './master-identity.js';
import {linkProcurementGroup,procurementGroup} from './procurement-groups.js';
import {samePack} from './line-import.js';
import {knownDistinctProducts} from './product-names.js';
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
  if(any(['billingReviews','collectionEntries','receivableItems','collectionReconciliations','collectionCredits','collectionCorrections','receivableCorrections','collectionCases'],
      x=>roundRef(x)||claimRef(x.itemId)||claimRef(x.appliedTo)||claimRef(x.targetId))||
    any(['collectionAllocations'],x=>roundRef(x)||x.parts?.some(p=>claimRef(p.itemId))))
    blockers.push('請求・受取・未収・預かり・充当・訂正の記録があります');
  if(any(['supplierPlans','supplierPayments','supplierLegacyPaid','externalCashReceipts','adjustments']))
    blockers.push('仕入代金・現金受渡しの予定または履歴があります');
  return {allowed:blockers.length===0,blockers};
}

// Read-only preview for the narrow, pre-delivery two-ID correction. Reuse
// existing input-stage calculation on a private clone only; never return the
// clone, expose a state transition, or loosen the normal edit/save gates.
export function previewConfirmedGroupCorrection(state,roundId,{oldId,primaryId,name,evidence,priceCorrection=null}){
  const gate=confirmedCorrectionEligibility(state,roundId);
  if(!gate.allowed)throw Error(gate.blockers.join('、'));
  const original=state.rounds.find(r=>r.id===roundId);
  const old=original.products.find(p=>p.id===oldId),primary=original.products.find(p=>p.id===primaryId);
  // Older round snapshots omit the supplier sourceName. Use the retained
  // same-ID source only when the snapshot label/category still match exactly.
  const withSource=p=>{
    const m=state.products.find(x=>x.id===p?.id&&x.name===p.name&&x.category===p.category);
    return p&&!p.sourceName&&m?.sourceName?{...p,sourceName:m.sourceName}:p;
  };
  const oldEvidence=withSource(old),primaryEvidence=withSource(primary);
  if(!old||!primary||oldId===primaryId||old.category!==primary.category||
    !String(name||'').trim()||!String(evidence||'').trim()||
    knownDistinctProducts(old,primary)||
    !samePack(oldEvidence.sourceName||oldEvidence.name,primaryEvidence)||!samePack(primaryEvidence.sourceName||primaryEvidence.name,oldEvidence))
    throw Error('確認済みの同一商品・販売単位・根拠を指定してください');
  const prior=procurementGroup(original,oldId)||procurementGroup(original,primaryId);
  if(prior&&(prior.primaryId!==primaryId||prior.memberIds.length!==2||!prior.memberIds.includes(oldId)))
    throw Error('既存の発注グループと競合しています');
  const draft=structuredClone(state),r=draft.rounds.find(x=>x.id===roundId);
  // This isolated calculation is not the persisted round or a save payload.
  r.status='入力中';r.planned=null;delete r.shortageConfirmation;delete r.shortageReviewComplete;
  if(!prior)linkProcurementGroup(draft,roundId,{name:String(name).trim(),evidence:String(evidence).trim(),primaryId,memberIds:[oldId,primaryId]});
  const before=deliveryTotals(state,original),after=deliveryTotals(draft,r);
  const ids=new Set([oldId,primaryId]);
  const quantities=rows=>Object.fromEntries(['personal','sales','snack','qty','onsite','external','event'].map(k=>[k,rows.reduce((n,x)=>n+x[k],0)]));
  const beforeTarget=before.filter(x=>ids.has(x.id)),afterTarget=after.filter(x=>ids.has(x.id));
  if(!beforeTarget.length||afterTarget.length!==1||afterTarget[0].id!==primaryId||
    !identical(quantities(beforeTarget),quantities(afterTarget))||
    !identical(before.filter(x=>!ids.has(x.id)),after.filter(x=>!ids.has(x.id))))
    throw Error('発注数量・注文区分を再照合してください');
  const plan=priceCorrection?currentSheetGroupPricePlan(draft,roundId,{...priceCorrection,oldId,primaryId}):null;
  const buyers=Object.entries(original.orders).flatMap(([buyerId,o])=>[oldId,primaryId].filter(id=>o.quantities[id]>0).map(productId=>{
    const p=original.products.find(x=>x.id===productId),quantity=o.quantities[productId];
    const afterPrice=plan&&productId===oldId?plan.after:p.price;
    return {buyerId,name:o.name,productId,quantity,beforePrice:p.price,afterPrice,
      delta:afterPrice==null||p.price==null?null:quantity*(afterPrice-p.price),cost:p.cost};
  }));
  return {roundId,status:original.status,group:{primaryId,memberIds:[oldId,primaryId],alreadyLinked:!!prior,name:prior?.name||String(name).trim(),evidence:prior?.evidence||String(evidence).trim()},before:beforeTarget,after:afterTarget,
    quantities:quantities(afterTarget),buyers,price:plan};
}

// Candidate for the first confirmed-stage correction save. The ordinary save
// path must still enforce a fresh workspace revision and the DB transition
// validator (not yet connected). Only callers holding the exact preview and
// explicit confirmation of the reason may invoke this function.
export function applyConfirmedGroupCorrection(state,roundId,options,{expectedPreview,reason,requestId}={}){
  const why=String(reason||'').trim(),id=String(requestId||'').trim();
  if(!why||why.length>500||!id||id.length>100||!expectedPreview)
    throw Error('訂正の確認内容・理由を指定してください');
  if((state.rounds||[]).some(r=>(r.confirmedCorrections||[]).some(x=>x.id===id)))
    throw Error('この訂正は保存済みです。履歴を確認してください');
  const preview=previewConfirmedGroupCorrection(state,roundId,options);
  if(!identical(preview,expectedPreview))throw Error('確認後に訂正対象が変わりました。もう一度確認してください');
  if(preview.group.alreadyLinked&&(!preview.price||preview.price.delta===0))
    throw Error('変更する内容がありません');
  const draft=structuredClone(state);
  const i=draft.rounds.findIndex(r=>r.id===roundId),next=draft.rounds[i],original=state.rounds[i];
  const at=new Date().toISOString();
  if(!preview.group.alreadyLinked){
    const {name,evidence,primaryId,memberIds}=preview.group;
    next.procurementGroups=[...(next.procurementGroups||[]),{name,evidence,primaryId,memberIds}];
    validateProcurementGroups(next);
  }
  if(preview.price&&preview.price.delta!==0){
    const p=next.products.find(x=>x.id===preview.price.productId);
    next.priceCorrections=[...(next.priceCorrections||[]),{id:'confirmed:'+id,productId:p.id,before:p.price,after:preview.price.after,at,reason:why}];
    p.price=preview.price.after;
  }
  // The legacy recursive DB validator reserves the field name price for a
  // numeric value. The audit stores the price plan under its own key.
  const {price:pricePlan,...previewFields}=preview;
  const entry={id,at,kind:'supplier-identity-and-sheet-price',reason:why,preview:structuredClone({...previewFields,pricePlan})};
  next.confirmedCorrections=[...(next.confirmedCorrections||[]),entry];
  // Verify the proposed saved state by reversing exactly the authorized
  // fields. No quantities, costs, IDs, orders, master data or stage changes
  // may be introduced by this candidate.
  const reverse=structuredClone(draft),rev=reverse.rounds[i];
  for(const key of ['procurementGroups','priceCorrections','confirmedCorrections']){
    if(Object.hasOwn(original,key))rev[key]=structuredClone(original[key]);else delete rev[key];
  }
  if(preview.price&&preview.price.delta!==0)
    rev.products.find(x=>x.id===preview.price.productId).price=preview.price.before;
  if(!identical(reverse,state)||!identical(deliveryTotals(draft,next).filter(x=>x.id===preview.group.primaryId),preview.after))
    throw Error('訂正対象以外に変更があります');
  validate(draft);
  state.rounds[i]=next;
  return structuredClone(entry);
}
