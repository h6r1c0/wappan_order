// Staff-only candidate. Existing accounting is untouched until an explicit
// batch confirmation on a fresh workspace revision. No RPC or live connection.
import {normalize,validate} from '../src/domain.js';
import {orderReviewAllowed} from '../src/order-review.js';
import {packSpec,neededLines,supplierLineKind} from '../src/supplier-order.js';
import {procurementGroup} from '../src/procurement-groups.js';
const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const samePack=(p,line)=>eq(packSpec(p.sourceName||p.name),line.pack);
const cleanName=s=>normalize(s||'');
export function fixedSnapshot(state,round,catalog){
 // Kept on staff side only, at publication. If fixed template is not known to
 // have been applied at round creation, pause requires individual review.
 return Object.fromEntries(state.buyers.filter(b=>b.active&&!b.testOnly).map(b=>[b.id,
  Object.fromEntries((b.fixed||[]).filter(f=>round.products.some(p=>p.id===f.productId)&&catalog.products.some(p=>p.id===f.productId)).map(f=>[f.productId,{qty:f.qty,category:catalog.products.find(p=>p.id===f.productId).category,initialQty:round.orders[b.id]?.quantities[f.productId]||0}]))]));
}
export function previewBatch(state,batch,catalog,{mapping={},pauseVerified=[],fixed={},approveWishes=[]}={}){
 const r=state.rounds.find(r=>r.id===batch.roundId);
 if(!r||r.id!==catalog.roundId||batch.catalogId!==catalog.id||!catalog.categories.some(c=>c.id===batch.category))throw Error('対象回・受付データを確認してください');
 const otherSent=(state.supplierDispatches||[]).filter(x=>x.roundId===r.id&&['sent','accepted'].includes(x.status));
 // Reuse every normal stage guard; only ignore explicitly distinct dispatches.
 // Legacy or seasonal/ambiguous dispatch record is a blocker.
 if(otherSent.some(d=>!['bread','sweets'].includes(d.kind)||d.kind===batch.category||
  d.lines?.some(l=>{const p=catalog.products.find(p=>p.id===l.productId);return p ? p.category===batch.category : (r.products.find(x=>x.id===l.productId)?.category==='焼き菓子'?'sweets':'bread')!==d.kind;})))throw Error('送付済みまたは発注区分未確認です');
 const gateState={...state,supplierDispatches:(state.supplierDispatches||[]).filter(d=>!otherSent.includes(d))};
 if(!orderReviewAllowed(gateState,r))throw Error('確定済み・納品後の取り込みは訂正経路で確認してください');
 const prior=state.portalImports||[],changes=[],held=[],proposals=[],seen=new Set();
 const allNames=new Map();
 for(const x of batch.responses){const key=cleanName(x.name);allNames.set(key,(allNames.get(key)||0)+1);}
 for(const x of batch.responses){
  try{
   if(!x.orderId||seen.has(x.orderId)||!Number.isSafeInteger(x.revision)||x.section?.category!==batch.category)throw Error('回答識別情報が不正です');
   seen.add(x.orderId);
   const prev=prior.find(y=>y.roundId===r.id&&y.category===batch.category&&y.orderId===x.orderId);
   if(prev&&x.revision<prev.revision)throw Error('古い回答です');
   const unchanged=prev&&eq(prev.section,x.section);
   const newlyApproved=unchanged&&x.section.lines.some(l=>approveWishes.includes(x.orderId+':'+l.id)&&!prev.applied?.[l.id]);
   if(unchanged&&!newlyApproved)continue;
   if(prev&&!unchanged&&x.revision===prev.revision)throw Error('同一revisionの回答内容が異なります');
   const candidates=state.buyers.filter(b=>b.active&&!b.testOnly&&cleanName(b.name)===cleanName(x.name));
   const buyer=state.buyers.find(b=>b.id===(mapping[x.orderId]|| (candidates.length===1?candidates[0].id:null))&&b.active&&!b.testOnly);
   if(!buyer||prev&&buyer.id!==prev.buyerId)throw Error('既存購入者との対応を確認してください');
   // Separate submissions may be valid additional orders; do not silently
   // merge. Require explicit staff selection on every duplicate candidate.
   if((allNames.get(cleanName(x.name))>1||prior.some(y=>y.roundId===r.id&&y.category===batch.category&&y.buyerId===buyer.id&&y.orderId!==x.orderId))&&!mapping[x.orderId])throw Error('別の回答があります。追加注文か確認してください');
   if(x.section.pause||prev?.section.pause){
    if(!pauseVerified.includes(x.orderId))throw Error('氏名だけでは定期注文の本人確認になりません。休止・取消を係で照合してください');
    if(!fixed[buyer.id])throw Error('注文回作成時の定期注文を確認してください');
    if(proposals.some(y=>y.buyerId===buyer.id)||prior.some(y=>y.buyerId===buyer.id&&y.category===batch.category&&y.roundId===r.id&&y.orderId!==x.orderId&&y.section.pause))throw Error('同じ購入者の複数休止回答を確認してください');
   }
   const lines=new Map(),wishes=[];
   for(const l of x.section.lines){
    if(lines.has(l.id)||!Number.isSafeInteger(l.qty)||l.qty<1||l.qty>99)throw Error('商品数量を確認してください');
    const pub=catalog.products.find(p=>p.id===l.id&&p.category===batch.category),p=r.products.find(p=>p.id===l.id);
    if(!pub||!eq(l.pack,pub.pack))throw Error('商品・包装単位を確認してください');
    if(l.wish||pub.wish){wishes.push(l);if(!approveWishes.includes(x.orderId+':'+l.id)&&!(prev?.applied?.[l.id]&&prev.section.lines.some(old=>old.id===l.id&&eq(old,l))))continue;}
    if(!p||p.price!==l.price||!samePack(p,l)||p.price==null||procurementGroup(r,p.id)?.primaryId&&procurementGroup(r,p.id).primaryId!==p.id)throw Error('現在の注文回の商品・単価・包装と一致しません');
    lines.set(l.id,l.qty);
   }
   // Previous applied contribution, not whole buyer order. Keep manual/paste.
   const delta=new Map();for(const [id,q] of Object.entries(prev?.applied||{}))delta.set(id,-q);
   for(const [id,q] of lines)delta.set(id,(delta.get(id)||0)+q);
   const fixedChanges={};
   if(!!prev?.section.pause!==x.section.pause){
    for(const [id,f] of Object.entries(fixed[buyer.id]||{}))if(f.category===batch.category&&f.qty>0){
     const current=r.orders[buyer.id]?.quantities[id]||0;
     const imported=prior.filter(y=>y.roundId===r.id&&y.category===batch.category&&y.buyerId===buyer.id).reduce((sum,y)=>sum+(y.applied?.[id]||0),0);
     const previousPause=prev?.fixedChanges?.[id]||0;
     if(f.initialQty!==f.qty||current!==f.initialQty+imported+previousPause)throw Error('定期分と手入力の区別を確認してください');
     const amount=x.section.pause?-f.qty:f.qty;delta.set(id,(delta.get(id)||0)+amount);fixedChanges[id]=x.section.pause?-f.qty:0;
    }
   }else Object.assign(fixedChanges,prev?.fixedChanges||{});
   const updates=[...delta].filter(([,q])=>q!==0).map(([id,q])=>{
    const old=r.orders[buyer.id]?.quantities[id]||0;
    if(old+q<0||(r.orders[buyer.id]?.cutQuantities?.[id]||0)>old+q)throw Error('手入力・カット数量との競合を確認してください');
    if(prev&&((q<0&&prev.after?.[id]!==old)||old<(prev.applied?.[id]||0)))throw Error('取り込み後に手入力で変更された可能性があります');
    if(changes.some(c=>c.buyerId===buyer.id&&c.id===id))throw Error('同商品への複数回答を別々に確認してください');
    return {buyerId:buyer.id,id,before:old,after:old+q};
   });
   changes.push(...updates);proposals.push({roundId:r.id,category:batch.category,orderId:x.orderId,revision:x.revision,buyerId:buyer.id,name:buyer.name,section:structuredClone(x.section),applied:Object.fromEntries(lines),fixedChanges,wishes,after:{...prev?.after,...Object.fromEntries(updates.map(u=>[u.id,u.after]))}});
  }catch(e){held.push({orderId:x.orderId,name:x.name,reason:e.message});}
 }
 return {roundId:r.id,category:batch.category,changes,proposals,held};
}
export function applyBatch(state,batch,catalog,options,expectedPreview){
 const latest=previewBatch(state,batch,catalog,options);
 if(!eq(latest,expectedPreview))throw Error('確認後に注文が変更されました');
 const next=structuredClone(state),r=next.rounds.find(x=>x.id===batch.roundId);
 for(const c of latest.changes){
  const buyer=next.buyers.find(b=>b.id===c.buyerId);
  const o=r.orders[c.buyerId]??={name:buyer.name,quantities:{}};
  o.quantities[c.id]=c.after;
 }
 const history=next.portalImportHistory??=[];
 for(const p of latest.proposals){
  next.portalImports=(next.portalImports||[]).filter(x=>!(x.roundId===p.roundId&&x.category===p.category&&x.orderId===p.orderId));
  next.portalImports.push(p);history.push(structuredClone(p));
 }
 validate(next);
 return next;
}
export const faxPreview=(s,r)=>neededLines(s,r).map(x=>({productId:x.id,name:x.name,category:supplierLineKind(s,r,x),quantity:x.qty}));
