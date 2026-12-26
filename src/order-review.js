import {procurementMembers} from './procurement-groups.js';
import {salesOrderQuantities,salesCutQuantities,setSalesOrderQuantities,snackOrderQuantities,setSnackOrderQuantities} from './commerce.js';
export const orderReviewAllowed=(s,r)=>r.status==='入力中'&&r.planned==null&&r.invoice==null&&!r.shortageConfirmation&&!r.shortages?.length&&
  !(s.billingReviews||[]).some(x=>x.roundId===r.id)&&!(s.collectionEntries||[]).some(x=>x.roundId===r.id)&&
  !(s.collectionAllocations||[]).some(x=>x.parts?.some(p=>String(p.itemId||'').startsWith('round:'+r.id+':')))&&
  !(s.collectionCredits||[]).some(x=>String(x.appliedTo||'').startsWith('round:'+r.id+':'))&&
  !(s.sales||[]).some(x=>!x.void&&s.stocks.some(st=>st.roundId===r.id&&st.id===x.stockId))&&
  !(s.supplierDispatches||[]).some(x=>x.roundId===r.id&&['sent','accepted'].includes(x.status))&&
  !(s.orderTransfers||[]).some(x=>x.sourceRoundId===r.id||x.destinationRoundId===r.id);
export function reviewQuantity(s,r,kind,id,buyerId){
  if(kind==='personal')return r.orders[buyerId]?.quantities[id]||0;
  if(kind==='sales')return salesOrderQuantities(s,r.id)[id]||0;
  if(kind==='snack')return snackOrderQuantities(s,r.id)[id]||0;
  throw Error('変更する注文区分を選んでください');
}
export function changeReviewQuantity(s,roundId,{kind,productId,buyerId,previous,quantity}){
  const r=s.rounds.find(r=>r.id===roundId),p=r?.products.find(p=>p.id===productId);
  if(!p||!orderReviewAllowed(s,r))throw Error('確定済み・精算済みの注文は通常の数量訂正では変更できません');
  if(!Number.isSafeInteger(quantity)||quantity<0||quantity>100000000)throw Error('変更後の数量を確認してください');
  if(reviewQuantity(s,r,kind,productId,buyerId)!==previous)throw Error('注文数量が変わりました。再度確認してください');
  if(quantity===previous)return;
  if(previous===0&&quantity>0&&procurementMembers(r,productId).some(id=>id!==productId&&reviewQuantity(s,r,kind,id,buyerId)>0))throw Error('同一商品として保存された元の注文数量を変更してください');
  if(kind==='personal'){
    const buyer=s.buyers.find(b=>b.id===buyerId&&(!b.testOnly||r.test));
    if(!buyer)throw Error('購入者を選んでください');
    const old=r.orders[buyerId];
    if((old?.cutQuantities?.[productId]||0)>quantity)throw Error('カット数量を含む注文は個人注文画面で訂正してください');
    const order=old||{name:buyer.name,quantities:{}};
    order.quantities[productId]=quantity;r.orders[buyerId]=order;
  }else if(kind==='sales'){
    if(quantity<(salesCutQuantities(s,r.id)[productId]||0))throw Error('カット数量を含む注文は販売用画面で訂正してください');
    setSalesOrderQuantities(s,roundId,{...salesOrderQuantities(s,roundId),[productId]:quantity});
  }else if(kind==='snack'){
    const events=s.events.filter(e=>e.roundId===roundId);
    if(events.length>1||events.some(e=>e.billing||e.snackDraft||e.lines.some(l=>l.used||l.sourceStockId)))throw Error('おやつの用途・複数イベントがある場合はおやつ用画面で訂正してください');
    setSnackOrderQuantities(s,roundId,{...snackOrderQuantities(s,roundId),[productId]:quantity});
  }
}
