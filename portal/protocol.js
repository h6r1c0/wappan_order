// Pure server-side transition. The HTTP adapter must run it inside a
// transaction with catalog/response locks; client-provided time is ignored.
import {categoryState} from './catalog.js';
const err=m=>{throw Error(m)};
const bounded=(s,n)=>typeof s==='string'&&s.trim().length>0&&s.length<=n;
const uuid=s=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
export function submit(portal,body,secretHash,now){
 const c=portal.catalog;
 if(!uuid(body.requestId)||!uuid(body.orderId)||!bounded(body.name,80)||!bounded(secretHash,128)||!Number.isSafeInteger(body.expected))err('入力を確認してください');
 const previous=portal.orders[body.orderId];
 if(previous&&previous.secretHash!==secretHash)err('変更用情報が一致しません');
 const fingerprint=JSON.stringify(body);
 const duplicate=portal.requests[body.requestId];
 if(duplicate){if(duplicate.secretHash!==secretHash||duplicate.fingerprint!==fingerprint)err('送信識別情報が重複しています');return structuredClone(duplicate.receipt);}
 if(body.catalogId!==c.id||body.version!==c.version)err('商品情報が更新されました。再確認してください');
 if((previous?.revision||0)!==body.expected)err('注文が更新されました。最新の受付内容を確認してください');
 if(previous&&previous.name!==body.name)err('受付済みの注文者名は変更できません');
 if(!body.changes||Object.getPrototypeOf(body.changes)!==Object.prototype||!Object.keys(body.changes).length)err('変更するカテゴリーを選んでください');
 const sections=structuredClone(previous?.sections||{});
 for(const [id,change] of Object.entries(body.changes)){
  const cat=c.categories.find(x=>x.id===id);
  if(!cat||categoryState(cat,now)!=='open')err('受付終了・発注済みのカテゴリーです');
  if(!change||typeof change.pause!=='boolean'||!Array.isArray(change.lines)||change.lines.length>200||typeof change.note!=='string'||change.note.length>500)err('注文内容を確認してください');
  const found=new Set(),lines=change.lines.map(x=>{
   const p=c.products.find(p=>p.id===x.id&&p.category===id);
   if(!p||found.has(x.id)||!Number.isSafeInteger(x.qty)||x.qty<1||x.qty>99)err('商品・数量を確認してください');found.add(x.id);
   const old=previous?.sections[id]?.lines.find(l=>l.id===p.id);
   if(old&&(old.price!==p.price||old.wish!==p.wish||JSON.stringify(old.pack)!==JSON.stringify(p.pack))){
    if(old.qty!==x.qty)err('受付済み商品の価格・包装が変わりました。係にご相談ください');
    return structuredClone(old);
   }
   return {id:p.id,name:p.name,pack:p.pack,unitLabel:p.unitLabel,price:p.price,wish:p.wish,qty:x.qty};
  });
  sections[id]={category:id,lines,pause:change.pause,note:change.note,version:c.version,updatedAt:new Date(now).toISOString()};
 }
 if(!previous&&!Object.values(sections).some(x=>x.lines.length||x.pause||x.note.trim()))err('商品または休止を選んでください');
 const rev=(previous?.revision||0)+1;
 const receipt={orderId:body.orderId,name:body.name,revision:rev,roundId:c.roundId,date:c.date,sections,acceptedAt:new Date(now).toISOString()};
 portal.orders[body.orderId]={...receipt,secretHash};
 portal.requests[body.requestId]={secretHash,fingerprint,receipt:structuredClone(receipt)};
 portal.history.push(structuredClone(receipt));
 return receipt;
}
export function ownReceipt(portal,id,hash){
 const r=portal.orders[id];if(!uuid(id)||!r||r.secretHash!==hash)err('受付情報が見つかりません');
 const {secretHash,...receipt}=r;return structuredClone(receipt);
}
export function responseBatch(portal,category,now){
 const c=portal.catalog,cat=c.categories.find(x=>x.id===category);
 if(!cat||categoryState(cat,now)!=='closed')err('受付終了後・発注前のカテゴリーを指定してください');
 return {catalogId:c.id,roundId:c.roundId,category,catalogVersion:c.version,
  responses:Object.values(portal.orders).filter(r=>r.sections[category]).map(r=>({orderId:r.orderId,revision:r.revision,name:r.name,section:structuredClone(r.sections[category])}))};
}
