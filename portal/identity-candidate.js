// Isolated provider-independent candidate. Never mount on the public demo.
// Trusted staff supplies an opaque subject and display name. No accounting DB
// access, roster endpoint, or client-supplied buyer identity.
import {submit,ownReceipt,responseBatch} from './protocol.js';
const fail=m=>{throw Error(m)};
const token=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const opaque=s=>typeof s==='string'&&/^[a-f0-9-]{36}$/.test(s);
const random=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,'0')).join('');
const digest=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),x=>x.toString(16).padStart(2,'0')).join('');
const authError=()=>fail('受付情報を確認できません');
const validTime=n=>Number.isSafeInteger(n);
export function identityState(portal){
 return {portal:structuredClone(portal),identities:{},sync:'ready'};
}
// Authenticated staff boundary is required, separate from buyer HTTP route.
// The expected generation prevents accidental replacement by stale staff UI.
export async function issueIdentity(state,{subject,name,expectedGeneration=0,now,ttl=86400000}){
 if(!opaque(subject)||typeof name!=='string'||!name.trim()||name.length>80||!validTime(now)||!Number.isSafeInteger(ttl)||ttl<1||ttl>7*86400000)fail('登録条件を確認してください');
 const old=state.identities[subject];
 if((old?.generation||0)!==expectedGeneration||old&&old.name!==name)fail('登録状態を再確認してください');
 const invite=random();
 state.identities[subject]={subject,name,roundId:state.portal.catalog.roundId,
  generation:expectedGeneration+1,orderId:old?.orderId||crypto.randomUUID(),ownerHash:old?.ownerHash||await digest(random()),
  inviteHash:await digest(invite),expires:now+ttl,deviceHash:null};
 return {subject,invite,generation:expectedGeneration+1,expires:now+ttl};
}
export function revokeIdentity(state,{subject,expectedGeneration}){
 const old=state.identities[subject];if(!old||old.generation!==expectedGeneration)fail('登録状態を再確認してください');
 old.generation++;old.inviteHash=null;old.deviceHash=null;old.expires=0;
 return {generation:old.generation};
}
export async function activateIdentity(state,{subject,invite,device,now}){
 if(!opaque(subject)||!token(invite)||!token(device)||!validTime(now)||invite===device)authError();
 const row=state.identities[subject],inviteHash=await digest(invite),deviceHash=await digest(device);
 if(!row||row.roundId!==state.portal.catalog.roundId||row.expires<now||row.inviteHash!==inviteHash||row.deviceHash&&row.deviceHash!==deviceHash)authError();
 // A lost activation response may retry with the very same device credential.
 // A second device cannot claim a used invitation.
 row.deviceHash=deviceHash;
 return {orderId:row.orderId,name:row.name,generation:row.generation};
}
async function owner(state,{subject,device,generation}){
 if(!opaque(subject)||!token(device))authError();
 const row=state.identities[subject];
 if(!row||row.roundId!==state.portal.catalog.roundId||row.generation!==generation||row.deviceHash!==await digest(device))authError();
 return row;
}
export async function authenticatedSubmit(state,credentials,body,now){
 const row=await owner(state,credentials);
 if(state.sync!=='ready')fail('受付状態を確認中です。しばらくお待ちください');
 if(body.orderId!==row.orderId||body.name!==undefined&&body.name!==row.name)authError();
 // Whitelist fields; identity and time come from trusted server, not input.
 return submit(state.portal,{requestId:body.requestId,orderId:row.orderId,name:row.name,
  catalogId:body.catalogId,version:body.version,expected:body.expected,changes:body.changes},row.ownerHash,now);
}
export async function authenticatedReceipt(state,credentials,orderId){
 const row=await owner(state,credentials);
 if(orderId!==row.orderId)authError();
 return ownReceipt(state.portal,row.orderId,row.ownerHash);
}
// This output is for the authenticated staff-only transport, not public data.
// Staff maintains an opaque subject -> existing buyer ID mapping separately.
export function verifiedBatch(state,category,now,staffMapping){
 if(state.sync!=='ready')fail('受付状態の照合が必要です');
 const batch=responseBatch(state.portal,category,now),mapping={},pauseVerified=[],seen=new Set();
 for(const response of batch.responses){
  const row=Object.values(state.identities).find(x=>x.orderId===response.orderId);
  if(!row||row.roundId!==batch.roundId||!Object.hasOwn(staffMapping,row.subject)||typeof staffMapping[row.subject]!=='string'||!staffMapping[row.subject])fail('購入者との対応を係で確認してください');
  const buyerId=staffMapping[row.subject];
  if(seen.has(buyerId))fail('同一購入者に複数の登録があるため係で確認してください');
  seen.add(buyerId);mapping[response.orderId]=buyerId;pauseVerified.push(response.orderId);
 }
 return {batch,mapping,pauseVerified};
}
// Prepare-before-accounting: a lost acknowledgement leaves the portal sealed.
// Never auto-open after a sync error. Confirm the exact seal ID at staff endpoint.
export function prepareSeal(state,{category,sealId,expectedVersion}){
 if(!opaque(sealId))fail('受付停止識別情報を確認してください');
 const c=state.portal.catalog,cat=c.categories.find(x=>x.id===category);
 if(!cat||cat.sent)fail('対象区分を確認してください');
 if(cat.sealId===sealId&&cat.closed)return;
 if(c.version!==expectedVersion||cat.sealId)fail('最新の受付状態を確認してください');
 cat.closed=true;cat.sealId=sealId;c.version++;
}
export function acknowledgeSeal(state,{category,sealId}){
 const cat=state.portal.catalog.categories.find(x=>x.id===category);
 if(!cat?.closed||cat.sealId!==sealId)fail('受付停止の照合が必要です');
 return {category,sealId,closed:true};
}
