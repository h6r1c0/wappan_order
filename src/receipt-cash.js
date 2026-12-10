import {collectionDueItems,effectiveCollectionState,uid,integer,today} from './domain.js';
import {receiveCollection,correctCollectionRecord} from './collection-workflow.js';
import {equalValue} from './structural-equality.js';
const sum=xs=>xs.reduce((n,x)=>n+x,0);
// Change the recorded amount of one real receipt without adding a second cash
// event. The original remains as a corrected historical record. Its known
// invoice is retained; any excess is an explicit credit or pending refund.
export function correctReceivedCash(state,entryId,amount,{reason,heldPurpose,requestId}={}){
 integer(amount,'訂正後の実際受取額',true);
 const original=(state.collectionEntries||[]).find(x=>x.id===entryId&&x.received>0);
 if(!original||!reason?.trim()||!['credit','refund-pending'].includes(heldPurpose))throw Error('元の受取・訂正理由・残額の扱いを確認してください');
 const key=`correct-receipt:${entryId}`;
 const prior=(state.collectionCorrections||[]).find(x=>x.kind==='collectionEntries'&&x.targetId===entryId);
 if(prior){
  const entry=(state.collectionEntries||[]).find(x=>x.requestId===key);
  const allocation=(state.collectionAllocations||[]).find(x=>x.entryId===entry?.id);
  if(prior.reason!==reason||entry?.received!==amount||amount>0&&allocation?.heldPurpose!==heldPurpose||amount===0&&entry)throw Error('この受取は異なる内容で訂正済みです');
  return {entry:entry||null,applied:sum(allocation?.parts?.map(x=>x.amount)||[]),held:allocation?.held||0};
 }
 if(amount===original.received)throw Error('受取額が変わっていません。充当先だけを変える場合は受取済み現金の使い道を変更してください');
 const oldAllocation=(state.collectionAllocations||[]).find(x=>x.entryId===entryId);
 if((oldAllocation?.parts?.length||0)>1)throw Error('複数の請求に充当済みです。各請求への訂正後の金額を確認してください');
 if(original.itemId&&oldAllocation?.parts?.length===1&&oldAllocation.parts[0].itemId!==original.itemId)throw Error('元の受取と充当先が一致しません');
 if((state.collectionEntries||[]).some(x=>x.sourceReceiptId===entryId&&x.received<0&&
  !(state.collectionCorrections||[]).some(c=>c.kind==='collectionEntries'&&c.targetId===x.id)))throw Error('この受取から実際に返金済みです。返金履歴と訂正額を先に照合してください');
 const targetId=original.itemId||oldAllocation?.parts?.length===1&&oldAllocation.parts[0].itemId||null;
 correctCollectionRecord(state,'collectionEntries',entryId,reason);
 if(!amount)return {entry:null,applied:0,held:0};
 const target=targetId&&collectionDueItems(state,original.roundId,original.buyerId).items.find(x=>x.id===targetId);
 if(targetId&&!target)throw Error('元の請求先が見つかりません。訂正内容を確認してください');
 const applied=target?Math.min(amount,target.balance):0;
 // This is a replacement fact for the corrected receipt, not a new receipt
 // action: do not resolve unrelated pending cases or infer another claim.
 const entry={id:uid(),roundId:original.roundId,buyerId:original.buyerId,date:original.date,
  received:amount,adjustment:0,note:`元の受取額を訂正：${reason}`,reason,requestId:key};
 state.collectionEntries.push(entry);
 allocateReceivedCash(state,entry.id,applied?[{itemId:targetId,amount:applied}]:[],
  {heldPurpose,reason:`元の受取額を訂正：${reason}`,requestId:requestId||`allocation:${key}`});
 return {entry,applied,held:amount-applied};
}
export function collectionCashLedger(state,roundId,buyerId){
 const target=state.rounds.find(r=>r.id===roundId);
 if(!target)throw Error('注文回を確認してください');
 const rounds=state.rounds.filter(r=>r.test===target.test||r.collectionLive).sort((a,b)=>a.date.localeCompare(b.date)||a.id.localeCompare(b.id));
 const ids=new Set(rounds.map(r=>r.id)),active=effectiveCollectionState(state).collectionEntries.filter(x=>x.buyerId===buyerId&&ids.has(x.roundId));
 const latest=rounds.at(-1),due=collectionDueItems(state,latest.id,buyerId);
 const refunds=active.filter(x=>x.received<0),unlinkedRefund=refunds.some(x=>!x.sourceReceiptId);
 const receipts=active.filter(x=>x.received>0).map(entry=>{
  const allocation=(state.collectionAllocations||[]).find(a=>a.entryId===entry.id);
  const parts=due.appliedByReceipt?.[entry.id]||[];
  const allocated=sum(parts.map(p=>p.amount));
  const refunded=sum(refunds.filter(x=>x.sourceReceiptId===entry.id).map(x=>-x.received));
  const remaining=Math.max(0,entry.received-allocated-refunded);
  return {entry,allocation,parts,allocated,refunded,remaining,refundPending:allocation?.heldPurpose==='refund-pending'?remaining:0};
 });
 return {receipts,received:sum(receipts.map(x=>x.entry.received)),allocated:sum(receipts.map(x=>x.allocated)),
  refunded:sum(refunds.map(x=>-x.received)),refundPending:sum(receipts.map(x=>x.refundPending)),
  remaining:Math.max(0,sum(receipts.map(x=>x.remaining))-sum(refunds.filter(x=>!x.sourceReceiptId).map(x=>-x.received))),
  availableForAllocation:sum(receipts.filter(x=>x.allocation?.heldPurpose!=='refund-pending').map(x=>x.remaining)),
  unlinkedRefund,claims:due.items.filter(x=>x.balance>0),latestRoundId:latest.id};
}
// The cash fact and its unambiguous destination are saved in one workspace
// revision. Other receipts retain the existing explicit allocation workflow.
export function receiveCashWithKnownClaim(state,options){
 const {roundId,buyerId,received,reason}=options;
 const due=collectionDueItems(state,roundId,buyerId);
 const claims=due.items.filter(x=>x.balance>0);
 const known=received>0&&reason==='多く受け取ったので次回へ預かる'&&
  claims.length===1&&received>claims[0].balance&&!due.held&&!due.unallocated&&!options.itemId;
 const entry=receiveCollection(state,options);
 if(known){
  allocateReceivedCash(state,entry.id,[{itemId:claims[0].id,amount:claims[0].balance}],
    {heldPurpose:'credit',reason:'受取時に唯一の未収へ充当し、超過分を預かり'});
 }
 return {entry,applied:known?claims[0].balance:0,held:known?received-claims[0].balance:0};
}
export function allocateReceivedCash(state,entryId,parts,{heldPurpose='refund-pending',reason='受取済み現金の充当先と残額を確認',requestId}={}){
 const entry=effectiveCollectionState(state).collectionEntries.find(e=>e.id===entryId&&e.received>0);
 if(!entry)throw Error('有効な受取済み現金を選んでください');
 if(entry.adjustment)throw Error('債権調整を含む旧受取です。調整と現金の内訳を先に照合してください');
 const old=(state.collectionAllocations||[]).find(a=>a.entryId===entryId);
 if(requestId&&old?.requestId===requestId){if(!equalValue(old.parts,parts)||old.heldPurpose!==heldPurpose)throw Error('同じ操作番号の内容が変わっています');return old;}
 if(!Array.isArray(parts)||new Set(parts.map(p=>p.itemId)).size!==parts.length||!['credit','refund-pending'].includes(heldPurpose)||!reason.trim())throw Error('充当先・残額の扱い・理由を確認してください');
 const total=sum(parts.map(p=>p.amount)),held=entry.received-total;
 if(held<0||parts.some(p=>!Number.isSafeInteger(p.amount)||p.amount<=0))throw Error('充当額は受取総額以下にしてください');
 const ledger=collectionCashLedger(state,entry.roundId,entry.buyerId);
 if(ledger.unlinkedRefund)throw Error('元の受取先が未確認の返金履歴を先に確認してください');
 const actualRefund=ledger.receipts.find(x=>x.entry.id===entryId)?.refunded||0;
 if(held<actualRefund)throw Error('すでに実際に返した金額を請求へ再利用できません');
 const probe={...state,collectionEntries:state.collectionEntries.filter(e=>e.id!==entryId&&e.sourceReceiptId!==entryId),collectionAllocations:(state.collectionAllocations||[]).filter(a=>a.entryId!==entryId)};
 const available=collectionDueItems(probe,ledger.latestRoundId,entry.buyerId).items;
 for(const part of parts){const item=available.find(x=>x.id===part.itemId);if(!item||part.amount>item.balance)throw Error('請求の残額を超える充当はできません');}
 const updated={id:old?.id||uid(),entryId,roundId:entry.roundId,buyerId:entry.buyerId,parts:parts.map(p=>({...p})),held,heldPurpose,reason,at:new Date().toISOString(),requestId:requestId||uid()};
 if(old){
  if(equalValue(old.parts,updated.parts)&&old.held===held&&old.heldPurpose===heldPurpose)return old;
  updated.history=[...(old.history||[]),{...old,history:undefined}];Object.assign(old,updated);return old;
 }
 (state.collectionAllocations??=[]).push(updated);return updated;
}
export function refundReceivedCash(state,entryId,{amount,date=today(),requestId=uid(),note='実際に返金した'}={}){
 integer(amount,'実際に返した金額');
 const entry=effectiveCollectionState(state).collectionEntries.find(e=>e.id===entryId&&e.received>0);
 if(!entry||amount<=0||!/^\d{4}-\d{2}-\d{2}$/.test(date))throw Error('返金元・実際の返金日と金額を確認してください');
 const prior=state.collectionEntries.find(e=>e.requestId===requestId);if(prior){if(prior.sourceReceiptId!==entryId||prior.received!==-amount||prior.date!==date)throw Error('同じ操作番号の内容が変わっています');return prior;}
 const ledger=collectionCashLedger(state,entry.roundId,entry.buyerId),cash=ledger.receipts.find(x=>x.entry.id===entryId);
 if(ledger.unlinkedRefund||!cash||amount>cash.remaining)throw Error('返金できる未充当の現金を超えています');
 const refund={id:uid(),roundId:entry.roundId,buyerId:entry.buyerId,received:-amount,adjustment:0,reason:'返金がある',note,date,sourceReceiptId:entryId,requestId,at:new Date().toISOString()};
 state.collectionEntries.push(refund);return refund;
}
