// Isolated save orchestration. No backend configured here. Callers must
// supply the read/write functions of the isolated DB with the draft SQL gate.
import {applyConfirmedGroupCorrection} from './confirmed-correction.js';
const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
const eq=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
function saved(latest,intent){
 const rows=(latest.state.rounds||[]).flatMap(r=>(r.confirmedCorrections||[]).filter(x=>x.id===intent.requestId).map(entry=>({roundId:r.id,entry})));
 if(!rows.length)return null;
 const {price:pricePlan,...fields}=intent.expectedPreview;
 const row=rows[0];
 if(rows.length!==1||row.roundId!==intent.roundId||row.entry.kind!=='supplier-identity-and-sheet-price'||row.entry.reason!==intent.reason.trim()||!eq(row.entry.preview,{...fields,pricePlan}))
  throw Error('同じ訂正IDの記録が一致しません。再保存せず確認してください');
 return {state:latest.state,revision:latest.revision,entry:row.entry};
}
const readFailure=()=>Object.assign(Error('訂正の保存結果を確認できません。同じ訂正IDで再照合してください。'),{uncertain:true});
export async function saveConfirmedCorrection({read,write},intent){
 if(!intent||!Number.isSafeInteger(intent.expectedRevision)||!intent.expectedPreview||typeof intent.reason!=='string'||!intent.reason.trim()||typeof intent.requestId!=='string'||!intent.requestId.trim())
  throw Error('訂正の確認内容・理由を指定してください');
 let latest;
 try{latest=await read();}catch{throw readFailure();}
 const existing=saved(latest,intent);if(existing)return existing;
 if(latest.revision!==intent.expectedRevision)throw Object.assign(Error('共有データが更新されました。最新の内訳を再確認してください。'),{conflict:true});
 const next=structuredClone(latest.state);
 applyConfirmedGroupCorrection(next,intent.roundId,intent.options,{expectedPreview:intent.expectedPreview,reason:intent.reason,requestId:intent.requestId});
 let error;
 try{await write(latest.revision,next,'隔離：確定後の訂正');}catch(e){error=e;}
 // A network response alone is never proof of a save or failure.
 // Re-read and reconcile the immutable ID and exact preview; no auto-rebase.
 try{latest=await read();}catch{throw readFailure();}
 const result=saved(latest,intent);if(result)return result;
 if(latest.revision!==intent.expectedRevision)throw Object.assign(Error('共有データが更新されました。訂正は照合できていません。最新の内訳を確認してください。'),{conflict:true});
 if(error)throw Error('訂正は保存されていません。同じ確認内容から再試行できます。');
 throw readFailure();
}
