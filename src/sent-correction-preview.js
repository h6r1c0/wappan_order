// Isolated, read-only stage candidate. This is not authorization to change
// confirmed orders, send a fax, recognize a reduction, or change a claim.
import {confirmedCorrectionEligibility} from './confirmed-correction.js';
import {deliveryTotals} from './commerce.js';
import {neededLines,pendingDispatchReduction} from './supplier-order.js';
import {procurementGroup} from './procurement-groups.js';
export function previewSentPersonalCorrection(state,roundId,{buyerId,productId,quantity,expectedQuantity}){
 const round=state.rounds.find(r=>r.id===roundId);
 const dispatches=(state.supplierDispatches||[]).filter(d=>d.roundId===roundId);
 if(!round||!dispatches.length)throw Error('対象の発注書送付履歴を確認してください');
 // Only this read-only calculation may bypass the pre-FAX gate; all other
 // completed operations remain blockers. No modified state is returned.
 const gate=confirmedCorrectionEligibility({...state,supplierDispatches:(state.supplierDispatches||[]).filter(d=>d.roundId!==roundId)},roundId);
 if(!gate.allowed)throw Error(gate.blockers.join('、'));
 const order=round.orders[buyerId],product=round.products.find(p=>p.id===productId),old=order?.quantities[productId];
 if(!order||!product||!Number.isSafeInteger(old)||old<0||old!==expectedQuantity||!Number.isSafeInteger(quantity)||quantity<0||quantity>100000000||quantity===old||!Number.isSafeInteger(product.price)||product.price<0)
  throw Error('購入者・販売単位・数量・当月単価を確認してください');
 if((order.cutQuantities?.[productId]||0)>0||product.cutSupported||product.name.includes('食パン'))throw Error('スライス内訳の訂正は別途確認してください');
 const key=procurementGroup(round,productId)?.primaryId||productId;
 const related=dispatches.flatMap(d=>(d.lines||[]).filter(l=>(procurementGroup(round,l.productId)?.primaryId||l.productId)===key).map(l=>({doc:d,line:l})));
 if(!related.length||related.some(({doc,line})=>doc.status!=='sent'||line.productId!==key||!Number.isSafeInteger(line.qty)||!Number.isSafeInteger(line.slicedQty)||line.slicedQty!==0))
  throw Error('発注済み商品ID・通常包装・送付記録を確認してください');
 const pending=pendingDispatchReduction(state,round,productId);
 const requested=structuredClone(round);requested.orders[buyerId].quantities[productId]=quantity;
 const total=r=>deliveryTotals(state,r).find(x=>x.id===key)?.qty||0;
 const need=r=>neededLines(state,r).find(x=>x.id===key);
 const before=total(round),after=total(requested),diff=need(requested)?.qty||0;
 return {roundId,buyerId,productId,quantityBefore:old,quantityRequested:quantity,
  totalBefore:before,totalRequested:after,unitPrice:product.price,plannedClaimDelta:(quantity-old)*product.price,
  sentQuantity:after-diff,additionalOrReduction:diff,pendingReductionIds:pending,
  action:pending.length?'仕入先の減数回答を確認':diff<0?'減数・取消の可否確認':diff>0?'追加発注の可否確認':'既送付数量との差なし',
  dispatchIds:[...new Set(related.map(x=>x.doc.id))]};
}
